import { Shader } from '#rendering/shader/Shader';
import { UniformType } from '#rendering/uniforms/UniformType';

import rayFragment from '#rendering/3d/lighting/shaders/rayMarch.frag';
import rayGpu from '#rendering/3d/lighting/shaders/rayMarch.wgsl';
import bitmaskFragment from '#rendering/3d/lighting/shaders/visibilityBitmask.frag';
import bitmaskGpu from '#rendering/3d/lighting/shaders/visibilityBitmask.wgsl';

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
  new Shader({
    glsl: { fragment: bitmask ? bitmaskFragment : rayFragment },
    wgsl: bitmask ? bitmaskGpu : rayGpu,
    uniformSchema: screenSpaceLightingUniforms,
  });
