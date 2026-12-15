/**
 * Asset-index representation experiment, independent from the production format.
 * Run: node --expose-gc scripts/qualification/exopack-index.ts [output.json]
 * The binary schema deliberately covers only the equivalent asset table below.
 */
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { cpus, tmpdir } from 'node:os';
import { join } from 'node:path';
import { performance } from 'node:perf_hooks';
import { fileURLToPath } from 'node:url';

interface Entry {
  key: string;
  type: string;
  format: string;
  hash: string;
  size: number;
  spans: Array<{ block: number; offset: number; length: number }>;
  dependencies: string[];
}

type Mode = 'json-materialized' | 'binary-materialized' | 'binary-view';

interface Measurement {
  mode: Mode;
  count: number;
  storedBytes: number;
  parseAndLookupTableMs: number;
  randomLookupMs: number;
  retainedHeapBytes: number;
  heapBytesBeforeCollection: number;
  retainedExternalBytes: number;
  maxRssKiB: number;
  checksum: number;
}

const STRIDE = 72;
const HEADER = 16;
const NONE = 0xffffffff;
const keyOf = (index: number): string =>
  `regions/region-${Math.floor(index / 1000)
    .toString()
    .padStart(3, '0')}/asset-${index.toString().padStart(6, '0')}.bin`;
const entryOf = (index: number): Entry => ({
  key: keyOf(index),
  type: 'binary',
  format: 'bin',
  hash: index.toString(16).padStart(64, '0'),
  size: 1024 + (index % 4096),
  spans: [{ block: Math.floor(index / 8), offset: (index % 8) * 8192, length: 1024 + (index % 4096) }],
  dependencies: index > 0 && index % 10 === 0 ? [keyOf(index - 1)] : [],
});

const encodeBinary = (entries: readonly Entry[]): Buffer => {
  const keys = entries.map(entry => Buffer.from(entry.key));
  const stringBytes = keys.reduce((total, key) => total + key.byteLength, 0);
  const output = Buffer.alloc(HEADER + entries.length * STRIDE + stringBytes);

  output.write('EXBI', 0, 'ascii');
  output.writeUInt32LE(1, 4);
  output.writeUInt32LE(entries.length, 8);
  output.writeUInt32LE(stringBytes, 12);

  let cursor = HEADER + entries.length * STRIDE;

  for (let index = 0; index < entries.length; index++) {
    const entry = entries[index]!;
    const key = keys[index]!;
    const row = HEADER + index * STRIDE;

    output.writeUInt32LE(cursor, row);
    output.writeUInt32LE(key.byteLength, row + 4);
    output.writeBigUInt64LE(BigInt(entry.size), row + 8);
    Buffer.from(entry.hash, 'hex').copy(output, row + 16);
    output.writeUInt32LE(entry.spans[0]!.block, row + 48);
    output.writeUInt32LE(entry.spans[0]!.offset, row + 52);
    output.writeUInt32LE(entry.spans[0]!.length, row + 56);
    output.writeUInt32LE(entry.dependencies.length === 0 ? NONE : index - 1, row + 60);
    output.writeUInt16LE(1, row + 64);
    output.writeUInt16LE(1, row + 66);
    key.copy(output, cursor);
    cursor += key.byteLength;
  }

  return output;
};

const collect = (): void => {
  const gc = (globalThis as typeof globalThis & { gc?: () => void }).gc;

  assert(gc, 'Run this experiment with --expose-gc.');
  gc();
};

