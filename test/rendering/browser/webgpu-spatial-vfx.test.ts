import { Vector3 } from '@codexo/exojs/math';
import { MorphToShape3D, ParticleColliders3D, ParticleShape3D, ParticleSystem3D, ShapeCorrespondence3D } from '@codexo/exojs/vfx/3d';
import { vi } from 'vitest';

import { createWebGpuTestBackend } from './_backendSetup';
import { spatialVfxRenderingContracts } from './_spatialVfx';

spatialVfxRenderingContracts('WebGPU', createWebGpuTestBackend);

test('device-owned spatial populations match independent integration, overflow, expiry and recycling', async () => {
  const backend = await createWebGpuTestBackend(32);
  backend.device.pushErrorScope('validation');
  const particles = new ParticleSystem3D({ capacity: 129, execution: 'gpu', lifetime: 0.25, acceleration: { x: 0, y: -4, z: 2 }, drag: 0 });

  try {
    particles.prepareSpatial(backend);
    particles.emit(129, { position: { x: 1, y: 2, z: 3 }, velocity: { x: 4, y: 0, z: -2 }, seed: 0xfffffff0 });
    particles.update(0);
    expect(await particles.readDiagnostics()).toMatchObject({ alive: 129, free: 0, born: 129, droppedAllocations: 0 });
    particles.emit(5);
    particles.update(0.125);
    expect(await particles.readDiagnostics()).toMatchObject({ alive: 129, free: 0, born: 129, droppedAllocations: 5 });
    const state = await particles.readParticles();
    expect(state).toHaveLength(129);

    for (const particle of state) {
      expect(particle.position[0]).toBeCloseTo(1.5, 6);
      expect(particle.position[1]).toBeCloseTo(2 - 4 * 0.125 * 0.125, 6);
      expect(particle.position[2]).toBeCloseTo(3 + (-2 + 2 * 0.125) * 0.125, 6);
    }

    particles.update(0.125);
    expect(await particles.readDiagnostics()).toMatchObject({ alive: 0, free: 129, died: 129 });
    particles.emit(5, { seed: 7 });
    particles.update(0);
    expect((await particles.readParticles()).every(particle => particle.generation === 2)).toBe(true);
    expect(particles.activeCount).toBeNull();
    expect(await backend.device.popErrorScope()).toBeNull();
  } finally {
    particles.destroy();
    backend.destroy();
  }
});

test('GPU morph is reversible, matches CPU reference and restores device-owned checkpoints', async () => {
  const backend = await createWebGpuTestBackend(32);
  backend.device.pushErrorScope('validation');
  const source = new ParticleShape3D(new Float32Array([1, 0, 0, 0, 2, 0, 0, 0, 3]));
  const target = new ParticleShape3D(new Float32Array([-1, 1, 1, 2, -2, 2, 3, 3, -3]));
  const correspondence = new ShapeCorrespondence3D(source, target, { strategy: 'index' });
  const morph = new MorphToShape3D(correspondence, { progress: 0.3, dispersion: 2, seed: 42 });
  const particles = new ParticleSystem3D({ capacity: 257, execution: 'gpu', lifetime: 8, morph });

  try {
    particles.prepareSpatial(backend);
    particles.emit(257, { seed: 0 });
    particles.update(0);
    const expected = new Vector3();

    for (const p of await particles.readParticles()) {
      morph.sample(p.seed, 0.3, expected);
      expect(p.position[0]).toBeCloseTo(expected.x, 4);
      expect(p.position[1]).toBeCloseTo(expected.y, 4);
      expect(p.position[2]).toBeCloseTo(expected.z, 4);
    }

    const checkpoint = particles.captureCheckpoint();
    morph.progress = 1;
    particles.update(0.5);
    particles.restoreCheckpoint(checkpoint);
    const restored = await particles.readParticles();
    expect(restored.every(p => p.age === 0)).toBe(true);
    morph.progress = 0;
    particles.update(0);

    for (const p of await particles.readParticles()) {
      expect(p.position).toEqual([source.getX(p.seed % 3), source.getY(p.seed % 3), source.getZ(p.seed % 3)]);
    }

    checkpoint.destroy();
    expect(() => particles.restoreCheckpoint(checkpoint)).toThrow('destroyed');
    expect(await backend.device.popErrorScope()).toBeNull();
  } finally {
    particles.destroy();
    backend.destroy();
  }
});

