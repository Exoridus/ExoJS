import { INSTANCE_TRANSFORM_GLSL, INSTANCE_TRANSFORM_WGSL, Shader, shaderRandom, UniformType, withShaderHelpers } from '@codexo/exojs';

import fragment from '#shaders/chunks/particle-transition.frag';
import vertex from '#shaders/chunks/particle-transition.vert';
import wgsl from '#shaders/chunks/particle-transition.wgsl';

/**
 * Native static mesh contract; only motion and the borrowed capture change during playback.
 * Its declaration supplies the uniform type used by the private phase-resource state.
 * This shader is not re-exported by the public VFX entry.
 */
export const particleTransitionShader = new Shader({
  uniforms: { motion: UniformType.Vec4, seed: UniformType.Uint, orientation: UniformType.Float },
  glsl: { vertex: withShaderHelpers('glsl', `#version 300 es\n${INSTANCE_TRANSFORM_GLSL}\n${vertex}`, shaderRandom), fragment },
  wgsl: withShaderHelpers('wgsl', `${INSTANCE_TRANSFORM_WGSL}\n${wgsl}`, shaderRandom),
});
