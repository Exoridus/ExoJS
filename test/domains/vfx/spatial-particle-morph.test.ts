import { Vector3 } from '@codexo/exojs/math';

import { MorphToShape3D } from '../../../src/vfx/3d/MorphToShape3D';
import { ParticleShape3D } from '../../../src/vfx/3d/ParticleShape3D';
import { ShapeCorrespondence3D } from '../../../src/vfx/3d/ShapeCorrespondence3D';

const independentHash = (input: number): number => {
  let word = BigInt(input >>> 0);
  word = BigInt.asUintN(32, (word ^ (word >> 16n)) * 0x7feb352dn);
  word = BigInt.asUintN(32, (word ^ (word >> 15n)) * 0x846ca68bn);
  word ^= word >> 16n;

  return Number(word >> 8n) / 16777215;
};

const mapping = (): ShapeCorrespondence3D =>
  new ShapeCorrespondence3D(
    new ParticleShape3D([0, 0, 0, 10, 20, 30], [0x801e14ff, 0xffffffff]),
    new ParticleShape3D([100, 40, -20, 110, 60, 10], [0xff5a5046, 0xff000000]),
    { strategy: 'index' },
  );

describe('ShapeCorrespondence3D', () => {
  test('Morton order recovers translated neighborhoods despite reversed XYZ input order', () => {
    const source = new ParticleShape3D([0, 0, 0, 1, 0, 0, 0, 1, 0, 1, 1, 0, 0, 0, 1, 1, 0, 1, 0, 1, 1, 1, 1, 1]);
    const target = new ParticleShape3D([11, 21, 31, 10, 21, 31, 11, 20, 31, 10, 20, 31, 11, 21, 30, 10, 21, 30, 11, 20, 30, 10, 20, 30]);
    const correspondence = new ShapeCorrespondence3D(source, target);

    for (let index = 0; index < correspondence.count; index++) {
      expect(correspondence.target.getX(index) - correspondence.source.getX(index)).toBe(10);
      expect(correspondence.target.getY(index) - correspondence.source.getY(index)).toBe(20);
      expect(correspondence.target.getZ(index) - correspondence.source.getZ(index)).toBe(30);
    }
  });

  test('unequal counts repeat evenly, ties retain identity, and color/normal samples follow their pair', () => {
    const source = new ParticleShape3D([0, 0, 0, 0, 0, 0], [1, 2], [0, 1, 0, 0, -1, 0]);
    const target = ParticleShape3D.fromLine(new Vector3(), new Vector3(1, 2, 3), { count: 5 });
    const correspondence = new ShapeCorrespondence3D(source, target);
    expect(Array.from(correspondence.copySourceIndices())).toEqual([0, 0, 1, 1, 1]);
    expect(Array.from(correspondence.source.copyColors())).toEqual([1, 1, 2, 2, 2]);
    expect(correspondence.source.getNormal(2)).toEqual(new Vector3(0, -1, 0));
    expect(new ShapeCorrespondence3D(source, new ParticleShape3D([])).count).toBe(0);
  });

  test('shuffle is a seeded bijection and cached mappings restore without changing source data', () => {
    const shape = ParticleShape3D.fromSphere(2, { count: 128, seed: 1 });
    const a = new ShapeCorrespondence3D(shape, shape, { strategy: 'shuffle', seed: 44 });
    const b = new ShapeCorrespondence3D(shape, shape, { strategy: 'shuffle', seed: 44 });
    expect(a.copyTargetIndices()).toEqual(b.copyTargetIndices());
    expect(new Set(a.copyTargetIndices()).size).toBe(shape.count);
    expect(a.copyTargetIndices()).not.toEqual(
      new ShapeCorrespondence3D(shape, shape, { strategy: 'shuffle', seed: 45 }).copyTargetIndices(),
    );
    const cached = JSON.parse(JSON.stringify(a));
    const restored = ShapeCorrespondence3D.fromJSON(shape, shape, cached);
    cached.targetIndices.fill(0);
    expect(restored.target.copyPositions()).toEqual(a.target.copyPositions());
    expect(restored.source.copyPositions()).toEqual(shape.copyPositions());
    expect(() => ShapeCorrespondence3D.fromJSON(new ParticleShape3D([]), shape, a.toJSON())).toThrow(TypeError);
    expect(() => new ShapeCorrespondence3D(shape, shape, { mapping: { source: [0], target: [128] } })).toThrow(RangeError);
  });
});

