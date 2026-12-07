import { createFilterShader } from '#rendering/filters/ShaderFilter';

import fluidFragment from '../../packages/exojs-vfx/src/shaders/fluid.frag';
import fluidWgsl from '../../packages/exojs-vfx/src/shaders/fluid.wgsl';
import distortionFragment from '../../packages/exojs-vfx/src/shaders/vfx-distortion-field.frag';
import distortionWgsl from '../../packages/exojs-vfx/src/shaders/vfx-distortion-field.wgsl';
import feedbackFragment from '../../packages/exojs-vfx/src/shaders/vfx-feedback.frag';
import feedbackWgsl from '../../packages/exojs-vfx/src/shaders/vfx-feedback.wgsl';
import displayFragment from '../../packages/exojs-vfx/src/shaders/vfx-fluid-display.frag';
import displayWgsl from '../../packages/exojs-vfx/src/shaders/vfx-fluid-display.wgsl';
import glowFragment from '../../packages/exojs-vfx/src/shaders/vfx-optical-glow.frag';
import glowWgsl from '../../packages/exojs-vfx/src/shaders/vfx-optical-glow.wgsl';
import refractionFragment from '../../packages/exojs-vfx/src/shaders/vfx-refraction.frag';
import refractionWgsl from '../../packages/exojs-vfx/src/shaders/vfx-refraction.wgsl';

/** Exact native filter assembly, shared by the independent WGSL compilers. */
export const vfxShaderSources = [
  { name: 'fluid', fragment: fluidFragment, wgsl: fluidWgsl },
  { name: 'vfx-distortion-field', fragment: distortionFragment, wgsl: distortionWgsl },
  { name: 'vfx-feedback', fragment: feedbackFragment, wgsl: feedbackWgsl },
  { name: 'vfx-fluid-display', fragment: displayFragment, wgsl: displayWgsl },
  { name: 'vfx-optical-glow', fragment: glowFragment, wgsl: glowWgsl },
  { name: 'vfx-refraction', fragment: refractionFragment, wgsl: refractionWgsl },
].map(({ name, fragment, wgsl }) => ({ name, shader: createFilterShader({ glsl: { fragment }, wgsl }) }));
