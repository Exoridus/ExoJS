import { createGpuStrokeTopology, type GpuStrokeTopology } from '#rendering/primitives/gpuStrokeTopology';
import type { GraphicsStrokeOptions } from '#rendering/primitives/GraphicsStrokeOptions';
import type { GraphicsStrokeSource } from '#rendering/primitives/ProjectedGraphicsStroke';
import { buildStyledGraphicsStroke, normalizeGraphicsStrokeOptions } from '#rendering/primitives/strokeGeometry';

const source = (points: number[], options: GraphicsStrokeOptions = {}, closed = false): GraphicsStrokeSource => ({
  points,
  closed,
  width: 2,
  options: normalizeGraphicsStrokeOptions({ widthSpace: 'screen', ...options }),
});

// CPU interpretation of the vertex contract, tested against the existing outline
// tessellator and triangle coverage rather than another topology implementation.
const expand = (topology: GpuStrokeTopology, halfWidth: number): Float64Array => {
  const output = new Float64Array(topology.vertices.length);

  for (let component = 0; component < output.length; component++) {
    output[component] = topology.vertices[component]! + halfWidth * topology.uvs[component]!;
  }

  return output;
};

const triangleArea = (vertices: ArrayLike<number>, indices: ArrayLike<number>): number => {
  let total = 0;

  for (let index = 0; index < indices.length; index += 3) {
    const first = indices[index]! * 2;
    const second = indices[index + 1]! * 2;
    const third = indices[index + 2]! * 2;
    const cross =
      (vertices[second]! - vertices[first]!) * (vertices[third + 1]! - vertices[first + 1]!) -
      (vertices[second + 1]! - vertices[first + 1]!) * (vertices[third]! - vertices[first]!);
    total += Math.abs(cross) / 2;
  }

  return total;
};

const coverage = (vertices: ArrayLike<number>, indices: ArrayLike<number>, x: number, y: number): number => {
  let count = 0;

  for (let index = 0; index < indices.length; index += 3) {
    const first = indices[index]! * 2;
    const second = indices[index + 1]! * 2;
    const third = indices[index + 2]! * 2;
    const ax = vertices[first]!;
    const ay = vertices[first + 1]!;
    const bx = vertices[second]!;
    const by = vertices[second + 1]!;
    const cx = vertices[third]!;
    const cy = vertices[third + 1]!;
    const ab = (bx - ax) * (y - ay) - (by - ay) * (x - ax);
    const bc = (cx - bx) * (y - by) - (cy - by) * (x - bx);
    const ca = (ax - cx) * (y - cy) - (ay - cy) * (x - cx);
    count += Number((ab > 1e-8 && bc > 1e-8 && ca > 1e-8) || (ab < -1e-8 && bc < -1e-8 && ca < -1e-8));
  }

  return count;
};