const measure = (mode: Mode, count: number, inputPath: string): Measurement => {
  const input = readFileSync(inputPath);
  const requestedKeys: string[] = [];

  let random = 0x12345678;

  for (let index = 0; index < 100_000; index++) {
    random = (Math.imul(random, 1664525) + 1013904223) >>> 0;
    requestedKeys.push(keyOf(random % count));
  }

  collect();

  const before = process.memoryUsage();
  const begin = performance.now();
  const lookup = new Map<string, Entry | number>();

  if (mode === 'json-materialized') {
    const parsed: unknown = JSON.parse(input.toString('utf8'));

    assert(Array.isArray(parsed) && parsed.length === count);

    for (const entry of parsed as Entry[]) {
      assert(typeof entry.key === 'string' && !lookup.has(entry.key));
      assert(Number.isSafeInteger(entry.size) && entry.size >= 0);
      assert(entry.type === 'binary' && entry.format === 'bin');
      assert(entry.hash.length === 64 && entry.spans.length === 1);
      lookup.set(entry.key, entry);
    }
  } else {
    assert(input.subarray(0, 4).equals(Buffer.from('EXBI')));
    assert(input.readUInt32LE(4) === 1 && input.readUInt32LE(8) === count);
    assert(HEADER + count * STRIDE + input.readUInt32LE(12) === input.byteLength);

    for (let index = 0; index < count; index++) {
      const row = HEADER + index * STRIDE;
      const offset = input.readUInt32LE(row);
      const length = input.readUInt32LE(row + 4);
      const size = Number(input.readBigUInt64LE(row + 8));

      assert(offset >= HEADER + count * STRIDE && offset + length <= input.byteLength);
      assert(Number.isSafeInteger(size) && size >= 0);
      assert(input.readUInt16LE(row + 64) === 1 && input.readUInt16LE(row + 66) === 1);

      const key = input.toString('utf8', offset, offset + length);

      assert(!lookup.has(key));

      if (mode === 'binary-view') {
        lookup.set(key, row);
      } else {
        const dependency = input.readUInt32LE(row + 60);

        assert(dependency === NONE || dependency < count);
        lookup.set(key, {
          key,
          type: 'binary',
          format: 'bin',
          hash: input.toString('hex', row + 16, row + 48),
          size,
          spans: [{ block: input.readUInt32LE(row + 48), offset: input.readUInt32LE(row + 52), length: input.readUInt32LE(row + 56) }],
          dependencies: dependency === NONE ? [] : [keyOf(dependency)],
        });
      }
    }
  }

  const parseAndLookupTableMs = performance.now() - begin;
  const heapBytesBeforeCollection = process.memoryUsage().heapUsed - before.heapUsed;

  collect();

  const retained = process.memoryUsage();
  const lookupBegin = performance.now();

  let checksum = 0;

  for (const key of requestedKeys) {
    const entry = lookup.get(key);

    assert(entry !== undefined);
    checksum += typeof entry === 'number' ? Number(input.readBigUInt64LE(entry + 8)) : entry.size;
  }

  return {
    mode,
    count,
    storedBytes: input.byteLength,
    parseAndLookupTableMs,
    randomLookupMs: performance.now() - lookupBegin,
    retainedHeapBytes: retained.heapUsed - before.heapUsed,
    heapBytesBeforeCollection,
    retainedExternalBytes: retained.external - before.external,
    maxRssKiB: process.resourceUsage().maxRSS,
    checksum,
  };
};

const filename = fileURLToPath(import.meta.url);

if (process.argv[2] === '--child') {
  const mode = process.argv[3] as Mode;
  const count = Number(process.argv[4]);
  const inputPath = process.argv[5]!;

  process.stdout.write(JSON.stringify(measure(mode, count, inputPath)));
} else {
  const directory = mkdtempSync(join(tmpdir(), 'exopack-index-'));
  const measurements: Measurement[] = [];
  const modes: readonly Mode[] = ['json-materialized', 'binary-materialized', 'binary-view'];

  try {
    for (const count of [1000, 10_000, 100_000]) {
      const entries = Array.from({ length: count }, (_value, index) => entryOf(index));
      const jsonPath = join(directory, `${count}.json`);
      const binaryPath = join(directory, `${count}.bin`);

      writeFileSync(jsonPath, JSON.stringify(entries));
      writeFileSync(binaryPath, encodeBinary(entries));

      for (let repetition = 0; repetition < 5; repetition++) {
        for (const mode of [...modes.slice(repetition % 3), ...modes.slice(0, repetition % 3)]) {
          const child = spawnSync(
            process.execPath,
            ['--expose-gc', filename, '--child', mode, String(count), mode === 'json-materialized' ? jsonPath : binaryPath],
            { encoding: 'utf8' },
          );

          assert.equal(child.status, 0, child.stderr);
          measurements.push(JSON.parse(child.stdout) as Measurement);
        }
      }
    }
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }

  const report = {
    schema: 1,
    environment: {
      node: process.version,
      v8: process.versions.v8,
      platform: process.platform,
      architecture: process.arch,
      cpu: cpus()[0]?.model,
      logicalCpus: cpus().length,
      scriptSha256: createHash('sha256').update(readFileSync(filename)).digest('hex'),
    },
    methodology: {
      repetitions: 5,
      lookupsPerRepetition: 100_000,
      processIsolation: true,
      order: 'rotated',
      scope: 'Equivalent asset-table prototypes only; not production ExoPack format or full hostile-input validation.',
      memory:
        'Heap deltas are snapshots after input/query construction; peak RSS includes the process. Binary-view keeps the input buffer resident. JSON can release it.',
      omitted: [
        'block table',
        'security metadata',
        'variable options',
        'multi-span and multi-dependency assets',
        'I/O',
        'browser engine measurements',
      ],
    },
    measurements,
  };
  const output = `${JSON.stringify(report, null, 2)}\n`;

  if (process.argv[2]) {
    writeFileSync(process.argv[2], output);
  } else {
    process.stdout.write(output);
  }
}
