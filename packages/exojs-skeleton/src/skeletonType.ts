import type { AssetFactory, AssetSourceCodec, Texture } from '@codexo/exojs';
import { AssetType, jsonSourceCodec } from '@codexo/exojs';

import { SkeletonData, SkeletonFormatError } from './SkeletonData';
import type { SkeletonDefinition } from './SkeletonDefinition';

const jsonStringCodec = jsonSourceCodec as Required<AssetSourceCodec<unknown, string>>;
const absoluteRefPattern = /^(?:[a-z][a-z\d+.-]*:|\/\/|\/)/i;
const absoluteBasePattern = /^[a-z][a-z\d+.-]*:/i;
const syntheticOrigin = 'https://exojs.invalid/';

/** Resolve an image path named by a skeleton file against the file's own location. */
const resolveImageUrl = (ref: string, base: string): string => {
  if (absoluteRefPattern.test(ref)) {
    return ref;
  }

  if (absoluteBasePattern.test(base)) {
    return new URL(ref, base).href;
  }

  const relative = new URL(ref, syntheticOrigin + base.replace(/^\/+/, '')).href.slice(syntheticOrigin.length);

  if (base.startsWith('//')) {
    return `//${relative}`;
  }

  return base.startsWith('/') ? `/${relative}` : relative;
};

const decodeDefinition = (raw: unknown): SkeletonDefinition => {
  if (typeof raw !== 'object' || raw === null || !Array.isArray((raw as { bones?: unknown }).bones)) {
    throw new SkeletonFormatError('$', 'a skeleton file must be an object with a "bones" array');
  }

  const images = (raw as { images?: unknown }).images;

  if (
    images !== undefined &&
    (typeof images !== 'object' || images === null || Object.values(images).some(value => typeof value !== 'string'))
  ) {
    throw new SkeletonFormatError('images', 'must map region names to image paths');
  }

  return raw as SkeletonDefinition;
};

/**
 * Engine-native skeleton files (`.skeleton.json`, a {@link SkeletonDefinition}).
 * Every entry of `images` is loaded as a texture, resolved against the
 * file's own location. The loader retains these dependencies while a scope
 * claims the skeleton asset. Keep that claim while using the resulting
 * {@link SkeletonData} or its instances; independently claimed images can
 * outlive it.
 */
export class SkeletonAssetType extends AssetType<SkeletonDefinition, SkeletonData, undefined, string> {
  public readonly id = 'skeleton';
  public override readonly _token = SkeletonData;
  public override readonly codec: AssetSourceCodec<SkeletonDefinition, string> = {
    fromResponse: (response, context) => jsonStringCodec.fromResponse(response, context),
    fromBytes: (bytes, context) => jsonStringCodec.fromBytes(bytes, context),
    decode: stored => Promise.resolve(decodeDefinition(JSON.parse(stored))),
  };

  public createFactory(): AssetFactory<SkeletonDefinition, SkeletonData> {
    return {
      async create(definition, context) {
        const entries = Object.entries(definition.images ?? {});
        const textures = await Promise.all(
          entries.map(async ([, image]): Promise<Texture> =>
            context.dependencies.load({ type: 'texture', source: resolveImageUrl(image, context.source) }),
          ),
        );
        const regions: Record<string, Texture> = {};

        for (const [index, [name]] of entries.entries()) {
          regions[name] = textures[index]!;
        }

        return new SkeletonData(definition, { regions });
      },
    };
  }
}

/** The skeleton asset type. Install it through {@link skeletonExtension}. */
export const skeletonType = new SkeletonAssetType();
