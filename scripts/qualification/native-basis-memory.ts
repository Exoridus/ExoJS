/** OS-reported process high-water RSS in fresh children; never a timing or peak-live-allocation benchmark. */
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { arch, cpus, platform, release } from 'node:os';
import { basename, dirname, resolve } from 'node:path';
import { parseArgs } from 'node:util';

import { build } from 'esbuild';

import {
  type MemoryCase,
  type MemoryChildResult,
  type MemoryFixture,
  memoryHash,
  type MemoryOutput,
} from './native-basis-memory-common.ts';
import { nodeBasisWorkerUrl } from './native-basis-node-build.ts';

const { values } = parseArgs({
  options: {
    inputs: { type: 'string', default: '.workspace/basis-performance-native-4096' },
    files: { type: 'string', default: '' },
    targets: { type: 'string', default: '6,13' },
    repetitions: { type: 'string', default: '3' },
    output: { type: 'string', default: '.workspace/native-basis-memory-4096.json' },
    'prepare-only': { type: 'boolean', default: false },
  },
});
interface MemoryProgress {
  schema: number;
  status: string;
  createdAt: string;
  completedAt: string | null;
  failure: string | null;
}

const output = resolve(values.output);
mkdirSync(dirname(output), { recursive: true });
let progress: MemoryProgress = {
  schema: 1,
  status: 'preparing',
  createdAt: new Date().toISOString(),
  completedAt: null,
  failure: null,
};
const save = (): void => writeFileSync(output, `${JSON.stringify(progress, null, 2)}\n`);
// Invalidate older complete evidence before reading manifests or starting builds.
save();

