import { appendFileSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import type { RunCommandResult } from '../../../../scripts/lib/run-command.ts';
import { type LoadLimits, type LoadSample, measurementIssue, waitForIdle } from './loadGuard';

export const writeJson = (path: string, value: unknown): void => writeFileSync(path, `${JSON.stringify(value, null, 2)}\n`, { flag: 'wx' });

export interface Attempt {
  readonly path: string;
  readonly status: 'accepted' | 'failed' | 'contaminated' | 'unverified';
  readonly reason: string | null;
}

export interface LoadPolicy {
  readonly stabilityMs: number;
  readonly idle: LoadLimits;
  readonly measurement: LoadLimits;
  readonly retries: number;
}

export interface Segment {
  readonly name: string;
  readonly run: (directory: string) => Promise<RunCommandResult>;
  readonly validate: (directory: string) => void;
}

/** Each attempt gets a fresh directory and an append-only journal entry before the child starts. */
export const acquireSegment = async (
  out: string,
  segment: Segment,
  guard: { samples: readonly LoadSample[]; policy: LoadPolicy } | undefined,
  signal: AbortSignal,
): Promise<Attempt[]> => {
  const attempts: Attempt[] = [];
  const journal = join(out, 'attempts.jsonl');
  const record = (value: object): void => appendFileSync(journal, `${JSON.stringify(value)}\n`);

  for (let index = 0; index <= (guard?.policy.retries ?? 0); index++) {
    signal.throwIfAborted();
    const path = `${segment.name}-attempt-${index + 1}`;
    const directory = join(out, path);
    mkdirSync(directory);
    const offset = guard?.samples.length ?? 0;
    record({ path, status: 'started', at: new Date().toISOString() });
    let status: Attempt['status'] = 'failed';
    let reason: string | null = null;

    try {
      if (guard !== undefined && !(await waitForIdle(guard.samples, guard.policy.stabilityMs, guard.policy.idle, signal))) {
        throw new Error('Idle preflight did not establish a continuous interval below the configured CPU/GPU limits.');
      }

      const start = performance.now();
      const result = await segment.run(directory);
      const end = performance.now();
      writeJson(join(directory, 'command.json'), result);

      if (result.status !== 0) {
        throw new Error(`Acquisition exited with status ${result.status}; see command.json and the preserved logs.`);
      }

      segment.validate(directory);
      reason =
        guard === undefined
          ? 'Load qualification was not requested.'
          : measurementIssue(guard.samples, start, end, guard.policy.measurement);
      status = reason === null ? 'accepted' : 'contaminated';

      if (guard === undefined) {
        status = 'unverified';
      }
    } catch (error) {
      reason = error instanceof Error ? error.message : String(error);
    } finally {
      if (guard !== undefined) {
        writeJson(join(directory, 'load.json'), guard.samples.slice(offset));
      }

      const attempt = { path, status, reason };
      record({ ...attempt, at: new Date().toISOString() });
      attempts.push(attempt);
    }

    if (status !== 'contaminated') {
      break;
    }
  }

  return attempts;
};
