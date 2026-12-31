import type { AssetFactory } from '#assets/AssetFactory';
import { type AssetSourceCodec, jsonSourceCodec } from '#assets/AssetSourceCodec';
import { AssetType } from '#assets/AssetType';

import { Geometry3D } from '#rendering/3d/Geometry3D';

import { readGeometryData, type SpatialGeometryData } from './spatialAssetData';

/** Reusable native indexed geometry loaded as an ordinary AssetRef; the Loader owns disposal. */
export class SpatialGeometryAssetType extends AssetType<unknown, Geometry3D, undefined, string> {
  public readonly id = 'spatial-geometry';
  public override readonly extensions = ['geometry3d.json'];
  public override readonly _token = Geometry3D;
  public override readonly codec: AssetSourceCodec<unknown, string> = jsonSourceCodec;

  public createFactory(): AssetFactory<unknown, Geometry3D> {
    return { create: source => Promise.resolve(SpatialGeometryAssetType.fromJSON(source)), dispose: geometry => geometry.destroy() };
  }

  public static fromJSON(source: unknown): Geometry3D {
    const data = readGeometryData(source);
    const count = data.vertices.length / ((data.stride ?? 48) / 4);

    // Validate before narrowing to Uint16: truncation must never turn malformed indices into valid ones.
    for (const index of data.indices) {
      if (index >= count) {
        throw new RangeError('Geometry index is outside the vertex array.');
      }
    }

    const indices = count > 65_535 ? new Uint32Array(data.indices) : new Uint16Array(data.indices);

    return new Geometry3D(new Float32Array(data.vertices), indices, data.label, {
      ...(data.stride === undefined ? {} : { stride: data.stride }),
      ...(data.attributes === undefined ? {} : { attributes: data.attributes }),
    });
  }

  public static toJSON(geometry: Geometry3D): SpatialGeometryData {
    if (geometry.destroyed) {
      throw new Error('Cannot serialize destroyed geometry.');
    }

    return {
      format: 'exojs-geometry3d',
      version: 1,
      label: geometry.label,
      stride: geometry.stride,
      vertices: [...geometry.vertices],
      indices: [...geometry.indices],
      attributes: geometry.attributes.map(attribute => ({ ...attribute })),
    };
  }
}
