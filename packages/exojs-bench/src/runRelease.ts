import { execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

import { runCommand } from '../../../scripts/lib/run-command.ts';
import { validateBenchProfile } from '../../../scripts/verify-bench-results.ts';
import { aggregatePhysicsRuns, aggregateRenderingRuns } from './comparison/aggregate';
import { renderComparison } from './comparison/render';
import { hostStamp } from './competitive/acquire';
import { competitiveMatrixOptions, competitiveProtocolHash, parseCompetitiveOptions } from './competitive/plan';
import { writeCompetitiveReport } from './competitive/report';
import type { CompetitiveRun } from './competitive/types';
import type { PhysicsReportData } from './physics/report';
import { buildProfileDocument, writeProfileDocument } from './profile/document';
import type { BenchProfileDocument } from './profile/schema';
import { acquireSegment, type LoadPolicy, writeJson } from './release/acquisition';
import { parseNvidiaReading, startLoadMonitor } from './release/loadGuard';
import { readJson, validateReference, validateRendering } from './release/validate';
import { resolveMatrixCells } from './rendering/driver';
import type { ReportData } from './rendering/report';
import { parseArgs, unclaimedArgs } from './shared/args';
import { recoverBenchmarkLock, withBenchmarkLock } from './shared/benchmarkLock';
import { assertProductionBuild, assertReportExecution, git, readExecutionStamp, REPO_ROOT, sha256 } from './shared/execution';
import { parsePlatformDeclaration, readLibraryProvenance } from './shared/provenance';
import { readEngineVersion } from './shared/viteServer';

const HELP = `pnpm bench:release [--out=<fresh-directory>] [--platform=<major>[-beta]]
  --dry-run        Print the release stages without opening a browser.
  --smoke          Run three small functional stages (software WebGL2 and CPU); no profile.
  --diagnostic     Run the full workloads without idle/hardware qualification; no profile.
  --idle-seconds   Continuous preflight interval: 10–120 seconds (default 15).
  --idle-cpu       Maximum idle CPU load: 0–30% (default 15). --idle-gpu: 0–30% (default 10).
  --run-cpu        Sustained CPU ceiling: 0–99% (default 80). --run-gpu: 0–99% (default 97).
  --retries        Retry each contaminated attempt at most 0–2 times (default 1).
  --promote=<file> Validate a qualified profile against its local release tag and stage it for the website.
  --unlock         Recover a dead owner's lock after confirming all its workers/browsers stopped.
Default acquisition requires a clean, locally tagged release checkout, pnpm build, Chromium, and one monitored NVIDIA GPU.
`;

const RELEASE_RUNS = 3;
const RESULTS_DIR = resolve(import.meta.dirname, '../results');
const FLAGS = new Set([
  'out',
  'platform',
  'dry-run',
  'smoke',
  'diagnostic',
  'idle-seconds',
  'idle-cpu',
  'idle-gpu',
  'run-cpu',
  'run-gpu',
  'retries',
  'promote',
  'unlock',
  'help',
]);

const parseOptions = (argv: readonly string[]) => {
  const args = parseArgs(argv.filter(arg => arg !== '--'));

  if (unclaimedArgs(argv.filter(arg => arg !== '--')).length > 0) {
    throw new Error('Unexpected positional argument. See pnpm bench:release --help.');
  }

  for (const [key, value] of args) {
    if (!FLAGS.has(key) || !value.trim()) {
      throw new Error(`Unknown or empty benchmark option --${key}.`);
    }
  }

  for (const flag of ['dry-run', 'smoke', 'diagnostic', 'unlock', 'help']) {
    if (args.has(flag) && args.get(flag) !== 'true') {
      throw new Error(`--${flag} is a boolean flag.`);
    }
  }

  for (const flag of ['out', 'platform', 'promote']) {
    if (args.get(flag) === 'true') {
      throw new Error(`--${flag} requires a value.`);
    }
  }

  for (const action of ['unlock', 'promote', 'help']) {
    if (args.has(action) && args.size !== 1) {
      throw new Error(`--${action} must be used by itself.`);
    }
  }

  if (args.has('smoke') && args.has('diagnostic')) {
    throw new Error('Use either --smoke or --diagnostic.');
  }

  const number = (flag: string, fallback: number, min: number, max: number): number => {
    const raw = args.get(flag) ?? String(fallback);
    const value = Number(raw);

    if (!/^\d+$/.test(raw) || value < min || value > max) {
      throw new Error(`--${flag} must be an integer from ${min} to ${max}.`);
    }

    return value;
  };

  const loadPolicy: LoadPolicy = {
    stabilityMs: number('idle-seconds', 15, 10, 120) * 1000,
    idle: { cpu: number('idle-cpu', 15, 0, 30), gpu: number('idle-gpu', 10, 0, 30) },
    measurement: { cpu: number('run-cpu', 80, 0, 99), gpu: number('run-gpu', 97, 0, 99) },
    retries: number('retries', 1, 0, 2),
  };
  parsePlatformDeclaration(args.get('platform'));

  return { args, loadPolicy, smoke: args.has('smoke'), qualify: !args.has('smoke') && !args.has('diagnostic') };
};

const checkReleaseTag = (tag: string, expectedCommit: string, expectedTree: string): void => {
  if (
    !/^v\d+\.\d+\.\d+$/.test(tag) ||
    git(REPO_ROOT, 'rev-parse', '--verify', `refs/tags/${tag}` + '^{commit}') !== expectedCommit ||
    git(REPO_ROOT, 'show', '-s', '--format=%T', expectedCommit) !== expectedTree
  ) {
    throw new Error(`${tag} does not identify the measured commit and tree.`);
  }
};

const profileProblems = (document: BenchProfileDocument): void => {
  const problems = validateBenchProfile(document, `${document.profile.slug}.json`);

  if (problems.length > 0) {
    throw new Error(`Invalid release profile:\n${problems.join('\n')}`);
  }
};

const promote = (path: string): void => {
  const document = readJson<BenchProfileDocument>(resolve(path));
  profileProblems(document);
  const qualification = document.qualification;

  if (qualification === undefined) {
    throw new Error('Only a qualified release profile can be promoted.');
  }

  const { commit, tree } = qualification.execution.source;
  checkReleaseTag(qualification.tag, commit, tree);
  console.log(`Staged for review: ${writeProfileDocument(document, RESULTS_DIR)}`);
};

const requireMonitoredGpu = () => {
  let reading: ReturnType<typeof parseNvidiaReading>;

  try {
    const output = execFileSync('nvidia-smi', ['--query-gpu=name,driver_version,utilization.gpu', '--format=csv,noheader,nounits'], {
      encoding: 'utf8',
      timeout: 5000,
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'ignore'],
    }).trim();
    reading = parseNvidiaReading(output);
  } catch {
    reading = null;
  }

  if (reading === null) {
    throw new Error('Cannot establish reliable NVIDIA monitoring for exactly one GPU. Use --diagnostic for unqualified measurements.');
  }

  return reading;
};

