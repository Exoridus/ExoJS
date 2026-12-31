import { Vector3 } from '@codexo/exojs/math';

import { ParticleColliders3D } from '../../../src/vfx/3d/collision/ParticleColliders3D';
import {
  CpuParticlePopulation3D,
  normalizeParticleSubEmission3D,
  type ParticleSimulation3D,
} from '../../../src/vfx/3d/CpuParticlePopulation3D';
import { MorphToShape3D } from '../../../src/vfx/3d/MorphToShape3D';
import { ParticleShape3D } from '../../../src/vfx/3d/ParticleShape3D';
import { hashParticle3D, particleCommandWords3D } from '../../../src/vfx/3d/particleState3D';
import { ShapeCorrespondence3D } from '../../../src/vfx/3d/ShapeCorrespondence3D';

interface Emission {
  readonly count: number;
  readonly seed?: number;
  readonly emitter?: number;
  readonly color?: number;
  readonly position?: readonly [number, number, number];
  readonly velocity?: readonly [number, number, number];
  readonly life?: number;
  readonly radius?: number;
  readonly spread?: number;
}

const commands = (...emissions: Emission[]): Uint32Array => {
  const words = new Uint32Array(emissions.length * particleCommandWords3D);
  const floats = new Float32Array(words.buffer);
  let prefix = 0;

  emissions.forEach((emission, index) => {
    const offset = index * particleCommandWords3D;
    floats.set(emission.position ?? [0, 0, 0], offset);
    words[offset + 3] = emission.count;
    floats.set(emission.velocity ?? [0, 0, 0], offset + 4);
    floats[offset + 7] = emission.life ?? 1;
    floats[offset + 8] = 0.1;
    floats[offset + 9] = 0.2;
    floats[offset + 10] = 0.4;
    floats[offset + 11] = 2;
    words[offset + 12] = emission.color ?? 0xffffffff;
    words[offset + 13] = emission.seed ?? 0;
    words[offset + 14] = emission.emitter ?? 0;
    words[offset + 15] = prefix;
    floats[offset + 16] = emission.radius ?? 0;
    floats[offset + 17] = emission.spread ?? 0;
    prefix += emission.count;
  });

  return words;
};

const settings = (overrides: Partial<ParticleSimulation3D> = {}): ParticleSimulation3D => ({
  acceleration: new Vector3(),
  drag: 0,
  colliders: null,
  collisionRadius: 0,
  shape: null,
  morph: null,
  subEmission: null,
  ...overrides,
});

const noCommands = new Uint32Array();

const assertPartition = (population: CpuParticlePopulation3D): void => {
  const live = Array.from(population.alive.slice(0, population.count));
  const free = Array.from(population.free.slice(0, population.freeCount));
  expect(new Set([...live, ...free]).size).toBe(population.capacity);
  expect(live.length + free.length).toBe(population.capacity);

  for (const slot of live) {
    expect(population.floats[7 * population.capacity + slot]).toBeGreaterThan(0);
  }

  for (const slot of free) {
    expect(population.floats[7 * population.capacity + slot]).toBe(0);
  }
};

