import { materialUniformGroup } from '#rendering/uniforms/uniformLayout';

import { particleTransitionShader } from '../../packages/exojs-vfx/src/transitions/particleTransitionShader';

/** Native static mesh assembly, with generated uniform blocks included. */
export const particleTransitionShaderSources = (() => {
  const glsl = particleTransitionShader._resolveGlsl();
  const wgsl = particleTransitionShader._resolveWgsl(materialUniformGroup);

  if (!glsl?.vertex || wgsl === null) {
    throw new Error('Particle scene transitions require complete native mesh shaders.');
  }

  return [{ name: 'particle-scene-transition', glsl: { vertex: glsl.vertex, fragment: glsl.fragment }, wgsl }];
})();
