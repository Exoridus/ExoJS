import type { MeshGeometryData } from '#math/geometry';
import type { GraphicsStrokeOptions } from '#rendering/primitives/GraphicsStrokeOptions';
import { buildStyledGraphicsStroke, normalizeGraphicsStrokeOptions } from '#rendering/primitives/strokeGeometry';

const stroke = (
  points: readonly number[],
  width: number,
  options: GraphicsStrokeOptions = {},
  closed = false,
  segmentWidths?: readonly number[],
): MeshGeometryData | null =>
  buildStyledGraphicsStroke(points, width, closed, normalizeGraphicsStrokeOptions(options), 0.001, segmentWidths);

const meshArea = (mesh: MeshGeometryData | null): number => {
  expect(mesh).not.toBeNull();
  let area = 0;

  for (let index = 0; index < mesh!.indices.length; index += 3) {
    const a = mesh!.indices[index]! * 2;
    const b = mesh!.indices[index + 1]! * 2;
    const c = mesh!.indices[index + 2]! * 2;
    const ax = mesh!.vertices[a]!;
    const ay = mesh!.vertices[a + 1]!;
    const bx = mesh!.vertices[b]! - ax;
    const by = mesh!.vertices[b + 1]! - ay;
    const cx = mesh!.vertices[c]! - ax;
    const cy = mesh!.vertices[c + 1]! - ay;
    area += Math.abs(bx * cy - by * cx) / 2;
  }

  return area;
};

const meshBounds = (mesh: MeshGeometryData | null): number[] => {
  expect(mesh).not.toBeNull();
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;

  for (let index = 0; index < mesh!.vertices.length; index += 2) {
    minX = Math.min(minX, mesh!.vertices[index]!);
    minY = Math.min(minY, mesh!.vertices[index + 1]!);
    maxX = Math.max(maxX, mesh!.vertices[index]!);
    maxY = Math.max(maxY, mesh!.vertices[index + 1]!);
  }

  return [minX, minY, maxX, maxY];
};

const covers = (mesh: MeshGeometryData | null, x: number, y: number): boolean => {
  if (!mesh) {
    return false;
  }

  for (let index = 0; index < mesh.indices.length; index += 3) {
    const signs: number[] = [];

    for (let corner = 0; corner < 3; corner++) {
      const a = mesh.indices[index + corner]! * 2;
      const b = mesh.indices[index + ((corner + 1) % 3)]! * 2;
      signs.push(
        (mesh.vertices[b]! - mesh.vertices[a]!) * (y - mesh.vertices[a + 1]!) -
          (mesh.vertices[b + 1]! - mesh.vertices[a + 1]!) * (x - mesh.vertices[a]!),
      );
    }

    if (signs.every(sign => sign >= -1e-7) || signs.every(sign => sign <= 1e-7)) {
      return true;
    }
  }

  return false;
};

const square = [0, 0, 10, 0, 10, 10, 0, 10];

describe('Graphics stroke options', () => {
  test('snapshots options and duplicates odd dash patterns without retaining mutable input', () => {
    const dash = [3, 2, 1];
    const options = normalizeGraphicsStrokeOptions({ dash, cap: 'round', dashOffset: -2 });
    dash[0] = 100;

    expect(options).toEqual({
      widthSpace: 'local',
      minScreenWidth: 0,
      cap: 'round',
      join: 'miter',
      miterLimit: 14,
      dash: [3, 2, 1, 3, 2, 1],
      dashOffset: -2,
      alignment: 'center',
    });
    expect(Object.isFrozen(options)).toBe(true);
    expect(Object.isFrozen(options.dash)).toBe(true);
    expect(normalizeGraphicsStrokeOptions({ dash: [0, 0, 0] }).dash).toEqual([]);
  });

  test.each([
    { minScreenWidth: -1 },
    { minScreenWidth: Infinity },
    { dash: [-1, 2] },
    { dash: [NaN] },
    { dashOffset: Infinity },
    { miterLimit: 0.5 },
    { miterLimit: NaN },
    { cap: 'unknown' as NonNullable<GraphicsStrokeOptions['cap']> },
  ])('rejects invalid style values %j', options => {
    expect(() => normalizeGraphicsStrokeOptions(options)).toThrow(RangeError);
  });
});

