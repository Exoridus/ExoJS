// @vitest-environment node
import { readFile } from 'node:fs/promises';

import { createTorus3D, SpatialGeometryAssetType } from '@codexo/exojs/spatial';

import { AssetPack } from '#assets/pack/AssetPack';

import { encodeAssetPack } from '../../packages/exojs-build/src/assetPack';
import { cookGeometryLods } from '../../packages/exojs-build/src/geometryLod';

test('the Solar Foundry fixture matches the automatic ring cook and fits the scene budget', async () => {
  const ring = createTorus3D(2.4, 0.12, 128, 64);
  const path = new URL(
    '../../examples/assets/packs/ring.36fca38ff47199d73b2f64ce400a29b78cef7b966e87906e9ec713b4b311adbf.exopack',
    import.meta.url,
  );
  const pack = new AssetPack(new Uint8Array(await readFile(path)), { cacheBytes: 262144, limits: { maxBlockBytes: 393216 } });

  try {
    const levels = await cookGeometryLods('ring', ring, { ratios: [0.25, 0.0625] });
    expect(levels).toHaveLength(3);
    let resident = 0;

    for (const level of levels.reverse()) {
      const bytes = await pack.read(level.asset.key);
      expect(bytes.byteLength).toBeLessThanOrEqual(1500000);
      expect(pack.entry(level.asset.key)?.options).toEqual({ error: level.error, radius: level.radius });
      const geometry = SpatialGeometryAssetType.fromJSON(JSON.parse(new TextDecoder().decode(bytes)));
      expect(geometry.indexCount).toBe(level.triangles * 3);
      resident += geometry.vertices.byteLength + geometry.indices.byteLength;
      geometry.destroy();
    }

    expect(resident).toBeLessThanOrEqual(1024 * 1024);
    const blocks = pack.entries.flatMap(entry => entry.spans.map(span => span.block));
    expect(new Set(blocks).size).toBe(blocks.length);
    expect(pack.stats.fetchedBlocks).toBe(blocks.length);
  } finally {
    await pack.close();
    ring.destroy();
  }
});

test('a bounded ExoPack reader can render a coarse native primitive before fetching the original', async () => {
  const source = createTorus3D(1.5, 0.3, 36, 24);
  const levels = await cookGeometryLods('props/ring', source, { ratios: [0.2] });
  expect(levels).toHaveLength(2);
  const encoded = await encodeAssetPack(
    levels.map(level => level.asset),
    { blockSize: 4096 },
  );
  const pack = new AssetPack(encoded, { cacheBytes: 8192, concurrency: 1, maxPendingBlocks: 2 });

  try {
    await pack.open();
    const blocks = new Set(pack.entries.flatMap(entry => entry.spans.map(span => span.block)));
    let coarseBlocks = 0;

    for (const level of levels.reverse()) {
      expect(pack.entry(level.asset.key)?.options).toEqual({ error: level.error, radius: level.radius });
      const bytes = await pack.read(level.asset.key);
      const geometry = SpatialGeometryAssetType.fromJSON(JSON.parse(new TextDecoder().decode(bytes)));
      expect(geometry.indexCount).toBe(level.triangles * 3);

      if (level.triangles < source.indexCount / 3) {
        coarseBlocks = pack.stats.fetchedBlocks;
        expect(coarseBlocks).toBeLessThan(blocks.size);
      } else {
        expect(pack.stats.fetchedBlocks).toBeGreaterThan(coarseBlocks);
        expect(geometry.indices).toEqual(source.indices);
      }

      geometry.destroy();
    }
  } finally {
    await pack.close();
    source.destroy();
  }
});
