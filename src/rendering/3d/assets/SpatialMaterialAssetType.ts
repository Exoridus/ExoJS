import type { AssetFactory } from '#assets/AssetFactory';
import { type AssetSourceCodec, jsonSourceCodec } from '#assets/AssetSourceCodec';
import { AssetType } from '#assets/AssetType';
import { Texture } from '#rendering/texture/Texture';

import { Material3D } from '#rendering/3d/Material3D';

import { readMaterialData, resolveSpatialAssetSource, type SpatialMaterialData } from './spatialAssetData';

/** Declarative native materials. Texture dependencies use the existing Loader's ownership and residency. */
export class SpatialMaterialAssetType extends AssetType<unknown, Material3D, undefined, string> {
  public readonly id = 'spatial-material';
  public override readonly extensions = ['material3d.json'];
  public override readonly _token = Material3D;
  public override readonly codec: AssetSourceCodec<unknown, string> = jsonSourceCodec;

  public createFactory(): AssetFactory<unknown, Material3D> {
    return {
      create: async (source, context) => {
        const data = readMaterialData(source);
        const texture =
          data.texture === undefined
            ? undefined
            : await context.dependencies.load({ type: Texture, source: resolveSpatialAssetSource(data.texture, context.source) });

        if (context.signal?.aborted === true) {
          throw new DOMException('Spatial material loading was cancelled.', 'AbortError');
        }

        return SpatialMaterialAssetType.fromJSON(data, texture);
      },
      dispose: material => material.destroy(),
    };
  }

  /** A referenced texture must be supplied by its caller/Loader; this method never fetches or evaluates code. */
  public static fromJSON(source: unknown, texture?: Texture): Material3D {
    const data = readMaterialData(source);

    if (data.texture !== undefined && texture === undefined) {
      throw new Error('The material texture dependency must be resolved first.');
    }

    const { format: _format, version: _version, texture: _texture, uvTransform, ...options } = data;
    const material = new Material3D({ ...options, ...(texture === undefined ? {} : { texture }) });

    if (uvTransform !== undefined) {
      material.setUvTransform(...uvTransform);
    }

    return material;
  }

  public static toJSON(material: Material3D, textureSource?: string): SpatialMaterialData {
    if (material.destroyed || material.shader !== null || material.region !== null) {
      throw new Error('Only live declarative materials without custom shaders or atlas regions can be serialized.');
    }

    if (material.sampleTexture !== Texture.white && textureSource === undefined) {
      throw new Error('Serialization requires the native texture dependency source.');
    }

    return {
      format: 'exojs-material3d',
      version: 1,
      color: material.color,
      opacity: material.opacity,
      transparency: material.transparency,
      cullMode: material.cullMode,
      emissive: material.emissive,
      specular: material.specular,
      receiveShadow: material.receiveShadow,
      castShadow: material.castShadow,
      unlit: material.unlit,
      uvTransform: [...material.uvRect],
      ...(textureSource === undefined ? {} : { texture: textureSource }),
    };
  }
}
