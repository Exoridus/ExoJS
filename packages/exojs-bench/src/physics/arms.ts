import type { PhysicsAdapter, PhysicsArmIdentity } from './PhysicsAdapter';

/** Keep loading lazy so a missing competitor still produces explicit unavailable cells. */
export const PHYSICS_ARMS: ReadonlyArray<
  PhysicsArmIdentity & {
    readonly library: string;
    readonly create: () => Promise<PhysicsAdapter>;
  }
> = [
  {
    engine: 'exojs-physics',
    config: 'native',
    library: '@codexo/exojs/physics',
    create: async () => {
      const { createExoJsPhysicsAdapter } = await import('./adapters/exojs-physics');

      return createExoJsPhysicsAdapter();
    },
  },
  {
    engine: 'matter-js',
    config: 'default',
    library: 'matter-js',
    create: async () => {
      const { createMatterJsAdapter } = await import('./adapters/matter-js');

      return createMatterJsAdapter();
    },
  },
  {
    engine: 'planck',
    config: 'default',
    library: 'planck',
    create: async () => {
      const { createPlanckAdapter } = await import('./adapters/planck');

      return createPlanckAdapter();
    },
  },
  {
    engine: 'rapier',
    config: 'default',
    library: '@dimforge/rapier2d-compat',
    create: async () => {
      const { createRapierAdapter } = await import('./adapters/rapier');

      return createRapierAdapter();
    },
  },
  {
    engine: 'nape-js',
    config: 'default',
    library: '@newkrok/nape-js',
    create: async () => {
      const { createNapeJsAdapter } = await import('./adapters/nape-js');

      return createNapeJsAdapter();
    },
  },
];
