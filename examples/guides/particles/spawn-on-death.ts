import { ConeDirection, Constant, ParticleSystem, RateSpawn, SpawnOnDeath } from '@codexo/exojs/vfx';

const system = new ParticleSystem({ capacity: 128 });
const childSystem = new ParticleSystem({ capacity: 512 });
const childBurst = new RateSpawn({ rate: new Constant(3), lifetime: new Constant(1), velocity: new ConeDirection(0, Math.PI, 10, 40) });

// #region guide:spawn-on-death
system.addDeathModule(
  new SpawnOnDeath(
    childSystem, // target ParticleSystem
    childBurst, // ParticleSpawnModule that spawns into childSystem
    3, // spawn childBurst.apply(...) this many times
  ),
);
// #endregion guide:spawn-on-death
