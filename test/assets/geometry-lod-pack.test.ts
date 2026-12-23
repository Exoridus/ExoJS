// @vitest-environment node
import { createTorus3D, SpatialGeometryAssetType } from '@codexo/exojs/spatial';

import { AssetPack } from '#assets/pack/AssetPack';

import { encodeAssetPack } from '../../packages/exojs-build/src/assetPack';
import { cookGeometryLods } from '../../packages/exojs-build/src/geometryLod';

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

    for (const level of levels.reverse()) {
      expect(pack.entry(level.asset.key)?.options).toEqual({ error: level.error, radius: level.radius });
      const bytes = await pack.read(level.asset.key);
      const geometry = SpatialGeometryAssetType.fromJSON(JSON.parse(new TextDecoder().decode(bytes)));
      expect(geometry.indexCount).toBe(level.triangles * 3);

      if (level.triangles < source.indexCount / 3) {
        expect(pack.stats.sourceBytes).toBeLessThan(encoded.length);
      } else {
        expect(geometry.indices).toEqual(source.indices);
      }

      geometry.destroy();
    }
  } finally {
    await pack.close();
    source.destroy();
  }
});