describe('styled Graphics stroke geometry', () => {
  test.each([
    { cap: 'butt' as const, bounds: [0, -2, 10, 2], area: 40 },
    { cap: 'square' as const, bounds: [-2, -2, 12, 2], area: 56 },
    { cap: 'round' as const, bounds: [-2, -2, 12, 2], area: 40 + 4 * Math.PI },
  ])('uses the authored $cap cap extent without overlapping its body', ({ cap, bounds, area }) => {
    const mesh = stroke([0, 0, 10, 0], 4, { cap });

    expect(meshBounds(mesh)).toEqual(bounds);
    expect(meshArea(mesh)).toBeCloseTo(area, cap === 'round' ? 1 : 6);
  });

  test('renders zero-length round and square strokes while butt caps remain empty', () => {
    expect(stroke([5, 6, 5, 6], 4)).toBeNull();
    expect(meshArea(stroke([5, 6, 5, 6], 4, { cap: 'round' }))).toBeCloseTo(4 * Math.PI, 1);
    expect(meshBounds(stroke([5, 6, 5, 6], 4, { cap: 'square' }))).toEqual([3, 4, 7, 8]);
  });

  test.each([
    { join: 'miter' as const, area: 40 },
    { join: 'bevel' as const, area: 39.5 },
    { join: 'round' as const, area: 39 + Math.PI / 4 },
  ])('tiles a right-angle $join join once', ({ join, area }) => {
    expect(meshArea(stroke([0, 0, 10, 0, 10, 10], 2, { join }))).toBeCloseTo(area, join === 'round' ? 2 : 6);
  });

  test('covers both outside fans of an alternating round join strip', () => {
    const mesh = stroke([0, 0, 10, 0, 10, 10, 20, 10], 2, { join: 'round', cap: 'round' });

    expect(covers(mesh, 10.6, -0.6)).toBe(true);
    expect(covers(mesh, 9.4, 10.6)).toBe(true);
    expect(covers(mesh, 10.8, -0.8)).toBe(false);
    expect(covers(mesh, 9.2, 10.8)).toBe(false);
    expect(meshArea(mesh)).toBeCloseTo(58 + 1.5 * Math.PI, 1);
  });

  test('falls back to a bevel when the miter exceeds its half-width ratio', () => {
    const points = [0, 0, 10, 0, 10, 10];

    expect(meshArea(stroke(points, 2, { miterLimit: 1.4 }))).toBeCloseTo(39.5, 6);
    expect(meshArea(stroke(points, 2, { miterLimit: 1.42 }))).toBeCloseTo(40, 6);
    expect(covers(stroke(points, 2), 10.8, -0.8)).toBe(true);
    expect(covers(stroke(points, 2, { join: 'bevel' }), 10.8, -0.8)).toBe(false);
    expect(covers(stroke(points, 2, { join: 'round' }), 10.6, -0.6)).toBe(true);
    expect(covers(stroke(points, 2, { join: 'round' }), 10.8, -0.8)).toBe(false);
  });

  test('continues a dash through a connected vertex before placing its gap', () => {
    const mesh = stroke([0, 0, 7, 0, 7, 9], 2, { dash: [10, 5] });

    expect(meshArea(mesh)).toBeCloseTo(22, 6);
    expect(covers(mesh, 7, 2)).toBe(true);
    expect(covers(mesh, 7, 5)).toBe(false);
    expect(covers(mesh, 7, 8.5)).toBe(true);
  });

  test('uses signed periodic dash offsets', () => {
    const positive = stroke([0, 0, 20, 0], 2, { dash: [5, 5], dashOffset: 2 });
    const negative = stroke([0, 0, 20, 0], 2, { dash: [5, 5], dashOffset: -8 });

    expect(meshArea(positive)).toBeCloseTo(20, 6);
    expect(meshArea(negative)).toBeCloseTo(20, 6);

    for (const mesh of [positive, negative]) {
      expect(covers(mesh, 2.9, 0)).toBe(true);
      expect(covers(mesh, 3.1, 0)).toBe(false);
      expect(covers(mesh, 8.1, 0)).toBe(true);
      expect(covers(mesh, 13.1, 0)).toBe(false);
      expect(covers(mesh, 18.1, 0)).toBe(true);
    }
  });

  test('preserves a small dash offset when its period is much larger', () => {
    const positive = stroke([0, 0, 10, 0], 2, { dash: [5, 1e16], dashOffset: 1 });
    const negative = stroke([0, 0, 10, 0], 2, { dash: [5, 1e16], dashOffset: -1 });

    expect(meshBounds(positive)).toEqual([0, -1, 4, 1]);
    expect(meshBounds(negative)).toEqual([1, -1, 6, 1]);
  });

  test('keeps zero-length ON entries as cap-shaped dots', () => {
    const mesh = stroke([0, 0, 40, 0], 4, { dash: [0, 20], cap: 'round' });

    expect(meshBounds(mesh)).toEqual([-2, -2, 42, 2]);
    expect(meshArea(mesh)).toBeCloseTo(12 * Math.PI, 1);
    expect(covers(mesh, 10, 0)).toBe(false);
    expect(meshArea(stroke([0, 0, 40, 0], 4, { dash: [0, 20], cap: 'square' }))).toBeCloseTo(48, 6);
    expect(stroke([0, 0, 40, 0], 4, { dash: [0, 20] })).toBeNull();
  });

  test('joins ON intervals separated only by a zero-length gap', () => {
    expect(meshArea(stroke([0, 0, 10, 0], 4, { dash: [4, 0], cap: 'round' }))).toBeCloseTo(40 + 4 * Math.PI, 1);
  });

  test('merges an ON interval across a closed contour seam before adding caps', () => {
    const mesh = stroke(square, 2, { dash: [20, 10], dashOffset: 5, cap: 'square' }, true);

    expect(meshArea(mesh)).toBeCloseTo(64, 6);
    expect(covers(mesh, -0.8, -0.8)).toBe(true);
    expect(covers(mesh, 10, 8)).toBe(false);
  });

  test('uses explicit closure instead of treating equal endpoints as closePath', () => {
    const points = [...square, 0, 0];
    const open = stroke(points, 2);
    const closed = stroke(points, 2, { cap: 'round' }, true);

    expect(covers(open, -0.5, -0.5)).toBe(false);
    expect(covers(closed, -0.5, -0.5)).toBe(true);
    expect(meshArea(closed)).toBeCloseTo(80, 6);
  });

  test.each([
    { alignment: 'inside' as const, area: 64, bounds: [0, 0, 10, 10], reflected: [-10, 0, 0, 10] },
    { alignment: 'outside' as const, area: 96, bounds: [-2, -2, 12, 12], reflected: [-12, -2, 2, 12] },
  ])('keeps $alignment strokes on the selected side under reflection', ({ alignment, area, bounds, reflected }) => {
    const mesh = stroke(square, 2, { alignment }, true);
    const mirror = stroke(
      square.map((value, index) => (index % 2 === 0 ? -value : value)),
      2,
      { alignment },
      true,
    );

    expect(meshArea(mesh)).toBeCloseTo(area, 6);
    expect(meshBounds(mesh)).toEqual(bounds);
    expect(meshArea(mirror)).toBeCloseTo(area, 6);
    expect(meshBounds(mirror)).toEqual(reflected);
  });

  test('supports safe offsets of a simple concave contour', () => {
    const concave = [0, 0, 10, 0, 10, 4, 4, 4, 4, 10, 0, 10];

    expect(meshArea(stroke(concave, 1, { alignment: 'inside' }, true))).toBeCloseTo(36, 6);
    expect(meshArea(stroke(concave, 1, { alignment: 'outside' }, true))).toBeCloseTo(44, 6);
  });

  test('rejects ambiguous one-sided paths and offset collapse explicitly', () => {
    expect(() => stroke(square, 2, { alignment: 'inside' })).toThrow(RangeError);
    expect(() => stroke([0, 0, 10, 10, 0, 10, 10, 0], 1, { alignment: 'outside' }, true)).toThrow(RangeError);
    expect(() => stroke([0, 0, 10, 0, 20, 0], 1, { alignment: 'inside' }, true)).toThrow(RangeError);
    expect(() => stroke(square, 6, { alignment: 'inside' }, true)).toThrow(RangeError);
  });

  test('rejects a closed one-sided contour whose nonadjacent edges touch without crossing', () => {
    const touching = [0, 0, 8, 0, 8, 8, 4, 0, 0, 8];

    expect(() => stroke(touching, 1, { alignment: 'inside' }, true)).toThrow('requires a closed simple contour');
  });

  test('rejects aligned caps whose extension would cross the original contour', () => {
    expect(() => stroke(square, 2, { alignment: 'inside', dash: [0, 20], cap: 'round' }, true)).toThrow(RangeError);
    expect(() => stroke([0, 0, 10, 0, 10, 4, 4, 4, 4, 10, 0, 10], 2, { alignment: 'outside', dash: [0, 20], cap: 'square' }, true)).toThrow(
      RangeError,
    );
  });

  test('handles center-aligned crossings and reversals with finite bounded triangles', () => {
    for (const points of [
      [0, 0, 10, 10, 0, 10, 10, 0],
      [0, 0, 10, 0, 0, 0],
    ]) {
      const mesh = stroke(points, 2, { join: 'round' });

      expect(meshArea(mesh)).toBeGreaterThan(0);
      expect([...mesh!.vertices].every(Number.isFinite)).toBe(true);
      expect(mesh!.vertices.length / 2).toBeLessThan(65535);
      expect(mesh!.indices.every(index => index < mesh!.vertices.length / 2)).toBe(true);
    }
  });

  test('preserves per-segment widths through duplicate cleanup and dash splitting', () => {
    const mesh = stroke([0, 0, 0, 0, 10, 0, 10, 10], 2, { dash: [15, 5] }, false, [100, 2, 4]);

    expect(covers(mesh, 5, 0.9)).toBe(true);
    expect(covers(mesh, 5, 1.1)).toBe(false);
    expect(covers(mesh, 8.1, 3)).toBe(true);
    expect(covers(mesh, 7.9, 3)).toBe(false);
    expect(covers(mesh, 10, 6)).toBe(false);
  });

  test('retains double precision for intersections before the final float conversion', () => {
    const origin = 1_000_000;
    const mesh = stroke([origin, origin, origin + 10, origin, origin + 10, origin + 10], 0.25);

    expect(meshBounds(mesh)).toEqual([origin, origin - 0.125, origin + 10.125, origin + 10]);
    expect(meshArea(mesh)).toBeCloseTo(5, 6);
  });

  test('rejects non-finite inputs and bounds dash-generated geometry', () => {
    expect(() => stroke([0, 0, Infinity, 1], 2)).toThrow(RangeError);
    expect(() => stroke([0, 0, 1], 2)).toThrow(RangeError);
    expect(() => stroke([0, 0, 1, 0], -2)).toThrow(RangeError);
    expect(() => stroke([0, 0, 10, 0], 2, {}, false, [NaN])).toThrow(RangeError);
    expect(() => stroke([0, 0, 10, 0], 2, { dash: [1e-9, 1e-9] })).toThrow(RangeError);
  });
});
