import { shaderAssociateSample, shaderSrgbToLinear } from '#rendering/colorShaderSources';
import { spliceGlslPrologue } from '#rendering/uniforms/uniformSource';
import { Shader } from '#rendering/shader/Shader';

import fragment from '#vfx/particles/renderers/shaders/particle.frag';
import quad from '#vfx/particles/renderers/shaders/particle.vert';
import mesh from '#vfx/particles/renderModes/shaders/mesh.vert';
import meshWgsl from '#vfx/particles/renderModes/shaders/mesh-particles.wgsl';
import fragmentWgsl from '#vfx/particles/renderModes/shaders/particle-fragment.wgsl';
import quadWgsl from '#vfx/particles/renderModes/shaders/quad-particles.wgsl';
import strip from '#vfx/particles/renderModes/shaders/ribbon.vert';
import stripWgsl from '#vfx/particles/renderModes/shaders/ribbon-particles.wgsl';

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