const main = async (): Promise<void> => {
  const { args, loadPolicy, smoke, qualify } = parseOptions(process.argv.slice(2));

  if (args.has('help')) {
    console.log(HELP);

    return;
  }

  if (args.has('unlock')) {
    const result = recoverBenchmarkLock();

    if (!result.recovered) {
      throw new Error(result.reason);
    }

    console.log('Recovered the abandoned benchmark lock.');

    return;
  }

  if (args.has('promote')) {
    promote(args.get('promote')!);

    return;
  }

  const out = resolve(args.get('out') ?? `.workspace/output/release-${Date.now()}`);
  const common = args.has('platform') ? [`--platform=${args.get('platform')}`] : [];
  const stages = {
    rendering: [
      '--domain=rendering',
      '--suite=reference',
      ...common,
      ...(smoke
        ? ['--backend=webgl2', '--archetype=static-heavy', '--nodes=1000', '--engine=exojs', '--config=current', '--frames=4', '--software']
        : []),
    ],
    physics: [
      '--domain=physics',
      ...common,
      ...(smoke
        ? ['--suite=full', '--archetype=many-dynamic', '--bodies=800', '--engine=exojs-physics', '--frames=20']
        : ['--suite=reference']),
    ],
    competitive: [
      ...common,
      ...(smoke
        ? ['--mode=quick', '--scenario=dirty-10', '--nodes=32', '--config=current,default,webgl2', '--software']
        : ['--mode=standard', '--profile=timing', `--runs=${RELEASE_RUNS}`]),
    ],
  } as const;
  const repetitions = smoke ? 1 : RELEASE_RUNS;

  if (args.has('dry-run')) {
    console.log(JSON.stringify({ qualify, repetitions, stages, ...(qualify && { loadPolicy }) }, null, 2));

    return;
  }

  await withBenchmarkLock(async retain => {
    const version = readEngineVersion();
    const tag = `v${version}`;
    const execution = readExecutionStamp(REPO_ROOT, true);

    if (qualify) {
      if (execution.source.dirty) {
        throw new Error('Release acquisition requires a clean checkout of the final release commit.');
      }

      checkReleaseTag(tag, execution.source.commit, execution.source.tree);
    }

    await assertProductionBuild(execution, version, !qualify);
    const host = hostStamp();
    const gpu = qualify ? requireMonitoredGpu() : undefined;
    const competitive = parseCompetitiveOptions([...stages.competitive, `--driver=${host.driver}`, `--power=${host.power}`]);
    const plannedCells = resolveMatrixCells(competitiveMatrixOptions(competitive, 0));
    const plannedKeys = new Set(plannedCells.map(spec => JSON.stringify(spec)));
    const protocolHash = competitiveProtocolHash(competitive);
    mkdirSync(resolve(out, '..'), { recursive: true });
    mkdirSync(out);
    const startedAt = new Date().toISOString();
    writeJson(join(out, 'release.json'), {
      version,
      tag,
      execution,
      host,
      gpu,
      toolchain: readLibraryProvenance(['@codexo/exojs', 'playwright', 'vite', '@pixi/layout', '@pixi/tilemap', 'yoga-layout']).map(
        ({ name, version: installedVersion }) => ({ name, version: installedVersion }),
      ),
      qualify,
      smoke,
      stages,
      repetitions,
      loadPolicy,
      startedAt,
    });

    const monitor = gpu === undefined ? undefined : startLoadMonitor(gpu);
    const guard = monitor === undefined ? undefined : { samples: monitor.samples, policy: loadPolicy };
    const controller = new AbortController();
    const interrupt = (): void => controller.abort();
    process.once('SIGINT', interrupt);
    process.once('SIGTERM', interrupt);
    const previousBuild = process.env['EXOJS_BENCH_RELEASE_BUILD'];
    process.env['EXOJS_BENCH_RELEASE_BUILD'] = '1';

    const rendering: ReportData[] = [];
    const physics: PhysicsReportData[] = [];
    const competitiveRuns: CompetitiveRun[] = [];
    const evidence: Array<{ resultSha256: string; loadSha256: string }> = [];
    let contaminatedAttempts = 0;
    let failure: string | null = null;

    try {
      for (let index = 0; index < repetitions; index++) {
        for (const domain of ['rendering', 'physics', 'competitive'] as const) {
          const name = `${domain}-${index + 1}`;
          const resultName =
            domain === 'competitive' ? join(`run-${String(index + 1).padStart(3, '0')}`, 'acquisition.json') : 'results.json';
          const attempts = await acquireSegment(
            out,
            {
              name,
              run: async directory => {
                const result = await runCommand({
                  label: name,
                  command: process.execPath,
                  args: [
                    ...process.execArgv,
                    resolve(import.meta.dirname, domain === 'competitive' ? 'runCompetitive.ts' : 'run.ts'),
                    ...stages[domain],
                    `--out=${directory}`,
                    ...(domain === 'competitive' ? [`--worker=${index}`, `--driver=${host.driver}`, `--power=${host.power}`] : []),
                  ],
                  cwd: resolve(import.meta.dirname, '..'),
                  signal: controller.signal,
                  timeoutMs: smoke ? 120_000 : 45 * 60_000,
                  output: 'compact',
                });

                if (result.cleanupError || (result.signal !== null && !result.aborted && !result.timedOut)) {
                  retain();
                }

                return result;
              },
              validate: directory => {
                const path = join(directory, resultName);

                if (domain === 'competitive') {
                  const run = readJson<CompetitiveRun>(path);
                  assertReportExecution(execution, run.runtime === undefined ? undefined : { source: run.source, runtime: run.runtime });

                  if (
                    run.error !== null ||
                    run.outcome === null ||
                    run.protocolHash !== protocolHash ||
                    run.runIndex !== index ||
                    run.outcome.results.length !== plannedCells.length ||
                    run.outcome.results.some(({ spec: { rawSamples: _rawSamples, ...spec } }) => !plannedKeys.has(JSON.stringify(spec)))
                  ) {
                    throw new Error('Competitive acquisition did not complete its declared matrix.');
                  }

                  validateRendering(run.outcome, version, gpu?.model, smoke);
                } else {
                  validateReference(readJson<ReportData | PhysicsReportData>(path), domain, execution, version, gpu?.model, smoke);
                }
              },
            },
            guard,
            controller.signal,
          );
          contaminatedAttempts += attempts.filter(attempt => attempt.status === 'contaminated').length;
          const last = attempts.at(-1)!;

          if (last.status !== 'accepted' && last.status !== 'unverified') {
            throw new Error(`${last.path}: ${last.reason}`);
          }

          const directory = join(out, last.path);
          const path = join(directory, resultName);

          if (last.status === 'accepted') {
            evidence.push({ resultSha256: sha256(readFileSync(path)), loadSha256: sha256(readFileSync(join(directory, 'load.json'))) });
          }

          switch (domain) {
            case 'rendering':
              rendering.push(readJson<ReportData>(path));
              break;
            case 'physics':
              physics.push(readJson<PhysicsReportData>(path));
              break;
            case 'competitive':
              competitiveRuns.push(readJson<CompetitiveRun>(path));
              break;
          }
        }
      }

      assertReportExecution(execution, readExecutionStamp());
      writeCompetitiveReport(
        {
          schemaVersion: 1,
          kind: 'exojs-competitive',
          createdAt: startedAt,
          protocolHash,
          options: competitive,
          plannedCells,
          runs: competitiveRuns,
        },
        join(out, 'competitive'),
      );

      if (gpu !== undefined) {
        const browserVersions = new Set([
          ...rendering.flatMap(run => run.provenance.map(stamp => stamp.browserVersion)),
          ...physics.map(run => run.provenance.browserVersion),
          ...competitiveRuns.flatMap(run => run.outcome!.provenance.map(stamp => stamp.browserVersion)),
        ]);

        if (browserVersions.size !== 1) {
          throw new Error('Browser version changed between release measurements.');
        }

        const sources = { rendering: aggregateRenderingRuns(rendering), physics: aggregatePhysicsRuns(physics) };
        const profile = buildProfileDocument(sources, {
          tag,
          execution,
          gpu: gpu.model,
          driver: `${gpu.model}: NVIDIA ${gpu.driver}; ${host.driver}`,
          power: host.power,
          loadPolicy,
          contaminatedAttempts,
          evidence,
          protocols: {
            rendering: sources.rendering.plan!.planHash,
            physics: sources.physics.plan!.planHash,
            competitive: protocolHash,
          },
        });
        profileProblems(profile);
        writeFileSync(join(out, 'comparison.md'), renderComparison(sources), { flag: 'wx' });
        console.log(`Qualified profile: ${writeProfileDocument(profile, join(out, 'profile'))}`);
      }
    } catch (error) {
      failure = error instanceof Error ? error.message : String(error);

      throw error;
    } finally {
      monitor?.close();
      process.removeListener('SIGINT', interrupt);
      process.removeListener('SIGTERM', interrupt);

      if (previousBuild === undefined) {
        delete process.env['EXOJS_BENCH_RELEASE_BUILD'];
      } else {
        process.env['EXOJS_BENCH_RELEASE_BUILD'] = previousBuild;
      }

      const completedStatus = qualify ? 'qualified' : 'unverified';
      writeJson(join(out, 'finished.json'), {
        finishedAt: new Date().toISOString(),
        failure,
        contaminatedAttempts,
        status: failure === null ? completedStatus : 'failed',
      });
      console.log(`Release benchmark evidence: ${out}`);
    }
  });
};

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
});
