import type { AssetFactory } from '#assets/AssetFactory';
import { type AssetSourceCodec, jsonSourceCodec } from '#assets/AssetSourceCodec';
import { AssetType } from '#assets/AssetType';

import { loadEffectTextures } from '#vfx/composition/effectAssetResources';
import type { VisualEffectDocument3D } from './effectDefinition3D';
import type { EffectLayerType3D } from './EffectLayerType3D';
import { normalizeEffectDocument3D } from './effectValidation3D';
import { VisualEffect3D } from './VisualEffect3D';

/** Explicit spatial loader binding for the same `.vfx.json` file format. Use `type: VisualEffect3D` on native asset references. */
export class VisualEffectAssetType3D extends AssetType<VisualEffectDocument3D, VisualEffect3D, undefined, string> {
  public readonly id = 'exojs.vfx.3d';
  /** Spatial references are explicitly typed, so installing 2D and 3D assets never creates a suffix conflict. */
  public override readonly extensions: readonly string[] = [];
  public override readonly _token = VisualEffect3D;
  public override readonly codec: AssetSourceCodec<VisualEffectDocument3D, string> = {
    fromResponse: (response, context) => jsonSourceCodec.fromResponse(response, context),
    fromBytes: bytes => Promise.resolve(new TextDecoder().decode(bytes)),
    decode: stored => Promise.resolve(normalizeEffectDocument3D(JSON.parse(stored))),
  };

  public constructor(private readonly _layerTypes: readonly EffectLayerType3D[] = []) {
    super();
  }

  public createFactory(): AssetFactory<VisualEffectDocument3D, VisualEffect3D> {
    const layerTypes = [...this._layerTypes];

    return {
      async create(document, context) {
        const textures = await loadEffectTextures(document.resources, context);

        return VisualEffect3D.fromJSON(document, { textures, layerTypes });
      },
    };
  }
}
