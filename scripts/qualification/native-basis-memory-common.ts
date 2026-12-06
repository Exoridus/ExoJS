/** Shared data and observations for the isolated-process memory qualification only. */
import { createHash } from 'node:crypto';
import { closeSync, fstatSync, openSync, readSync } from 'node:fs';
import { isMainThread, threadId } from 'node:worker_threads';

export interface MemorySnapshot {
  readonly phase: string;
  readonly atMs: number;
  readonly pid: number;
  readonly threadId: number;
  readonly isMainThread: boolean;
  readonly maxRssKiB: number;
  readonly maxRssBytes: number;
  readonly current: NodeJS.MemoryUsage;
}

export interface MemoryFixture {
  readonly file: string;
  readonly mode: string;
  readonly width: number;
  readonly height: number;
  readonly alpha: boolean;
  readonly srgb: boolean;
  readonly sha256: string;
  readonly byteLength: number;
}

export interface MemoryOutput {
  readonly levels: ReadonlyArray<{ readonly bytes: number; readonly sha256: string }>;
  readonly totalBytes: number;
}

export interface MemoryCase {
  readonly implementation: 'native' | 'reference';
  readonly repetition: number;
  readonly fixture: MemoryFixture;
  readonly input: string;
  readonly target: 6 | 13;
  readonly wrapper: string;
  readonly bootstrap: string;
  readonly entry: string;
  readonly wasm: string;
  readonly expected: MemoryOutput | null;
}

export interface MemoryChildResult {
  readonly schema: 1;
  readonly status: 'complete';
  readonly pid: number;
  readonly implementation: 'native' | 'reference';
  readonly repetition: number;
  readonly file: string;
  readonly target: number;
  readonly inputBytes: number;
  readonly inputSha256Before: string;
  readonly inputSha256After: string;
  readonly output: MemoryOutput;
  readonly snapshots: readonly MemorySnapshot[];
  readonly peakThroughCleanupKiB: number;
  readonly peakThroughCleanupBytes: number;
  readonly peakThroughTerminationKiB: number;
  readonly peakThroughTerminationBytes: number;
  readonly transferDetached: boolean;
  readonly workerExitCode: number;
}

export const memorySnapshot = (phase: string): MemorySnapshot => {
  const current = process.memoryUsage();
  const maxRssKiB = process.resourceUsage().maxRSS;

  if (!Number.isSafeInteger(maxRssKiB) || maxRssKiB <= 0) {
    throw new Error('The host did not report a positive process high-water RSS in KiB.');
  }

  return {
    phase,
    atMs: performance.timeOrigin + performance.now(),
    pid: process.pid,
    threadId,
    isMainThread,
    maxRssKiB,
    maxRssBytes: maxRssKiB * 1024,
    current,
  };
};

export const memoryHash = (bytes: Uint8Array): string => createHash('sha256').update(bytes).digest('hex');

/** Read into one owned ArrayBuffer, avoiding a qualification-only full-file Buffer copy. */
export const readMemoryInput = (path: string, expectedBytes: number): Uint8Array<ArrayBuffer> => {
  const fd = openSync(path, 'r');

  try {
    const size = fstatSync(fd).size;

    if (size !== expectedBytes || !Number.isSafeInteger(size) || size <= 0 || size > 256 * 1024 * 1024) {
      throw new Error('Memory input length disagrees with the immutable fixture manifest or input budget.');
    }

    const bytes = new Uint8Array(size);
    let offset = 0;

    while (offset < size) {
      const count = readSync(fd, bytes, offset, Math.min(size - offset, 4 * 1024 * 1024), offset);

      if (count === 0) {
        throw new Error('Memory fixture was truncated while reading.');
      }

      offset += count;
    }

    return bytes;
  } finally {
    closeSync(fd);
  }
};

export const summarizeMemoryOutput = (levels: readonly Uint8Array[]): MemoryOutput => ({
  levels: levels.map(level => ({ bytes: level.byteLength, sha256: memoryHash(level) })),
  totalBytes: levels.reduce((sum, level) => sum + level.byteLength, 0),
});
