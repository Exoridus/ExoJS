import { Time } from '@codexo/exojs';

import { GpuParticleProgram } from '../../../src/vfx/particles/GpuParticleProgram';
import { BurstSpawn } from '../../../src/vfx/particles/modules/BurstSpawn';
import { ParticleSystem } from '../../../src/vfx/particles/ParticleSystem';
import { GpuTrailParticles } from '../../../src/vfx/particles/renderModes/GpuTrailParticles';

const options = () => ({ stages: [{ lifetime: 1 }] });

describe('GpuParticleProgram structural contract', () => {
  test('validates bounded numeric and allocation inputs before creating any device resource', () => {
    expect(() => new GpuParticleProgram({ stages: [] })).toThrow(RangeError);
    expect(() => new GpuParticleProgram({ stages: [{ lifetime: NaN }] })).toThrow(RangeError);
    expect(() => new GpuParticleProgram({ stages: [{ lifetime: 0 }] })).toThrow(RangeError);
    expect(() => new GpuParticleProgram({ stages: [{ lifetime: [2, 1] }] })).toThrow(RangeError);
    expect(() => new GpuParticleProgram({ ...options(), eventCapacity: 0 })).toThrow(RangeError);
    expect(() => new GpuParticleProgram({ ...options(), maxDepth: 17 })).toThrow(RangeError);
    expect(() => new GpuParticleProgram({ stages: [{ plane: { normalX: 0, normalY: 0, offset: 0 } }] })).toThrow(RangeError);
    expect(() => new GpuParticleProgram({ stages: [{ events: [{ on: 'death', stage: 1 }] }] })).toThrow(RangeError);
    expect(() => new GpuParticleProgram({ stages: [{ events: [{ on: 'periodic', stage: 0, interval: 0 }] }] })).toThrow(RangeError);
    expect(() => new GpuParticleProgram({ stages: [{ attributes: { unknown: 2 } }] })).toThrow(RangeError);
    expect(() => new GpuParticleProgram({ attributes: { material: 'u32' }, stages: [{ attributes: { material: -1 } }] })).toThrow(
      RangeError,
    );
    expect(
      () =>
        new GpuParticleProgram({
          attributes: { temperature: 'f32' },
          stages: [{ events: [{ on: 'death', stage: 0, inheritAttributes: ['missing' as 'temperature'] }] }],
        }),
    ).toThrow(RangeError);
  });

  test('snapshots normalized authoring data with deterministic attribute order and independent wire copies', () => {
    const stage = { velocityX: [3, 5] as [number, number], attributes: { temperature: 10, material: 0xffffffff } };
    const program = new GpuParticleProgram({ attributes: { temperature: 'f32', material: 'u32' }, stages: [stage] });
    const first = program.copyData();

    stage.velocityX[0] = 90;
    stage.attributes.temperature = 0;
    expect(program.attributeNames).toEqual(['material', 'temperature']);
    expect(program.copyData()).toEqual(first);
    new Uint8Array(first).fill(0);
    expect(new Uint8Array(program.copyData())).not.toEqual(new Uint8Array(first));
    expect(program.copyData().byteLength % 8).toBe(0);
  });

  test('rejects GPU history parameters that cannot become finite positive float32 constants', () => {
    for (const value of [0, -1, NaN, Infinity, 1e300, 1e-300]) {
      expect(() => new GpuTrailParticles({ width: value })).toThrow(RangeError);
      expect(() => new GpuTrailParticles({ interval: value })).toThrow(RangeError);
    }

    expect(() => new GpuTrailParticles({ width: 1e16 })).toThrow(RangeError);
    const mode = new GpuTrailParticles({ width: 4, interval: 1 / 60 });

    expect(mode.gpuTrail).toEqual({ points: 8, width: 4, interval: 1 / 60, detach: false });
    mode.destroy();
  });

  test('rejects host mutation and CPU strategy while retaining bounded pre-attachment GPU commands', () => {
    const gpuProgram = new GpuParticleProgram(options());

    expect(() => new ParticleSystem({ gpuProgram, simulation: 'cpu' })).toThrow('requires');
    const system = new ParticleSystem({ gpuProgram, capacity: 4 });

    try {
      expect(() => system.emit()).toThrow('host');
      expect(() => system.addSpawnModule(new BurstSpawn({ schedule: [{ time: 0, count: 1 }] }))).toThrow('host');
      expect(() => system.emitGpu(-1)).toThrow(RangeError);
      expect(() => system.emitGpu(1, { stage: 1 })).toThrow(RangeError);
      expect(() => system.emitGpu(1, { x: Infinity })).toThrow(RangeError);
      expect(system.emitGpu(4)).toBe(system);
      expect(() => system.emitGpu(1)).toThrow('budget');
      system.update(Time.seconds(0));
      expect(system.populationOwnership).toBe('device');
      expect(system.gpuPopulation).toBeNull();
      expect(system._storage.capacity).toBe(1);
      system.clearParticles();
      expect(system.emitGpu(4)).toBe(system);
    } finally {
      system.destroy();
    }
  });
});
