import { INSTANCE_TRANSFORM_GLSL, INSTANCE_TRANSFORM_WGSL, Shader, UniformType } from '@codexo/exojs/rendering';

import fragment from '#shaders/chunks/particle-transition.frag';
import vertex from '#shaders/chunks/particle-transition.vert';
import wgsl from '#shaders/chunks/particle-transition.wgsl';

/**
 * Native static mesh contract; only motion and the borrowed capture change during playback.
 * Its declaration supplies the uniform type used by the private phase-resource state.
 * This shader is not re-exported by the public VFX entry.
 */
export const particleTransitionShader = new Shader({
  uniformSchema: { motion: UniformType.Vec4, seed: UniformType.Uint, orientation: UniformType.Float },
  glsl: { vertex: `#version 300 es\n${INSTANCE_TRANSFORM_GLSL}\n${vertex}`, fragment },
  wgsl: `${INSTANCE_TRANSFORM_WGSL}\n${wgsl}`,
});
