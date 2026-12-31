import { Vector } from '@codexo/exojs/math';

import { ParticleShape } from '../../../src/vfx/particles/sampling/ParticleShape';
import { ShapeCorrespondence } from '../../../src/vfx/particles/sampling/ShapeCorrespondence';

describe('ParticleShape sampling', () => {
  test('owns positions and authored straight-alpha colors independently of its input and copies', () => {
    const positions = new Float32Array([1, 2, 3, 4]);
    const colors = new Uint32Array([0x804020ff, 0xff00ff00]);
    const shape = new ParticleShape(positions, colors);
    positions[0] = 50;
    colors[0] = 0;
    shape.copyPositions()[0] = 60;
    shape.copyColors()[0] = 0;
    expect(shape.getPosition(0, new Vector())).toEqual(new Vector(1, 2));
    expect(shape.getColor(0)).toBe(0x804020ff);
    expect([shape.minX, shape.minY, shape.maxX, shape.maxY]).toEqual([1, 2, 3, 4]);
  });

  test('pixel centers respect anchor, scale and alpha threshold without modifying color channels', () => {
    const shape = ParticleShape.fromPixels(
      { width: 2, height: 2, data: new Uint8Array([255, 20, 30, 128, 10, 20, 30, 0, 40, 50, 60, 127, 70, 80, 90, 255]) },
      { alphaThreshold: 0.5, scale: 2 },
    );
    expect(Array.from(shape.copyPositions())).toEqual([-1, -1, 1, 1]);
    expect(Array.from(shape.copyColors())).toEqual([0x801e14ff, 0xff5a5046]);
    expect(ParticleShape.fromPixels({ width: 1, height: 1, data: [1, 2, 3, 0] }).count).toBe(0);
  });

  test('bounded pixel sampling chooses deterministic equal-acceptance buckets', () => {
    const data = new Uint8Array(10 * 4).fill(255);
    const shape = ParticleShape.fromPixels({ width: 10, height: 1, data }, { maxPoints: 3, anchorX: 0, anchorY: 0 });
    expect(Array.from(shape.copyPositions())).toEqual([1.5, 0.5, 5.5, 0.5, 8.5, 0.5]);
    expect(ParticleShape.fromPixels({ width: 10, height: 1, data }, { maxPoints: 0 }).count).toBe(0);
    expect(ParticleShape.fromPixels({ width: 10, height: 1, data }, { step: 3 }).count).toBe(4);
  });

  test('path sampling uses arc length, preserves open endpoints and closes a contour once', () => {
    const open = ParticleShape.fromPath([0, 0, 3, 0, 3, 9], { count: 5 });
    expect(Array.from(open.copyPositions())).toEqual([0, 0, 3, 0, 3, 3, 3, 6, 3, 9]);
    const closed = ParticleShape.fromPath([0, 0, 4, 0, 4, 4, 0, 4], { count: 4, closed: true });
    expect(Array.from(closed.copyPositions())).toEqual([0, 0, 4, 0, 4, 4, 0, 4]);
    expect(Array.from(ParticleShape.fromPath([2, 3], { count: 2 }).copyPositions())).toEqual([2, 3, 2, 3]);
    expect(Array.from(ParticleShape.fromPath([2, 3, 2, 3], { count: 2 }).copyPositions())).toEqual([2, 3, 2, 3]);
  });

  test('triangle sampling has the independent uniform-area centroid and respects triangle boundaries', () => {
    const vertices = [0, 0, 6, 0, 0, 6];
    const shape = ParticleShape.fromTriangles(vertices, { count: 12000, seed: 29 });
    let x = 0;
    let y = 0;

    for (let i = 0; i < shape.count; i++) {
      const px = shape.getX(i);
      const py = shape.getY(i);
      expect(px).toBeGreaterThanOrEqual(0);
      expect(py).toBeGreaterThanOrEqual(0);
      expect(px + py).toBeLessThanOrEqual(6.000001);
      x += px;
      y += py;
    }

    expect(x / shape.count).toBeCloseTo(2, 1);
    expect(y / shape.count).toBeCloseTo(2, 1);
    const repeated = ParticleShape.fromTriangles(vertices, { count: 12000, seed: 29 });
    expect(repeated.copyPositions()).toEqual(shape.copyPositions());
  });

  test('indexed triangle area weighting ignores degenerates and approximates the analytic area ratio', () => {
    const vertices = [0, 0, 2, 0, 0, 2, 20, 0, 24, 0, 20, 4];
    const shape = ParticleShape.fromTriangles(vertices, { count: 10000, seed: 11, indices: [0, 0, 0, 0, 1, 2, 3, 4, 5] });
    let large = 0;

    for (let i = 0; i < shape.count; i++) {
      if (shape.getX(i) > 10) {
        large++;
      }
    }

    expect(large / shape.count).toBeCloseTo(0.8, 1);
    expect(ParticleShape.fromTriangles([1, 1, 1, 1, 1, 1], { count: 8 }).count).toBe(0);
  });

  test('rejects malformed or nonfinite inputs before constructing a partial shape', () => {
    expect(() => new ParticleShape([0])).toThrow(RangeError);
    expect(() => new ParticleShape([NaN, 0])).toThrow(RangeError);
    expect(() => new ParticleShape([1e100, 0])).toThrow(RangeError);
    expect(() => new ParticleShape([0, 0], [])).toThrow(RangeError);
    expect(() => ParticleShape.fromPixels({ width: 2, height: 2, data: [] })).toThrow(RangeError);
    expect(() => ParticleShape.fromPixels({ width: 1, height: 1, data: [1, 2, 3, 4] }, { step: 0 })).toThrow(RangeError);
    expect(() => ParticleShape.fromPath([0, 0], { count: -1 })).toThrow(RangeError);
    expect(() => ParticleShape.fromTriangles([0, 0], { count: 1, indices: [0, 0, 1] })).toThrow(RangeError);
    expect(() => new ParticleShape([]).getColor(0)).toThrow(RangeError);
  });
});

