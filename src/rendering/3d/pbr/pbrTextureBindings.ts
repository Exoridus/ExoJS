import { ScaleModes, WrapModes } from '#rendering/types';
import { Texture } from '#rendering/texture/Texture';

import type { SpatialSamplerOptions } from '#rendering/3d/spatialTypes';

import type { PbrTextureBinding } from './PbrTextureBinding';

export const normalizePbrTextureBinding = (binding: PbrTextureBinding | null, color: boolean | 'alpha'): PbrTextureBinding | null => {
  if (binding === null) {
    return null;
  }

  if (!(binding.texture instanceof Texture) || binding.texture.destroyed) {
    throw new TypeError('PBR texture bindings require a live native Texture.');
  }

  const texture = binding.texture;

  if (texture.premultiplyAlpha || texture.alphaMode !== 'straight') {
    throw new TypeError('PBR textures require straight alpha and premultiplyAlpha: false.');
  }

  if (color !== 'alpha' && (color ? texture.colorSpace === 'none' : texture.colorSpace !== 'none')) {
    throw new TypeError(
      color
        ? 'Base color, emissive and specular color textures require srgb or linear-srgb colorSpace.'
        : 'PBR data textures require colorSpace: none.',
    );
  }

  const texCoord = binding.texCoord ?? 0;

  if (![0, 1].includes(texCoord)) {
    throw new RangeError('PBR materials support TEXCOORD_0 and TEXCOORD_1.');
  }

  const offset = finitePair(binding.offset ?? [0, 0]);
  const scale = finitePair(binding.scale ?? [1, 1]);
  const rotation = binding.rotation ?? 0;

  if (typeof rotation !== 'number' || !Number.isFinite(Math.fround(rotation))) {
    throw new RangeError('Texture rotation must fit a finite GPU float.');
  }

  const sampler = normalizeSampler(binding.sampler);

  return Object.freeze({ texture, texCoord, offset, scale, rotation, ...(sampler === undefined ? {} : { sampler }) });
};

export const transformPbrUv = (binding: PbrTextureBinding, u: number, v: number): readonly [number, number] => {
  const rotation = binding.rotation ?? 0;
  const x = u * (binding.scale?.[0] ?? 1);
  const y = v * (binding.scale?.[1] ?? 1);

  return [
    (binding.offset?.[0] ?? 0) + Math.cos(rotation) * x - Math.sin(rotation) * y,
    (binding.offset?.[1] ?? 0) + Math.sin(rotation) * x + Math.cos(rotation) * y,
  ];
};

const finitePair = (pair: readonly [number, number]): readonly [number, number] => {
  const candidate: unknown = pair;

  if (!Array.isArray(candidate) || candidate.length !== 2) {
    throw new RangeError('Texture offset and scale require two finite GPU floats.');
  }

  for (const value of pair) {
    if (typeof value !== 'number' || !Number.isFinite(Math.fround(value))) {
      throw new RangeError('Texture offset and scale require two finite GPU floats.');
    }
  }

  return Object.freeze([pair[0], pair[1]]);
};

const normalizeSampler = (sampler: SpatialSamplerOptions | undefined): SpatialSamplerOptions | undefined => {
  if (sampler === undefined) {
    return undefined;
  }

  if (
    ![
      ScaleModes.Nearest,
      ScaleModes.Linear,
      ScaleModes.NearestMipmapNearest,
      ScaleModes.LinearMipmapNearest,
      ScaleModes.NearestMipmapLinear,
      ScaleModes.LinearMipmapLinear,
    ].includes(sampler.minFilter) ||
    ![ScaleModes.Nearest, ScaleModes.Linear].includes(sampler.magFilter) ||
    ![WrapModes.Repeat, WrapModes.ClampToEdge, WrapModes.MirroredRepeat].includes(sampler.wrapS) ||
    ![WrapModes.Repeat, WrapModes.ClampToEdge, WrapModes.MirroredRepeat].includes(sampler.wrapT)
  ) {
    throw new RangeError('Invalid PBR texture sampler.');
  }

  return Object.freeze({ ...sampler });
};