test('GPU collisions and bounded sub-emission inherit parent snapshots after slot reuse', async () => {
  const backend = await createWebGpuTestBackend(32);
  backend.device.pushErrorScope('validation');
  const colliders = new ParticleColliders3D();
  colliders.addPlane({ x: 0, y: 1, z: 0 }, 0, { restitution: 0.5 });
  const particles = new ParticleSystem3D({
    capacity: 64,
    execution: 'gpu',
    lifetime: 0.1,
    colliders,
    eventCapacity: 8,
    subEmission: { trigger: 'death', count: 2, maxDepth: 1, lifetime: 1, size: 0.2, speed: 0, inheritVelocity: 1 },
  });

  try {
    particles.prepareSpatial(backend);
    particles.emit(16, { position: { x: 3, y: 0.1, z: 2 }, velocity: { x: 0, y: -2, z: 0 }, seed: 100 });
    particles.update(0);
    particles.update(0.1);
    expect(await particles.readDiagnostics()).toMatchObject({
      alive: 16,
      free: 48,
      born: 32,
      died: 16,
      collisions: 16,
      events: 16,
      droppedEvents: 8,
    });
    const children = await particles.readParticles();
    expect(children.every(p => p.depth === 1 && p.position[0] === 3 && p.position[2] === 2)).toBe(true);
    expect(children.every(p => Math.abs(p.velocity[1] - 1) < 1e-5)).toBe(true);
    particles.update(1);
    expect(await particles.readDiagnostics()).toMatchObject({ alive: 0, free: 64 });
    expect(await backend.device.popErrorScope()).toBeNull();
  } finally {
    particles.destroy();
    backend.destroy();
  }
});

test('resident million-particle execution uses bounded storage and releases all owned buffers', async () => {
  const backend = await createWebGpuTestBackend(16);
  backend.device.pushErrorScope('validation');
  const baseline = backend.resourceAccounting.liveBytes;
  const capacity = 1_048_576;
  const particles = new ParticleSystem3D({ capacity, execution: 'gpu', lifetime: 0.1 });

  try {
    particles.prepareSpatial(backend);
    particles.emit(capacity, { seed: 177 });
    particles.update(0);
    expect(await particles.readDiagnostics()).toMatchObject({ alive: capacity, free: 0, born: capacity });
    particles.update(0.05);
    const active = await particles.readDiagnostics();
    expect(active.alive).toBe(capacity);
    expect(active.lastUploadBytes).toBe(160);
    expect(active.stateBytes).toBeLessThan(capacity * 80 + 200_000);
    particles.update(0.06);
    expect(await particles.readDiagnostics()).toMatchObject({ alive: 0, free: capacity, died: capacity });
    particles.destroy();
    expect(backend.resourceAccounting.liveBytes).toBe(baseline);
    expect(await backend.device.popErrorScope()).toBeNull();
  } finally {
    particles.destroy();
    backend.destroy();
  }
}, 60_000);

test('seeded sparse CPU and GPU populations agree through drag and periodic inherited events', async () => {
  const backend = await createWebGpuTestBackend(16);
  backend.device.pushErrorScope('validation');
  const options = {
    capacity: 4096,
    lifetime: 1.2,
    drag: 0.3,
    eventCapacity: 256,
    acceleration: { x: 0.7, y: -2, z: 1 },
    subEmission: { trigger: 'periodic' as const, interval: 0.2, count: 2, maxDepth: 1, lifetime: 0.5, speed: 0.3, inheritVelocity: 0.4 },
  };
  const cpu = new ParticleSystem3D({ ...options, execution: 'cpu' });
  const gpu = new ParticleSystem3D({ ...options, execution: 'gpu' });

  try {
    gpu.prepareSpatial(backend);

    for (const population of [cpu, gpu]) {
      population.emit(47, { position: { x: 1, y: 3, z: -2 }, radius: 0.5, spread: 0.7, seed: 815, color: 0x41afdd });
      population.update(0);

      for (let step = 0; step < 10; step++) {
        population.update(0.05);
      }
    }

    const reference = Array.from(await cpu.readParticles()).sort((a, b) => a.seed - b.seed || a.age - b.age);
    const actual = Array.from(await gpu.readParticles()).sort((a, b) => a.seed - b.seed || a.age - b.age);
    expect(actual).toHaveLength(reference.length);
    expect(actual.length).toBeGreaterThan(47);

    for (let index = 0; index < reference.length; index++) {
      const expected = reference[index]!;
      const observed = actual[index]!;
      expect([observed.seed, observed.color, observed.depth]).toEqual([expected.seed, expected.color, expected.depth]);

      for (let axis = 0; axis < 3; axis++) {
        // WGSL permits 2^-11 absolute sin/cos error. These bounded speeds, radii and
        // 0.5s integration amplify it by less than two, plus f32 rounding.
        expect(Math.abs(observed.position[axis]! - expected.position[axis]!)).toBeLessThan(0.001);
        expect(Math.abs(observed.velocity[axis]! - expected.velocity[axis]!)).toBeLessThan(0.001);
      }
    }

    expect(await backend.device.popErrorScope()).toBeNull();
  } finally {
    cpu.destroy();
    gpu.destroy();
    backend.destroy();
  }
});

