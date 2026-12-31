import { ScaleModes, WrapModes } from '#rendering/types';

import type { SpatialSamplerOptions } from '#rendering/3d/spatialTypes';

// Nearest/linear texel-filter pairs: no mipmaps, nearest mip, then linear mip.
// Admission and WebGPU descriptors use this same classification.
const filters: readonly number[] = [
  ScaleModes.Nearest,
  ScaleModes.Linear,
  ScaleModes.NearestMipmapNearest,
  ScaleModes.LinearMipmapNearest,
  ScaleModes.NearestMipmapLinear,
  ScaleModes.LinearMipmapLinear,
];
const wraps: readonly number[] = [WrapModes.Repeat, WrapModes.ClampToEdge, WrapModes.MirroredRepeat];
const addressModes: readonly GPUAddressMode[] = ['repeat', 'clamp-to-edge', 'mirror-repeat'];

export const spatialSamplerKey = ({ minFilter, magFilter, wrapS, wrapT }: SpatialSamplerOptions, nonfilterable = false): number => {
  const min = filters.indexOf(minFilter);
  const mag = filters.indexOf(magFilter);
  const s = wraps.indexOf(wrapS);
  const t = wraps.indexOf(wrapT);

  if (min === -1 || mag === -1 || mag > 1 || s === -1 || t === -1) {
    throw new RangeError('Invalid native spatial texture sampler.');
  }

  if (nonfilterable && (mag !== 0 || (min !== 0 && min !== 2))) {
    throw new RangeError('Unfilterable spatial textures require nearest filtering.');
  }

  // Mixed-radix identity: six min filters, two mag filters, three wraps per axis. No per-draw string allocation.
  return ((s * 3 + t) * 2 + mag) * 6 + min;
};

export const spatialGpuSamplerDescriptor = (sampler: SpatialSamplerOptions): GPUSamplerDescriptor => {
  const min = filters.indexOf(sampler.minFilter);

  return {
    addressModeU: addressModes[wraps.indexOf(sampler.wrapS)]!,
    addressModeV: addressModes[wraps.indexOf(sampler.wrapT)]!,
    magFilter: sampler.magFilter === ScaleModes.Nearest ? 'nearest' : 'linear',
    minFilter: min % 2 === 0 ? 'nearest' : 'linear',
    mipmapFilter: min >= 4 ? 'linear' : 'nearest',
    lodMaxClamp: min < 2 ? 0 : 32,
  };
};
