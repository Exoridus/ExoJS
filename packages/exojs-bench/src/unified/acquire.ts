import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { appendFileSync, constants, copyFileSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';

import { runCommand } from '../../../../scripts/lib/run-command.ts';
import { validateMatrix } from '../release/validate';
import { acquireSegment } from '../shared/acquisition';
import { withBenchmarkLock } from '../shared/benchmarkLock';
import { assertProductionBuild, assertSameExecution, executionIdentity, readExecutionStamp, REPO_ROOT, sha256 } from '../shared/execution';
import { hostStamp } from '../shared/host';
import { parseNvidiaReading, startLoadMonitor } from '../shared/loadGuard';
import { parsePlatformDeclaration } from '../shared/provenance';
import { createRng } from '../shared/rng';
import { readEngineVersion } from '../shared/viteServer';
import { attemptReceipt, missingCells, readBenchmarkSession, validateUnifiedEvidence } from './evidence';
import type { AcquisitionAttempt, AcquisitionPlan, BenchmarkSession, PlannedCell } from './model';
import { canonicalJson } from './plan';

interface WorkerRequest {
  readonly session: Pick<BenchmarkSession, 'execution' | 'engineVersion' | 'host'>;
  readonly settings: AcquisitionPlan['settings'];
  readonly cells: readonly PlannedCell[];
}

type WorkerResult = Omit<AcquisitionAttempt, 'status' | 'evidence'>;

const writeJson = (path: string, value: unknown): void => writeFileSync(path, `${JSON.stringify(value, null, 2)}\n`, { flag: 'wx' });

/** Atomic snapshots are replaceable; result files and journals are append-only. */
export const saveSession = (path: string, session: BenchmarkSession): void => {
  const temporary = `${path}.${randomUUID()}.tmp`;
  writeJson(temporary, session);
  renameSync(temporary, path);
};

const hardware = () => {
  let reading: ReturnType<typeof parseNvidiaReading> = null;

  try {
    reading = parseNvidiaReading(
      execFileSync('nvidia-smi', ['--query-gpu=name,driver_version,utilization.gpu', '--format=csv,noheader,nounits'], {
        encoding: 'utf8',
        timeout: 5000,
        windowsHide: true,
        stdio: ['ignore', 'pipe', 'ignore'],
      }).trim(),
    );
  } catch {
    // Lack of monitor support is explicit; software observations cannot replace it.
  }

  if (reading === null) {
    throw new Error('Monitored acquisition requires one identifiable NVIDIA GPU. Omit --monitor for diagnostics.');
  }

  return reading;
};

/** One domain/measurement pass per fresh process; cells use the existing capability-correct adapters. */
export const acquireWorker = async (requestPath: string): Promise<void> => {
  const request = JSON.parse(readFileSync(requestPath, 'utf8')) as WorkerRequest;
  const out = dirname(requestPath);
  const { settings, session } = request;
  process.env['EXOJS_BENCH_RELEASE_BUILD'] = settings.runtime === 'production-esm' ? '1' : '0';
  const execution = readExecutionStamp();
  assertSameExecution(session.execution, execution);
  const startedAt = new Date().toISOString();
  const first = request.cells[0]!;
  const base = {
    id: randomUUID(),
    repetition: first.repetition,
    domain: first.domain,
    cellIds: request.cells.map(cell => cell.id),
    startedAt,
    execution,
    host: session.host,
  };
  let rendering: AcquisitionAttempt['rendering'];
  let physics: AcquisitionAttempt['physics'];
  const cpuProfiles: Array<NonNullable<AcquisitionAttempt['cpuProfiles']>[number]> = [];
  let reason: string | null = null;
  const random = createRng(0xc0ffee + first.repetition);
  const ordered = [...request.cells];

  for (let index = ordered.length - 1; index > 0; index--) {
    const other = Math.floor(random() * (index + 1));
    [ordered[index], ordered[other]] = [ordered[other]!, ordered[index]!];
  }

  const collect = (result: object): void => appendFileSync(join(out, 'cells.jsonl'), `${JSON.stringify(result)}\n`, { flush: true });
  const platform = parsePlatformDeclaration(settings.platform);

  await withBenchmarkLock(async () => {
    try {
      if (first.domain === 'rendering') {
        const { runMatrix, SOFTWARE_LAUNCH_FLAGS } = await import('../rendering/driver');
        const cells = ordered.filter(cell => cell.domain === 'rendering').map(cell => cell.spec);
        const captureDir = settings.capture ? join(out, 'captures') : undefined;

        if (captureDir) {
          mkdirSync(captureDir);
        }

        rendering = await runMatrix({
          cells,
          backends: settings.backends,
          browser: settings.browser,
          onCellResult: collect,
          ...(platform !== undefined && { platform }),
          ...(settings.software && { launchFlags: SOFTWARE_LAUNCH_FLAGS }),
          ...(captureDir !== undefined && { captureDir }),
        });
        validateMatrix(rendering.results, cells);

        if (settings.cpuProfile) {
          const { profileCell } = await import('../rendering/driver');

          for (const spec of cells) {
            const profile = await profileCell({
              spec,
              frames: spec.timedFrames,
              warmupFrames: spec.warmupFrames,
              ...(platform !== undefined && { platform }),
              ...(settings.software && { launchFlags: SOFTWARE_LAUNCH_FLAGS }),
            });
            cpuProfiles.push(profile);
            appendFileSync(join(out, 'cpu-profiles.jsonl'), `${JSON.stringify(profile)}\n`, { flush: true });
          }
        }
      } else {
        const { runPhysicsMatrix } = await import('../physics/driver');
        const cells = ordered.filter(cell => cell.domain === 'physics').map(cell => cell.spec);
        physics = await runPhysicsMatrix({
          cells,
          browser: settings.browser,
          onCellResult: collect,
          ...(platform !== undefined && { platform }),
        });
        validateMatrix(physics.results, cells);
      }

      assertSameExecution(execution, readExecutionStamp());
    } catch (error) {
      reason = error instanceof Error ? error.message : String(error);
      console.error(reason);
      process.exitCode = 1;
    } finally {
      const result: WorkerResult = {
        ...base,
        finishedAt: new Date().toISOString(),
        reason,
        ...(rendering !== undefined && { rendering }),
        ...(physics !== undefined && { physics }),
        ...(settings.cpuProfile && { cpuProfiles }),
      };
      writeJson(join(out, 'result.json'), result);
    }
  });
};

export const acquireBenchmark = async (plan: AcquisitionPlan, out: string, previous?: BenchmarkSession): Promise<BenchmarkSession> => {
  const requireMonitoring = plan.settings.monitored;
  let settings = plan.settings;
  let gpu: ReturnType<typeof hardware> | undefined;

  if (settings.monitored) {
    gpu = hardware();
  } else if (
    !settings.smoke &&
    !settings.software &&
    !settings.capture &&
    !settings.cpuProfile &&
    settings.runtime === 'production-esm' &&
    previous === undefined
  ) {
    try {
      gpu = hardware();
      settings = { ...settings, monitored: true };
      plan = { ...plan, settings };
    } catch {
      console.log('NVIDIA load monitoring is unavailable; this campaign will remain diagnostic.');
    }
  }

  process.env['EXOJS_BENCH_RELEASE_BUILD'] = settings.runtime === 'production-esm' ? '1' : '0';
  const execution = readExecutionStamp();
  const version = readEngineVersion();

  if (settings.monitored && execution.source.dirty) {
    if (requireMonitoring) {
      throw new Error('Commit the harness before acquiring monitored release evidence.');
    }

    gpu = undefined;
    settings = { ...settings, monitored: false };
    plan = { ...plan, settings };
    console.log('The checkout has uncommitted changes; this campaign will remain diagnostic.');
  }

  if (settings.runtime === 'production-esm') {
    await assertProductionBuild(execution, version, !settings.monitored);
  }

  const observedHost = () => {
    const host = hostStamp();

    return gpu === undefined ? host : { ...host, driver: `${gpu.model}: NVIDIA ${gpu.driver}; ${host.driver}` };
  };

  const host = observedHost();

  if (previous !== undefined) {
    assertSameExecution(previous.execution, execution);

    if (canonicalJson(previous.host) !== canonicalJson(host)) {
      throw new Error('Host, driver, runtime or power identity changed; use a new acquisition directory.');
    }
  } else {
    if (existsSync(out)) {
      throw new Error(`Refusing to overwrite benchmark evidence in '${out}'. Use --resume or a fresh --out.`);
    }

    mkdirSync(out, { recursive: true });
  }

  const controller = new AbortController();
  const interrupt = (): void => controller.abort(new Error('Benchmark cancelled; accepted cells are resumable.'));
  process.on('SIGINT', interrupt);
  process.on('SIGTERM', interrupt);
  const startedAt = new Date().toISOString();
  const attempts = [...(previous?.attempts ?? [])];
  let session: BenchmarkSession = {
    schemaVersion: 1,
    kind: 'exojs-benchmark',
    createdAt: previous?.createdAt ?? startedAt,
    updatedAt: startedAt,
    engineVersion: version,
    execution,
    host,
    plan,
    attempts,
    qualification: { status: 'blocked', blockers: ['Acquisition is incomplete.'], missingCellIds: plan.cells.map(cell => cell.id) },
  };
  const path = join(out, 'benchmark.json');

  const snapshot = (): void => {
    session = { ...session, updatedAt: new Date().toISOString(), attempts: [...attempts] };
    session = { ...session, qualification: validateUnifiedEvidence(session) };
    saveSession(path, session);
  };

  const monitor = gpu === undefined ? undefined : startLoadMonitor(gpu);

  const verifyEnvironment = async (): Promise<void> => {
    assertSameExecution(execution, readExecutionStamp());

    if (gpu !== undefined) {
      const observed = hardware();

      if (observed.model !== gpu.model || observed.driver !== gpu.driver) {
        throw new Error('GPU or driver changed during acquisition.');
      }
    }

    if (canonicalJson(observedHost()) !== canonicalJson(host)) {
      throw new Error('Host or power identity changed during acquisition.');
    }
  };

  try {
    await withBenchmarkLock(
      async retain => {
        // Another queued resumption may have accepted cells while we waited.
        if (previous !== undefined) {
          const latest = readBenchmarkSession(path);
          assertSameExecution(execution, latest.execution);

          if (latest.plan.hash !== previous.plan.hash || canonicalJson(latest.host) !== canonicalJson(host)) {
            throw new Error('The saved plan or host changed while waiting for ownership. Read the current bundle and resume again.');
          }

          attempts.splice(0, attempts.length, ...latest.attempts);
          session = { ...latest, plan, attempts };
        }

        try {
          snapshot();
          const pending = missingCells(session);
          const groups = new Map<string, PlannedCell[]>();

          for (const cell of pending) {
            const key = `${cell.repetition}-${cell.domain}-${cell.instrumentation}`;
            const group = groups.get(key) ?? [];
            group.push(cell);
            groups.set(key, group);
          }

          for (const [key, cells] of groups) {
            controller.signal.throwIfAborted();
            const name = `${key}-${randomUUID().slice(0, 8)}`;
            const batchAttempts = await acquireSegment(
              out,
              {
                name,
                verifyEnvironment,
                run: async directory => {
                  const requestPath = join(directory, 'request.json');
                  writeJson(requestPath, { session: { execution, engineVersion: version, host }, settings, cells } satisfies WorkerRequest);
                  const result = await runCommand({
                    label: `benchmark ${key} (${cells.length} cells)`,
                    command: process.execPath,
                    args: [...process.execArgv, resolve(import.meta.dirname, '../run.ts'), `--worker=${requestPath}`],
                    cwd: resolve(REPO_ROOT, 'packages/exojs-bench'),
                    env: {
                      EXOJS_BENCH_EXPECTED_EXECUTION: executionIdentity(execution),
                      EXOJS_BENCH_RELEASE_BUILD: settings.runtime === 'production-esm' ? '1' : '0',
                    },
                    signal: controller.signal,
                    timeoutMs: settings.timeoutMs,
                    output: 'compact',
                  });

                  if (result.cleanupError || (result.signal !== null && !result.aborted && !result.timedOut)) {
                    retain();
                  }

                  if (result.logPath !== undefined && existsSync(result.logPath)) {
                    copyFileSync(result.logPath, join(directory, 'command.log'), constants.COPYFILE_EXCL);

                    return { ...result, logPath: 'command.log' };
                  }

                  return result;
                },
                validate: directory => {
                  const result = JSON.parse(readFileSync(join(directory, 'result.json'), 'utf8')) as WorkerResult;

                  if (result.reason !== null) {
                    throw new Error(result.reason);
                  }

                  assertSameExecution(execution, result.execution);
                  const prior = attempts.filter(attempt => ['accepted', 'unverified'].includes(attempt.status));
                  const browserVersions = new Set(
                    prior.flatMap(attempt => [
                      ...(attempt.rendering?.provenance.map(stamp => stamp.browserVersion) ?? []),
                      ...(attempt.physics === undefined ? [] : [attempt.physics.provenance.browserVersion]),
                    ]),
                  );
                  const currentVersions = [
                    ...(result.rendering?.provenance.map(stamp => stamp.browserVersion) ?? []),
                    ...(result.physics === undefined ? [] : [result.physics.provenance.browserVersion]),
                  ];

                  if (browserVersions.size > 0 && currentVersions.some(browserVersion => !browserVersions.has(browserVersion))) {
                    throw new Error(
                      'Browser build changed since accepted observations; retain this failed attempt and start a fresh campaign.',
                    );
                  }
                },
                onAttempt: attempt => {
                  const directory = join(out, attempt.path);
                  const resultPath = join(directory, 'result.json');

                  if (!existsSync(resultPath)) {
                    writeJson(resultPath, {
                      id: randomUUID(),
                      repetition: cells[0]!.repetition,
                      domain: cells[0]!.domain,
                      cellIds: cells.map(cell => cell.id),
                      startedAt,
                      finishedAt: new Date().toISOString(),
                      execution,
                      host,
                      reason: attempt.reason ?? 'Worker terminated before completing its evidence envelope.',
                    });
                  }

                  const result = JSON.parse(readFileSync(resultPath, 'utf8')) as WorkerResult;
                  let completed: AcquisitionAttempt = {
                    ...result,
                    status: controller.signal.aborted ? 'interrupted' : attempt.status,
                    reason: attempt.reason ?? result.reason,
                    evidence: {
                      path: relative(out, directory).replaceAll('\\', '/'),
                      resultSha256: sha256(readFileSync(resultPath)),
                      receiptSha256: '',
                      ...(existsSync(join(directory, 'command.json')) && {
                        commandSha256: sha256(readFileSync(join(directory, 'command.json'))),
                      }),
                      ...(existsSync(join(directory, 'command.log')) && {
                        logSha256: sha256(readFileSync(join(directory, 'command.log'))),
                      }),
                      ...(attempt.loadSha256 !== undefined && { loadSha256: attempt.loadSha256 }),
                    },
                  };
                  const receiptPath = join(directory, 'attempt.json');
                  writeJson(receiptPath, attemptReceipt(completed));
                  completed = { ...completed, evidence: { ...completed.evidence, receiptSha256: sha256(readFileSync(receiptPath)) } };
                  attempts.push(completed);
                  snapshot();
                },
              },
              monitor === undefined ? undefined : { monitor, policy: settings.loadPolicy },
              controller.signal,
            );
            const last = batchAttempts.at(-1)!;

            if (last.status !== 'accepted' && last.status !== 'unverified') {
              throw new Error(`Acquisition ${key} ${last.status}: ${last.reason}. Resume with pnpm bench --resume=${path}`);
            }
          }

          await verifyEnvironment();
        } finally {
          // Never overwrite shared state after releasing (or before acquiring) ownership.
          snapshot();
        }
      },
      undefined,
      { signal: controller.signal, onWait: owner => console.log(`Waiting for benchmark ownership: ${owner}`) },
    );
  } finally {
    monitor?.close();
    process.removeListener('SIGINT', interrupt);
    process.removeListener('SIGTERM', interrupt);
  }

  return session;
};
