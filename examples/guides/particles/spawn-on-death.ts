import { type ParticleSpawnModule, type ParticleSystem, SpawnOnDeath } from '@codexo/exojs/vfx';

declare const system: ParticleSystem;
declare const childSystem: ParticleSystem;
declare const childBurst: ParticleSpawnModule;

// #region guide:spawn-on-death
system.addDeathModule(
  new SpawnOnDeath(
    childSystem, // target ParticleSystem
    childBurst, // ParticleSpawnModule that spawns into childSystem
    3, // spawn childBurst.apply(...) this many times
  ),
);
// #endregion guide:spawn-on-death
