/**
 * Three-way CPU comparison of two native Basis bundles and the official WASM
 * reference over identical inputs, targets and authored mip chains.
 *
 * Every cell first requires byte-identical output from all three
 * implementations. Each repetition then times the three in one of six
 * rotating orders inside one process, with fresh per-texture state and output.
 */
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { arch, cpus, platform, release, totalmem } from 'node:os';
import { dirname, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';

import { loadBasisReference, transcodeBasisReference } from '../../test/assets/basis-reference.ts';

interface NativeModule {
  NativeBasisTranscoder: new (buffer: ArrayBuffer) => {
    descriptor: { universal: 'etc1s' | 'uastc'; pixelWidth: number; supercompressionScheme: number; dfd: { hasAlpha?: boolean } };
    transcode(target: number): Promise<Uint8Array[]>;
  };
}

interface Fixture {
  readonly file: string;
  readonly sha256: string;
}

const { values } = parseArgs({
  options: {
    baseline: { type: 'string' },
    candidate: { type: 'string' },
    inputs: { type: 'string', default: 'test/fixtures/basis-native/corpus' },
    match: { type: 'string', default: '' },
    targets: { type: 'string', default: '0,1,2,3,6,10,13' },
    repetitions: { type: 'string', default: '5' },
    warmups: { type: 'string', default: '2' },
    output: { type: 'string', default: '.workspace/native-basis-optimization.json' },
  },
});
const repetitions = Number(values.repetitions);
const warmups = Number(values.warmups);
const targets = values.targets.split(',').map(Number);

if (values.baseline === undefined || values.candidate === undefined) {
  throw new Error('Pass --baseline and --candidate native qualification bundles (transcoder.mjs).');
}

if (!Number.isInteger(repetitions) || repetitions < 3 || !Number.isInteger(warmups) || warmups < 0) {
  throw new Error('Use at least three repetitions and a non-negative warmup count.');
}

if (targets.some(target => ![0, 1, 2, 3, 6, 10, 13].includes(target))) {
  throw new Error('Choose supported Basis targets.');
}

const sha256 = (bytes: Uint8Array): string => createHash('sha256').update(bytes).digest('hex');

const levelsSha256 = (levels: readonly Uint8Array[]): string => {
  const hash = createHash('sha256');

  for (const level of levels) {
    hash.update(level);
  }

  return hash.digest('hex');
};

const median = (samples: readonly number[]): number => {
  const sorted = [...samples].sort((a, b) => a - b);
  const middle = sorted.length >> 1;

  return sorted.length % 2 === 1 ? sorted[middle]! : (sorted[middle - 1]! + sorted[middle]!) / 2;
};

const loadModule = async (path: string) => ({
  path,
  sha256: sha256(readFileSync(path)),
  module: (await import(pathToFileURL(resolve(path)).href)) as NativeModule,
});
const native = { baseline: await loadModule(values.baseline), candidate: await loadModule(values.candidate) };
await loadBasisReference();
const kinds = ['baseline', 'candidate', 'wasm'] as const;
const orders = [
  [0, 1, 2],
  [1, 2, 0],
  [2, 0, 1],
  [0, 2, 1],
  [2, 1, 0],
  [1, 0, 2],
] as const;

const run = async (kind: (typeof kinds)[number], bytes: Uint8Array, target: number): Promise<{ ms: number; levels: Uint8Array[] }> => {
  if (kind === 'wasm') {
    const start = performance.now();
    const levels = await transcodeBasisReference(bytes, target);

    return { ms: performance.now() - start, levels };
  }

  const buffer = bytes.slice().buffer;
  const start = performance.now();
  const levels = await new native[kind].module.NativeBasisTranscoder(buffer).transcode(target);

  return { ms: performance.now() - start, levels };
};

const output = resolve(values.output);
mkdirSync(dirname(output), { recursive: true });
const git = (args: string[]): string => execFileSync('git', args, { encoding: 'utf8' }).trim();
const cells: Array<Record<string, unknown>> = [];
const report = {
  schema: 1,
  createdAt: new Date().toISOString(),
  complete: false,
  finishedAt: null as string | null,
  provenance: {
    commit: git(['rev-parse', 'HEAD']),
    dirty: git(['status', '--porcelain']).length > 0,
    baseline: { path: native.baseline.path, sha256: native.baseline.sha256 },
    candidate: { path: native.candidate.path, sha256: native.candidate.sha256 },
    referenceWasmSha256: sha256(readFileSync('src/assets/factories/basis/basis_transcoder.wasm')),
    node: process.version,
    v8: process.versions.v8,
    platform: platform(),
    release: release(),
    arch: arch(),
    cpu: cpus()[0]?.model,
    logicalCpus: cpus().length,
    totalMemory: totalmem(),
  },
  method: {
    repetitions,
    warmups,
    order: 'Six rotating baseline/candidate/WASM permutations, one per repetition, in one process.',
    correctness: 'All three outputs are byte-identical over every authored mip before timing.',
  },
  cells,
};

const save = (): void => {
  writeFileSync(`${output}.partial`, `${JSON.stringify(report, null, 1)}\n`);
  renameSync(`${output}.partial`, output);
};

for (const root of values.inputs.split(',').map(path => resolve(path))) {
  const manifest = JSON.parse(readFileSync(resolve(root, 'manifest.json'), 'utf8')) as { fixtures: Fixture[] };

  for (const fixture of manifest.fixtures.filter(entry => new RegExp(values.match).test(entry.file))) {
    const bytes = Uint8Array.from(readFileSync(resolve(root, fixture.file)));

    if (sha256(bytes) !== fixture.sha256) {
      throw new Error(`Input hash mismatch: ${fixture.file}`);
    }

    const descriptor = new native.candidate.module.NativeBasisTranscoder(bytes.slice().buffer).descriptor;
    const alpha = descriptor.dfd.hasAlpha === true;
    const mode = descriptor.universal === 'etc1s' ? 'etc1s' : descriptor.supercompressionScheme === 2 ? 'uastc-zstd' : 'uastc';

    for (const target of targets.filter(entry => !alpha || (entry !== 0 && entry !== 2))) {
      const expected = levelsSha256((await run('wasm', bytes, target)).levels);

      for (const kind of ['baseline', 'candidate'] as const) {
        if (levelsSha256((await run(kind, bytes, target)).levels) !== expected) {
          throw new Error(`${kind} output differs from the reference: ${fixture.file}, target ${target}`);
        }
      }

      const samples: Record<(typeof kinds)[number], number[]> = { baseline: [], candidate: [], wasm: [] };

      for (let repetition = -warmups; repetition < repetitions; repetition++) {
        for (const index of orders[(repetition + warmups) % orders.length]!) {
          const kind = kinds[index]!;
          const { ms } = await run(kind, bytes, target);

          if (repetition >= 0) {
            samples[kind].push(ms);
          }
        }
      }

      const medians = { baseline: median(samples.baseline), candidate: median(samples.candidate), wasm: median(samples.wasm) };
      cells.push({
        file: fixture.file,
        sha256: fixture.sha256,
        width: descriptor.pixelWidth,
        mode,
        alpha,
        target,
        outputSha256: expected,
        samples,
        medianMs: medians,
      });
      console.info(
        `${fixture.file} target ${target}: baseline ${medians.baseline.toFixed(2)} ms, candidate ${medians.candidate.toFixed(2)} ms, WASM ${medians.wasm.toFixed(2)} ms`,
      );
      save();
    }
  }
}

report.complete = true;
report.finishedAt = new Date().toISOString();
save();
