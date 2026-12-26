import { composeParticlePopulationSource } from '../../packages/exojs-particles/src/gpu/composeParticlePopulationSource';
import { composeParticleGlSource } from '../../packages/exojs-particles/src/gpu/particleGlSource';
import { composeParticleWgslSource } from '../../packages/exojs-particles/src/gpu/particleWgslSource';
import particleBoundsWgsl from '../../packages/exojs-particles/src/gpu/shaders/particle-bounds.wgsl';
import particleExpireWgsl from '../../packages/exojs-particles/src/gpu/shaders/particle-expire.wgsl';
import { GpuParticleProgram } from '../../packages/exojs-particles/src/GpuParticleProgram';
import { CollideWithPlane } from '../../packages/exojs-particles/src/modules/CollideWithPlane';
import { CurlNoise } from '../../packages/exojs-particles/src/modules/CurlNoise';
import { MorphToShape } from '../../packages/exojs-particles/src/modules/MorphToShape';
import { Turbulence } from '../../packages/exojs-particles/src/modules/Turbulence';
import {
  meshParticleShader,
  quadParticleShader,
  stripParticleShader,
} from '../../packages/exojs-particles/src/renderModes/particleShaders';
import { ParticleShape } from '../../packages/exojs-particles/src/sampling/ParticleShape';
import { ShapeCorrespondence } from '../../packages/exojs-particles/src/sampling/ShapeCorrespondence';
import { spatialParticleSimulationSource } from '../../packages/exojs-vfx/src/spatial/gpu/GpuParticlePopulation3D';
import { distortionShaderSources3D } from '../../packages/exojs-vfx/src/spatial/optical/distortionShaderSources3D';
import { createParticleShaderSources3D } from '../../packages/exojs-vfx/src/spatial/rendering/particleShaderSources3D';

const source = new ParticleShape([0, 0, 10, 20]);
const target = new ParticleShape([20, 10, 0, 0]);
const morph = new MorphToShape(new ShapeCorrespondence(source, target));
const collision = new CollideWithPlane(0, 1, 0);
const programs = [
  { name: 'particle-mixed-noise', modules: [new Turbulence(5), new CurlNoise(5), morph] },
  { name: 'particle-empty', modules: [] },
  { name: 'particle-morph', modules: [morph] },
  { name: 'particle-collision', modules: [collision] },
  { name: 'particle-morph-collision', modules: [morph, collision] },
  { name: 'particle-curl-noise', modules: [new CurlNoise(30, 0.07, 0.6)] },
] as const;

const deviceProgram = new GpuParticleProgram({
  attributes: { density: 'f32', material: 'u32' },
  stages: [
    {
      events: [
        { on: 'birth', stage: 1 },
        { on: 'death', stage: 1 },
        { on: 'collision', stage: 1 },
        { on: 'lifetime', interval: 0.5, stage: 1 },
        { on: 'periodic', interval: 0.1, stage: 1 },
        { on: 'distance', interval: 8, stage: 1, inheritAttributes: ['density', 'material'] },
      ],
    },
    { attributes: { density: 1, material: 0xffffffff } },
  ],
});
const maximumAttributes = Object.fromEntries(
  Array.from({ length: 16 }, (_, index) => [`channel${index}`, index % 2 === 0 ? ('f32' as const) : ('u32' as const)]),
);

/** Use the runtime composers so validator inventories include generated bindings and module bodies. */
export const particleGlShaderSources = programs.map(({ name, modules }) => ({
  name,
  source: composeParticleGlSource(modules.map(module => module.glsl())),
}));

export const spatialParticleGlShaderSources = [
  { name: 'spatial-distortion', glsl: distortionShaderSources3D },
  ...[false, true].map(weighted => {
    const sources = createParticleShaderSources3D(weighted, false);

    return { name: `spatial-particle-${weighted ? 'weighted' : 'additive'}`, glsl: { vertex: sources.vertex, fragment: sources.fragment } };
  }),
];

export const particleWgslShaderSources = [
  { name: 'particle-quad', source: quadParticleShader.wgsl! },
  { name: 'particle-mesh', source: meshParticleShader.wgsl! },
  { name: 'particle-strip', source: stripParticleShader.wgsl! },
  { name: 'spatial-distortion', source: distortionShaderSources3D.gpu },
  { name: 'spatial-particle-device-population', source: spatialParticleSimulationSource() },
  ...[false, true].flatMap(weighted =>
    [false, true].map(mesh => ({
      name: `spatial-particle-draw-${weighted ? 'weighted' : 'additive'}-${mesh ? 'mesh' : 'billboard'}`,
      source: createParticleShaderSources3D(weighted, mesh).gpu,
    })),
  ),
  { name: 'particle-expiry', source: particleExpireWgsl },
  { name: 'particle-device-empty', source: composeParticlePopulationSource(new GpuParticleProgram({ stages: [{}] })) },
  { name: 'particle-device-events-and-attributes', source: composeParticlePopulationSource(deviceProgram) },
  { name: 'particle-device-bounds', source: composeParticlePopulationSource(deviceProgram, null, 'hardware', particleBoundsWgsl) },
  { name: 'particle-device-software-bounds', source: composeParticlePopulationSource(deviceProgram, null, 'software', particleBoundsWgsl) },
  { name: 'particle-device-software-events-and-attributes', source: composeParticlePopulationSource(deviceProgram, null, 'software') },
  {
    name: 'particle-device-software-trails',
    source: composeParticlePopulationSource(deviceProgram, { points: 8, width: 2, interval: 1 / 30, detach: true }, 'software'),
  },
  {
    name: 'particle-device-maximum-attributes',
    source: composeParticlePopulationSource(new GpuParticleProgram({ attributes: maximumAttributes, stages: [{}] })),
  },
  {
    name: 'particle-device-trail',
    source: composeParticlePopulationSource(new GpuParticleProgram({ stages: [{}] }), {
      points: 8,
      width: 2,
      interval: 1 / 30,
      detach: false,
    }),
  },
  {
    name: 'particle-device-trail-maximum',
    source: composeParticlePopulationSource(new GpuParticleProgram({ exportMotion: true, stages: [{}] }), {
      points: 64,
      width: 2,
      interval: 1 / 30,
      detach: true,
    }),
  },
  ...programs.flatMap(({ name, modules }) => [
    {
      name,
      source: composeParticleWgslSource(
        modules.map(module => module.wgsl()),
        1,
        false,
      ),
    },
    {
      name: `${name}-deaths`,
      source: composeParticleWgslSource(
        modules.map(module => module.wgsl()),
        1,
        true,
      ),
    },
  ]),
];
