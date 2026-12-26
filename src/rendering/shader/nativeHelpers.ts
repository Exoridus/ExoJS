import latticeGlsl from '#rendering/shaders/lib/generative/lattice.frag';
import latticeWgsl from '#rendering/shaders/lib/generative/lattice.wgsl';
import noiseGradientGlsl from '#rendering/shaders/lib/generative/noiseGradient.frag';
import noiseGradientWgsl from '#rendering/shaders/lib/generative/noiseGradient.wgsl';
import randomGlsl from '#rendering/shaders/lib/generative/random.frag';
import randomWgsl from '#rendering/shaders/lib/generative/random.wgsl';
import hashGlsl from '#rendering/shaders/lib/math/hash.frag';
import hashWgsl from '#rendering/shaders/lib/math/hash.wgsl';
import snapBoundaryGlsl from '#rendering/shaders/lib/math/snapBoundary.frag';
import snapBoundaryWgsl from '#rendering/shaders/lib/math/snapBoundary.wgsl';
import insideUvGlsl from '#rendering/shaders/lib/sampling/insideUv.frag';
import insideUvWgsl from '#rendering/shaders/lib/sampling/insideUv.wgsl';

export const nativeModules = {
  hash: { glsl: hashGlsl, wgsl: hashWgsl },
  insideUv: { glsl: insideUvGlsl, wgsl: insideUvWgsl },
  lattice: { glsl: latticeGlsl, wgsl: latticeWgsl },
  noiseGradient: { glsl: noiseGradientGlsl, wgsl: noiseGradientWgsl },
  random: { glsl: randomGlsl, wgsl: randomWgsl },
  snapBoundary: { glsl: snapBoundaryGlsl, wgsl: snapBoundaryWgsl },
};
