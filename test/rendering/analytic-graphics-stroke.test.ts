import { MeshMaterial } from '#rendering/material/MeshMaterial';
import {
  type AnalyticGraphicsStroke,
  analyticGraphicsStrokeBatchMaterial,
  createAnalyticGraphicsStroke,
  retainAnalyticGraphicsStrokeMaterial,
} from '#rendering/primitives/analyticGraphicsStroke';
import type { GraphicsStrokeOptions } from '#rendering/primitives/GraphicsStrokeOptions';

const identity = { a: 1, b: 0, c: 0, d: 1 };
const options: Readonly<Required<GraphicsStrokeOptions>> = {
  widthSpace: 'local',
  minScreenWidth: 0,
  cap: 'butt',
  join: 'miter',
  miterLimit: 14,
  dash: [],
  dashOffset: 0,
  alignment: 'center',
};

// Recover the zero-coverage-boundary rectangle from its affine UV field,
// independently of the size and direction of the padded rendering hull.
const rectangleCorners = (stroke: AnalyticGraphicsStroke): number[] => {
  const { vertices, uvs } = stroke;
  const centerX = (vertices[0]! + vertices[6]!) / 2;
  const centerY = (vertices[1]! + vertices[7]!) / 2;
  const alongX = (vertices[2]! - vertices[0]!) / (uvs[2]! - uvs[0]!);
  const alongY = (vertices[3]! - vertices[1]!) / (uvs[2]! - uvs[0]!);
  const acrossX = (vertices[4]! - vertices[0]!) / (uvs[5]! - uvs[1]!);
  const acrossY = (vertices[5]! - vertices[1]!) / (uvs[5]! - uvs[1]!);

  return [
    centerX - alongX - acrossX,
    centerY - alongY - acrossY,
    centerX + alongX - acrossX,
    centerY + alongY - acrossY,
    centerX - alongX + acrossX,
    centerY - alongY + acrossY,
    centerX + alongX + acrossX,
    centerY + alongY + acrossY,
  ];
};

const expectCoordinates = (actual: ArrayLike<number>, expected: readonly number[]): void => {
  expect(actual.length).toBe(expected.length);

  for (let index = 0; index < expected.length; index++) {
    expect(actual[index]).toBeCloseTo(expected[index]!, 5);
  }
};

