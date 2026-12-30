/** Reproducible storage/index benchmark; timing cells execute in fresh Node processes. */
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash, randomBytes, webcrypto } from 'node:crypto';
import { glob, mkdir, open, readFile, stat, writeFile } from 'node:fs/promises';
import { cpus, totalmem } from 'node:os';
import { join, resolve } from 'node:path';
import { performance, PerformanceObserver } from 'node:perf_hooks';
import { parseArgs } from 'node:util';
import { deflateRawSync, inflateRawSync, zstdCompressSync, zstdDecompressSync } from 'node:zlib';

import type { AssetPackInput } from '../../packages/exojs-build/src/assetPack.ts';
import type { Loader as LoaderInstance } from '../../src/assets/Loader.ts';
import type { AssetPack as AssetPackInstance } from '../../src/assets/pack/AssetPack.ts';

// Typecheck on a clean checkout, but measure only the built runtime artifacts.
const { AssetPack } = (await import(new URL('../../dist/esm/exopack.js', import.meta.url).href)) as typeof import('../../src/exopack.ts');
const { ContainerReader, Loader } = (await import(
  new URL('../../dist/esm/assets/index.js', import.meta.url).href
)) as typeof import('../../src/assets/index.ts');
const { diffAssetPacks, encodeContainer, writeAssetPack } = (await import(
  new URL('../../packages/exojs-build/dist/esm/index.js', import.meta.url).href
)) as typeof import('../../packages/exojs-build/src/index.ts');

const root = resolve(import.meta.dirname, '../..');
const { values } = parseArgs({
  options: {
    output: { type: 'string', default: '.workspace/exopack/performance' },
    count: { type: 'string', default: '100000' },
    repeats: { type: 'string', default: '5' },
    cell: { type: 'string' },
    file: { type: 'string' },
  },
});
const count = Number(values.count);
const repeats = Number(values.repeats);
assert(Number.isSafeInteger(count) && count > 0 && count <= 100_000);
assert(Number.isSafeInteger(repeats) && repeats > 0 && repeats <= 20);
const digest = (bytes: Uint8Array): string => createHash('sha256').update(bytes).digest('hex');

const artifactIdentity = async (directory: string): Promise<{ sha256: string; javaScriptFiles: number }> => {
  const paths = [];

  for await (const path of glob('**/*.js', { cwd: directory })) {
    paths.push(path);
  }

  paths.sort();
  const hash = createHash('sha256');

  for (const path of paths) {
    hash
      .update(path)
      .update('\0')
      .update(await readFile(join(directory, path)))
      .update('\0');
  }

  return { sha256: hash.digest('hex'), javaScriptFiles: paths.length };
};

const gc = (): void => {
  (globalThis as unknown as { gc?: () => void }).gc?.();
};

const keyAt = (index: number): string => `catalog/${String(index).padStart(6, '0')}.json`;

const measureLoose = async (directory: string): Promise<Record<string, unknown>> => {
  const started = performance.now();
  let acquiredBytes = 0;

  for (let i = 0; i < 100; i++) {
    acquiredBytes += (await readFile(join(directory, keyAt((i * 997) % count)))).length;
  }

  const random100Ms = performance.now() - started;
  const file = await open(join(directory, 'large/geometry.bin'), 'r');

  try {
    const partial = new Uint8Array(4096);
    const partialAt = performance.now();
    const read = await file.read(partial, 0, partial.length, 4 * 1024 * 1024 + 128);
    assert.equal(read.bytesRead, partial.length);
    const partialMs = performance.now() - partialAt;
    const sequentialAt = performance.now();
    const complete = await readFile(join(directory, 'large/geometry.bin'));

    return {
      kind: 'loose-positional-files',
      count,
      random100Ms,
      randomBytes: acquiredBytes,
      partialMs,
      partialRequestedBytes: partial.length,
      partialAcquiredBytes: read.bytesRead,
      sequentialMs: performance.now() - sequentialAt,
      sequentialDecodedBytes: complete.length,
      peakRssKiB: process.resourceUsage().maxRSS,
      methodology:
        'Actual loose filesystem files; no catalog mount, content verification, decoder or network. This is a local I/O lower bound, not a browser HTTP timing comparison.',
    };
  } finally {
    await file.close();
  }
};

