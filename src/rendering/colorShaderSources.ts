/**
 * The shared colour-space and alpha-association helper sources every draw stage
 * that samples colour composes.
 *
 * Three rules hold across both backends and every source kind, and this module
 * exists so they cannot be restated per path:
 *
 * - **Association is applied once, here.** A sampled colour is associated by
 *   {@link colorShaderSourcesWgsl}'s `associateSampledColor` and nothing else,
 *   from the engine's resolved per-source answer. No draw path infers the
 *   association from the backend it runs on, from the texture class it holds, or
 *   from the sampled value.
 * - **A transfer function runs only for an undecoded authoring byte.** A sample
 *   taken through an sRGB view is already linear, so `srgbToLinear` must not
 *   follow one. The resolved storage format decides, not the shader.
 * - **An authored value is decoded where it is read.** A packed vertex tint or
 *   a node colour is never sampled through a storage format, so nothing decodes
 *   it on the way to the shader: each draw stage calls `srgbToLinear` on that
 *   RGB exactly once, and never on its alpha, which is coverage rather than
 *   colour.
 *
 * `forceOpaqueSampleAlpha` covers the one format that cannot be answered by
 * association alone: a native block format with no alpha channel is stored as
 * RGBA where a backend requires it, so its alpha is forced to one before
 * anything reads it. That is distinct from punchthrough BC1, whose alpha is real
 * data. The two resolve to mutually exclusive flags - an opaque source never
 * asks for association - so a source carrying both is a resolution bug, not a
 * redundant pair of steps.
 *
 * The composed sources and the splice helper are re-exported from
 * `@codexo/exojs/renderer-sdk` for a package outside Core (a particle, tilemap
 * or lighting renderer) that authors its own colour and needs the same
 * contract; `resolveTransformTextureGlsl`-style internal machinery stays out
 * of that surface.
 */

import type { ShaderHelper } from './shader/shaderHelpers';
import associateGlsl from './shaders/associate-sample.frag';
import associateWgsl from './shaders/associate-sample.wgsl';
import opaqueGlsl from './shaders/opaque-sample.frag';
import opaqueWgsl from './shaders/opaque-sample.wgsl';
import decodeGlsl from './shaders/srgb-decode.frag';
import decodeWgsl from './shaders/srgb-decode.wgsl';
import encodeGlsl from './shaders/srgb-encode.frag';
import encodeWgsl from './shaders/srgb-encode.wgsl';

/** Decode authored RGB with `srgbToLinear(vec3)`. Never decode an sRGB texture view twice. */
export const shaderSrgbToLinear: ShaderHelper = { name: 'srgbToLinear', glsl: decodeGlsl, wgsl: decodeWgsl };
/** Encode linear RGB with `linearToSrgb(vec3)`. Negative channels clamp to zero. */
export const shaderLinearToSrgb: ShaderHelper = { name: 'linearToSrgb', glsl: encodeGlsl, wgsl: encodeWgsl };
/** `associateSampledColor(vec4, bool)` premultiplies a straight sample when requested. */
export const shaderAssociateSample: ShaderHelper = { name: 'associateSampledColor', glsl: associateGlsl, wgsl: associateWgsl };
/** `forceOpaqueSampleAlpha(vec4, bool)` supplies alpha one for RGB-only formats. */
export const shaderOpaqueSample: ShaderHelper = { name: 'forceOpaqueSampleAlpha', glsl: opaqueGlsl, wgsl: opaqueWgsl };

/** @internal */
export const tintSampleWgsl = `${decodeWgsl}\n${associateWgsl}`;
/** @internal */
export const transferGlsl = `${decodeGlsl}\n${encodeGlsl}`;
/** @internal */
export const transferWgsl = `${decodeWgsl}\n${encodeWgsl}`;

/** Full WGSL colour contract for renderer SDK and custom sprite fragments. */
export const colorShaderSourcesWgsl = `${transferWgsl}\n${associateWgsl}\n${opaqueWgsl}`;

/** GLSL ES 3.00 counterpart of {@link colorShaderSourcesWgsl}. */
export const colorShaderSourcesGlsl = `${transferGlsl}\n${associateGlsl}\n${opaqueGlsl}`;

export { spliceGlslPrologue } from './uniforms/uniformSource';
