import { type Seconds } from '@codexo/exojs';
import type { RenderBackend } from '@codexo/exojs/rendering/sdk';
import { BlendModes, type Texture } from '@codexo/exojs/rendering';
import { GpuParticleProgram, ParticleSystem } from '@codexo/exojs/vfx';

import { PARTICLE_LIFETIME, PARTICLE_PREROLL_STEPS, PARTICLE_STEP, PARTICLE_TINT } from '../particles';
import { VIEWPORT_HEIGHT, VIEWPORT_WIDTH } from '../world';

/** A steady device-owned pool and the per-frame work that keeps it steady. */
export interface DeviceParticleScene {
  readonly system: ParticleSystem;
  /** Spawn one step's share of the pool, then simulate one fixed step. */
  step(): void;
}

/**
 * The lifecycle scene's motion and lifetime as one compute stage, prerolled
 * through a full lifetime so the timed window starts from a steady pool.
 *
 * Each step spawns capacity / lifetime per second, carried fractionally so the
 * pool holds its count exactly on average, spread over sixteen lattice points
 * whose stage position range together covers the viewport.
 */
export const createDeviceParticleScene = (backend: RenderBackend, texture: Texture, capacity: number): DeviceParticleScene => {
  const system = new ParticleSystem(texture, {
    capacity,
    gpuProgram: new GpuParticleProgram({
      stages: [
        {
          lifetime: PARTICLE_LIFETIME,
          x: [-VIEWPORT_WIDTH / 8, VIEWPORT_WIDTH / 8],
          y: [-VIEWPORT_HEIGHT / 8, VIEWPORT_HEIGHT / 8],
          velocityX: [-60, 60],
          velocityY: [-60, 60],
          color: PARTICLE_TINT,
        },
      ],
    }),
  });
  let carry = 0;
  let seed = 0;

  const step = (): void => {
    carry += (capacity / PARTICLE_LIFETIME) * PARTICLE_STEP;
    const total = Math.floor(carry);
    carry -= total;

    for (let point = 0; point < 16; point += 1) {
      const count = Math.floor(total / 16) + (point < total % 16 ? 1 : 0);

      if (count > 0) {
        const x = ((point % 4) + 0.5) * (VIEWPORT_WIDTH / 4);
        const y = (Math.floor(point / 4) + 0.5) * (VIEWPORT_HEIGHT / 4);
        system.emitGpu(count, { x, y, seed: seed++ });
      }
    }

    system.update(PARTICLE_STEP as Seconds);
  };

  system.setBlendMode(BlendModes.Normal);
  system.prepareParticleBackend(backend);

  for (let preroll = 0; preroll < PARTICLE_PREROLL_STEPS; preroll += 1) {
    step();
  }

  return { system, step };
};
