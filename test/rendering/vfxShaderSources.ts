import { createFilterShader } from '#rendering/filters/ShaderFilter';

import fluidFragment from '../../packages/exojs-vfx/src/shaders/fluid.frag';
import fluidWgsl from '../../packages/exojs-vfx/src/shaders/fluid.wgsl';
import surfaceFragment from '../../packages/exojs-vfx/src/shaders/vfx-density-surface.frag';
import surfaceWgsl from '../../packages/exojs-vfx/src/shaders/vfx-density-surface.wgsl';
import distanceFragment from '../../packages/exojs-vfx/src/shaders/vfx-distance-field.frag';
import distanceWgsl from '../../packages/exojs-vfx/src/shaders/vfx-distance-field.wgsl';
import distortionFragment from '../../packages/exojs-vfx/src/shaders/vfx-distortion-field.frag';
import distortionWgsl from '../../packages/exojs-vfx/src/shaders/vfx-distortion-field.wgsl';
import feedbackFragment from '../../packages/exojs-vfx/src/shaders/vfx-feedback.frag';
import feedbackWgsl from '../../packages/exojs-vfx/src/shaders/vfx-feedback.wgsl';
import copyFragment from '../../packages/exojs-vfx/src/shaders/vfx-field-copy.frag';
import copyWgsl from '../../packages/exojs-vfx/src/shaders/vfx-field-copy.wgsl';
import displayFragment from '../../packages/exojs-vfx/src/shaders/vfx-fluid-display.frag';
import displayWgsl from '../../packages/exojs-vfx/src/shaders/vfx-fluid-display.wgsl';
import exchangeWgsl from '../../packages/exojs-vfx/src/shaders/vfx-fluid-exchange.wgsl';
import multigridFragment from '../../packages/exojs-vfx/src/shaders/vfx-fluid-multigrid.frag';
import multigridWgsl from '../../packages/exojs-vfx/src/shaders/vfx-fluid-multigrid.wgsl';
import pressureWgsl from '../../packages/exojs-vfx/src/shaders/vfx-fluid-pressure.wgsl';
import metaballFragment from '../../packages/exojs-vfx/src/shaders/vfx-metaball-field.frag';
import metaballWgsl from '../../packages/exojs-vfx/src/shaders/vfx-metaball-field.wgsl';
import glowFragment from '../../packages/exojs-vfx/src/shaders/vfx-optical-glow.frag';
import glowWgsl from '../../packages/exojs-vfx/src/shaders/vfx-optical-glow.wgsl';
import contributionWgsl from '../../packages/exojs-vfx/src/shaders/vfx-particle-field.wgsl';
import refractionFragment from '../../packages/exojs-vfx/src/shaders/vfx-refraction.frag';
import refractionWgsl from '../../packages/exojs-vfx/src/shaders/vfx-refraction.wgsl';
import transitionFragment from '../../packages/exojs-vfx/src/shaders/vfx-transition.frag';
import transitionWgsl from '../../packages/exojs-vfx/src/shaders/vfx-transition.wgsl';

/** Exact native filter assembly, shared by the independent WGSL compilers. */
export const vfxShaderSources = [
  { name: 'vfx-field-copy', fragment: copyFragment, wgsl: copyWgsl },
  { name: 'vfx-transition', fragment: transitionFragment, wgsl: transitionWgsl },
  { name: 'vfx-metaball-field', fragment: metaballFragment, wgsl: metaballWgsl },
  { name: 'vfx-distance-field', fragment: distanceFragment, wgsl: distanceWgsl },
  { name: 'vfx-density-surface', fragment: surfaceFragment, wgsl: surfaceWgsl },
  { name: 'fluid', fragment: fluidFragment, wgsl: fluidWgsl },
  { name: 'vfx-distortion-field', fragment: distortionFragment, wgsl: distortionWgsl },
  { name: 'vfx-feedback', fragment: feedbackFragment, wgsl: feedbackWgsl },
  { name: 'vfx-fluid-display', fragment: displayFragment, wgsl: displayWgsl },
  { name: 'vfx-fluid-multigrid', fragment: multigridFragment, wgsl: multigridWgsl },
  { name: 'vfx-optical-glow', fragment: glowFragment, wgsl: glowWgsl },
  { name: 'vfx-refraction', fragment: refractionFragment, wgsl: refractionWgsl },
].map(({ name, fragment, wgsl }) => ({ name, shader: createFilterShader({ glsl: { fragment }, wgsl }) }));

/** Complete native device-only shader, without the filter vertex prologue. */
export const particleFieldShaderSources = [
  { name: 'vfx-particle-field', source: contributionWgsl },
  { name: 'vfx-fluid-exchange', source: exchangeWgsl },
  { name: 'vfx-fluid-pressure', source: pressureWgsl },
];
