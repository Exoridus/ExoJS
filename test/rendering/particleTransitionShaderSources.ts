import { materialUniformGroup } from '#rendering/uniforms/uniformLayout';

import { morphShader } from '../../packages/exojs-vfx/src/transitions/ParticleMorphSceneTransition';
import { particleTransitionShader } from '../../packages/exojs-vfx/src/transitions/particleTransitionShader';

/** Native static mesh assembly, with generated uniform blocks included. */
export const particleTransitionShaderSources = [
  { name: 'particle-scene-transition', shader: particleTransitionShader },
  { name: 'particle-morph-transition', shader: morphShader },
].map(({ name, shader }) => {
  const glsl = shader._resolveGlsl();
  const wgsl = shader._resolveWgsl(materialUniformGroup);

  if (!glsl?.vertex || wgsl === null) {
    throw new Error('Particle scene transitions require complete native mesh shaders.');
  }

  return { name, glsl: { vertex: glsl.vertex, fragment: glsl.fragment }, wgsl };
});
