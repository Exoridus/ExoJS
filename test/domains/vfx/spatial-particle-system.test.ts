import { Node3D } from '@codexo/exojs/rendering/3d';
import { describe, expect, test, vi } from 'vitest';

import { ParticleColliders3D } from '../../../src/vfx/3d/collision/ParticleColliders3D';
import { MorphToShape3D } from '../../../src/vfx/3d/MorphToShape3D';
import { ParticleShape3D } from '../../../src/vfx/3d/ParticleShape3D';
import { ParticleSystem3D } from '../../../src/vfx/3d/ParticleSystem3D';
import { ShapeCorrespondence3D } from '../../../src/vfx/3d/ShapeCorrespondence3D';

const mapping = () => new ShapeCorrespondence3D(new ParticleShape3D([0, 0, 0]), new ParticleShape3D([7, 9, 11]));

// These tests qualify host orchestration and the portable numerical reference. Native GPU
// rendering, allocation and recovery are independently exercised in browser qualification.
describe('spatial particle population lifecycle', () => {
  test('accepts bounded over-capacity bursts and reports every unavailable slot without looping over requests', async () => {
    const particles = new ParticleSystem3D({ capacity: 2, execution: 'cpu', seed: 7 });
    particles.emit(0xffffffff);
    expect(() => particles.emit(1)).toThrow('bounded');
    particles.update(0);
    expect(particles.activeCount).toBe(2);
    expect((await particles.readParticles()).map(value => value.seed)).toEqual([7, 8]);
    expect(await particles.readDiagnostics()).toMatchObject({ born: 2, droppedAllocations: 0xffffffff - 2 });
    particles.clearParticles();
    particles.emit(1);
    particles.update(0);
    expect((await particles.readParticles())[0]?.seed).toBe(6);
    expect(() => particles.emit(0x100000000)).toThrow();
    particles.destroy();
  });

  test('an invalid emission preserves fractional quality and the pending command sequence', async () => {
    const particles = new ParticleSystem3D({ capacity: 4, execution: 'cpu', seed: 19 });
    particles.quality = 0.5;
    particles.emit(1);
    expect(() => particles.emit(1, { lifetime: -1 })).toThrow();
    particles.emit(1);
    particles.update(0);
    expect((await particles.readParticles()).map(value => value.seed)).toEqual([19]);
    particles.destroy();
  });

  test.each(['forces', 'morph', 'colliders'] as const)('offscreen auto fallback replays original %s settings', async mode => {
    const colliders = new ParticleColliders3D();
    const morph = new MorphToShape3D(mapping(), { progress: 0 });
    const options = { capacity: 4096, lifetime: 100, colliders, ...(mode === 'morph' ? { morph } : {}) };
    const queued = new ParticleSystem3D({ ...options, execution: 'auto' });
    const reference = new ParticleSystem3D({ ...options, execution: 'cpu' });
    queued.emit(1);
    reference.emit(1);

    for (let frame = 0; frame < 65; frame++) {
      if (mode === 'forces') {
        queued.acceleration.set(frame % 3, 1 - (frame % 5), frame / 10);
        reference.acceleration.copy(queued.acceleration);
        queued.drag = reference.drag = (frame % 7) / 3;
      } else if (mode === 'morph') {
        morph.progress = frame / 63;
        morph.sourceOffset.set(frame / 4, 0, 0);
        morph.targetOffset.set(0, frame / 3, 0);

        if (frame === 64) {
          queued.setMorph(null);
          reference.setMorph(null);
        }
      } else {
        colliders.clear();

        if (frame === 1) {
          colliders.addPlane({ x: 0, y: 1, z: 0 }, 3);
        }
      }

      reference.update(1 / 60);
      queued.update(1 / 60);
    }

    expect(queued.activeCount).toBe(1);
    expect(await queued.readParticles()).toEqual(await reference.readParticles());
    expect(await queued.readDiagnostics()).toEqual(await reference.readDiagnostics());
    expect(queued.elapsed).toBeCloseTo(65 / 60, 12);
    queued.destroy();
    reference.destroy();
  });

  test('uninitialized empty and fully expired queues do not prolong effect draining', () => {
    const particles = new ParticleSystem3D({ capacity: 4096, execution: 'gpu', lifetime: 0.01 });
    particles.update(0.1);
    expect(particles.hasParticles).toBe(false);
    particles.emit(1);
    particles.update(0);
    expect(particles.hasParticles).toBe(true);
    particles.update(1);
    expect(particles.hasParticles).toBe(false);
    particles.destroy();
  });

  test('explicit GPU initialization overflow preserves the queued commands and clear releases them', () => {
    const particles = new ParticleSystem3D({ capacity: 4096, execution: 'gpu' });
    particles.emit(1);

    for (let frame = 0; frame < 64; frame++) {
      particles.update(0.01);
    }

    const elapsed = particles.elapsed;
    expect(() => particles.update(0.01)).toThrow('initialize(backend)');
    expect(particles.elapsed).toBe(elapsed);
    expect(particles.hasParticles).toBe(true);
    particles.clearParticles();
    expect(particles.hasParticles).toBe(false);
    expect(particles.elapsed).toBe(0);
    particles.destroy();
  });

  test('world-space point emission snapshots parent position, velocity and nonuniform size exactly', async () => {
    const parent = new Node3D();
    parent.position.set(10, 20, 30);
    parent.scale.set(2, 3, 4);
    const particles = new ParticleSystem3D({ capacity: 4, execution: 'cpu', simulationSpace: 'world', size: 0.5 });
    parent.addChild(particles);
    particles.emit(1, { position: { x: 1, y: 2, z: 3 }, velocity: { x: 4, y: 5, z: 6 } });
    parent.position.set(-100, -200, -300);
    particles.update(0);
    expect((await particles.readParticles())[0]).toMatchObject({ position: [12, 26, 42], velocity: [8, 15, 24], size: [1, 1.5] });
    parent.destroy();
  });

  test('world sampled geometry rejects unsupported transforms without accepting commands or resources', async () => {
    const parent = new Node3D();
    parent.scale.set(2, 1, 1);
    const particles = new ParticleSystem3D({ capacity: 2, execution: 'cpu', simulationSpace: 'world' });
    parent.addChild(particles);
    const shape = new ParticleShape3D([1, 2, 3]);
    expect(() => particles.setShape(shape)).toThrow('identity');
    expect(particles.shape).toBeNull();
    parent.scale.set(1, 1, 1);
    particles.setShape(shape);
    parent.position.x = 1;
    expect(() => particles.emit(1)).toThrow('local simulation');
    expect(particles.hasParticles).toBe(false);
    parent.position.x = 0;
    particles.emit(1);
    particles.update(0);
    expect((await particles.readParticles())[0]?.position).toEqual([1, 2, 3]);
    parent.destroy();
  });

  test('checkpoints restore owned state and seed progression while borrowed controls remain current', async () => {
    const morph = new MorphToShape3D(mapping(), { progress: 0 });
    const particles = new ParticleSystem3D({ capacity: 4, execution: 'cpu', morph, seed: 123 });
    const other = new ParticleSystem3D({ capacity: 4, execution: 'cpu' });
    particles.emit(1);
    expect(() => particles.captureCheckpoint()).toThrow('pending');
    particles.update(0);
    const state = await particles.readParticles();
    const checkpoint = particles.captureCheckpoint();
    expect(checkpoint.byteLength).toBeGreaterThan(0);
    particles.emit(1);
    particles.update(0.1);
    const next = await particles.readParticles();
    particles.restoreCheckpoint(checkpoint);
    expect(await particles.readParticles()).toEqual(state);
    particles.emit(1);
    particles.update(0.1);
    expect(await particles.readParticles()).toEqual(next);
    morph.progress = 1;
    particles.acceleration.x = 7;
    particles.restoreCheckpoint(checkpoint);
    expect(particles.morph).toBe(morph);
    expect(particles.morph?.progress).toBe(1);
    expect(particles.acceleration.x).toBe(7);
    expect(() => other.restoreCheckpoint(checkpoint)).toThrow('another population');
    checkpoint.destroy();
    checkpoint.destroy();
    expect(() => particles.restoreCheckpoint(checkpoint)).toThrow('destroyed');
    const owned = particles.captureCheckpoint();
    particles.destroy();
    expect(owned.destroyed).toBe(true);
    expect(particles.hasParticles).toBe(false);
    expect(() => particles.update(0)).toThrow('destroyed');
    particles.destroy();
    other.destroy();
  });

  test('reentrant reset destruction releases checkpoints, queued inputs and borrowed references', () => {
    const particles = new ParticleSystem3D({ capacity: 4, execution: 'cpu' });
    const checkpoint = particles.captureCheckpoint();
    const reset = vi.fn(() => particles.destroy());
    particles.onReset.add(reset);
    particles.emit(1);
    particles.clearParticles();
    expect(reset).toHaveBeenCalledOnce();
    expect(particles.destroyed).toBe(true);
    expect(checkpoint.destroyed).toBe(true);
    expect(() => particles.emit(1)).toThrow('destroyed');
  });
});

test('emission rejects non-finite f32 products atomically before publishing a command', async () => {
  const particles = new ParticleSystem3D({ capacity: 4, execution: 'cpu', seed: 41 });

  try {
    expect(() => particles.emit(1, { size: 1e20, scale: { x: 1e20, y: 1 } })).toThrow('Float32');
    particles.emit(1);
    particles.update(0);
    expect((await particles.readParticles()).map(particle => particle.seed)).toEqual([41]);
    expect(await particles.readDiagnostics()).toMatchObject({ born: 1, alive: 1, droppedAllocations: 0 });
  } finally {
    particles.destroy();
  }
});