const measureReader = async (kind: string, filePath: string): Promise<Record<string, unknown>> => {
  const file = await open(filePath, 'r');
  const length = (await file.stat()).size;
  let acquiredBytes = 0;
  let requests = 0;

  const fetcher: typeof fetch = async (_input, init) => {
    const range = new Headers(init?.headers).get('range');
    const match = range === null ? null : /^bytes=(\d+)-(\d+)$/u.exec(range);
    const start = match === null ? 0 : Number(match[1]);
    const end = match === null ? length - 1 : Math.min(Number(match[2]), length - 1);
    const bytes = new Uint8Array(end - start + 1);
    let position = 0;

    while (position < bytes.length) {
      const read = await file.read(bytes, position, bytes.length - position, start + position);
      assert(read.bytesRead > 0);
      position += read.bytesRead;
    }

    requests++;
    acquiredBytes += bytes.length;

    return new Response(bytes, {
      status: match === null ? 200 : 206,
      headers: {
        'content-length': String(bytes.length),
        'content-range': `bytes ${start}-${end}/${length}`,
        etag: '"immutable-benchmark-version"',
        'accept-ranges': 'bytes',
      },
    });
  };

  const originalFetch = globalThis.fetch;
  globalThis.fetch = fetcher;
  let pack: AssetPackInstance | undefined;
  let loader: LoaderInstance | undefined;
  const garbageCollections: Array<{ durationMs: number }> = [];
  gc();
  const baseline = process.memoryUsage();
  const observer = new PerformanceObserver(list => {
    for (const entry of list.getEntries()) {
      garbageCollections.push({ durationMs: entry.duration });
    }
  });
  observer.observe({ entryTypes: ['gc'] });

  try {
    const started = performance.now();

    if (kind === 'exopack') {
      pack = new AssetPack('https://benchmark.invalid/content.exopack');
      await pack.open();
      const mountMs = performance.now() - started;
      gc();
      const retained = process.memoryUsage();
      const metadataBytes = acquiredBytes;
      const metadataRequests = requests;
      loader = new Loader({ basePath: 'https://benchmark.invalid/loose/' });
      const attachStart = performance.now();
      await loader.mount(pack);
      const loaderMountMs = performance.now() - attachStart;
      gc();
      const mounted = process.memoryUsage();
      const lookupStart = performance.now();
      let checksum = 0;

      for (let i = 0; i < 10_000; i++) {
        checksum += pack.entry(keyAt((i * 7919) % count))?.size ?? 0;
      }

      const lookupMs = performance.now() - lookupStart;
      assert(checksum > 0);
      const bytesBefore = acquiredBytes;
      const randomStart = performance.now();

      for (let i = 0; i < 100; i++) {
        await pack.read(keyAt((i * 997) % count));
      }

      const random100Ms = performance.now() - randomStart;
      const randomBytes = acquiredBytes - bytesBefore;
      const partialStart = performance.now();
      const partialBefore = acquiredBytes;
      await pack.read('large/geometry.bin', { offset: 4 * 1024 * 1024 + 128, length: 4096 });
      const partialMs = performance.now() - partialStart;
      const partialAcquiredBytes = acquiredBytes - partialBefore;
      const sequentialStart = performance.now();
      let decoded = 0;

      for await (const bytes of pack.stream('large/geometry.bin')) {
        decoded += bytes.length;
      }

      const sequentialMs = performance.now() - sequentialStart;
      const warmBefore = acquiredBytes;
      const warmStart = performance.now();
      await pack.read('large/geometry.bin', { offset: 4 * 1024 * 1024 + 128, length: 4096 });
      const warmPartialMs = performance.now() - warmStart;
      assert.equal(acquiredBytes, warmBefore);

      return {
        kind,
        count: pack.count,
        fileBytes: length,
        mountMs,
        loaderMountMs,
        metadataBytes,
        metadataRequests,
        retainedHeapBytes: retained.heapUsed - baseline.heapUsed,
        retainedBufferBytes: retained.arrayBuffers - baseline.arrayBuffers,
        loaderAdditionalHeapBytes: mounted.heapUsed - retained.heapUsed,
        lookups: 10_000,
        lookupMs,
        random100Ms,
        randomBytes,
        partialMs,
        partialRequestedBytes: 4096,
        partialAcquiredBytes,
        warmPartialMs,
        sequentialMs,
        sequentialDecodedBytes: decoded,
        stats: pack.stats,
        peakRssKiB: process.resourceUsage().maxRSS,
        garbageCollections,
        memoryMethod: 'forced GC before baseline/retained samples; GC list includes those explicit collections',
      };
    }

    const legacy = await ContainerReader.open('https://benchmark.invalid/content.exoa');
    const mountMs = performance.now() - started;
    gc();
    const retained = process.memoryUsage();
    const metadataBytes = acquiredBytes;
    const metadataRequests = requests;
    const lookupStart = performance.now();
    let checksum = 0;

    for (let i = 0; i < 10_000; i++) {
      checksum += legacy.entry(keyAt((i * 7919) % count))?.length ?? 0;
    }

    const lookupMs = performance.now() - lookupStart;
    assert(checksum > 0);
    const before = acquiredBytes;
    const randomStart = performance.now();

    for (let i = 0; i < 100; i++) {
      const entry = legacy.entry(keyAt((i * 997) % count));
      assert(entry !== undefined);
      await legacy.readEntry(entry);
    }

    const random100Ms = performance.now() - randomStart;
    const randomBytes = acquiredBytes - before;
    const geometry = legacy.entry('large/geometry.bin');
    assert(geometry !== undefined);
    const partialBefore = acquiredBytes;
    const partialStart = performance.now();
    const fullAsset = await legacy.readEntry(geometry);
    const partialMs = performance.now() - partialStart;

    return {
      kind,
      count: legacy.container.entries.length,
      fileBytes: length,
      mountMs,
      metadataBytes,
      metadataRequests,
      retainedHeapBytes: retained.heapUsed - baseline.heapUsed,
      retainedBufferBytes: retained.arrayBuffers - baseline.arrayBuffers,
      lookups: 10_000,
      lookupMs,
      random100Ms,
      randomBytes,
      partialMs,
      partialRequestedBytes: 4096,
      partialAcquiredBytes: acquiredBytes - partialBefore,
      partialDecodedBytes: fullAsset.byteLength,
      partialPolicy: 'ExoA public reader materializes the complete asset before a caller can take a range',
      peakRssKiB: process.resourceUsage().maxRSS,
      garbageCollections,
      memoryMethod: 'forced GC before baseline/retained samples; GC list includes those explicit collections',
    };
  } finally {
    observer.disconnect();
    loader?.destroy();
    await pack?.close();
    globalThis.fetch = originalFetch;
    await file.close();
  }
};

