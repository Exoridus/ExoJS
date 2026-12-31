import type { RenderBackend } from '#rendering/RenderBackend';
import type { RenderTexture } from '#rendering/texture/RenderTexture';
import { RenderBackendType } from '#rendering/RenderBackendType';

import type { DensityFieldSource } from './DensityMedium';

/**
 * Validate a borrowed field's absolute world domain into `out` as float32
 * `[x, y, width, height]`, prepare it, and return its live texture. @internal
 */
export const resolveBorrowedField = (field: DensityFieldSource, backend: RenderBackend, owner: string, out: number[]): RenderTexture => {
  if (field.destroyed) {
    throw new Error(`The field borrowed by ${owner} has been destroyed.`);
  }

  const bounds = field.bounds;
  const x = Math.fround(bounds.x);
  const y = Math.fround(bounds.y);
  const width = Math.fround(bounds.width);
  const height = Math.fround(bounds.height);
  const right = Math.fround(x + width);
  const bottom = Math.fround(y + height);

  if (
    !Number.isFinite(x) ||
    !Number.isFinite(y) ||
    !Number.isFinite(width) ||
    !Number.isFinite(height) ||
    !Number.isFinite(right) ||
    !Number.isFinite(bottom) ||
    right <= x ||
    bottom <= y ||
    width < 2 ** -126 ||
    height < 2 ** -126
  ) {
    throw new RangeError(`${owner} requires finite distinct float32 world-space corners and positive normal float32 extents.`);
  }

  field.prepare(backend);
  const texture = field.texture;

  // Native mesh user-texture layouts currently declare filterable color
  // bindings even when the shader uses integer texel loads. Half floats work
  // everywhere; full floats need the granted WebGPU float32-filterable feature.
  if (backend.backendType === RenderBackendType.WebGpu && !backend.getColorFormatCapabilities(texture.format).filterable) {
    throw new Error(`${owner} requires a filterable native WebGPU color binding; use an RGBA16F field or enable float32-filterable.`);
  }

  out[0] = x;
  out[1] = y;
  out[2] = width;
  out[3] = height;

  return texture;
};

/** Read a number or an RGB triple with every channel in `[0, max]`, or throw `message`. @internal */
export const readRgb = (value: number | readonly number[], max: number, message: string): readonly [number, number, number] => {
  const [red = Number.NaN, green = Number.NaN, blue = Number.NaN] = typeof value === 'number' ? [value, value, value] : value;

  if ((typeof value !== 'number' && value.length !== 3) || ![red, green, blue].every(channel => channel >= 0 && channel <= max)) {
    throw new RangeError(message);
  }

  return Object.freeze([red, green, blue]);
};