test('large time steps keep GPU sub-emission generations alive until their actual final expiry', async () => {
  const backend = await createWebGpuTestBackend(16);
  const particles = new ParticleSystem3D({
    capacity: 8,
    execution: 'gpu',
    lifetime: 0.01,
    subEmission: { trigger: 'death', count: 1, maxDepth: 2, lifetime: 0.01 },
  });

  try {
    particles.prepareSpatial(backend);
    particles.emit(1);
    particles.update(0);

    for (const depth of [1, 2]) {
      particles.update(1);
      expect(particles.hasParticles).toBe(true);
      expect((await particles.readParticles()).map(particle => particle.depth)).toEqual([depth]);
    }

    particles.update(1);
    expect(particles.hasParticles).toBe(false);
    expect(await particles.readDiagnostics()).toMatchObject({ alive: 0, free: 8 });
  } finally {
    particles.destroy();
    backend.destroy();
  }
});

test('kill colliders stop traversal before later contacts can mutate inherited child snapshots', async () => {
  const backend = await createWebGpuTestBackend(16);
  const colliders = new ParticleColliders3D();
  colliders.addPlane({ x: 0, y: 1, z: 0 }, 0, { response: 'kill' });
  colliders.addPlane({ x: 0, y: -1, z: 0 }, -3);
  const settings = {
    capacity: 8,
    lifetime: 5,
    colliders,
    subEmission: { trigger: 'death' as const, count: 1, maxDepth: 1, lifetime: 2, speed: 0, inheritVelocity: 1 },
  };
  const cpu = new ParticleSystem3D({ ...settings, execution: 'cpu' });
  const gpu = new ParticleSystem3D({ ...settings, execution: 'gpu' });

  try {
    gpu.prepareSpatial(backend);

    for (const particles of [cpu, gpu]) {
      particles.emit(1, { position: { x: 1, y: 0.5, z: 2 }, velocity: { x: 0, y: -2, z: 0 } });
      particles.update(0);
      particles.update(0.5);
    }

    const expected = await cpu.readParticles();
    const actual = await gpu.readParticles();
    expect(actual).toHaveLength(1);
    expect(actual[0]!.position).toEqual(expected[0]!.position);
    expect(actual[0]!.velocity).toEqual(expected[0]!.velocity);
  } finally {
    cpu.destroy();
    gpu.destroy();
    backend.destroy();
  }
});

test('mutable morph controls normalize identically before CPU and GPU execution', async () => {
  const backend = await createWebGpuTestBackend(16);
  backend.device.pushErrorScope('validation');
  const source = new ParticleShape3D(new Float32Array([1, 2, 3, -1, -2, -3]));
  const target = new ParticleShape3D(new Float32Array([4, 5, 6, -4, -5, -6]));
  const morph = new MorphToShape3D(new ShapeCorrespondence3D(source, target), { progress: 0.5 });
  const cpu = new ParticleSystem3D({ capacity: 8, execution: 'cpu', morph, lifetime: 10 });
  const gpu = new ParticleSystem3D({ capacity: 8, execution: 'gpu', morph, lifetime: 10 });

  try {
    gpu.prepareSpatial(backend);
    cpu.emit(4, { seed: 2 });
    gpu.emit(4, { seed: 2 });
    cpu.update(0);
    gpu.update(0);

    for (const progress of [NaN, -2, 4, null]) {
      morph.progress = progress;
      morph.duration = Infinity;
      morph.stagger = -1;
      morph.dispersion = NaN;
      morph.sourceOffset.x = Infinity;
      morph.targetOffset.y = NaN;
      cpu.update(0.1);
      gpu.update(0.1);
      const reference = Array.from(await cpu.readParticles()).sort((a, b) => a.seed - b.seed);
      const actual = Array.from(await gpu.readParticles()).sort((a, b) => a.seed - b.seed);
      expect(actual).toHaveLength(4);

      for (let index = 0; index < actual.length; index++) {
        for (let axis = 0; axis < 3; axis++) {
          expect(actual[index]!.position[axis]).toBeCloseTo(reference[index]!.position[axis]!, 5);
        }
      }
    }

    expect(await backend.device.popErrorScope()).toBeNull();
  } finally {
    cpu.destroy();
    gpu.destroy();
    backend.destroy();
  }
});