describe('MorphToShape3D independent numerical references', () => {
  test('exact endpoints survive offsets, scatter, interruptions, reversal and large stable uint32 seeds', () => {
    const morph = new MorphToShape3D(mapping(), { dispersion: 200, seed: 37 });
    morph.sourceOffset.set(-10, 5, 2);
    morph.targetOffset.set(30, -5, 1);
    const point = new Vector3();
    expect(morph.sample(0, 0, point)).toEqual(new Vector3(-10, 5, 2));
    expect(morph.sample(0, 1, point)).toEqual(new Vector3(130, 35, -19));
    expect(morph.sample(0xffffffff, 1, point)).toEqual(new Vector3(140, 55, 11));
    const halfway = morph.sample(0xffffffff, 0.4, point).clone();
    morph.sample(0xffffffff, 0.8, point);
    expect(morph.sample(0xffffffff, 0.4, point)).toEqual(halfway);
    expect(morph.sample(0, 0, point)).toEqual(new Vector3(-10, 5, 2));
    expect(morph.sampleColor(0, 0)).toBe(0x801e14ff);
    expect(morph.sampleColor(0, 1)).toBe(0xff5a5046);
  });

  test('all three axes match independent bigint wrapping, smoothstep and unsmoothed scatter arc', () => {
    const morph = new MorphToShape3D(mapping(), { dispersion: 40, seed: 0xffffffff });
    const identity = 12345678;
    const seed = identity ^ 0xffffffff;
    const progress = 0.25;
    const smooth = 3 * progress ** 2 - 2 * progress ** 3;
    const arc = 4 * progress * (1 - progress) * 40;
    const point = morph.sample(identity, progress, new Vector3());
    expect(point.x).toBeCloseTo(100 * smooth + (2 * independentHash(seed) - 1) * arc, 12);
    expect(point.y).toBeCloseTo(40 * smooth + (2 * independentHash(seed ^ 0x9e3779b9) - 1) * arc, 12);
    expect(point.z).toBeCloseTo(-20 * smooth + (2 * independentHash(seed ^ 0x85ebca6b) - 1) * arc, 12);
  });

  test('reconstruction preserves tiny targets after very large source coordinates', () => {
    const source = new ParticleShape3D([1e30, -1e30, 1e-30]);
    const target = new ParticleShape3D([1, -0.5, -1e30]);
    const morph = new MorphToShape3D(new ShapeCorrespondence3D(source, target), { dispersion: 1e20 });
    expect(morph.sample(0, 0, new Vector3())).toEqual(source.getPosition(0));
    expect(morph.sample(0, 1, new Vector3())).toEqual(target.getPosition(0));
    expect(morph.sample(0, 0, new Vector3())).toEqual(source.getPosition(0));
  });

  test('age-driven timing uses seeded seconds, while explicit progress is independent of stagger and history', () => {
    const morph = new MorphToShape3D(mapping(), { duration: 2, stagger: 0.3, seed: 4 });
    const expected = (0.75 - independentHash(17 ^ 4 ^ 0x68bc21eb) * 0.3) / 2;
    expect(morph.progressAt(17, 0.75)).toBe(expected);
    expect(morph.progressAt(17, 0.75, 0.25)).toBe(0.25);
    expect(morph.progressAt(17, 0.75)).toBe(expected);
    expect(morph.progressAt(17, -100)).toBe(0);
  });

  test('bulk writes preserve interleaved attributes and validate all ranges before touching output', () => {
    const morph = new MorphToShape3D(mapping(), { progress: 1 });
    const output = new Float32Array(12).fill(-999);
    expect(morph.writePositions(output, { count: 2, offset: 1, stride: 6, seeds: [1, 0] })).toBe(2);
    expect(Array.from(output)).toEqual([-999, 110, 60, 10, -999, -999, -999, 100, 40, -20, -999, -999]);
    const before = output.slice();
    expect(() => morph.writePositions(output, { count: 2, offset: 10 })).toThrow(RangeError);
    expect(() => morph.writePositions(output, { count: 2, seeds: [0, -1] })).toThrow(RangeError);
    expect(output).toEqual(before);
    const lookup = morph.copyLookup();
    lookup.sourcePositions.fill(99);
    lookup.sourceColors.fill(0);
    expect(morph.sample(0, 0, new Vector3())).toEqual(new Vector3());
    expect(morph.sampleColor(0, 0)).toBe(0x801e14ff);
  });

  test('malformed live controls use finite fallbacks, and empty shapes do not produce NaN', () => {
    const morph = new MorphToShape3D(mapping(), { dispersion: NaN, progress: Infinity, blendColors: false });
    morph.sourceOffset.x = Infinity;
    expect(morph.sample(0, morph.progressAt(0, 1), new Vector3())).toEqual(new Vector3());
    expect(morph.sampleColor(0, 1)).toBe(0x801e14ff);
    const empty = new MorphToShape3D(new ShapeCorrespondence3D(new ParticleShape3D([]), new ParticleShape3D([])));
    expect(empty.sample(0, 0.5, new Vector3(1, 2, 3))).toEqual(new Vector3());
    expect(empty.sampleColor(0, 0.5)).toBe(0);
  });
});
