import { resolve } from 'node:path';

import {
  acquireValidationLock,
  inspectLockOwner,
  recoverValidationLock,
  waitForValidationLock,
} from '../../../../scripts/lib/validation-lock.ts';

const LEASE = 'EXOJS_BENCHMARK_LEASE';

// Use a host location shared by independent checkouts and login sessions.
export const benchmarkLockPath = (): string =>
  resolve(process.platform === 'win32' ? process.env['ProgramData'] || 'C:\\ProgramData' : '/tmp', 'exojs-benchmark.lock');

export const recoverBenchmarkLock = (): ReturnType<typeof recoverValidationLock> => recoverValidationLock(benchmarkLockPath(), 'benchmark');

const inheritsBenchmarkLease = (path: string): boolean => {
  const inherited = process.env[LEASE];

  if (inherited === undefined) {
    return false;
  }

  const owner = inspectLockOwner(path);

  if (owner.state !== 'live' || owner.record?.token !== inherited || owner.record.pid === process.pid) {
    throw new Error(`Invalid inherited benchmark lease for ${path}.`);
  }

  return true;
};

/**
 * Takes the host lease for a process that measures in one stretch, or `null` when the process runs under a lease its
 * parent holds. Throws while another owner holds the lease.
 */
export const acquireBenchmarkLease = (path = benchmarkLockPath()): { readonly path: string; release(): void } | null => {
  if (inheritsBenchmarkLease(path)) {
    return null;
  }

  const lock = acquireValidationLock(path, 'benchmark');
  // As in withBenchmarkLock: a hard exit can leave a browser measuring, so only an explicit release frees the lease,
  // and child processes inherit it.
  lock.retain();
  process.env[LEASE] = lock.token;

  return {
    path,
    release: () => {
      if (process.env[LEASE] === lock.token) {
        delete process.env[LEASE];
      }

      lock.release();
    },
  };
};

export const withBenchmarkLock = async <T>(
  run: (retain: () => void) => Promise<T>,
  path = benchmarkLockPath(),
  wait?: { signal: AbortSignal; onWait: (owner: string) => void },
): Promise<T> => {
  if (inheritsBenchmarkLease(path)) {
    return run(() => undefined);
  }

  const lock =
    wait === undefined
      ? acquireValidationLock(path, 'benchmark')
      : await waitForValidationLock(path, wait.signal, wait.onWait, 'benchmark');
  // A hard exit can leave a browser or worker alive. Release only after the
  // supervised action returns, or leave the record for explicit recovery.
  lock.retain();
  let retain = false;
  process.env[LEASE] = lock.token;

  try {
    return await run(() => {
      retain = true;
    });
  } finally {
    delete process.env[LEASE];

    if (!retain) {
      lock.release();
    }
  }
};
