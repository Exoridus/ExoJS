import type { Texture } from '@codexo/exojs/rendering';

import type { SpatialSamplerOptions } from '#spatialTypes';

/** A borrowed texture, its sampling state, and its own glTF-compatible UV transform. */
export interface PbrTextureBinding {
  readonly texture: Texture;
  readonly texCoord?: 0 | 1;
  readonly offset?: readonly [number, number];
  readonly rotation?: number;
  readonly scale?: readonly [number, number];
  /** Independent minification, magnification and axis wrapping. Defaults to the texture's sampler. */
  readonly sampler?: SpatialSamplerOptions;
}
