import type { AssetSourceCodec } from '#assets/AssetSourceCodec';
import { jsonSourceCodec } from '#assets/AssetSourceCodec';

import { SkeletonFormatError } from './SkeletonData';
import type { SkeletonDefinition } from './SkeletonDefinition';

/** @internal */
export const jsonStringCodec = jsonSourceCodec as Required<AssetSourceCodec<unknown, string>>;
const absoluteRefPattern = /^(?:[a-z][a-z\d+.-]*:|\/\/|\/)/i;
const absoluteBasePattern = /^[a-z][a-z\d+.-]*:/i;
const syntheticOrigin = 'https://exojs.invalid/';

/** Resolve an image path named by a skeleton file against the file's own location. */
export const resolveImageUrl = (ref: string, base: string): string => {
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

/** @internal */
export const decodeDefinition = (raw: unknown): SkeletonDefinition => {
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
