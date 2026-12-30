import { shaderAssociateSample, shaderSrgbToLinear } from '@codexo/exojs/renderer-sdk';
import { spliceGlslPrologue } from '@codexo/exojs/renderer-sdk';
import { Shader } from '@codexo/exojs/rendering';

import fragment from '../renderers/shaders/particle.frag';
import quad from '../renderers/shaders/particle.vert';
import mesh from './shaders/mesh.vert';
import meshWgsl from './shaders/mesh-particles.wgsl';
import fragmentWgsl from './shaders/particle-fragment.wgsl';
import quadWgsl from './shaders/quad-particles.wgsl';
import strip from './shaders/ribbon.vert';
import stripWgsl from './shaders/ribbon-particles.wgsl';

const sample = spliceGlslPrologue(fragment, shaderAssociateSample.glsl);
const particleShader = (vertex: string, wgsl: string): Shader =>
  new Shader({
    glsl: { vertex: spliceGlslPrologue(vertex, shaderSrgbToLinear.glsl), fragment: sample },
    wgsl: `${shaderSrgbToLinear.wgsl}\n${shaderAssociateSample.wgsl}\n${wgsl}\n${fragmentWgsl}`,
  });

export const quadParticleShader = /* @__PURE__ */ particleShader(quad, quadWgsl);
export const meshParticleShader = /* @__PURE__ */ particleShader(mesh, meshWgsl);
// Ribbons and both trail builders supply final positions, UVs and tint in the same 20-byte layout.
export const stripParticleShader = /* @__PURE__ */ particleShader(strip, stripWgsl);
