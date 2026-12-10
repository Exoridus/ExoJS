import { Time } from '@codexo/exojs';
import { vi } from 'vitest';

import { GpuParticleAdaptation } from '../../../packages/exojs-particles/src/GpuParticleAdaptation';
import { GpuParticleProgram } from '../../../packages/exojs-particles/src/GpuParticleProgram';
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

test('destroying a checkpoint preserves queued captures and restores', async () => {
  const backend = await createWebGpuTestBackend(64);
  const program = new GpuParticleProgram({ stages: [{ lifetime: 10 }] });
  const system = new ParticleSystem({ gpuProgram: program, capacity: 64, device: backend.device });
  backend.device.pushErrorScope('validation');

  try {
    system.emitGpu(7).update(Time.seconds(0));
    system.captureGpuState().destroy();
    const checkpoint = system.captureGpuState();
    system.clearParticles();
    system.restoreGpuState(checkpoint);
    checkpoint.destroy();

    expect((await system.readGpuDiagnostics()).alive).toBe(7);
    expect(await backend.device.popErrorScope()).toBeNull();
  } finally {
    system.destroy();
    backend.destroy();
  }
});

test('restoring a checkpoint preserves fractional emission for a new adapted system', async () => {
  const backend = await createWebGpuTestBackend(64);
  const program = new GpuParticleProgram({ stages: [{ lifetime: 10 }] });
  const create = () =>
    new ParticleSystem({ gpuProgram: program, gpuAdaptation: new GpuParticleAdaptation({ quality: 0.5 }), device: backend.device });
  const source = create();
  const restored = create();

  try {
    source.emitGpu(1).update(Time.seconds(0));
    const checkpoint = source.captureGpuState();

    try {
      restored.restoreGpuState(checkpoint);
      restored.emitGpu(1).update(Time.seconds(0));
      expect((await restored.readGpuDiagnostics()).alive).toBe(1);
    } finally {
      checkpoint.destroy();
    }
  } finally {
    source.destroy();
    restored.destroy();
    backend.destroy();
  }
});

test('a checkpoint requires an identical program even when two populations have the same buffer layout', async () => {
  const backend = await createWebGpuTestBackend(64);
  const start = (velocityX: number) =>
    new ParticleSystem({ capacity: 64, gpuProgram: new GpuParticleProgram({ stages: [{ velocityX }] }), device: backend.device });
  const source = start(1);
  const different = start(2);

  try {
    source.update(Time.seconds(0));
    const checkpoint = source.captureGpuState();

    try {
      expect(() => different.restoreGpuState(checkpoint)).toThrow('same program');
    } finally {
      checkpoint.destroy();
    }
  } finally {
    source.destroy();
    different.destroy();
    backend.destroy();
  }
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