describe('CpuParticlePopulation3D dense/free lifecycle', () => {
  test('shared command prefixes preserve emitter identity, bound allocation and retain all sixteen columns', () => {
    const population = new CpuParticlePopulation3D(4, 2);
    population.step(
      0,
      commands({ count: 2, seed: 10, emitter: 4, color: 0xff0000ff }, { count: 5, seed: 20, emitter: 5, color: 0xff00ff00 }),
      2,
      settings(),
    );
    const samples = population.readState();
    expect(samples.map(particle => particle.seed)).toEqual([10, 11, 20, 21]);
    expect(samples.map(particle => particle.emitterId)).toEqual([4, 4, 5, 5]);
    expect(samples.map(particle => particle.color)).toEqual([0xff0000ff, 0xff0000ff, 0xff00ff00, 0xff00ff00]);
    expect(samples.every(particle => particle.generation === 1 && particle.depth === 0)).toBe(true);
    expect(population.stats.droppedAllocations).toBe(3);
    expect(population.stats.born).toBe(4);
    expect(population.stats.stateBytes).toBe(4 * 72 + 2 * 64);
    assertPartition(population);
  });

  test('semi-implicit integration matches a separate scalar acceleration and exponential drag reference', () => {
    const population = new CpuParticlePopulation3D(4, 0);
    const config = settings({ acceleration: new Vector3(0, -9.8, 0), drag: 0.7 });
    population.step(0, commands({ count: 1, position: [3, 4, 5], velocity: [1, 2, -3] }), 1, config);
    population.step(0.25, noCommands, 0, config);
    const particle = population.readState()[0]!;
    const damping = Math.exp(-0.7 * 0.25);
    const expectedVelocity = [damping, (2 - 9.8 * 0.25) * damping, -3 * damping];

    expectedVelocity.forEach((velocity, axis) => {
      expect(particle.velocity[axis]).toBeCloseTo(velocity, 6);
      expect(particle.position[axis]).toBeCloseTo(3 + axis + velocity * 0.25, 6);
    });

    expect(particle.age).toBe(0.25);
    expect(particle.rotation).toBeCloseTo(0.9, 6);
    assertPartition(population);
  });

  test('expiration clips motion to remaining lifetime and snapshots a parent before reusing its slot', () => {
    const population = new CpuParticlePopulation3D(1, 1);
    const config = settings({
      subEmission: normalizeParticleSubEmission3D({ trigger: 'death', count: 1, maxDepth: 2, lifetime: 4, speed: 0, inheritVelocity: 1 }),
    });
    population.step(
      0,
      commands({ count: 1, seed: 27, position: [0, 2, 0], velocity: [2, 0, 0], color: 0x804020ff, emitter: 7 }),
      1,
      config,
    );
    population.step(2, noCommands, 0, config);
    const child = population.readState()[0]!;
    expect(child.position).toEqual([2, 2, 0]);
    expect(child.velocity).toEqual([2, 0, 0]);
    expect(child.age).toBe(0);
    expect(child.lifetime).toBe(4);
    expect(child.color).toBe(0x804020ff);
    expect(child.emitterId).toBe(7);
    expect(child.generation).toBe(2);
    expect(child.depth).toBe(1);
    expect(child.seed).toBe(hashParticle3D(27 ^ 0x9e3779b9 ^ 2));
    population.step(5, noCommands, 0, config);
    expect(population.readState()[0]?.depth).toBe(2);
    population.step(5, noCommands, 0, config);
    expect(population.count).toBe(0);
    expect(population.stats.born).toBe(3);
    expect(population.stats.died).toBe(3);
    assertPartition(population);
  });

  test('queue overflow, allocation overflow and recursion are independently bounded and counted', () => {
    const population = new CpuParticlePopulation3D(3, 1);
    const config = settings({ subEmission: normalizeParticleSubEmission3D({ trigger: 'death', count: 4 }) });
    population.step(0, commands({ count: 3 }), 1, config);
    population.step(2, noCommands, 0, config);
    expect(population.count).toBe(3);
    expect(population.stats.events).toBe(3);
    expect(population.stats.droppedEvents).toBe(2);
    expect(population.stats.droppedAllocations).toBe(1);
    expect(population.stats.died).toBe(3);
    expect(population.stats.born).toBe(6);
    expect(population.readState().every(particle => particle.depth === 1)).toBe(true);
    population.step(1, noCommands, 0, config);
    expect(population.count).toBe(0);
    expect(population.stats.events).toBe(0);
    assertPartition(population);
  });

  test('periodic crossing processing caps at eight, preserves unique child identities and reports every dropped event', () => {
    const population = new CpuParticlePopulation3D(32, 3);
    const config = settings({
      subEmission: normalizeParticleSubEmission3D({ trigger: 'periodic', count: 2, interval: 0.1, lifetime: 10 }),
    });
    population.step(0, commands({ count: 1, life: 100, seed: 45 }), 1, config);
    population.step(1.7, noCommands, 0, config);
    expect(population.stats.events).toBe(8);
    expect(population.stats.droppedEvents).toBe(14);
    const children = population.readState().filter(particle => particle.depth === 1);
    expect(children).toHaveLength(6);
    expect(new Set(children.map(particle => particle.seed)).size).toBe(6);
    expect(children.map(particle => particle.seed)).toEqual(
      Array.from({ length: 6 }, (_, index) => hashParticle3D(45 ^ Math.imul(index + 1, 0x9e3779b9) ^ 2)),
    );
    population.step(0, noCommands, 0, config);
    expect(population.stats.events).toBe(0);
    expect(population.stats.droppedEvents).toBe(14);
    assertPartition(population);
  });

  test('collision-generated children inherit resolved contact position and reflected velocity', () => {
    const colliders = new ParticleColliders3D();
    colliders.addPlane(new Vector3(0, 1, 0), 0, { restitution: 1 });
    const population = new CpuParticlePopulation3D(4, 4);
    const config = settings({
      colliders,
      subEmission: normalizeParticleSubEmission3D({ trigger: 'collision', count: 1, speed: 0, inheritVelocity: 1 }),
    });
    population.step(0, commands({ count: 1, position: [0, 1, 0], velocity: [0, -4, 0], life: 10 }), 1, config);
    population.step(0.5, noCommands, 0, config);
    expect(population.stats.collisions).toBe(1);
    expect(population.count).toBe(2);

    for (const particle of population.readState()) {
      expect(particle.position).toEqual([0, 0, 0]);
      expect(particle.velocity).toEqual([0, 4, 0]);
    }

    assertPartition(population);
  });

  test('shape identity and reversible morph positions survive sparse slot ownership without optional Z promotion', () => {
    const source = new ParticleShape3D([0, 1, 2, 3, 4, 5], [0xff0000ff, 0xff00ff00]);
    const target = new ParticleShape3D([10, 11, 12, 13, 14, 15], [0xffff0000, 0xffffffff]);
    const morph = new MorphToShape3D(new ShapeCorrespondence3D(source, target, { strategy: 'index' }), { progress: 0 });
    const population = new CpuParticlePopulation3D(16, 0);
    const config = settings({ shape: source, morph });
    population.step(0, commands({ count: 2, seed: 100, position: [90, 90, 90], velocity: [30, 30, 30], life: 10 }), 1, config);
    expect(population.readState().map(particle => particle.position)).toEqual([
      [0, 1, 2],
      [3, 4, 5],
    ]);
    morph.progress = 1;
    population.step(0.1, noCommands, 0, config);
    expect(population.readState().map(particle => particle.position)).toEqual([
      [10, 11, 12],
      [13, 14, 15],
    ]);
    expect(population.readState().every(particle => particle.velocity.every(value => value === 0))).toBe(true);
    morph.progress = 0;
    population.step(0, noCommands, 0, config);
    expect(population.readState().map(particle => particle.color)).toEqual([0xff0000ff, 0xff00ff00]);
    assertPartition(population);
  });

  test('seeded radius and isotropic spread replay, while clear resets generations, state and event history', () => {
    const a = new CpuParticlePopulation3D(128, 4);
    const b = new CpuParticlePopulation3D(128, 4);
    const emission = commands({ count: 128, seed: 0xffffffc0, radius: 3, spread: 5 });

    for (const population of [a, b]) {
      population.step(0, emission, 1, settings());
    }

    expect(a.state).toEqual(b.state);

    for (const particle of a.readState()) {
      expect(Math.hypot(...particle.position)).toBeLessThanOrEqual(3.000001);
      expect(Math.hypot(...particle.velocity)).toBeCloseTo(5, 5);
    }

    a.clear();
    expect(a.count).toBe(0);
    expect(a.stats.step).toBe(0);
    expect(a.state.every(value => value === 0)).toBe(true);
    a.step(0, emission, 1, settings());
    expect(a.state).toEqual(b.state);
    assertPartition(a);
  });

  test('active morphs supersede shape spawning, while empty morphs preserve the shape and velocity', () => {
    const shape = new ParticleShape3D([1, 2, 3], [0xff112233]);
    const morphShape = new ParticleShape3D([7, 8, 9], [0xff445566]);
    const morph = new MorphToShape3D(new ShapeCorrespondence3D(morphShape, morphShape), { progress: 0, blendColors: false });
    const population = new CpuParticlePopulation3D(2, 0);
    const emission = commands({ count: 1, position: [10, 20, 30], velocity: [3, 4, 5], color: 0x80aabbcc });
    population.step(0, emission, 1, settings({ shape, morph }));
    expect(population.readState()[0]).toMatchObject({ position: [7, 8, 9], velocity: [0, 0, 0], color: 0x80aabbcc });
    population.clear();
    const empty = new ParticleShape3D([]);
    const emptyMorph = new MorphToShape3D(new ShapeCorrespondence3D(empty, empty));
    population.step(0, emission, 1, settings({ shape, morph: emptyMorph }));
    expect(population.readState()[0]).toMatchObject({ position: [11, 22, 33], velocity: [3, 4, 5], color: 0xff112233 });
    population.step(0.1, noCommands, 0, settings({ shape, morph: emptyMorph }));
    expect(population.readState()[0]?.position[0]).toBeCloseTo(11.3, 5);
  });

  test('invalid commands and malformed rules fail before state mutation', () => {
    const population = new CpuParticlePopulation3D(4, 4);
    const emission = commands({ count: 1 });
    emission[15] = 1;
    expect(() => population.step(0, emission, 1, settings())).toThrow(RangeError);
    expect(() => population.step(-1, noCommands, 0, settings())).toThrow(RangeError);
    expect(population.stats.step).toBe(0);
    expect(population.state.every(value => value === 0)).toBe(true);
    expect(() => normalizeParticleSubEmission3D({ trigger: 'death', count: 1000 })).toThrow(RangeError);
    expect(() => normalizeParticleSubEmission3D({ trigger: 'death', count: 1, maxDepth: 5 })).toThrow(RangeError);
    expect(() => normalizeParticleSubEmission3D({ trigger: 'periodic', count: 1, interval: 0 })).toThrow(RangeError);
    assertPartition(population);
  });

  test('owned checkpoints replay slot reuse, seeded children and counters exactly on repeated restoration', () => {
    const population = new CpuParticlePopulation3D(16, 8);
    const config = settings({
      acceleration: new Vector3(0, -2, 0),
      drag: 0.1,
      subEmission: normalizeParticleSubEmission3D({ trigger: 'death', count: 2, maxDepth: 2, lifetime: 0.25, inheritVelocity: 0.5 }),
    });
    population.step(0, commands({ count: 3, seed: 39, radius: 2, spread: 3, life: 0.5 }), 1, config);
    population.step(0.25, noCommands, 0, config);
    const checkpoint = population.capture();
    const expectedState = checkpoint.state.slice();
    population.step(0.25, noCommands, 0, config);
    const first = population.capture();
    expect(checkpoint.state).toEqual(expectedState);

    for (let replay = 0; replay < 3; replay++) {
      population.restore(checkpoint);
      population.step(0.25, noCommands, 0, config);
      expect(population.capture()).toEqual(first);
      assertPartition(population);
    }

    population.restore(checkpoint);
    checkpoint.state.fill(0);
    checkpoint.alive.fill(0);
    checkpoint.free.fill(0);
    expect(population.state).toEqual(expectedState);
    assertPartition(population);
  });

  test('checkpoint validation rejects malformed partitions and incompatible capacity without partial restoration', () => {
    const population = new CpuParticlePopulation3D(4, 2);
    population.step(0, commands({ count: 2 }), 1, settings());
    const before = population.capture();
    const invalid = population.capture();
    invalid.free[0] = invalid.alive[0]!;
    expect(() => population.restore(invalid)).toThrow(RangeError);
    expect(population.capture()).toEqual(before);
    const invalidAge = population.capture();
    const floats = new Float32Array(invalidAge.state.buffer, invalidAge.state.byteOffset, invalidAge.state.length);
    floats[3 * population.capacity + invalidAge.alive[0]!] = Infinity;
    expect(() => population.restore(invalidAge)).toThrow(RangeError);
    expect(population.capture()).toEqual(before);
    expect(() => new CpuParticlePopulation3D(8, 2).restore(before)).toThrow(RangeError);
    const invalidCount = { ...before, count: before.count - 1 };
    expect(() => population.restore(invalidCount)).toThrow(RangeError);
    expect(population.capture()).toEqual(before);
  });

  test('diagnostic overflow becomes sticky at the JS exact-integer limit and survives checkpoints', () => {
    const population = new CpuParticlePopulation3D(2, 0);
    population.stats.born = Number.MAX_SAFE_INTEGER - 1;
    population.step(0, commands({ count: 1 }), 1, settings());
    expect(population.stats.born).toBe(Number.MAX_SAFE_INTEGER);
    expect(population.stats.counterOverflowed).toBe(false);
    population.step(0, commands({ count: 1 }), 1, settings());
    expect(population.stats.born).toBe(Number.MAX_SAFE_INTEGER + 1);
    expect(population.stats.counterOverflowed).toBe(true);
    const checkpoint = population.capture();
    population.clear();
    expect(population.stats.counterOverflowed).toBe(false);
    population.restore(checkpoint);
    expect(population.stats.counterOverflowed).toBe(true);
    population.step(2, noCommands, 0, settings());
    expect(population.stats.counterOverflowed).toBe(true);
    expect(population.count).toBe(0);
    expect(() => population.restore({ ...checkpoint, stats: { ...checkpoint.stats, counterOverflowed: false } })).toThrow(RangeError);
    expect(() => population.restore({ ...checkpoint, stats: { ...checkpoint.stats, counterOverflowed: undefined! } })).toThrow(RangeError);
  });
});
