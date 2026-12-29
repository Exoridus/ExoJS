import type { PhysicsArmIdentity } from './PhysicsAdapter';

/** Canonical arm metadata shared by planning, evidence validation and the browser harness. */
export const PHYSICS_ARMS = [
  {
    engine: 'exojs-physics',
    config: 'native',
    library: '@codexo/exojs/physics/2d',
  },
  {
    engine: 'matter-js',
    config: 'default',
    library: 'matter-js',
  },
  {
    engine: 'planck',
    config: 'default',
    library: 'planck',
  },
  {
    engine: 'rapier',
    config: 'default',
    library: '@dimforge/rapier2d-compat',
  },
  {
    engine: 'nape-js',
    config: 'default',
    library: '@newkrok/nape-js',
  },
] as const satisfies ReadonlyArray<PhysicsArmIdentity & { readonly library: string }>;
