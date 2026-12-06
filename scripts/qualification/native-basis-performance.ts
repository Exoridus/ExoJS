import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { arch, cpus, platform, release, totalmem } from 'node:os';
import { dirname, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';

import { loadBasisReference, transcodeBasisReference } from '../../test/assets/basis-reference.ts';

interface Descriptor {
  readonly universal: 'etc1s' | 'uastc';
  readonly pixelWidth: number;
  readonly pixelHeight: number;
  readonly dfd: { readonly hasAlpha?: boolean; readonly transferFunction: number };
  readonly supercompressionScheme: number;
  readonly levels: ReadonlyArray<{ offset: number; length: number; uncompressedByteLength: number }>;
}

interface NativeModule {
  NativeBasisTranscoder: new (buffer: ArrayBuffer) => {
    descriptor: Descriptor;
    transcode(target: number, checkpoint?: () => Promise<void>): Promise<Array<Uint8Array<ArrayBuffer>>>;
  };
  Etc1sTranscoder: new (bytes: Uint8Array, descriptor: Descriptor) => { initializeBatch(entries?: number): boolean };
  NativeZstdDecoder: new (input: Uint8Array, expected: number, budget: number) => { decodeNextBlock(): boolean; finish(): Uint8Array };
}

interface Fixture {
  file: string;
  pattern: string;
  width: number;
  height: number;
  mode: string;
  alpha: boolean;
  srgb: boolean;
  byteLength: number;
  sha256: string;
}

const { values } = parseArgs({
  options: {
    inputs: { type: 'string', default: 'test/fixtures/basis-native/corpus' },
    module: { type: 'string', default: '.workspace/native-basis-dist/transcoder.mjs' },
    output: { type: 'string', default: '.workspace/native-basis-performance.json' },
    repetitions: { type: 'string', default: '5' },
    warmups: { type: 'string', default: '2' },
    targets: { type: 'string', default: '0,1,2,3,6,10,13' },
  },
});
const repetitions = Number(values.repetitions);
const warmups = Number(values.warmups);
const targets = values.targets.split(',').map(Number);

if (!Number.isInteger(repetitions) || repetitions < 3 || repetitions > 31 || !Number.isInteger(warmups) || warmups < 0 || warmups > 8) {
  throw new Error('Use 3..31 independent repetitions and 0..8 warmups.');
}

if (
  values.targets.split(',').some(target => target.trim().length === 0) ||
  new Set(targets).size !== targets.length ||
  targets.some(target => ![0, 1, 2, 3, 6, 10, 13].includes(target))
) {
  throw new Error('Choose distinct, supported Basis targets.');
}

const inputs = values.inputs.split(',').map(path => {
  const root = resolve(path);
  const bytes = readFileSync(resolve(root, 'manifest.json'));
  const manifest = JSON.parse(bytes.toString('utf8')) as { fixtures: Fixture[] };

  if (!Array.isArray(manifest.fixtures) || manifest.fixtures.length === 0) {
    throw new Error(`Fixture manifest is empty or invalid: ${root}`);
  }

  return { root, fixtures: manifest.fixtures, manifestSha256: createHash('sha256').update(bytes).digest('hex') };
});
const fixtureNames = inputs.flatMap(input => input.fixtures.map(fixture => fixture.file));

if (new Set(fixtureNames).size !== fixtureNames.length) {
  throw new Error('Fixture filenames must be unique across input manifests.');
}

const compatibleTargets = (fixture: Fixture): number[] => targets.filter(target => !fixture.alpha || (target !== 0 && target !== 2));
const expectedCells = inputs.reduce(
  (sum, input) => sum + input.fixtures.reduce((count, fixture) => count + compatibleTargets(fixture).length, 0),
  0,
);

const validateFixture = (fixture: Fixture, descriptor: Descriptor, byteLength: number): void => {
  const mode = descriptor.universal === 'etc1s' ? 'etc1s' : descriptor.supercompressionScheme === 2 ? 'uastc-zstd' : 'uastc';

  if (
    fixture.width !== descriptor.pixelWidth ||
    fixture.height !== descriptor.pixelHeight ||
    fixture.mode !== mode ||
    fixture.alpha !== (descriptor.dfd.hasAlpha === true) ||
    fixture.srgb !== (descriptor.dfd.transferFunction === 2) ||
    fixture.byteLength !== byteLength
  ) {
    throw new Error(`Fixture metadata contradicts its KTX2 descriptor: ${fixture.file}`);
  }
};

const samples = (durations: readonly number[]) => {
  const sorted = [...durations].sort((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);

  return {
    samplesMs: durations,
    minMs: sorted[0],
    medianMs: sorted.length % 2 === 0 ? (sorted[middle - 1] + sorted[middle]) / 2 : sorted[middle],
    p95Ms: sorted[Math.ceil(sorted.length * 0.95) - 1],
  };
};

const measure = async (action: () => unknown | Promise<unknown>): Promise<number> => {
  const start = performance.now();
  await action();

  return performance.now() - start;
};

const modulePath = resolve(values.module);
const nativeStart = performance.now();
const native = (await import(pathToFileURL(modulePath).href)) as NativeModule;
const nativeModuleLoadMs = performance.now() - nativeStart;
const referenceStart = performance.now();
const reference = await loadBasisReference();
const referenceInitializationMs = performance.now() - referenceStart;
const cells: Array<Record<string, unknown>> = [];
const phases: Array<Record<string, unknown>> = [];
const output = resolve(values.output);
mkdirSync(dirname(output), { recursive: true });
const report = {
  schema: 2,
  createdAt: new Date().toISOString(),
  complete: false,
  expectedCells,
  finishedAt: null as string | null,
  provenance: {
    commit: execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim(),
    dirty: execFileSync('git', ['status', '--porcelain'], { encoding: 'utf8' }).trim().length > 0,
    nativeModuleSha256: createHash('sha256').update(readFileSync(modulePath)).digest('hex'),
    referenceWasmSha256: createHash('sha256').update(readFileSync('src/assets/factories/basis/basis_transcoder.wasm')).digest('hex'),
    node: process.version,
    v8: process.versions.v8,
    libzstd: process.versions.zstd,
    platform: platform(),
    release: release(),
    arch: arch(),
    cpu: cpus()[0]?.model,
    logicalCpus: cpus().length,
    totalMemory: totalmem(),
    gpu: 'Not used: Node CPU measurements only.',
    explicitGcAvailable: globalThis.gc !== undefined,
    inputs: inputs.map(input => ({ manifestSha256: input.manifestSha256, fixtures: input.fixtures.length })),
  },
  method: {
    repetitions,
    warmups,
    order: 'Alternating native/reference order by repetition; fresh per-texture state and output each time.',
    statistics: 'Arithmetic middle-pair median for even counts; nearest-rank p95. With fewer than 20 samples, p95 is the observed maximum.',
    correctness: 'Every measured source/target pair is checked byte-for-byte over all authored mips before timing.',
    cold: 'One observation each: native bundled ESM import, versus Node reference glue file preparation/loading plus WASM instantiation and initializeBasis. These scopes differ; neither is browser worker startup or network latency.',
    firstCall:
      'firstNativeMs is the first native call for this source/target cell, after earlier fixtures, phases and targets. It is not a cold texture load or an independent fresh-process measurement.',
    memory:
      'Separate untimed native run samples process-wide memory at batch boundaries. Deltas include output, may include uncollected allocations, and may be reduced by unrelated collection since baseline. They are not peak-live-temporary measurements or comparable to WASM heap capacity.',
    referenceMemory:
      'referenceWasmHeapCapacity is the shared reference module capacity after all preceding work. It may retain growth from earlier textures; it is not per-texture use, a peak, or a temporary allocation delta.',
  },
  initialization: { observationsPerImplementation: 1, nativeModuleLoadMs, referenceInitializationMs },
  phases,
  cells,
};

const save = (): void => {
  const temporary = `${output}.partial`;
  writeFileSync(temporary, `${JSON.stringify(report, null, 2)}\n`);
  renameSync(temporary, output);
};

save();

for (const { root, fixtures } of inputs) {
  for (const fixture of fixtures) {
    const bytes = Uint8Array.from(readFileSync(resolve(root, fixture.file)));

    if (createHash('sha256').update(bytes).digest('hex') !== fixture.sha256) {
      throw new Error(`Input hash mismatch: ${fixture.file}`);
    }

    const descriptor = new native.NativeBasisTranscoder(bytes.buffer).descriptor;
    validateFixture(fixture, descriptor, bytes.length);
    const phaseSamples: number[] = [];

    if (descriptor.universal === 'etc1s') {
      for (let repetition = -warmups; repetition < repetitions; repetition++) {
        const duration = await measure(() => {
          const codec = new native.Etc1sTranscoder(bytes, descriptor);

          while (!codec.initializeBatch(256)) {
            // Timing includes resumable codebook processing, without event-loop scheduling.
          }
        });

        if (repetition >= 0) {
          phaseSamples.push(duration);
        }
      }

      phases.push({ file: fixture.file, phase: 'ETC1S codebooks', native: samples(phaseSamples) });
    } else if (descriptor.supercompressionScheme === 2) {
      for (let repetition = -warmups; repetition < repetitions; repetition++) {
        const duration = await measure(() => {
          for (const level of descriptor.levels) {
            const decoder = new native.NativeZstdDecoder(
              bytes.subarray(level.offset, level.offset + level.length),
              level.uncompressedByteLength,
              256 * 1024 * 1024,
            );

            while (decoder.decodeNextBlock()) {
              // Timing isolates decompression from UASTC block conversion and worker turns.
            }

            decoder.finish();
          }
        });

        if (repetition >= 0) {
          phaseSamples.push(duration);
        }
      }

      phases.push({ file: fixture.file, phase: 'Zstandard all mips', native: samples(phaseSamples) });
    }

    for (const target of compatibleTargets(fixture)) {
      const expected = await transcodeBasisReference(bytes, target);
      const firstStart = performance.now();
      const first = await new native.NativeBasisTranscoder(bytes.buffer).transcode(target);
      const firstNativeMs = performance.now() - firstStart;

      if (first.length !== expected.length || first.some((level, index) => !Buffer.from(level).equals(Buffer.from(expected[index])))) {
        throw new Error(`Differential failure before measurement: ${fixture.file}, target ${target}`);
      }

      const nativeSamples: number[] = [];
      const referenceSamples: number[] = [];

      for (let repetition = -warmups; repetition < repetitions; repetition++) {
        const actions = [
          async (): Promise<void> => {
            const duration = await measure(() => new native.NativeBasisTranscoder(bytes.buffer).transcode(target));

            if (repetition >= 0) {
              nativeSamples.push(duration);
            }
          },
          async (): Promise<void> => {
            const duration = await measure(() => transcodeBasisReference(bytes, target));

            if (repetition >= 0) {
              referenceSamples.push(duration);
            }
          },
        ];

        if (repetition % 2 !== 0) {
          actions.reverse();
        }

        for (const action of actions) {
          await action();
        }
      }

      globalThis.gc?.();
      const memoryBefore = process.memoryUsage();
      let peakBuffers = memoryBefore.arrayBuffers;
      let peakHeap = memoryBefore.heapUsed;

      const checkpoint = (): Promise<void> => {
        const memory = process.memoryUsage();
        peakBuffers = Math.max(peakBuffers, memory.arrayBuffers);
        peakHeap = Math.max(peakHeap, memory.heapUsed);

        return Promise.resolve();
      };

      await new native.NativeBasisTranscoder(bytes.buffer).transcode(target, checkpoint);
      const nativeStats = samples(nativeSamples);
      const referenceStats = samples(referenceSamples);
      cells.push({
        ...fixture,
        target,
        inputBytes: bytes.length,
        outputBytes: first.reduce((sum, level) => sum + level.byteLength, 0),
        levels: first.length,
        firstNativeMs,
        native: nativeStats,
        wasm: referenceStats,
        medianRatio: nativeStats.medianMs / referenceStats.medianMs,
        nativeSampledArrayBufferDelta: peakBuffers - memoryBefore.arrayBuffers,
        nativeSampledHeapDelta: peakHeap - memoryBefore.heapUsed,
        referenceWasmHeapCapacity: reference.HEAP8.byteLength,
      });
      save();
      console.info(
        `${fixture.file} target ${target}: TS ${nativeStats.medianMs.toFixed(3)} ms, WASM ${referenceStats.medianMs.toFixed(3)} ms`,
      );
    }
  }
}

if (cells.length !== expectedCells) {
  throw new Error(`Measurement matrix is incomplete: ${cells.length} of ${expectedCells} cells.`);
}

report.complete = true;
report.finishedAt = new Date().toISOString();
save();
console.info(`Saved ${cells.length} validated measurement cells to ${output}`);