describe('GPU Graphics connected topology', () => {
  test('declines a local width that can never fit its strict strip clearance before encoding', () => {
    const points = [0, 0, 10, 0, 20, 0];
    const local = source(points, { widthSpace: 'local' });
    expect(createGpuStrokeTopology({ ...local, width: 2.5 })).toBeNull();
    expect(createGpuStrokeTopology({ ...local, width: 3 })).toBeNull();
    expect(createGpuStrokeTopology({ ...local, width: 2.5 * (1 - 1e-12) })).not.toBeNull();
    expect(createGpuStrokeTopology({ ...local, width: 3, options: { ...local.options, widthSpace: 'screen' } })).not.toBeNull();
  });

  test('encodes four unit-offset roles without expanding the centerline', () => {
    const topology = createGpuStrokeTopology(source([0, 0, 80, 0, 80, 60], { cap: 'square' }))!;

    expect(topology.vertices).toHaveLength(24);
    expect(topology.uvs).toHaveLength(24);
    expect([...topology.indices.slice(0, 12)]).toEqual([0, 1, 3, 0, 3, 2, 2, 3, 5, 2, 5, 4]);
    expect([...topology.vertices.slice(8, 16)]).toEqual([80, 0, 80, 0, 80, 0, 80, 0]);
    expect([...topology.uvs.slice(0, 8)]).toEqual([-1, 1, -1, -1, -1, 1, -1, -1]);
    expect([...topology.uvs.slice(8, 16)]).toEqual([-1, 1, 1, -1, -1, 1, 1, -1]);
    expect([...topology.uvs.slice(16)]).toEqual([-1, 1, 1, 1, -1, 1, 1, 1]);
    expect(topology.bounds).toEqual({ x: 0, y: 0, width: 80, height: 60 });
    expect(topology.maximumOffset).toBeGreaterThanOrEqual(Math.SQRT2);
    expect(topology.maximumHalfWidth * topology.maximumOffset).toBeLessThanOrEqual(15);
  });

  test('closes the strip once and removes an explicitly repeated closing point', () => {
    const topology = createGpuStrokeTopology(source([0, 0, 80, 0, 80, 60, 0, 60, 0, 0], {}, true))!;

    expect(topology.closed).toBe(true);
    expect(topology.vertices).toHaveLength(32);
    expect(topology.indices).toHaveLength(48);
    expect([...topology.uvs.slice(0, 8)]).toEqual([1, 1, -1, -1, 1, 1, -1, -1]);
    expect([...topology.indices.slice(-6)]).toEqual([14, 15, 1, 14, 1, 0]);
  });

  test('copies authoring data and ignores exact consecutive duplicate points', () => {
    const points = [0, 0, 0, 0, 80, 0, 80, 60];
    const topology = createGpuStrokeTopology(source(points))!;
    const encoded = topology.vertices.slice();
    points.fill(100);

    expect(topology.vertices).toEqual(encoded);
    expect(topology.vertices).toHaveLength(24);
  });

  test.each([
    { miterLimit: 1.4, outer: [0, -1, 1, 0] },
    { miterLimit: 1.5, outer: [1, -1, 1, -1] },
  ])('encodes the authored miter-limit decision at $miterLimit', ({ miterLimit, outer }) => {
    const topology = createGpuStrokeTopology(source([-200, 0, 0, 0, 0, 200], { miterLimit }))!;

    expect([...topology.uvs.slice(8, 10)]).toEqual([-1, 1]);
    expect([...topology.uvs.slice(12, 14)]).toEqual([-1, 1]);
    expect([topology.uvs[10], topology.uvs[11], topology.uvs[14], topology.uvs[15]]).toEqual(outer);
  });

  test('declines miter-limit boundaries that an admitted near-similarity can cross', () => {
    for (const delta of [-1e-10, 0, 1e-10]) {
      expect(createGpuStrokeTopology(source([-200, 0, 0, 0, 0, 200], { miterLimit: Math.SQRT2 + delta }))).toBeNull();
    }

    for (const delta of [-1e-8, 1e-8]) {
      expect(createGpuStrokeTopology(source([-200, 0, 0, 0, 0, 200], { miterLimit: Math.SQRT2 + delta }))).not.toBeNull();
    }
  });

  test('classifies joins from authored directions before Float32 center quantization', () => {
    const options = { miterLimit: 1 / Math.cos(Math.PI / 8) };
    const miter = createGpuStrokeTopology(source([-200, 0, 0, 0, 200 + 4e-6, 200], options))!;
    const bevel = createGpuStrokeTopology(source([-200, 0, 0, 0, 200 - 4e-6, 200], options))!;

    expect(miter.vertices).toEqual(bevel.vertices);
    expect(Math.hypot(miter.uvs[10]!, miter.uvs[11]!)).toBeGreaterThan(1.08);
    expect(Math.hypot(bevel.uvs[10]!, bevel.uvs[11]!)).toBe(1);
  });

  test('declines a finite closing edge that Float32 encoding would collapse', () => {
    expect(createGpuStrokeTopology(source([1e5, 0, 1e5 + 80, 0, 1e5 + 80, 60, 1e5 + 0.001, 0], {}, true))).toBeNull();
  });

  test.each([
    { points: [0, 0, 50, 50, 0, 50, 50, 0] },
    { points: [0, 0, 80, 0, 0, 0] },
    { points: [0, 0, 80, 0, 0, 0.001] },
    { points: [0, 0, 80, 0, 80, 80, 40, 0] },
    { points: [1e10, 0, 1e10 + 1, 0, 1e10 + 2000, 10] },
    { points: [0, 0, 10, 0, Infinity, 10] },
    { points: [0, 0, 10, 0, Number.NaN, 10] },
    { points: [0, 0, 10, 0, 20] },
  ])('rejects crossings, contacts, reversals and unrepresentable source %j', ({ points }) => {
    expect(createGpuStrokeTopology(source(points))).toBeNull();
  });

  test.each<GraphicsStrokeOptions>([
    { cap: 'round' },
    { join: 'round' },
    { dash: [8, 4] },
    { alignment: 'inside' },
    { alignment: 'outside' },
  ])('preserves fallback for unsupported contour style %j', options => {
    expect(createGpuStrokeTopology(source([0, 0, 80, 0, 80, 80], options))).toBeNull();
  });

  test('rejects curves, zero widths, standalone segments and unbounded authoring work', () => {
    const stroke = source([0, 0, 80, 0, 80, 80]);

    expect(createGpuStrokeTopology({ ...stroke, flatten: () => stroke.points })).toBeNull();
    expect(createGpuStrokeTopology({ ...stroke, width: 0 })).toBeNull();
    expect(createGpuStrokeTopology(source([0, 0, 80, 0]))).toBeNull();
    expect(createGpuStrokeTopology(source(Array.from({ length: 600 }, (_, index) => (index % 2 === 0 ? index : 0))))).toBeNull();
  });

  test('limits width by nonadjacent clearance, including a narrow return leg', () => {
    const topology = createGpuStrokeTopology(source([0, 0, 100, 0, 100, 1, 0, 1]))!;

    expect(topology.maximumHalfWidth).toBeGreaterThan(0);
    expect(topology.maximumHalfWidth * topology.maximumOffset).toBeLessThanOrEqual(0.25);
  });

  for (const [label, points, closed] of [
    ['left corner', [0, 0, 80, 0, 80, 60], false],
    ['right corner', [0, 60, 80, 60, 80, 0], false],
    ['zigzag', [0, 0, 80, 0, 100, 60, 180, 60, 200, 0], false],
    ['closed rectangle', [0, 0, 80, 0, 80, 60, 0, 60], true],
    ['concave contour', [0, 0, 100, 0, 100, 100, 60, 100, 60, 40, 0, 40], true],
  ] as const) {
    test.each<GraphicsStrokeOptions>([
      { join: 'miter', miterLimit: 14 },
      { join: 'miter', miterLimit: 1 },
      { join: 'bevel', cap: 'square' },
    ])(`tiles ${label} once and matches outline area with %j`, options => {
      const stroke = source([...points], options, closed);
      const topology = createGpuStrokeTopology(stroke)!;
      const halfWidth = Math.min(3, topology.maximumHalfWidth * 0.9);
      const expanded = expand(topology, halfWidth);
      const reference = buildStyledGraphicsStroke(stroke.points, halfWidth * 2, closed, stroke.options)!;
      const referenceArea = triangleArea(reference.vertices, reference.indices);

      expect(Math.abs(triangleArea(expanded, topology.indices) - referenceArea) / referenceArea).toBeLessThan(0.00001);

      const bounds = topology.bounds;
      const padding = halfWidth * topology.maximumOffset;
      let state = 0x4ea2;

      for (let sample = 0; sample < 10000; sample++) {
        state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
        const x = bounds.x - padding + (state / 2 ** 32) * (bounds.width + padding * 2);
        state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
        const y = bounds.y - padding + (state / 2 ** 32) * (bounds.height + padding * 2);
        const actual = coverage(expanded, topology.indices, x, y);

        expect(actual, `overlap at (${x}, ${y})`).toBeLessThanOrEqual(1);
        expect(actual, `silhouette at (${x}, ${y})`).toBe(coverage(reference.vertices, reference.indices, x, y));
      }
    });
  }
});