test('diagnostic counter wrap is explicit and observations account for download bytes', async () => {
  const backend = await createWebGpuTestBackend(16);
  backend.device.pushErrorScope('validation');
  const particles = new ParticleSystem3D({ capacity: 8, execution: 'gpu' });

  try {
    particles.initialize(backend);
    backend.device.queue.writeBuffer(particles.gpuPopulation!.arena, 16, new Uint32Array([0xfffffffe]));
    const downloads = backend.stats.downloadBytes;
    particles.emit(3);
    particles.update(0);
    expect(backend.stats.downloadBytes).toBe(downloads);
    expect(await particles.readDiagnostics()).toMatchObject({ alive: 3, born: 1, counterOverflowed: true });
    expect(backend.stats.downloadBytes - downloads).toBe(128);
    particles.clearParticles();
    expect(await particles.readDiagnostics()).toMatchObject({ alive: 0, born: 0, counterOverflowed: false });
    expect(await backend.device.popErrorScope()).toBeNull();
  } finally {
    particles.destroy();
    backend.destroy();
  }
});

test('real device loss releases checkpoints and rejects reinitialization before allocation', async ({ onTestFinished }) => {
  const backend = await createWebGpuTestBackend(16);
  const baseline = backend.resourceAccounting.liveBytes;
  const particles = new ParticleSystem3D({ capacity: 8, execution: 'gpu' });
  const dormant = new ParticleSystem3D({ capacity: 16, execution: 'gpu' });

  onTestFinished(() => {
    particles.destroy();
    dormant.destroy();
    backend.destroy();
  });

  particles.initialize(backend);
  particles.emit(2);
  particles.update(0);
  const checkpoint = particles.captureCheckpoint();
  const device = backend.device;
  // Capture submits its own buffer copies. Finish those as well as the simulation before inducing loss.
  await device.queue.onSubmittedWorkDone();
  particles.emit(1);
  expect(() => particles.captureCheckpoint()).toThrow('pending');
  expect(checkpoint.destroyed).toBe(false);

  const lost = vi.fn();
  backend.onDeviceLost.add(lost);
  device.destroy();
  // The backend subscribed during initialization and dispatches synchronously from device.lost.
  const info = await device.lost;
  expect(info.reason).toBe('destroyed');
  expect(lost).toHaveBeenCalledExactlyOnceWith(info);
  expect(backend.deviceLost).toBe(true);
  expect(checkpoint.destroyed).toBe(true);
  expect(particles.hasParticles).toBe(false);
  expect(particles.gpuPopulation).toBeNull();
  expect(backend.resourceAccounting.liveBytes).toBe(baseline);

  const allocate = vi.spyOn(backend.resourceAccounting, 'allocate');
  onTestFinished(() => {
    allocate.mockRestore();
  });
  expect(() => particles.initialize(backend)).toThrow('lost');
  expect(() => dormant.initialize(backend)).toThrow('lost');
  expect(allocate).not.toHaveBeenCalled();
  expect(backend.resourceAccounting.liveBytes).toBe(baseline);
});

test('destroying a spatial population rejects pending readback and frees staging buffers', async ({ onTestFinished }) => {
  const backend = await createWebGpuTestBackend(16);
  const baseline = backend.resourceAccounting.liveBytes;
  const particles = new ParticleSystem3D({ capacity: 8, execution: 'gpu' });

  onTestFinished(() => {
    particles.destroy();
    backend.destroy();
  });

  particles.initialize(backend);
  const pending = particles.readParticles();
  // No yield between submitting the maps and retiring their owner.
  particles.destroy();
  const withStaging = backend.resourceAccounting.liveBytes;
  await expect(pending).rejects.toThrow('unavailable');
  expect(withStaging).toBeGreaterThan(baseline);
  expect(backend.resourceAccounting.liveBytes).toBe(baseline);
});
