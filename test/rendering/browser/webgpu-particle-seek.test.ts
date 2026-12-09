import { vi } from 'vitest';

import { ParticleSystem } from '../../../packages/exojs-particles/src/ParticleSystem';
import { GpuParticleEffectLayerType } from '../../../packages/exojs-vfx/src/composition/GpuParticleEffectLayerType';
import { VisualEffect } from '../../../packages/exojs-vfx/src/composition/VisualEffect';
import { VisualEffectInstance } from '../../../packages/exojs-vfx/src/composition/VisualEffectInstance';
import { createWebGpuTestBackend } from './_backendSetup';

/** Live particles as sorted (stage, x, y, vx, vy) rows: slot order is not part of the simulation state. */
const snapshot = async (instance: VisualEffectInstance): Promise<number[][]> => {
  const population = (instance.layer('sparks') as ParticleSystem).gpuPopulation!;
  const bytes = (await population.readState()).particles;
  const floats = new Float32Array(bytes);
  const words = new Uint32Array(bytes);
  const rows: number[][] = [];

  for (let base = 0; base < words.length; base += 20) {
    if (words[base + 15] !== 0) {
      rows.push([words[base + 12]!, floats[base]!, floats[base + 1]!, floats[base + 2]!, floats[base + 3]!]);
    }
  }

  return rows.sort((a, b) => a[0]! - b[0]! || a[1]! - b[1]! || a[2]! - b[2]! || a[3]! - b[3]!);
};

const effect = new VisualEffect({
  id: 'seekable-sparks',
  duration: 4,
  layerTypes: [new GpuParticleEffectLayerType()],
  timeline: [
    {
      id: 'sparks',
      at: 0,
      duration: 4,
      layer: {
        type: 'gpu-particles',
        capacity: 512,
        program: {
          stages: [
            {
              lifetime: [0.3, 0.9],
              velocityX: [-40, 40],
              velocityY: [-60, -20],
              accelerationY: 40,
              events: [{ on: 'death', stage: 1, count: 2 }],
            },
            { lifetime: [0.4, 1.2], velocityX: [-20, 20], velocityY: [-20, 20] },
          ],
        },
        emissions: [
          { at: 0, count: 48, x: 32, y: 32 },
          { at: 0.5, count: 48, x: 40, y: 32 },
          { at: 1, count: 48, x: 24, y: 32 },
        ],
      },
    },
  ],
});

test('seeking a device particle effect restores the simulated state of straight playback', async () => {
  const backend = await createWebGpuTestBackend(64);
  const instances: VisualEffectInstance[] = [];
  backend.device.pushErrorScope('validation');

  const start = (): VisualEffectInstance => {
    const instance = new VisualEffectInstance(effect, { seed: 7, checkpointInterval: 0.25 });
    instance.update(0);
    (instance.layer('sparks') as ParticleSystem).prepareParticleBackend(backend);
    instances.push(instance);

    return instance;
  };

  const play = (instance: VisualEffectInstance, frames: number): VisualEffectInstance => {
    for (let frame = 0; frame < frames; frame++) {
      instance.update(1 / 60);
    }

    return instance;
  };

  try {
    const straight = start();
    play(straight, 60);
    const atOne = await snapshot(straight);
    play(straight, 30);
    const atOneAndHalf = await snapshot(straight);
    expect(atOneAndHalf.some(row => row[0] === 1)).toBe(true);

    const sought = play(start(), 20);
    // From zero: the device simulates every frame again and keeps checkpoints on the way.
    sought.seek(1.5);
    expect(await snapshot(sought)).toEqual(atOneAndHalf);
    // Backwards: restored from the checkpoint at 1.0 s, not replayed from zero.
    const restore = vi.spyOn(ParticleSystem.prototype, 'restoreGpuState');
    sought.seek(1);
    expect(restore).toHaveBeenCalledTimes(1);
    restore.mockRestore();
    expect(await snapshot(sought)).toEqual(atOne);
    play(sought, 30);
    expect(await snapshot(sought)).toEqual(atOneAndHalf);
    expect(await backend.device.popErrorScope()).toBeNull();
  } finally {
    for (const instance of instances) {
      instance.destroy();
    }

    backend.destroy();
  }
});
