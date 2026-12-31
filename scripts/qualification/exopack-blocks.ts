/** Compare block and initial physical layouts using built writer/runtime artifacts. */
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { appendFile, glob, mkdir, mkdtemp, open, readFile, stat, writeFile } from 'node:fs/promises';
import { cpus, totalmem } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { performance } from 'node:perf_hooks';
import { parseArgs } from 'node:util';

import type { AssetPackInput } from '../../packages/exojs-build/src/assetPack.ts';
import type { AssetPackBlock } from '../../packages/exojs-build/src/assetPackFormat.ts';
import type { AssetPack as RuntimePack } from '../../src/assets/exopack/AssetPack.ts';

// Runtime imports use built files; type imports still work before dist exists.
const { AssetPack } = (await import(
  new URL('../../dist/esm/assets/exopack/index.js', import.meta.url).href
)) as typeof import('../../src/assets/exopack/index.ts');
const { AssetPackFile, writeAssetPack } = (await import(
  new URL('../../packages/exojs-build/dist/esm/index.js', import.meta.url).href
)) as typeof import('../../packages/exojs-build/src/index.ts');

const root = resolve(import.meta.dirname, '../..');
const kib = 1024;
const mib = 1024 * kib;
const catalogCount = 1000;
const rangeBytes = 4096;
const sequentialCacheBytes = 16 * mib;
const { values } = parseArgs({
  options: {
    out: { type: 'string', default: '.workspace/exopack/blocks.json' },
    repeats: { type: 'string', default: '3' },
    cell: { type: 'string' },
    pack: { type: 'string' },
  },
});

interface Configuration {
  id: string;
  blockSize: number;
  compression: 'none' | 'auto';
  layout: 'compact' | 'patch';
  alignment: number;
}

interface WorkloadAsset extends AssetPackInput {
  bytes: Uint8Array<ArrayBuffer>;
}

interface Acquisition {
  sourceBytes: number;
  sourceRequests: number;
  fileReadCalls: number;
  decodedBlockBytes: number;
}

interface Probe extends Acquisition {
  offset: number;
  latencyMs: number;
}

interface Phase extends Acquisition {
  name: string;
  metadataBytes: number;
  metadataRequests: number;
  mountMs: number;
  elapsedMs: number;
  outputBytes: number;
  storedReadAmplification: number;
  decodedReadAmplification: number;
  decodedMiBPerSecond: number;
  probes?: Probe[];
}

interface Cell {
  configuration: Configuration;
  buildMs: number;
  fileHash: string;
  indexHash: string;
  fileBytes: number;
  allocatedFileBytes: number | null;
  indexBytes: number;
  headerBytes: number;
  storedPayloadBytes: number;
  decodedBlockBytes: number;
  paddingBytes: number;
  paddingFraction: number;
  blocks: number;
  blockCodecs: Record<string, number>;
  binaryAssets: Array<{ key: string; format: string; spans: number; codecs: string[] }>;
  phases: Phase[];
  peakRssKiB: number;
}

const configurations: Configuration[] = [];

for (const compression of ['none', 'auto'] as const) {
  for (const blockSize of [64 * kib, 256 * kib, mib]) {
    configurations.push({ id: `compact-${compression}-${blockSize / kib}k`, blockSize, compression, layout: 'compact', alignment: 8 });
  }

  configurations.push({ id: `patch-${compression}-256k`, blockSize: 256 * kib, compression, layout: 'patch', alignment: mib });
}

const digest = (bytes: Uint8Array): string => createHash('sha256').update(bytes).digest('hex');

