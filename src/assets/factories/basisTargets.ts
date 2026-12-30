import { CompressedTextureFormat as Format } from '#rendering/texture/CompressedTextureFormat';

import type { Ktx2Descriptor } from './ktx2Descriptor';

export interface BasisTarget {
  /** Basis transcoder target (`basist::transcoder_texture_format`) handed to the worker. */
  readonly id: number;
  /** Engine format the transcoded blocks upload as; absent when the target is uncompressed RGBA32. */
  readonly format?: Format;
}

interface Candidate extends BasisTarget {
  readonly alpha: boolean;
  readonly srgb: boolean;
}

const candidates = new Map<Format, Candidate>();

for (const [linear, srgb, id, alpha] of [
  [Format.Bc7RgbaUnorm, Format.Bc7RgbaUnormSrgb, 6, true],
  [Format.Astc4x4Unorm, Format.Astc4x4Srgb, 10, true],
  [Format.Etc2Rgba8Unorm, Format.Etc2Rgba8Srgb, 1, true],
  [Format.Etc2Rgb8Unorm, Format.Etc2Rgb8Srgb, 0, false],
  [Format.Bc3RgbaUnorm, Format.Bc3RgbaUnormSrgb, 3, true],
  [Format.Bc1RgbUnorm, Format.Bc1RgbUnormSrgb, 2, false],
  [Format.Bc1RgbaUnorm, Format.Bc1RgbaUnormSrgb, 2, false],
] as const) {
  candidates.set(linear, { id, format: linear, alpha, srgb: false });
  candidates.set(srgb, { id, format: srgb, alpha, srgb: true });
}

const numericUastcTarget = (formats: readonly Format[]): BasisTarget => {
  const format = formats.find(value => value === Format.Bc7RgbaUnorm || value === Format.Astc4x4Unorm);

  return (format === undefined ? undefined : candidates.get(format)) ?? { id: 13 };
};

/**
 * Uses the backend's ranking, retaining all RGB channels and authored alpha.
 *
 * When no candidate matches the payload's transfer - or, for a payload with
 * alpha, none of the alpha-capable candidates is supported - the result is
 * `{ id: 13 }`, Basis `cTFRGBA32`: uncompressed RGBA, which `decodeKtx2` turns
 * into an `rgba8` payload at four bytes per texel. The absence of `format` is
 * what marks that case.
 */
export const selectBasisTarget = (
  formats: readonly Format[],
  hasAlpha: boolean,
  srgb: boolean,
  profile?: Pick<Ktx2Descriptor, 'dfd' | 'universal'>,
): BasisTarget => {
  const basisChannels = profile?.dfd.basisChannels;
  const universal = profile?.universal;
  const numericChannels = basisChannels === 'r' || basisChannels === 'rg';

  if (universal === 'etc1s' && numericChannels) {
    const format = basisChannels === 'r' ? Format.Bc4RUnorm : Format.Bc5RgUnorm;

    // The second ETC1S slice is stored like alpha, but must be sampled as green.
    return formats.includes(format) ? { id: basisChannels === 'r' ? 4 : 5, format } : { id: 13 };
  }

  if (universal === 'uastc' && !srgb && (numericChannels || profile?.dfd.colorPrimaries === 0)) {
    return numericUastcTarget(formats);
  }

  for (const format of formats) {
    const candidate = candidates.get(format);

    if (candidate?.srgb === srgb && (!hasAlpha || candidate.alpha)) {
      return candidate;
    }
  }

  return { id: 13 };
};
