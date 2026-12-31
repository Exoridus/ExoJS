import type { AssetFactory } from '#assets/AssetFactory';
import { type AssetSourceCodec, jsonSourceCodec } from '#assets/AssetSourceCodec';
import { AssetType } from '#assets/AssetType';
import { Texture } from '#rendering/texture/Texture';

import { resolveSpatialAssetSource } from './spatialAssetData';
import { readPrefabData, SpatialPrefab } from './SpatialPrefab';

/** Native Loader support for a versioned declarative spatial hierarchy and its texture dependencies. */
export class SpatialPrefabAssetType extends AssetType<unknown, SpatialPrefab, undefined, string> {
  public readonly id = 'spatial-prefab';
  public override readonly extensions = ['spatial.json'];
  public override readonly _token = SpatialPrefab;
  public override readonly codec: AssetSourceCodec<unknown, string> = jsonSourceCodec;

  public createFactory(): AssetFactory<unknown, SpatialPrefab> {
    return {
      create: async (source, context) => {
        const data = readPrefabData(source);
        const sources = [
          ...new Set(Object.values(data.materials).flatMap(material => (material.texture === undefined ? [] : [material.texture]))),
        ];
        const entries = await Promise.all(
          sources.map(
            async path =>
              [path, await context.dependencies.load({ type: Texture, source: resolveSpatialAssetSource(path, context.source) })] as const,
          ),
        );

        if (context.signal?.aborted === true) {
          throw new DOMException('Spatial prefab loading was cancelled.', 'AbortError');
        }

        return new SpatialPrefab(data, new Map(entries));
      },
      dispose: prefab => prefab.destroy(),
    };
  }
}