const qualify = async (): Promise<void> => {
  const repetitions = Number(values.repetitions);
  const targets = values.targets.split(',').map(Number);

  if (process.env.NODE_OPTIONS?.trim()) {
    throw new Error(
      'Memory qualification requires no inherited NODE_OPTIONS that could add loaders, profiling or memory flags to the children.',
    );
  }

  if (
    !Number.isInteger(repetitions) ||
    repetitions < 1 ||
    repetitions > 5 ||
    targets.length === 0 ||
    new Set(targets).size !== targets.length ||
    targets.some(target => target !== 6 && target !== 13)
  ) {
    throw new Error('Memory qualification requires 1..5 independent children per cell and unique BC7(6)/RGBA8(13) targets.');
  }

  const inputDirectory = resolve(values.inputs);
  const manifestPath = resolve(inputDirectory, 'manifest.json');
  const manifest = JSON.parse(readFileSync(manifestPath, 'utf8')) as { fixtures: MemoryFixture[] };
  const selection = values.files === '' ? undefined : new Set(values.files.split(','));
  const fixtures = manifest.fixtures.filter(fixture => selection === undefined || selection.has(fixture.file));

  if (
    fixtures.length === 0 ||
    (selection !== undefined && fixtures.length !== selection.size) ||
    new Set(fixtures.map(fixture => fixture.file)).size !== fixtures.length ||
    fixtures.some(fixture => basename(fixture.file) !== fixture.file)
  ) {
    throw new Error('Every selected fixture must be a unique manifest file name.');
  }

  const directory = resolve('.workspace/native-basis-memory-harness');
  mkdirSync(directory, { recursive: true });
  const artifacts = {
    native: resolve(directory, 'native.mjs'),
    reference: resolve(directory, 'reference.mjs'),
    bootstrap: resolve(directory, 'bootstrap.mjs'),
    wrapper: resolve(directory, 'memory-worker.mjs'),
    child: resolve(directory, 'memory-child.mjs'),
  };
  const options = {
    bundle: true,
    platform: 'node' as const,
    format: 'esm' as const,
    target: 'node24',
    minify: true,
    conditions: ['@codexo/exojs-source'],
    define: { __DEV__: 'false' },
  };
  await Promise.all([
    build({ ...options, entryPoints: ['src/assets/factories/basis/native/ktx2Native.worker.ts'], outfile: artifacts.native }),
    build({ ...options, entryPoints: ['src/assets/factories/basis/ktx2.worker.ts'], outfile: artifacts.reference }),
    build({ ...options, entryPoints: ['scripts/qualification/native-basis-node-worker.ts'], outfile: artifacts.bootstrap }),
    build({ ...options, entryPoints: ['scripts/qualification/native-basis-memory-worker.ts'], outfile: artifacts.wrapper }),
    build({
      ...options,
      plugins: [nodeBasisWorkerUrl],
      entryPoints: ['scripts/qualification/native-basis-memory-child.ts'],
      outfile: artifacts.child,
    }),
  ]);

  const fileHash = (file: string): string => memoryHash(readFileSync(file));
  const artifactHashes = Object.fromEntries(Object.entries(artifacts).map(([name, path]) => [name, fileHash(path)]));
  const wasm = resolve('src/assets/factories/basis/basis_transcoder.wasm');
  const sourceFiles = [
    'scripts/qualification/native-basis-memory.ts',
    'scripts/qualification/native-basis-memory-common.ts',
    'scripts/qualification/native-basis-memory-child.ts',
    'scripts/qualification/native-basis-memory-worker.ts',
    'scripts/qualification/native-basis-node-worker.ts',
    'src/assets/factories/BasisKtx2Runtime.ts',
    'src/assets/factories/basis/native/NativeBasisTranscoder.ts',
    'src/assets/factories/basis/native/ktx2Native.worker.ts',
    'src/assets/factories/basis/ktx2.worker.ts',
  ];
  const sourceHashes = Object.fromEntries(sourceFiles.map(path => [path, fileHash(path)]));
  const expected: Array<{ readonly file: string; readonly target: number; readonly output: MemoryOutput }> = [];
  const cases: MemoryChildResult[] = [];
  const report = {
    schema: 1,
    status: 'preparing',
    createdAt: progress.createdAt,
    measurementStartedAt: null as string | null,
    completedAt: null as string | null,
    failure: null as string | null,
    provenance: {
      commit: execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim(),
      dirty: execFileSync('git', ['status', '--porcelain'], { encoding: 'utf8' }).trim().length > 0,
      node: process.version,
      v8: process.versions.v8,
      platform: platform(),
      release: release(),
      arch: arch(),
      cpu: cpus()[0]?.model,
      logicalCpus: cpus().length,
      sourceHashes,
      artifactHashes,
      fixtureManifestSha256: fileHash(manifestPath),
      referenceWasmSha256: fileHash(wasm),
      fixtures,
    },
    method: {
      scope: 'One fresh plain-Node process, one real worker and one fixture/target/implementation per sample. No timing claims.',
      repetitions,
      targets,
      expectedCases: fixtures.length * targets.length * 2 * repetitions,
      units: 'process.resourceUsage().maxRSS is KiB; maxRssBytes is exactly maxRssKiB * 1024. Current counters are bytes.',
      peak: 'Absolute OS-reported process high-water RSS includes Node, code, source, copy, worker, output, allocator and observation overhead.',
      snapshots:
        'RSS is process-wide. Other process.memoryUsage counters describe the calling thread. arrayBuffers is included in external.',
      garbageCollection: 'No forced GC. Unreachable allocations and allocator-retained resident pages may remain in snapshots.',
      ownership: 'The source cache and output levels remain observably retained through worker termination.',
      limits:
        'Neither OS peak RSS nor snapshots establish exact peak temporary JS allocations, per-codec peak live storage, or GPU/browser memory.',
      preparation: 'All bundles and immutable reference output digests are prepared outside the measured child processes.',
      verification:
        'Every child hashes its source before/after, checks all mip geometry and matches every output digest to the prepared reference.',
    },
    expectedManifestSha256: null as string | null,
    expected,
    cases,
  };
  progress = report;
  const expectedHash = (): string => memoryHash(new TextEncoder().encode(JSON.stringify(expected)));

  const child = (specification: MemoryCase): MemoryChildResult => {
    const result = spawnSync(process.execPath, [artifacts.child, JSON.stringify(specification)], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
      timeout: 120000,
      maxBuffer: 2 * 1024 * 1024,
    });

    if (result.error !== undefined || result.status !== 0) {
      throw new Error(
        `Isolated memory child failed (${specification.implementation}/${specification.fixture.file}/${specification.target}): ` +
          `${result.error?.message ?? result.status}\n${result.stderr}\n${result.stdout}`,
      );
    }

    const line = result.stdout.split('\n').find(value => value.startsWith('MEMORY_RESULT '));

    if (line === undefined) {
      throw new Error('The isolated memory child did not publish its completed result.');
    }

    const observation = JSON.parse(line.slice('MEMORY_RESULT '.length)) as MemoryChildResult;

    if (
      observation.status !== 'complete' ||
      observation.implementation !== specification.implementation ||
      observation.file !== specification.fixture.file ||
      observation.target !== specification.target ||
      observation.repetition !== specification.repetition ||
      observation.inputSha256Before !== specification.fixture.sha256 ||
      observation.inputSha256After !== specification.fixture.sha256 ||
      !observation.transferDetached ||
      observation.snapshots.length !== 12
    ) {
      throw new Error('The memory child result contradicts its requested case or observation protocol.');
    }

    return observation;
  };

  const specificationFor = (
    fixture: MemoryFixture,
    target: number,
    implementation: 'native' | 'reference',
    repetition: number,
    oracle: MemoryOutput | null,
  ): MemoryCase => ({
    implementation,
    repetition,
    fixture,
    input: resolve(inputDirectory, fixture.file),
    target: target as 6 | 13,
    wrapper: artifacts.wrapper,
    bootstrap: artifacts.bootstrap,
    entry: artifacts[implementation],
    wasm,
    expected: oracle,
  });

  save();

  for (const fixture of fixtures) {
    for (const target of targets) {
      const oracle = child(specificationFor(fixture, target, 'reference', -1, null));
      expected.push({ file: fixture.file, target, output: oracle.output });
      save();
      console.info(`Prepared immutable reference digest: ${fixture.file}/${target}.`);
    }
  }

  report.expectedManifestSha256 = expectedHash();
  report.status = values['prepare-only'] ? 'prepared' : 'measuring';
  save();

  if (!values['prepare-only']) {
    report.measurementStartedAt = new Date().toISOString();
    save();

    for (let repetition = 0; repetition < repetitions; repetition++) {
      for (const fixture of fixtures) {
        for (const target of targets) {
          const oracle = expected.find(entry => entry.file === fixture.file && entry.target === target)!.output;
          const implementations = repetition % 2 === 0 ? (['native', 'reference'] as const) : (['reference', 'native'] as const);

          for (const implementation of implementations) {
            cases.push(child(specificationFor(fixture, target, implementation, repetition, oracle)));
            save();
            console.info(`Memory child ${cases.length}/${report.method.expectedCases}: ${implementation}/${fixture.file}/${target}.`);
          }
        }
      }
    }

    if (expectedHash() !== report.expectedManifestSha256) {
      throw new Error('The prepared reference output digests changed during memory qualification.');
    }

    for (const [name, path] of Object.entries(artifacts)) {
      if (fileHash(path) !== artifactHashes[name]) {
        throw new Error(`Memory artifact changed during qualification: ${name}.`);
      }
    }

    for (const path of sourceFiles) {
      if (fileHash(path) !== sourceHashes[path]) {
        throw new Error(`Memory qualification source changed during execution: ${path}.`);
      }
    }

    report.status = 'complete';
  }

  report.completedAt = new Date().toISOString();
  save();
  console.info(`Memory qualification ${report.status}: ${output}.`);
};

try {
  await qualify();
} catch (error) {
  progress.status = 'failed';
  progress.completedAt = new Date().toISOString();
  progress.failure = error instanceof Error ? (error.stack ?? error.message) : String(error);
  save();

  throw error;
}
