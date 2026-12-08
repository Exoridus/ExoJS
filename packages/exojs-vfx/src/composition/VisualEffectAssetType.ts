import { type AssetFactory, type AssetSourceCodec, AssetType, jsonSourceCodec, type Texture } from '@codexo/exojs';

import { visualEffectFormat } from '#formats/visualEffectFormat';

import type { VisualEffectDocument } from './EffectDefinition';
import type { AnyEffectLayerType } from './EffectLayerType';
import { normalizeEffectDocument } from './effectValidation';
import { VisualEffect } from './VisualEffect';

const origin = 'https://exojs.invalid/';

/** Resolve dependency source identity before the native loader applies its base path. */
const resolveResource = (reference: string, source: string): string => {
  if (/^(?:[a-z][a-z\d+.-]*:|\/\/|\/)/i.test(reference)) {
    return reference;
  }

  if (/^[a-z][a-z\d+.-]*:/i.test(source)) {
    return new URL(reference, source).href;
  }

  const relative = new URL(reference, origin + source.replace(/^\/+/, '')).href.slice(origin.length);

  if (source.startsWith('//')) {
    return `//${relative}`;
  }

  return source.startsWith('/') ? `/${relative}` : relative;
};

/** Native loader binding. Configure custom types per loader, without a process-global registry. */
export class VisualEffectAssetType extends AssetType<VisualEffectDocument, VisualEffect, undefined, string> {
  public readonly id = visualEffectFormat.id;
  public override readonly extensions = visualEffectFormat.extensions;
  public override readonly _token = VisualEffect;
  public override readonly codec: AssetSourceCodec<VisualEffectDocument, string> = {
    fromResponse: (response, context) => jsonSourceCodec.fromResponse(response, context),
    fromBytes: bytes => Promise.resolve(new TextDecoder().decode(bytes)),
    decode: stored => Promise.resolve(normalizeEffectDocument(JSON.parse(stored))),
  };

  public constructor(private readonly _layerTypes: readonly AnyEffectLayerType[] = []) {
    super();
  }

  public createFactory(): AssetFactory<VisualEffectDocument, VisualEffect> {
    const layerTypes = [...this._layerTypes];

    return {
      async create(document, context) {
        const entries = await Promise.all(
          Object.entries(document.resources).map(async ([name, resource]) => {
            const texture: Texture = await context.dependencies.load({
              type: 'texture',
              source: resolveResource(resource.source, context.source),
            });

            return [name, texture] as const;
          }),
        );

        return VisualEffect.fromJSON(document, { textures: new Map(entries), layerTypes });
      },
    };
  }
}
