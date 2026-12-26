import gradientGlsl from '#rendering/shaders/noise-gradient.frag';
import gradientWgsl from '#rendering/shaders/noise-gradient.wgsl';

import type { ShaderHelper } from './shaderHelpers';

/** `ejs_hash(u32)` mixes a 32-bit unsigned seed with wrapping integer arithmetic. */
export const shaderHash: ShaderHelper = {
  name: 'ejs_hash',
  glsl: `highp uint ejs_hash(highp uint x) {
    x = (x ^ (x >> 16u)) * 0x7feb352du;
    x = (x ^ (x >> 15u)) * 0x846ca68bu;
    return x ^ (x >> 16u);
}`,
  wgsl: `fn ejs_hash(seed: u32) -> u32 {
    var x = seed;
    x = (x ^ (x >> 16u)) * 0x7feb352du;
    x = (x ^ (x >> 15u)) * 0x846ca68bu;
    return x ^ (x >> 16u);
}`,
};

/** `ejs_random(u32)` returns the upper 24 hash bits scaled to [0, 1). */
export const shaderRandom: ShaderHelper = {
  name: 'ejs_random',
  dependencies: [shaderHash],
  glsl: 'highp float ejs_random(highp uint seed) { return float(ejs_hash(seed) >> 8u) / 16777216.0; }',
  wgsl: 'fn ejs_random(seed: u32) -> f32 { return f32(ejs_hash(seed) >> 8u) / 16777216.0; }',
};

/** `ejs_lattice(vec2)` hashes a signed integer lattice point, supplied as two floats. */
export const shaderLattice: ShaderHelper = {
  name: 'ejs_lattice',
  dependencies: [shaderRandom],
  glsl: `highp float ejs_lattice(highp vec2 p) {
    return ejs_random(uint(int(p.x)) * 0x1f123bb5u ^ uint(int(p.y)) * 0x5f356495u);
}`,
  wgsl: `fn ejs_lattice(p: vec2f) -> f32 {
    return ejs_random((bitcast<u32>(i32(p.x)) * 0x1f123bb5u) ^ (bitcast<u32>(i32(p.y)) * 0x5f356495u));
}`,
};

/** `ejs_noiseGradient(vec2)` returns the analytic gradient of Hermite-smoothed lattice noise. */
export const shaderNoiseGradient: ShaderHelper = {
  name: 'ejs_noiseGradient',
  dependencies: [shaderLattice],
  glsl: gradientGlsl,
  wgsl: gradientWgsl,
};

/** `ejs_snapBoundary(value, scale)` rounds in device pixels. Near-zero scales pass through. */
export const shaderSnapBoundary: ShaderHelper = {
  name: 'ejs_snapBoundary',
  glsl: `highp float ejs_snapBoundary(highp float value, highp float scale) {
    if (abs(scale) < 1e-6) return value;
    return floor(value * scale + 0.5) / scale;
}`,
  wgsl: `fn ejs_snapBoundary(value: f32, scale: f32) -> f32 {
    if (abs(scale) < 1e-6) { return value; }
    return floor(value * scale + 0.5) / scale;
}`,
};

/** `ejs_insideUv(vec2)` returns one inside the closed unit square and zero outside. */
export const shaderInsideUv: ShaderHelper = {
  name: 'ejs_insideUv',
  glsl: `highp float ejs_insideUv(highp vec2 uv) {
    return step(0.0, uv.x) * step(0.0, uv.y) * step(uv.x, 1.0) * step(uv.y, 1.0);
}`,
  wgsl: `fn ejs_insideUv(uv: vec2f) -> f32 {
    return step(0.0, uv.x) * step(0.0, uv.y) * step(uv.x, 1.0) * step(uv.y, 1.0);
}`,
};
