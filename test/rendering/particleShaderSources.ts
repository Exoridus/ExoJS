import { composeParticleGlSource } from '../../packages/exojs-particles/src/gpu/particleGlSource';
import { composeParticleWgslSource } from '../../packages/exojs-particles/src/gpu/particleWgslSource';
import particleExpireWgsl from '../../packages/exojs-particles/src/gpu/shaders/particle-expire.wgsl';
import { CollideWithPlane } from '../../packages/exojs-particles/src/modules/CollideWithPlane';
import { MorphToShape } from '../../packages/exojs-particles/src/modules/MorphToShape';
import { ParticleShape } from '../../packages/exojs-particles/src/sampling/ParticleShape';
import { ShapeCorrespondence } from '../../packages/exojs-particles/src/sampling/ShapeCorrespondence';

const source = new ParticleShape([0, 0, 10, 20]);
const target = new ParticleShape([20, 10, 0, 0]);
const morph = new MorphToShape(new ShapeCorrespondence(source, target));
const collision = new CollideWithPlane(0, 1, 0);
const programs = [
  { name: 'particle-empty', modules: [] },
  { name: 'particle-morph', modules: [morph] },
  { name: 'particle-collision', modules: [collision] },
  { name: 'particle-morph-collision', modules: [morph, collision] },
] as const;

/** Use the runtime composers so validator inventories include generated bindings and module bodies. */
export const particleGlShaderSources = programs.map(({ name, modules }) => ({
  name,
  source: composeParticleGlSource(modules.map(module => module.glsl())),
}));

export const particleWgslShaderSources = [
  { name: 'particle-expiry', source: particleExpireWgsl },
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
