import { Shader } from '#rendering/shader/Shader';

import { fluidDisplayShader } from '../../src/vfx/FluidRenderer';
import { opticalGlowShader } from '../../src/vfx/OpticalGlow';
import fluidFragment from '../../src/vfx/shaders/fluid.frag';
import fluidWgsl from '../../src/vfx/shaders/fluid.wgsl';
import surfaceFragment from '../../src/vfx/shaders/vfx-density-surface.frag';
import surfaceWgsl from '../../src/vfx/shaders/vfx-density-surface.wgsl';
import distanceFragment from '../../src/vfx/shaders/vfx-distance-field.frag';
import distanceWgsl from '../../src/vfx/shaders/vfx-distance-field.wgsl';
import distortionFragment from '../../src/vfx/shaders/vfx-distortion-field.frag';
import distortionWgsl from '../../src/vfx/shaders/vfx-distortion-field.wgsl';
import feedbackFragment from '../../src/vfx/shaders/vfx-feedback.frag';
import feedbackWgsl from '../../src/vfx/shaders/vfx-feedback.wgsl';
import copyFragment from '../../src/vfx/shaders/vfx-field-copy.frag';
import copyWgsl from '../../src/vfx/shaders/vfx-field-copy.wgsl';
import exchangeWgsl from '../../src/vfx/shaders/vfx-fluid-exchange.wgsl';
import multigridFragment from '../../src/vfx/shaders/vfx-fluid-multigrid.frag';
import multigridWgsl from '../../src/vfx/shaders/vfx-fluid-multigrid.wgsl';
import pressureWgsl from '../../src/vfx/shaders/vfx-fluid-pressure.wgsl';
import metaballFragment from '../../src/vfx/shaders/vfx-metaball-field.frag';
import metaballWgsl from '../../src/vfx/shaders/vfx-metaball-field.wgsl';
import contributionWgsl from '../../src/vfx/shaders/vfx-particle-field.wgsl';
import refractionFragment from '../../src/vfx/shaders/vfx-refraction.frag';
import refractionWgsl from '../../src/vfx/shaders/vfx-refraction.wgsl';
import transitionFragment from '../../src/vfx/shaders/vfx-transition.frag';
import transitionWgsl from '../../src/vfx/shaders/vfx-transition.wgsl';

/** Exact native filter assembly, shared by the independent WGSL compilers. */
export const vfxShaderSources = [
  { name: 'vfx-fluid-display', shader: fluidDisplayShader },
  { name: 'vfx-optical-glow', shader: opticalGlowShader },
  ...[
    { name: 'vfx-field-copy', fragment: copyFragment, wgsl: copyWgsl },
    { name: 'vfx-transition', fragment: transitionFragment, wgsl: transitionWgsl },
    { name: 'vfx-metaball-field', fragment: metaballFragment, wgsl: metaballWgsl },
    { name: 'vfx-distance-field', fragment: distanceFragment, wgsl: distanceWgsl },
    { name: 'vfx-density-surface', fragment: surfaceFragment, wgsl: surfaceWgsl },
    { name: 'fluid', fragment: fluidFragment, wgsl: fluidWgsl },
    { name: 'vfx-distortion-field', fragment: distortionFragment, wgsl: distortionWgsl },
    { name: 'vfx-feedback', fragment: feedbackFragment, wgsl: feedbackWgsl },
    { name: 'vfx-fluid-multigrid', fragment: multigridFragment, wgsl: multigridWgsl },
    { name: 'vfx-refraction', fragment: refractionFragment, wgsl: refractionWgsl },
  ].map(({ name, fragment, wgsl }) => ({ name, shader: new Shader({ glsl: { fragment }, wgsl }) })),
];

/** Complete native device-only shader, without the filter vertex prologue. */
export const particleFieldShaderSources = [
  { name: 'vfx-particle-field', source: contributionWgsl },
  { name: 'vfx-fluid-exchange', source: exchangeWgsl },
  { name: 'vfx-fluid-pressure', source: pressureWgsl },
];