const codecs = async (bytes: Uint8Array): Promise<unknown[]> => {
  const results: unknown[] = [];

  for (const [name, compress, decompress] of [
    ['none', (input: Uint8Array) => input, (input: Uint8Array) => input],
    ['deflate-raw', deflateRawSync, inflateRawSync],
    ['zstandard-node-only', zstdCompressSync, zstdDecompressSync],
  ] as const) {
    const compressedAt = performance.now();
    const stored = compress(bytes);
    const compressionMs = performance.now() - compressedAt;
    const decompressedAt = performance.now();

    for (let repeat = 0; repeat < 5; repeat++) {
      assert.equal(decompress(stored).byteLength, bytes.length);
    }

    const decompressionMs = (performance.now() - decompressedAt) / 5;
    results.push({ name, sourceBytes: bytes.length, storedBytes: stored.length, compressionMs, decompressionMs });
  }

  const key = await webcrypto.subtle.importKey('raw', randomBytes(32), 'AES-GCM', false, ['encrypt', 'decrypt']);
  const nonce = new Uint8Array(12); // One invocation under a freshly generated ephemeral measurement key.
  const encryptAt = performance.now();
  const encrypted = await webcrypto.subtle.encrypt({ name: 'AES-GCM', iv: nonce }, key, Uint8Array.from(bytes));
  const encryptMs = performance.now() - encryptAt;
  const decryptAt = performance.now();

  for (let repeat = 0; repeat < 5; repeat++) {
    await webcrypto.subtle.decrypt({ name: 'AES-GCM', iv: nonce }, key, encrypted);
  }

  const decryptMs = (performance.now() - decryptAt) / 5;
  const hashAt = performance.now();

  for (let repeat = 0; repeat < 5; repeat++) {
    await webcrypto.subtle.digest('SHA-256', Uint8Array.from(bytes));
  }

  results.push({ name: 'WebCrypto', sourceBytes: bytes.length, encryptMs, decryptMs, sha256Ms: (performance.now() - hashAt) / 5 });

  return results;
};