const artifactIdentity = async (directory: string): Promise<{ sha256: string; javaScriptFiles: number }> => {
  const paths: string[] = [];

  for await (const path of glob('**/*.js', { cwd: directory })) {
    paths.push(path.replaceAll('\\', '/'));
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

const workload = async (): Promise<WorkloadAsset[]> => {
  const assets: WorkloadAsset[] = [];

  for (let i = 0; i < catalogCount; i++) {
    assets.push({
      key: `catalog/${String(i).padStart(6, '0')}.json`,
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

  assets.push({ key: 'large/geometry.bin', type: 'binary', bytes: new Uint8Array(geometry.buffer) });
  assets.push({
    key: 'textures/source.png',
    type: 'texture',
    bytes: await readFile(join(root, 'examples/assets/images/tiny-dungeon-tiles.png')),
  });
  assets.push({
    key: 'audio/theme.ogg',
    type: 'sound',
    bytes: await readFile(join(root, 'examples/assets/audio/music-atmospheric-synth.ogg')),
  });

  return assets.sort((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0));
};

const workloadDigest = (assets: readonly WorkloadAsset[]): string => {
  const hash = createHash('sha256');

  for (const asset of assets) {
    hash.update(asset.key).update('\0').update(asset.bytes).update('\0');
  }

  return hash.digest('hex');
};

const difference = (after: Acquisition, before: Acquisition): Acquisition => ({
  sourceBytes: after.sourceBytes - before.sourceBytes,
  sourceRequests: after.sourceRequests - before.sourceRequests,
  fileReadCalls: after.fileReadCalls - before.fileReadCalls,
  decodedBlockBytes: after.decodedBlockBytes - before.decodedBlockBytes,
});

const measurePhase = async (
  name: string,
  filePath: string,
  blocks: readonly AssetPackBlock[],
  cacheBytes: number,
  operation: (pack: RuntimePack, acquired: Acquisition) => Promise<{ outputBytes: number; probes?: Probe[] }>,
): Promise<Phase> => {
  const file = await open(filePath, 'r');
  const length = (await file.stat()).size;
  const blocksByOffset = new Map(blocks.map(block => [block.offset, block]));
  const acquired: Acquisition = { sourceBytes: 0, sourceRequests: 0, fileReadCalls: 0, decodedBlockBytes: 0 };
  const pack = new AssetPack(
    {
      byteLength: length,
      async read(offset, size, signal) {
        const bytes = new Uint8Array(size);
        let cursor = 0;

        while (cursor < size) {
          signal?.throwIfAborted();
          const read = await file.read(bytes, cursor, size - cursor, offset + cursor);
          assert(read.bytesRead > 0, 'Unexpected truncated benchmark file');
          cursor += read.bytesRead;
          acquired.fileReadCalls++;
        }

        acquired.sourceBytes += size;
        acquired.sourceRequests++;
        const block = blocksByOffset.get(offset);

        if (block !== undefined) {
          assert.equal(size, block.storedSize);
          acquired.decodedBlockBytes += block.decodedSize;
        }

        return bytes;
      },
      close: () => file.close(),
    },
    { cacheBytes, concurrency: 4 },
  );

  try {
    const mountAt = performance.now();
    await pack.open();
    const mountMs = performance.now() - mountAt;
    const metadata = { ...acquired };
    const started = performance.now();
    const result = await operation(pack, acquired);
    const elapsedMs = performance.now() - started;
    const read = difference(acquired, metadata);

    assert.equal(pack.stats.sourceBytes, acquired.sourceBytes);

    return {
      name,
      mountMs,
      metadataBytes: metadata.sourceBytes,
      metadataRequests: metadata.sourceRequests,
      elapsedMs,
      ...read,
      ...result,
      storedReadAmplification: read.sourceBytes / result.outputBytes,
      decodedReadAmplification: read.decodedBlockBytes / result.outputBytes,
      decodedMiBPerSecond: result.outputBytes / mib / (elapsedMs / 1000),
    };
  } finally {
    await pack.close();
  }
};

const measureSparse = async (filePath: string, blocks: readonly AssetPackBlock[], asset: WorkloadAsset, count: number): Promise<Phase> =>
  measurePhase(`sparse:${asset.key}`, filePath, blocks, 0, async (pack, acquired) => {
    const probes: Probe[] = [];

    for (let i = 0; i < count; i++) {
      // Identical logical offsets for every block size, including unaligned reads.
      const offset = Math.floor((((i * 7919 + 17) * rangeBytes + 128) % (asset.bytes.length - rangeBytes)) / 4) * 4;
      const before = { ...acquired };
      const at = performance.now();
      const bytes = await pack.read(asset.key, { offset, length: rangeBytes });
      const latencyMs = performance.now() - at;
      probes.push({ offset, latencyMs, ...difference(acquired, before) });
      assert.deepEqual(bytes, new Uint8Array(asset.bytes.subarray(offset, offset + rangeBytes)));
    }

    return { outputBytes: count * rangeBytes, probes };
  });

const measureSequential = async (
  name: string,
  filePath: string,
  blocks: readonly AssetPackBlock[],
  assets: readonly WorkloadAsset[],
): Promise<Phase> => {
  const expected = workloadDigest(assets);

  return measurePhase(name, filePath, blocks, sequentialCacheBytes, async pack => {
    const observed = createHash('sha256');
    let outputBytes = 0;

    for (const asset of assets) {
      observed.update(asset.key).update('\0');

      for await (const bytes of pack.stream(asset.key)) {
        observed.update(bytes);
        outputBytes += bytes.length;
      }

      observed.update('\0');
    }

    assert.equal(observed.digest('hex'), expected);

    return { outputBytes };
  });
};

const measureCell = async (configuration: Configuration, filePath: string): Promise<Cell> => {
  const assets = await workload();
  const at = performance.now();
  const built = await writeAssetPack(filePath, assets, configuration);
  const buildMs = performance.now() - at;
  const inspection = new AssetPackFile(filePath);
  await inspection.open();
  const { header } = inspection;
  const { blocks } = inspection.manifest;
  const headerBytes = inspection.metadata.header.length;
  const binaryAssets = inspection.entries
    .filter(entry => entry.type !== 'json')
    .map(entry => ({
      key: entry.key,
      format: entry.format,
      spans: entry.spans.length,
      codecs: [...new Set(entry.spans.map(span => blocks[span.block].codec))],
    }));

  for (const entry of binaryAssets.filter(entry => entry.format === 'png' || entry.format === 'ogg')) {
    assert.deepEqual(entry.codecs, ['none'], 'The representative encoded image/audio must bypass redundant container compression');
  }

  await inspection.close();
  const file = await stat(filePath);
  const storedPayloadBytes = blocks.reduce((sum, block) => sum + block.storedSize, 0);
  const decodedBlockBytes = blocks.reduce((sum, block) => sum + block.decodedSize, 0);
  const paddingBytes = file.size - storedPayloadBytes - headerBytes - header.indexLength - header.signatureLength;
  assert(paddingBytes >= 0);
  assert.equal(file.size, built.byteLength);
  assert.equal(header.alignment, configuration.alignment);
  assert(blocks.every(block => block.decodedSize <= configuration.blockSize && block.offset % configuration.alignment === 0));
  const geometry = assets.find(asset => asset.key === 'large/geometry.bin');
  const audio = assets.find(asset => asset.key === 'audio/theme.ogg');
  assert(geometry !== undefined && audio !== undefined);
  const phases = [
    await measureSparse(filePath, blocks, geometry, 32),
    await measureSparse(filePath, blocks, audio, 16),
    await measureSequential('sequential:geometry', filePath, blocks, [geometry]),
    await measureSequential('sequential:mixed', filePath, blocks, assets),
  ];

  return {
    configuration,
    buildMs,
    fileHash: digest(await readFile(filePath)),
    indexHash: header.indexHash,
    fileBytes: file.size,
    allocatedFileBytes: process.platform === 'win32' ? null : file.blocks * 512,
    indexBytes: header.indexLength,
    headerBytes,
    storedPayloadBytes,
    decodedBlockBytes,
    paddingBytes,
    paddingFraction: paddingBytes / file.size,
    blocks: blocks.length,
    blockCodecs: Object.fromEntries(['none', 'deflate-raw'].map(codec => [codec, blocks.filter(block => block.codec === codec).length])),
    binaryAssets,
    phases,
    peakRssKiB: process.resourceUsage().maxRSS,
  };
};

const distribution = (samples: readonly number[]): { median: number; minimum: number; maximum: number; samples: number } => {
  const ordered = [...samples].sort((a, b) => a - b);
  const middle = Math.floor(ordered.length / 2);

  return {
    median: ordered.length % 2 === 0 ? (ordered[middle - 1] + ordered[middle]) / 2 : ordered[middle],
    minimum: ordered[0],
    maximum: ordered.at(-1)!,
    samples: ordered.length,
  };
};

if (values.cell !== undefined) {
  const configuration = configurations.find(item => item.id === values.cell);
  assert(configuration !== undefined && values.pack !== undefined);
  console.log(JSON.stringify(await measureCell(configuration, resolve(values.pack))));
} else {
  const repeats = Number(values.repeats);
  assert(Number.isSafeInteger(repeats) && repeats > 0 && repeats <= 10);
  const output = resolve(values.out);
  await mkdir(dirname(output), { recursive: true });
  const checkpoints = `${output}.samples.jsonl`;
  await writeFile(checkpoints, '', { flag: 'wx' });
  const directory = await mkdtemp(join(dirname(output), 'blocks-'));
  const runtimeArtifacts = await artifactIdentity(join(root, 'dist/esm'));
  const buildArtifacts = await artifactIdentity(join(root, 'packages/exojs-build/dist/esm'));
  const rows: Array<Cell & { repeat: number }> = [];

  for (let repeat = 0; repeat < repeats; repeat++) {
    const shift = (repeat * 3) % configurations.length;
    const order = [...configurations.slice(shift), ...configurations.slice(0, shift)];

    for (const configuration of order) {
      const child = spawnSync(
        process.execPath,
        [import.meta.filename, '--cell', configuration.id, '--pack', join(directory, `${repeat}-${configuration.id}.exopack`)],
        { cwd: root, encoding: 'utf8', maxBuffer: 4 * mib },
      );

      if (child.status !== 0) {
        await appendFile(
          checkpoints,
          `${JSON.stringify({ repeat, configuration, failed: true, status: child.status, signal: child.signal, stdout: child.stdout, stderr: child.stderr })}\n`,
        );

        throw new Error(`Block benchmark cell failed: ${configuration.id}\n${child.stderr}`);
      }

      const row = { repeat, ...(JSON.parse(child.stdout) as Cell) };
      rows.push(row);
      await appendFile(checkpoints, `${JSON.stringify(row)}\n`);
      console.log(`Measured ${configuration.id}, repetition ${repeat + 1}/${repeats}`);
    }
  }

  assert.deepEqual(await artifactIdentity(join(root, 'dist/esm')), runtimeArtifacts, 'Runtime artifacts changed during measurement');
  assert.deepEqual(
    await artifactIdentity(join(root, 'packages/exojs-build/dist/esm')),
    buildArtifacts,
    'Writer artifacts changed during measurement',
  );
  const assets = await workload();
  const summaries = configurations.map(configuration => {
    const selected = rows.filter(row => row.configuration.id === configuration.id);
    assert.equal(new Set(selected.map(row => row.fileHash)).size, 1, 'Unencrypted builds must reproduce identical bytes');
    const first = selected[0];

    return {
      configuration,
      fileBytes: first.fileBytes,
      indexBytes: first.indexBytes,
      storedPayloadBytes: first.storedPayloadBytes,
      paddingBytes: first.paddingBytes,
      blocks: first.blocks,
      blockCodecs: first.blockCodecs,
      buildMs: distribution(selected.map(row => row.buildMs)),
      phases: first.phases.map((phase, index) => ({
        name: phase.name,
        mountMs: distribution(selected.map(row => row.phases[index].mountMs)),
        elapsedMs: distribution(selected.map(row => row.phases[index].elapsedMs)),
        decodedMiBPerSecond: distribution(selected.map(row => row.phases[index].decodedMiBPerSecond)),
        sourceRequests: distribution(selected.map(row => row.phases[index].sourceRequests)),
        storedReadAmplification: distribution(selected.map(row => row.phases[index].storedReadAmplification)),
        decodedReadAmplification: distribution(selected.map(row => row.phases[index].decodedReadAmplification)),
        ...(phase.probes === undefined
          ? {}
          : { individualProbeMs: distribution(selected.flatMap(row => row.phases[index].probes!.map(probe => probe.latencyMs))) }),
      })),
    };
  });
  const report = {
    schemaVersion: 1,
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
      revision: execFileSync('git', ['rev-parse', 'HEAD'], { cwd: root, encoding: 'utf8' }).trim(),
      scriptSha256: digest(await readFile(import.meta.filename)),
      runtimeArtifacts,
      buildArtifacts,
      artifactIdentityMethod:
        'SHA-256 of sorted relative JavaScript paths, NUL, exact file bytes, NUL; identities rechecked after all cells.',
      catalogEntries: catalogCount,
      assets: assets.length,
      rawBytes: assets.reduce((sum, asset) => sum + asset.bytes.length, 0),
      workloadSha256: workloadDigest(assets),
      geometryRecipe:
        'Float32Array(2 * 1024 * 1024); element[i] = Math.sin(i / 113) * 1024 + (i % 96), identical to exopack-performance.ts.',
      binaryInputs: assets
        .filter(asset => asset.type !== 'json')
        .map(asset => ({ key: asset.key, bytes: asset.bytes.length, sha256: digest(asset.bytes) })),
    },
    parameters: { repeats, rangeBytes, geometryProbes: 32, audioProbes: 16, sparseCacheBytes: 0, sequentialCacheBytes, configurations },
    summaries,
    samples: rows,
    methodology: [
      'One fresh Node process per configuration/repetition; rotated configuration order; every raw cell and individual sparse probe retained without outlier removal.',
      'The writer receives identical already-loaded input bytes. Build timing includes preparation, integrity hashing, lossless compression, writes, file sync and atomic publication; source discovery and cooking are excluded.',
      'Built runtime AssetPack reads immutable file ranges through the native source contract. Counters distinguish source requests, actual positional read calls, stored bytes and decoded block bytes. No HTTP/server/transport latency is simulated.',
      'Every phase opens a fresh reader; metadata requests are reported separately and excluded from payload read amplification. Sparse phases disable the decoded cache so every 4KiB request measures cold block acquisition. OS filesystem pages are not evicted and may be warm from writing; these are not cold physical-storage measurements.',
      'The same deterministic unaligned logical offsets are used for every configuration. Sparse individual latency excludes the subsequent byte comparison; phase elapsed time includes all checks and loop bookkeeping.',
      'Sequential geometry and mixed-content phases use separate fresh readers with the same 16MiB decoded-cache budget. Mixed content streams all 1003 assets in canonical key order. Throughput includes integrity verification, decompression, owned stream outputs, per-asset iteration and an additional streaming SHA-256 sink used to check exact payload identity.',
      'Compression auto uses the actual writer policy, including avoiding redundant compression for the stored PNG and OGG formats. No codecs, defaults, security settings or runtime paths are altered by the harness.',
      'Compact 8-byte and patch 1MiB alignments are compared on fresh initial files at 256KiB block size. paddingBytes is the logical file range outside header, live block payloads, index and signature; sparse filesystem allocation can differ. This is not an incremental update or SteamPipe benchmark; the separate 100000-entry report measures patch deltas.',
      'Peak RSS includes fixture buffers, writer work, four reader phases and whole-file artifact hashing in one cell; it is not isolated reader residency. No GPU, network, worker or physical-device performance claim is made.',
      'The results characterize this workload and host. They do not establish a universally optimal block size or justify changing a public preset/default by themselves.',
    ],
  };
  await writeFile(output, `${JSON.stringify(report, null, 2)}\n`, { flag: 'wx' });
  console.log(`Recorded ${rows.length} block/layout cells in ${output}`);
}
