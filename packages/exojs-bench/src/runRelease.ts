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
import { readJson, validateMatrix, validateReference, validateRendering } from './release/validate';
import { resolveMatrixCells } from './rendering/driver';
import type { ReportData } from './rendering/report';
import { parseArgs, unclaimedArgs } from './shared/args';
import { recoverBenchmarkLock, withBenchmarkLock } from './shared/benchmarkLock';
import {
  assertProductionBuild,
  assertReportExecution,
  executionIdentity,
  git,
  readExecutionStamp,
  REPO_ROOT,
  sha256,
} from './shared/execution';
import { parsePlatformDeclaration, readLibraryProvenance } from './shared/provenance';
import { LIBRARY_ARMS, readEngineVersion } from './shared/viteServer';

const HELP = `pnpm bench:release [--out=<fresh-directory>] [--platform=<major>[-beta]]
  --dry-run        Print the release stages without opening a browser.
  --smoke          Run three small functional stages (software WebGL2 and CPU); no profile.
  --diagnostic     Run the full workloads without idle/hardware qualification; no profile.
  --idle-seconds   Continuous preflight interval: 10–120 seconds (default 15).
  --idle-cpu       Maximum idle CPU load: 0–30% (default 15). --idle-gpu: 0–30% (default 10).
  --idle-timeout   Maximum wait per preflight, e.g. 30m or 8h (default unlimited).
  --run-timeout    Deadline per measurement subprocess, e.g. 45m or 2h (default 45m; smoke 2m).
  --retries        Retry each contaminated attempt at most 0–2 times (default 1).
  --promote=<file> Validate a qualified profile against its local release tag and stage it for the website.
  --unlock         Recover a dead owner's lock after confirming all its workers/browsers stopped.
Qualified acquisition waits for a live benchmark lock and idle conditions without a default deadline.
It requires a clean, locally tagged release checkout, pnpm build, Chromium, and one monitored NVIDIA GPU.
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
  'idle-timeout',
  'run-timeout',
  'retries',
  'promote',
  'unlock',
  'help',
]);

const durationMs = (flag: string, value: string): number => {
  const match = /^(\d+)([smh])$/.exec(value);
  const units: Readonly<Record<string, number>> = { s: 1000, m: 60_000, h: 3_600_000 };
  const milliseconds = match === null ? 0 : Number(match[1]) * units[match[2]!]!;

  if (milliseconds <= 0 || milliseconds > 2_147_483_647) {
    throw new Error(`--${flag} requires a positive duration in s, m or h within the timer range (e.g. 30m or 8h).`);
  }

  return milliseconds;
};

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
    idleTimeoutMs: args.has('idle-timeout') ? durationMs('idle-timeout', args.get('idle-timeout')!) : null,
    measurement: 'coverage-only',
    retries: number('retries', 1, 0, 2),
  };
  parsePlatformDeclaration(args.get('platform'));

  const smoke = args.has('smoke');
  const runTimeoutMs = durationMs('run-timeout', args.get('run-timeout') ?? (smoke ? '2m' : '45m'));

  return { args, loadPolicy, runTimeoutMs, smoke, qualify: !smoke && !args.has('diagnostic') };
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
  const { args, loadPolicy, runTimeoutMs, smoke, qualify } = parseOptions(process.argv.slice(2));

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
    console.log(JSON.stringify({ qualify, repetitions, stages, runTimeoutMs, ...(qualify && { loadPolicy }) }, null, 2));

    return;
  }

  const version = readEngineVersion();
  const tag = `v${version}`;
  const execution = readExecutionStamp(REPO_ROOT, true);

  if (qualify && execution.source.dirty) {
    throw new Error('Release acquisition requires a clean checkout of the final release commit.');
  }

  const readToolchain = () =>
    readLibraryProvenance(['@codexo/exojs', ...LIBRARY_ARMS, 'playwright', 'vite', '@pixi/layout', '@pixi/tilemap', 'yoga-layout']).map(
      ({ name, version: installedVersion }) => ({ name, version: installedVersion }),
    );
  const toolchain = readToolchain();

  const verifyBuild = async (): Promise<void> => {
    assertReportExecution(execution, readExecutionStamp(REPO_ROOT, true));

    if (qualify) {
      checkReleaseTag(tag, execution.source.commit, execution.source.tree);
    }

    await assertProductionBuild(execution, version, !qualify);

    if (JSON.stringify(readToolchain()) !== JSON.stringify(toolchain)) {
      throw new Error('Package versions changed after release benchmark scheduling.');
    }
  };

  const controller = new AbortController();

  const interrupt = (): void => {
    process.exitCode = 130;
    controller.abort(new Error('Cancelled by Ctrl+C.'));
  };

  const terminate = (): void => {
    process.exitCode = 143;
    controller.abort(new Error('Cancelled by SIGTERM.'));
  };

  process.on('SIGINT', interrupt);
  process.on('SIGTERM', terminate);

  const runLocked = async (retain: () => void): Promise<void> => {
    await verifyBuild();
    const gpu = qualify ? requireMonitoredGpu() : undefined;
    let host: ReturnType<typeof hostStamp> | undefined;

    const verifyEnvironment = async (): Promise<void> => {
      await verifyBuild();

      if (gpu !== undefined) {
        const observed = requireMonitoredGpu();

        if (observed.model !== gpu.model || observed.driver !== gpu.driver) {
          throw new Error('GPU or NVIDIA driver changed between release acquisitions.');
        }
      }

      const observedHost = hostStamp();

      if (host === undefined) {
        host = observedHost;
        writeJson(join(out, 'environment.json'), host);
      } else if (JSON.stringify(observedHost) !== JSON.stringify(host)) {
        throw new Error('Host, driver or power changed between release acquisitions.');
      }
    };

    const competitive = parseCompetitiveOptions(stages.competitive);
    const plannedCells = resolveMatrixCells(competitiveMatrixOptions(competitive, 0));
    const protocolHash = competitiveProtocolHash(competitive);
    mkdirSync(resolve(out, '..'), { recursive: true });
    mkdirSync(out);
    const startedAt = new Date().toISOString();
    writeJson(join(out, 'release.json'), {
      version,
      tag,
      execution,
      gpu,
      toolchain,
      qualify,
      smoke,
      stages,
      repetitions,
      loadPolicy,
      runTimeoutMs,
      startedAt,
    });

    const monitor = gpu === undefined ? undefined : startLoadMonitor(gpu);
    const guard = monitor === undefined ? undefined : { monitor, policy: loadPolicy };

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
              verifyEnvironment,
              onAttempt: attempt => {
                if (attempt.status === 'contaminated') {
                  contaminatedAttempts++;
                }
              },
              run: async directory => {
                const result = await runCommand({
                  label: name,
                  command: process.execPath,
                  args: [
                    ...process.execArgv,
                    resolve(import.meta.dirname, domain === 'competitive' ? 'runCompetitive.ts' : 'run.ts'),
                    ...stages[domain],
                    `--out=${directory}`,
                    ...(domain === 'competitive' ? [`--worker=${index}`, `--driver=${host!.driver}`, `--power=${host!.power}`] : []),
                  ],
                  cwd: resolve(import.meta.dirname, '..'),
                  env: { EXOJS_BENCH_RELEASE_BUILD: '1', EXOJS_BENCH_EXPECTED_EXECUTION: executionIdentity(execution) },
                  signal: controller.signal,
                  timeoutMs: runTimeoutMs,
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

                  if (run.error !== null || run.outcome === null || run.protocolHash !== protocolHash || run.runIndex !== index) {
                    throw new Error('Competitive acquisition did not complete its declared matrix.');
                  }

                  validateMatrix(run.outcome.results, plannedCells);
                  validateRendering(run.outcome, version, gpu?.model, smoke);
                } else {
                  validateReference(readJson<ReportData | PhysicsReportData>(path), domain, execution, version, gpu?.model, smoke);
                }
              },
            },
            guard,
            controller.signal,
          );
          const last = attempts.at(-1)!;

          if (last.status !== 'accepted' && last.status !== 'unverified') {
            throw new Error(`${last.path}: ${last.reason}`);
          }

          const directory = join(out, last.path);
          const path = join(directory, resultName);

          if (last.status === 'accepted') {
            evidence.push({ resultSha256: sha256(readFileSync(path)), loadSha256: last.loadSha256! });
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

      await verifyEnvironment();
      controller.signal.throwIfAborted();
      writeCompetitiveReport(
        {
          schemaVersion: 1,
          kind: 'exojs-competitive',
          createdAt: startedAt,
          protocolHash,
          options: { ...competitive, driver: host!.driver, power: host!.power },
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
          driver: `${gpu.model}: NVIDIA ${gpu.driver}; ${host!.driver}`,
          power: host!.power,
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

      const completedStatus = qualify ? 'qualified' : 'unverified';
      writeJson(join(out, 'finished.json'), {
        finishedAt: new Date().toISOString(),
        failure,
        contaminatedAttempts,
        status: failure === null ? completedStatus : 'failed',
      });
      console.log(`Release benchmark evidence: ${out}`);
    }
  };

  await withBenchmarkLock(runLocked, undefined, {
    signal: controller.signal,
    onWait: owner => console.log(`Waiting for the benchmark lock. ${owner}`),
  }).finally(() => {
    process.removeListener('SIGINT', interrupt);
    process.removeListener('SIGTERM', terminate);
  });
};

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode ??= 1;
});
