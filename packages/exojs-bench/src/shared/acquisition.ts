import { createHash } from 'node:crypto';
import { appendFileSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import type { RunCommandResult } from '../../../../scripts/lib/run-command.ts';
import { loadClock, type LoadLimits, type LoadMonitor, MeasurementCoverage, waitForIdle } from './loadGuard';

export const writeJson = (path: string, value: unknown): void => writeFileSync(path, `${JSON.stringify(value, null, 2)}\n`, { flag: 'wx' });

export interface Attempt {
  readonly path: string;
  readonly status: 'accepted' | 'failed' | 'contaminated' | 'unverified';
  readonly reason: string | null;
  readonly loadSha256?: string;
}

export interface LoadPolicy {
  readonly stabilityMs: number;
  readonly idle: LoadLimits;
  readonly idleTimeoutMs: number | null;
  readonly measurement: 'coverage-only';
  readonly retries: number;
}

export interface Segment {
  readonly name: string;
  readonly run: (directory: string) => Promise<RunCommandResult>;
  readonly validate: (directory: string) => void;
  readonly verifyEnvironment?: () => Promise<void>;
  readonly onAttempt?: (attempt: Attempt) => void;
}

/** Each attempt gets a fresh directory and an append-only journal entry before the child starts. */
export const acquireSegment = async (
  out: string,
  segment: Segment,
  guard: { monitor: LoadMonitor; policy: LoadPolicy } | undefined,
  signal: AbortSignal,
): Promise<Attempt[]> => {
  const attempts: Attempt[] = [];
  const journal = join(out, 'attempts.jsonl');
  const record = (value: object): void => appendFileSync(journal, `${JSON.stringify(value)}\n`);
  const waitLog = join(out, 'waits.jsonl');

  for (let index = 0; index <= (guard?.policy.retries ?? 0); index++) {
    signal.throwIfAborted();
    const path = `${segment.name}-attempt-${index + 1}`;
    let idleWindow;

    if (guard !== undefined) {
      const { monitor, policy } = guard;
      const deadline = policy.idleTimeoutMs === null ? undefined : Date.now() + policy.idleTimeoutMs;
      const recordWait = (event: object): void => appendFileSync(waitLog, `${JSON.stringify({ path, ...event })}\n`);
      recordWait({ status: 'waiting', at: new Date().toISOString() });
      const wait = () =>
        waitForIdle(monitor, {
          ...policy,
          deadline,
          signal,
          onProgress: sample => {
            recordWait({ status: 'sample', ...sample });
            console.log(`Waiting for idle before ${path}: CPU ${sample.cpu?.toFixed(1) ?? '?'}%, GPU ${sample.gpu?.percent ?? '?'}%.`);
          },
        });

      try {
        idleWindow = await wait();

        if (segment.verifyEnvironment !== undefined) {
          // Verification itself can disturb load or block sampling, so require a fresh window afterward.
          let stale: boolean;

          do {
            await segment.verifyEnvironment();
            const verifiedAt = loadClock();
            idleWindow = await wait();
            const elapsed = Date.now() - Date.parse(verifiedAt.at);
            stale = elapsed < 0 || Math.max(elapsed, performance.now() - verifiedAt.time) > 2 * policy.stabilityMs + 15_000;
          } while (stale);
        }

        recordWait({ status: 'ready', at: new Date().toISOString() });
      } catch (error) {
        recordWait({ status: 'stopped', at: new Date().toISOString(), reason: error instanceof Error ? error.message : String(error) });

        throw error;
      }
    } else {
      await segment.verifyEnvironment?.();
    }

    signal.throwIfAborted();
    const directory = join(out, path);
    mkdirSync(directory);
    record({ path, status: 'started', at: new Date().toISOString() });
    let status: Attempt['status'] = 'failed';
    let reason: string | null = null;
    let loadSha256: string | undefined;
    const hash = guard === undefined ? undefined : createHash('sha256');
    const loadPath = join(directory, 'load.jsonl');

    const recordLoad = (event: object): void => {
      const line = `${JSON.stringify(event)}\n`;
      appendFileSync(loadPath, line);
      hash?.update(line);
    };

    try {
      for (const sample of idleWindow ?? []) {
        recordLoad({ phase: 'preflight', ...sample });
      }

      const start = loadClock();
      const coverage = new MeasurementCoverage(idleWindow?.at(-1) ?? start);

      if (guard !== undefined) {
        recordLoad({ phase: 'started', ...start });
      }

      let logError: unknown;
      const unsubscribe = guard?.monitor.subscribe(sample => {
        coverage.observe(sample);

        if (logError === undefined) {
          try {
            recordLoad({ phase: 'measurement', ...sample });
          } catch (error) {
            logError = error;
          }
        }
      });
      let result: RunCommandResult;

      try {
        result = await segment.run(directory);
      } finally {
        unsubscribe?.();
      }

      const end = loadClock();
      writeJson(join(directory, 'command.json'), result);

      if (logError !== undefined) {
        throw logError;
      }

      const issue = guard === undefined ? null : coverage.issue(end);

      if (guard !== undefined) {
        recordLoad({ phase: 'finished', ...end, issue });
        loadSha256 = hash!.digest('hex');
      }

      if (
        result.status !== 0 &&
        (issue === null || result.aborted || result.cleanupError || (result.signal !== null && !result.timedOut))
      ) {
        throw new Error(`Acquisition exited with status ${result.status}; see command.json and the preserved logs.`);
      }

      reason = issue;

      if (issue !== null) {
        status = 'contaminated';
      } else {
        segment.validate(directory);
        status = 'accepted';
      }

      if (guard === undefined) {
        status = 'unverified';
        reason = 'Load qualification was not requested.';
      }
    } catch (error) {
      reason = error instanceof Error ? error.message : String(error);
    } finally {
      const attempt = { path, status, reason, ...(loadSha256 !== undefined && { loadSha256 }) };
      record({ ...attempt, at: new Date().toISOString() });
      attempts.push(attempt);
      segment.onAttempt?.(attempt);
    }

    if (status !== 'contaminated') {
      break;
    }
  }

  return attempts;
};