describe('ShapeCorrespondence', () => {
  test('spatial ordering recovers translated neighborhoods despite reversed input ordering', () => {
    const source = new ParticleShape([0, 0, 1, 0, 0, 1, 1, 1]);
    const target = new ParticleShape([11, 11, 10, 11, 11, 10, 10, 10]);
    const mapping = new ShapeCorrespondence(source, target);

    for (let i = 0; i < mapping.count; i++) {
      expect(mapping.target.getX(i) - mapping.source.getX(i)).toBe(10);
      expect(mapping.target.getY(i) - mapping.source.getY(i)).toBe(10);
    }
  });

  test('resamples unequal counts with balanced repetition and keeps the selected colors', () => {
    const source = new ParticleShape([0, 0, 1, 0], [1, 2]);
    const target = new ParticleShape([0, 2, 1, 2, 2, 2, 3, 2, 4, 2]);
    const mapping = new ShapeCorrespondence(source, target, { strategy: 'index' });
    expect(Array.from(mapping.source.copyColors())).toEqual([1, 1, 2, 2, 2]);
    expect(mapping.count).toBe(5);
    expect(new ShapeCorrespondence(source, new ParticleShape([])).count).toBe(0);
  });

  test('seeded shuffle is deterministic and original input snapshots remain unchanged', () => {
    const source = ParticleShape.fromPath([0, 0, 20, 0], { count: 30 });
    const a = new ShapeCorrespondence(source, source, { strategy: 'shuffle', seed: 44 });
    const b = new ShapeCorrespondence(source, source, { strategy: 'shuffle', seed: 44 });
    const c = new ShapeCorrespondence(source, source, { strategy: 'shuffle', seed: 45 });
    expect(a.target.copyPositions()).toEqual(b.target.copyPositions());
    expect(a.target.copyPositions()).not.toEqual(c.target.copyPositions());
    expect(a.source.copyPositions()).toEqual(source.copyPositions());
  });
});