const changedChunks = async (before: string, after: string): Promise<Record<string, number>> => {
  const a = await readFile(before);
  const b = await readFile(after);
  let changedPhysicalBytes = 0;
  let changedRegions = 0;
  let changed = false;

  for (let i = 0; i < Math.max(a.length, b.length); i++) {
    const different = a[i] !== b[i];

    if (different) {
      changedPhysicalBytes++;

      if (!changed) {
        changedRegions++;
      }
    }

    changed = different;
  }

  const hashes = new Set<string>();
  const chunkSize = 1024 * 1024;

  for (let i = 0; i < a.length; i += chunkSize) {
    hashes.add(digest(a.subarray(i, i + chunkSize)));
  }

  let reusedChunkBytes = 0;

  for (let i = 0; i < b.length; i += chunkSize) {
    const chunk = b.subarray(i, i + chunkSize);

    if (hashes.has(digest(chunk))) {
      reusedChunkBytes += chunk.length;
    }
  }

  return {
    changedPhysicalBytes,
    changedRegions,
    simulatedFixed1MiBReusedBytes: reusedChunkBytes,
    simulatedFixed1MiBNewBytes: b.length - reusedChunkBytes,
    previousBytes: a.length,
    nextBytes: b.length,
  };
};

if (values.cell !== undefined) {
  assert(values.file !== undefined);
  console.log(
    JSON.stringify(await (values.cell === 'loose' ? measureLoose(resolve(values.file)) : measureReader(values.cell, resolve(values.file)))),
  );
} else {
  const output = resolve(values.output);
  await mkdir(output, { recursive: true });
  const inputs: AssetPackInput[] = [];

  for (let i = 0; i < count; i++) {
    inputs.push({
      key: keyAt(i),
      type: 'json',
      bytes: new TextEncoder().encode(
        JSON.stringify({
          id: i,
          archetype: i % 12,
          position: [i % 1024, (i * 7) % 512],
          health: 100,
          material: `mat-${i % 20}`,
          tags: ['world', 'static'],
        }),
      ),
    });
  }

  const geometry = new Float32Array(2 * 1024 * 1024);

  for (let i = 0; i < geometry.length; i++) {
    geometry[i] = Math.sin(i / 113) * 1024 + (i % 96);
  }

  inputs.push({ key: 'large/geometry.bin', type: 'binary', bytes: new Uint8Array(geometry.buffer) });
  inputs.push({
    key: 'textures/source.png',
    type: 'texture',
    bytes: await readFile(join(root, 'examples/assets/images/tiny-dungeon-tiles.png')),
  });
  inputs.push({
    key: 'audio/theme.ogg',
    type: 'sound',
    bytes: await readFile(join(root, 'examples/assets/audio/music-atmospheric-synth.ogg')),
  });
  await mkdir(join(output, 'loose/catalog'), { recursive: true });
  await mkdir(join(output, 'loose/large'), { recursive: true });

  for (const index of new Set(Array.from({ length: 100 }, (_, i) => (i * 997) % count))) {
    const input = inputs[index];
    assert(input !== undefined && input.bytes !== undefined);
    await writeFile(join(output, 'loose', input.key), input.bytes instanceof Uint8Array ? input.bytes : new Uint8Array(input.bytes));
  }

  await writeFile(join(output, 'loose/large/geometry.bin'), new Uint8Array(geometry.buffer));
  const initialAt = performance.now();
  const initial = await writeAssetPack(join(output, 'initial.exopack'), inputs, { compression: 'auto', blockSize: 256 * 1024 });
  const initialBuildMs = performance.now() - initialAt;
  const legacyAt = performance.now();
  const legacy = encodeContainer(inputs.map(input => ({ source: input.key, type: input.type, bytes: input.bytes as Uint8Array })));
  const legacyBuildMs = performance.now() - legacyAt;
  await writeFile(join(output, 'initial.exoa'), new Uint8Array(legacy));
  const changedInputs = inputs.map((input, i) =>
    i === Math.floor(count / 2) ? { ...input, bytes: new TextEncoder().encode('{"changed":true,"version":2}') } : input,
  );
  const incremental: unknown[] = [];

  for (const layout of ['compact', 'patch'] as const) {
    const at = performance.now();
    const result = await writeAssetPack(join(output, `${layout}.exopack`), changedInputs, {
      previous: initial.path,
      layout,
      alignment: 8,
      compression: 'auto',
    });
    const buildMs = performance.now() - at;
    const diff = await diffAssetPacks(initial.path, result.path);
    incremental.push({
      layout,
      buildMs,
      reusedBlocks: result.reusedBlocks,
      writtenBlocks: result.writtenBlocks,
      diff: {
        addedAssets: diff.added.length,
        removedAssets: diff.removed.length,
        changedAssets: diff.changed,
        unchangedAssets: diff.unchanged.length,
        reusedBytes: diff.reusedBytes,
        missingBytes: diff.missingBytes,
        movedBlocks: diff.movedBlocks,
      },
      physical: await changedChunks(initial.path, result.path),
    });
  }

  const rows = [];

  for (let repeat = 0; repeat < repeats; repeat++) {
    const order =
      repeat % 3 === 0 ? ['exopack', 'exoa', 'loose'] : repeat % 3 === 1 ? ['exoa', 'loose', 'exopack'] : ['loose', 'exopack', 'exoa'];

    for (const kind of order) {
      const source = join(output, kind === 'exopack' ? 'initial.exopack' : kind === 'loose' ? 'loose' : 'initial.exoa');
      const result = execFileSync(
        process.execPath,
        ['--expose-gc', '--import', 'tsx', import.meta.filename, '--cell', kind, '--file', source, '--count', String(count)],
        { cwd: root, encoding: 'utf8', maxBuffer: 8 * 1024 * 1024 },
      );
      rows.push({ repeat, ...(JSON.parse(result) as Record<string, unknown>) });
    }
  }

  const report = {
    environment: {
      node: process.version,
      v8: process.versions.v8,
      platform: process.platform,
      architecture: process.arch,
      cpu: cpus()[0]?.model,
      logicalCpus: cpus().length,
      memoryBytes: totalmem(),
      physicalGpu: false,
    },
    source: {
      scriptSha256: digest(await readFile(import.meta.filename)),
      runtimeArtifacts: await artifactIdentity(join(root, 'dist/esm')),
      buildArtifacts: await artifactIdentity(join(root, 'packages/exojs-build/dist/esm')),
      artifactIdentityMethod:
        'SHA-256 of sorted relative JavaScript paths, NUL, exact file bytes, NUL; includes all transitive package modules.',
      generatedCatalogEntries: count,
      actualAssetEntries: inputs.length,
      rawBytes: inputs.reduce((sum, item) => sum + (item.bytes as Uint8Array).byteLength, 0),
      packBytes: (await stat(initial.path)).size,
      legacyBytes: legacy.byteLength,
    },
    builds: { initialBuildMs, legacyBuildMs },
    readers: rows,
    incremental,
    codecs: [
      { workload: 'geometry-f32-8MiB', measurements: await codecs(new Uint8Array(geometry.buffer)) },
      { workload: 'tiny-dungeon-png', measurements: await codecs(inputs[count + 1]?.bytes as Uint8Array) },
      { workload: 'atmospheric-music-ogg', measurements: await codecs(inputs[count + 2]?.bytes as Uint8Array) },
      {
        workload: 'structured-scenes-json',
        measurements: await codecs(
          new TextEncoder().encode(
            inputs
              .slice(0, Math.min(count, 1000))
              .map(input => new TextDecoder().decode(input.bytes as Uint8Array))
              .join('\n'),
          ),
        ),
      },
    ],
    methodology: [
      'Fresh Node process per reader cell; alternating order; raw samples retained without outlier removal.',
      'Fresh reader caches, but OS filesystem pages may already be warm from writing the fixtures. These are not cold physical-storage measurements.',
      'Local positional file reads exposed through Fetch Response range semantics; no network latency simulation. Real HTTP/browser qualification is a separate harness.',
      'ExoPack mount verifies index hash and block acquisition verifies cryptographic hashes; existing ExoA behavior is not modified to equalize security work.',
      'Loose baseline reads actual individual files for the same 100 selected assets and geometry. It has no network or asset verification and is an I/O lower bound, not an equivalent security/HTTP workload.',
      'Reader startup and Loader mount are measured separately. Peak RSS includes runtime/import overhead; retained samples force GC explicitly.',
      'Fixed1MiB distribution simulation is not measured SteamPipe output. It does not model Valve chunk matching, compression, encryption or local reconstruction scheduling.',
      'Zstandard benchmark uses Node built-in zlib only; it is not an implemented browser ExoPack codec. No LZ4 runtime or custom decompression worker is shipped.',
    ],
  };
  await writeFile(join(output, 'performance.json'), JSON.stringify(report, null, 2));
  console.log(`Measured ${count} catalog entries in ${repeats * 3} fresh reader cells: ${output}`);
}
