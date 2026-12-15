import { createFilterShader, type Shader, UniformType } from '@codexo/exojs';

import rayFragment from './shaders/rayMarch.frag';
import rayGpu from './shaders/rayMarch.wgsl';
import bitmaskFragment from './shaders/visibilityBitmask.frag';
import bitmaskGpu from './shaders/visibilityBitmask.wgsl';

export const screenSpaceLightingUniforms = {
  inverseViewProjection: UniformType.Mat4,
  viewProjection: UniformType.Mat4,
  eye: UniformType.Vec4,
  forward: UniformType.Vec4,
  viewport: UniformType.Vec4,
  sampling: UniformType.Vec4,
  ambientSky: UniformType.Vec4,
  ambientGround: UniformType.Vec4,
  fog: UniformType.Vec4,
  lighting: UniformType.Vec4,
} as const;

/** Complete typed gather sources shared by native execution and independent shader validation. */
export const createScreenSpaceLightingShader = (bitmask: boolean): Shader<typeof screenSpaceLightingUniforms> =>
  createFilterShader({
    glsl: { fragment: bitmask ? bitmaskFragment : rayFragment },
    wgsl: bitmask ? bitmaskGpu : rayGpu,
    uniforms: screenSpaceLightingUniforms,
  });