describe('analytic Graphics straight strokes', () => {
  test.each([
    { points: [], width: 4 },
    { points: [0, 0, 10, 0, 20, 0], width: 4 },
    { points: [0, 0, 0, 0], width: 4 },
    { points: [0, 0, Number.NaN, 0], width: 4 },
    { points: [0, 0, 20, 0], width: 0 },
    { points: [0, 0, 20, 0], width: -1 },
    { points: [0, 0, 20, 0], width: Number.POSITIVE_INFINITY },
  ])('refuses ineligible source geometry before acquiring resources', ({ points, width }) => {
    expect(createAnalyticGraphicsStroke(points, width, options)).toBeNull();
  });

  test('leaves dashed and aligned strokes to the outline tessellator', () => {
    expect(createAnalyticGraphicsStroke([0, 0, 20, 0], 4, { ...options, dash: [4, 2] })).toBeNull();
    expect(createAnalyticGraphicsStroke([0, 0, 20, 0], 4, { ...options, alignment: 'inside' })).toBeNull();
    expect(createAnalyticGraphicsStroke([0, 0, 20, 0], 4, { ...options, minScreenWidth: Number.NaN })).toBeNull();
  });

  test('keeps ordinary width local and pads using the physical inverse gradients', () => {
    const stroke = createAnalyticGraphicsStroke([0, 0, 20, 0], 4, options)!;
    const physical = { a: 2, b: 1, c: 0, d: 1 };

    try {
      expect(stroke.update(physical, physical)).toBe(true);
      expectCoordinates(stroke.vertices, [-Math.SQRT2, -4, 20 + Math.SQRT2, -4, -Math.SQRT2, 4, 20 + Math.SQRT2, 4]);
      expectCoordinates(rectangleCorners(stroke), [0, -2, 20, -2, 0, 2, 20, 2]);
      expect(stroke.bounds.x).toBe(stroke.vertices[0]);
      expect(stroke.bounds.width).toBe(stroke.vertices[2]! - stroke.vertices[0]!);
      expect(stroke.bounds.height).toBe(8);
    } finally {
      stroke.destroy();
    }
  });

  test('constructs screen width perpendicular to the transformed path under shear', () => {
    const stroke = createAnalyticGraphicsStroke([0, 0, 20, 0], 4, { ...options, widthSpace: 'screen' })!;
    const shear = { a: 1, b: 4, c: 0, d: 1 };

    try {
      expect(stroke.update(shear, shear)).toBe(true);
      expectCoordinates(rectangleCorners(stroke), [8, -2, 28, -2, -8, 2, 12, 2]);
    } finally {
      stroke.destroy();
    }
  });

  test('uses perpendicular projected thickness for the minimum under shear', () => {
    const stroke = createAnalyticGraphicsStroke([0, 0, 0, 20], 4, { ...options, minScreenWidth: 2 })!;
    const shear = { a: 1, b: 4, c: 0, d: 1 };

    try {
      expect(stroke.update(shear, shear)).toBe(true);
      // The transformed vertical centerline is (4,1); local half-width sqrt(17)
      // makes the perpendicular screen half-width exactly one logical pixel.
      expectCoordinates(rectangleCorners(stroke), [Math.sqrt(17), 0, Math.sqrt(17), 20, -Math.sqrt(17), 0, -Math.sqrt(17), 20]);
    } finally {
      stroke.destroy();
    }
  });

  test('separates enclosing-screen width from an offscreen target pixel footprint', () => {
    const stroke = createAnalyticGraphicsStroke([0, 0, 20, 0], 4, { ...options, minScreenWidth: 2 })!;

    try {
      expect(stroke.update({ a: 2, b: 0, c: 0, d: 3 }, { a: 0.5, b: 0, c: 0, d: 0.25 })).toBe(true);
      expectCoordinates(rectangleCorners(stroke), [0, -4, 20, -4, 0, 4, 20, 4]);
      expectCoordinates(stroke.vertices, [-1, -14 / 3, 21, -14 / 3, -1, 14 / 3, 21, 14 / 3]);
    } finally {
      stroke.destroy();
    }
  });

  test('applies square caps in the selected width metric', () => {
    const stroke = createAnalyticGraphicsStroke([0, 0, 20, 0], 4, { ...options, widthSpace: 'screen', cap: 'square' })!;
    const scale = { a: 2, b: 0, c: 0, d: 4 };

    try {
      expect(stroke.update(scale, scale)).toBe(true);
      expectCoordinates(rectangleCorners(stroke), [-1, -0.5, 21, -0.5, -1, 0.5, 21, 0.5]);
    } finally {
      stroke.destroy();
    }
  });

  test('encodes both round endpoints in one continuous field without a cap/body seam', () => {
    const stroke = createAnalyticGraphicsStroke([0, 0, 20, 0], 4, { ...options, cap: 'round' })!;

    try {
      expect(stroke.update(identity, identity)).toBe(true);
      expectCoordinates(stroke.vertices, [-4, -4, 24, -4, -4, 4, 24, 4]);
      expectCoordinates(stroke.uvs, [-7, -2, 7, -2, -7, 2, 7, 2]);
      expect([...stroke.indices]).toEqual([0, 1, 2, 1, 3, 2]);

      // Every vertex carries the same flat half-length. The field continues
      // through both endpoints even when a whole stroke fits in one pixel.
      for (let vertex = 0; vertex < 4; vertex++) {
        expect(Math.abs(stroke.uvs[vertex * 2]!) - Math.abs(stroke.uvs[vertex * 2 + 1]!)).toBe(5);
      }
    } finally {
      stroke.destroy();
    }
  });

  test('retains the two endpoints of a round segment shorter than one pixel', () => {
    const stroke = createAnalyticGraphicsStroke([0, 0, 0.1, 0], 0.125, { ...options, cap: 'round' })!;

    try {
      expect(stroke.update(identity, identity)).toBe(true);
      expectCoordinates(stroke.vertices, [-2.0625, -2.0625, 2.1625, -2.0625, -2.0625, 2.0625, 2.1625, 2.0625]);
      expectCoordinates(stroke.uvs, [-33.8, -33, 33.8, -33, -33.8, 33, 33.8, 33]);
      const halfLength = Math.fround(Math.abs(stroke.uvs[0]!) - Math.abs(stroke.uvs[1]!));
      const alongScale = (stroke.vertices[2]! - stroke.vertices[0]!) / (stroke.uvs[2]! - stroke.uvs[0]!);
      const center = (stroke.vertices[0]! + stroke.vertices[2]!) / 2;
      expect(center - halfLength * alongScale).toBeCloseTo(0, 6);
      expect(center + halfLength * alongScale).toBeCloseTo(0.1, 6);
    } finally {
      stroke.destroy();
    }
  });

  test.each(['round', 'square'] as const)('renders a zero-length %s cap with its requested screen width', cap => {
    const stroke = createAnalyticGraphicsStroke([4.25, 8.5, 4.25, 8.5], 0.125, { ...options, widthSpace: 'screen', cap });
    expect(stroke).not.toBeNull();

    try {
      expect(stroke!.update(identity, identity)).toBe(true);
      expectCoordinates(stroke!.vertices, [2.1875, 6.4375, 6.3125, 6.4375, 2.1875, 10.5625, 6.3125, 10.5625]);
      expectCoordinates(stroke!.uvs, [-33, -33, 33, -33, -33, 33, 33, 33]);
      expect(stroke!.indices.length).toBe(6);
    } finally {
      stroke?.destroy();
    }
  });

  test.each(['round', 'square'] as const)('floors a zero-length local %s cap in every projected direction', cap => {
    const stroke = createAnalyticGraphicsStroke([0, 0, 0, 0], 1, { ...options, cap, minScreenWidth: 3 });
    expect(stroke).not.toBeNull();

    try {
      const physical = { a: 0.01, b: 0, c: 0, d: 10 };
      expect(stroke!.update(physical, physical)).toBe(true);
      const radius = (stroke!.vertices[2]! - stroke!.vertices[0]!) / (stroke!.uvs[2]! - stroke!.uvs[0]!);
      expect(radius).toBeCloseTo(150, 4);
      expect(2 * radius * physical.a).toBeCloseTo(3, 5);
      expect(2 * radius * physical.d).toBeCloseTo(3000, 3);
    } finally {
      stroke?.destroy();
    }
  });

  test('falls back if the flat round length loses physical endpoint precision', () => {
    const stroke = createAnalyticGraphicsStroke([-100000, 0, 100000, 0], 0.17, { ...options, cap: 'round' })!;

    try {
      expect(stroke.update(identity, identity)).toBe(false);
      expect(stroke.vertices.every(Number.isFinite)).toBe(true);
    } finally {
      stroke.destroy();
    }
  });

  test.each(['butt', 'round', 'square'] as const)('refuses %s fields whose Float32 spacing exceeds a physical pixel budget', cap => {
    const stroke = createAnalyticGraphicsStroke([-5e7, 0, 5e7, 0], 4, { ...options, cap })!;
    const distant = { a: 1e-5, b: 0, c: 0, d: 1e-5 };

    try {
      expect(stroke.update(distant, distant)).toBe(true);
      const vertices = stroke.vertices.slice();
      const version = stroke.geometry.version;
      expect(stroke.update(identity, identity)).toBe(false);
      expect(stroke.vertices).toEqual(vertices);
      expect(stroke.geometry.version).toBe(version);
    } finally {
      stroke.destroy();
    }
  });

  test.each(['butt', 'round', 'square'] as const)('refuses %s fields that would overflow quadratic fragment arithmetic', cap => {
    const stroke = createAnalyticGraphicsStroke([0, 0, 10, 0], 1e-30, { ...options, cap })!;

    try {
      expect(stroke.update(identity, identity)).toBe(false);
      expect(stroke.vertices.every(Number.isFinite)).toBe(true);
    } finally {
      stroke.destroy();
    }
  });

  test.each(['local', 'screen'] as const)('handles reflections and retains %s buffers through rotations', widthSpace => {
    const stroke = createAnalyticGraphicsStroke([0, 0, 20, 0], 0.125, { ...options, widthSpace })!;

    try {
      expect(stroke.update(identity, identity)).toBe(true);
      const vertices = stroke.vertices;
      const uvs = stroke.uvs;
      const vertexData = stroke.geometry.vertexData;
      const version = stroke.geometry.version;
      const encoded = stroke.vertices.slice();

      for (let degrees = 1; degrees <= 360; degrees++) {
        const angle = (degrees * Math.PI) / 180;
        const transform = { a: Math.cos(angle), b: -Math.sin(angle), c: Math.sin(angle), d: Math.cos(angle) };
        expect(stroke.update(transform, transform)).toBe(true);
        expect(stroke.vertices).toEqual(encoded);
        expect(stroke.geometry.version).toBe(version);
      }

      expect(stroke.update({ a: -2, b: 1, c: 0, d: 3 }, { a: -2, b: 1, c: 0, d: 3 })).toBe(true);
      expect(stroke.vertices.every(Number.isFinite)).toBe(true);
      expect(stroke.vertices).toBe(vertices);
      expect(stroke.uvs).toBe(uvs);
      expect(stroke.geometry.vertexData).toBe(vertexData);
    } finally {
      stroke.destroy();
    }
  });

  test('refuses singular and nonfinite transforms without corrupting the last geometry', () => {
    const stroke = createAnalyticGraphicsStroke([0, 0, 20, 0], 4, options)!;

    try {
      expect(stroke.update(identity, identity)).toBe(true);
      const encoded = stroke.vertices.slice();
      const version = stroke.geometry.version;

      for (const invalid of [
        { a: 1, b: 1, c: 1, d: 1 },
        { a: Number.NaN, b: 0, c: 0, d: 1 },
      ]) {
        expect(stroke.update(invalid, identity)).toBe(false);
        expect(stroke.update(identity, invalid)).toBe(false);
      }

      expect(stroke.vertices).toEqual(encoded);
      expect(stroke.geometry.version).toBe(version);
    } finally {
      stroke.destroy();
    }
  });

  test('falls back when positions cannot encode the projected boundary in Float32', () => {
    const stroke = createAnalyticGraphicsStroke([1e12, 0, 1e12 + 20, 0], 4, options)!;

    try {
      expect(stroke.update(identity, identity)).toBe(false);
      expect(stroke.vertices.every(Number.isFinite)).toBe(true);
    } finally {
      stroke.destroy();
    }
  });

  test('shares cap-family materials and keeps both native variants leased by the renderer', () => {
    const first = createAnalyticGraphicsStroke([0, 0, 20, 0], 4, options)!;
    const second = createAnalyticGraphicsStroke([10, 5, 30, 20], 7, { ...options, cap: 'square' })!;
    const round = createAnalyticGraphicsStroke([0, 0, 20, 0], 4, { ...options, cap: 'round' })!;
    const material = first.material;
    const batch = analyticGraphicsStrokeBatchMaterial(material)!;
    const unrelated = new MeshMaterial({ shader: material.shader });
    const release = retainAnalyticGraphicsStrokeMaterial(batch)!;
    let disposed = 0;
    let batchDisposed = 0;

    material.onDispose(() => disposed++);
    batch.onDispose(() => batchDisposed++);

    try {
      expect(second.material).toBe(material);
      expect(round.material).not.toBe(material);
      expect(analyticGraphicsStrokeBatchMaterial(second.material)).toBe(batch);
      expect(analyticGraphicsStrokeBatchMaterial(unrelated)).toBeNull();
      expect(retainAnalyticGraphicsStrokeMaterial(unrelated)).toBeNull();
      first.destroy();
      second.destroy();
      expect(disposed).toBe(0);
      expect(batchDisposed).toBe(0);
      release();
      release();
      expect(disposed).toBe(1);
      expect(batchDisposed).toBe(1);
      expect(retainAnalyticGraphicsStrokeMaterial(material)).toBeNull();
      expect(first.update(identity, identity)).toBe(false);
    } finally {
      first.destroy();
      second.destroy();
      round.destroy();
      unrelated.destroy();
      release();
    }
  });
});
