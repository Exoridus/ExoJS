import { Color } from '#core/Color';
import { LinearGradient } from '#rendering/gradient/LinearGradient';
import type { Mesh } from '#rendering/mesh/Mesh';
import type { RenderPlanBuilder } from '#rendering/plan/RenderPlanBuilder';
import { graphicsEllipsePoints } from '#rendering/primitives/adaptiveGraphicsGeometry';
import { Graphics } from '#rendering/primitives/Graphics';
import { GraphicsPath } from '#rendering/primitives/GraphicsPath';
import { ProjectedGraphicsStroke, type StrokeProjection } from '#rendering/primitives/ProjectedGraphicsStroke';
import { normalizeGraphicsStrokeOptions } from '#rendering/primitives/strokeGeometry';
import { RenderTarget } from '#rendering/RenderTarget';

// Gradient paint selects the triangle fallback, whose vertices describe the
// painted boundary. Analytic dot vertices also include an antialiasing hull.
const gradientPaint = (): LinearGradient =>
  new LinearGradient([
    { offset: 0, color: Color.red },
    { offset: 1, color: Color.blue },
  ]);

const collector = () => {
  const target = new RenderTarget(800, 600, true);
  const builder = {
    backend: { rootResolution: 1, renderTarget: target },
    get view() {
      return target.view;
    },
    _targetResolution: 1,
    _isOffscreenCapture: false,
    emitDraw() {},
  } as unknown as RenderPlanBuilder;

  return {
    target,
    collect(mesh: Mesh) {
      mesh._collectForRenderPlan(builder);

      return mesh._renderVertices;
    },
  };
};

const rotate = (matrix: StrokeProjection, angle: number): StrokeProjection => {
  const cosine = Math.cos(angle);
  const sine = Math.sin(angle);

  return {
    a: cosine * matrix.a - sine * matrix.c,
    b: cosine * matrix.b - sine * matrix.d,
    c: sine * matrix.a + cosine * matrix.c,
    d: sine * matrix.b + cosine * matrix.d,
  };
};

// The support of an offset convex curve is its analytic support plus its
// outward stroke distance, independent of how the curve was tessellated.
const expectOuterSupport = (
  vertices: Float32Array,
  scale: number,
  offset: number,
  shapeSupport: (x: number, y: number) => number,
  centerX = 0,
  centerY = 0,
): void => {
  expect(vertices.length).toBeGreaterThan(0);

  for (let sample = 0; sample < 72; sample++) {
    const angle = (sample * Math.PI) / 36;
    const x = Math.cos(angle);
    const y = Math.sin(angle);
    let support = -Infinity;

    for (let index = 0; index < vertices.length; index += 2) {
      support = Math.max(support, ((vertices[index]! - centerX) * x + (vertices[index + 1]! - centerY) * y) * scale);
    }

    expect(Math.abs(support - shapeSupport(x, y) * scale - offset)).toBeLessThanOrEqual(0.25002);
  }
};

describe('Graphics projected stroke refinements', () => {
  test.each([
    { matrix: { a: 0.01, b: 0, c: 0, d: 0.01 }, radius: 150 },
    { matrix: { a: 0.01, b: 0.02, c: 0, d: 0.01 }, radius: 150 * (Math.SQRT2 + 1) },
  ])('applies the projected minimum to a directionless round dot under %j', ({ matrix, radius }) => {
    const source = new ProjectedGraphicsStroke(
      {
        points: [0, 0, 0, 0],
        closed: false,
        width: 1,
        options: normalizeGraphicsStrokeOptions({ cap: 'round', minScreenWidth: 3 }),
      },
      null,
    );

    try {
      source.update(matrix, matrix);
      const vertices = source.selected!.data.vertices;
      expect(vertices.length).toBeGreaterThan(0);

      for (let sample = 0; sample < 72; sample++) {
        const angle = (sample * Math.PI) / 36;
        const x = Math.cos(angle);
        const y = Math.sin(angle);
        const directionX = matrix.a * x + matrix.c * y;
        const directionY = matrix.b * x + matrix.d * y;
        let support = -Infinity;

        for (let index = 0; index < vertices.length; index += 2) {
          support = Math.max(support, vertices[index]! * directionX + vertices[index + 1]! * directionY);
        }

        expect(Math.abs(support - radius * Math.hypot(directionX, directionY))).toBeLessThanOrEqual(0.25002);
      }
    } finally {
      source.destroy();
    }
  });

  test.each(['line', 'shape'] as const)('keeps a zero-length gradient %s dot at its minimum projected diameter', authoring => {
    const graphics = new Graphics();
    graphics.lineWidth = 1;
    graphics.strokeStyle = gradientPaint();
    graphics.strokeOptions = { cap: 'round', minScreenWidth: 3 };
    graphics.setScale(0.01);

    if (authoring === 'line') {
      graphics.drawLine(0, 0, 0, 0);
    } else {
      graphics.drawShape(new GraphicsPath().moveTo(0, 0).lineTo(0, 0));
    }

    const { collect, target } = collector();

    try {
      expect(graphics.children).toHaveLength(1);
      const vertices = collect(graphics.getChildAt(0));
      const xs = [...vertices].filter((_, index) => index % 2 === 0);
      const ys = [...vertices].filter((_, index) => index % 2 !== 0);
      expect((Math.max(...xs) - Math.min(...xs)) * 0.01).toBeCloseTo(3, 5);
      expect((Math.max(...ys) - Math.min(...ys)) * 0.01).toBeCloseTo(3, 5);
    } finally {
      graphics.destroy();
      target.destroy();
    }
  });

  test.each([
    { cap: 'round' as const, tolerance: undefined },
    { cap: 'square' as const, tolerance: undefined },
    { cap: 'round' as const, tolerance: 0.1 },
    { cap: 'square' as const, tolerance: 0.1 },
  ])('renders an explicit open zero-length gradient contour with $cap caps at tolerance $tolerance', ({ cap, tolerance }) => {
    const graphics = new Graphics();
    graphics.lineWidth = 4;
    graphics.strokeStyle = gradientPaint();
    graphics.strokeOptions = { cap };
    graphics.drawShape(new GraphicsPath().moveTo(1, 1).lineTo(1, 1), tolerance);
    const { collect, target } = collector();

    try {
      expect(graphics.children).toHaveLength(1);
      const vertices = collect(graphics.getChildAt(0));
      const xs = [...vertices].filter((_, index) => index % 2 === 0);
      const ys = [...vertices].filter((_, index) => index % 2 !== 0);
      expect([Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)]).toEqual([-1, -1, 3, 3]);
      const radii = xs.map((x, index) => Math.hypot(x - 1, ys[index]! - 1));

      if (cap === 'round') {
        expect(Math.max(...radii)).toBeCloseTo(2, 5);
      } else {
        expect(Math.max(...radii)).toBeCloseTo(Math.SQRT2 * 2, 5);
      }
    } finally {
      graphics.destroy();
      target.destroy();
    }
  });

  test('preserves empty move commands, butt dots and legacy implicitly closed drawPath points', () => {
    const graphics = new Graphics();
    graphics.lineWidth = 4;

    try {
      graphics.strokeOptions = { cap: 'round' };
      graphics.drawShape(new GraphicsPath().moveTo(1, 1));
      graphics.drawPath([1, 1, 1, 1]);
      graphics.strokeOptions = { cap: 'butt' };
      graphics.drawShape(new GraphicsPath().moveTo(1, 1).lineTo(1, 1));
      expect(graphics.children).toHaveLength(0);
    } finally {
      graphics.destroy();
    }
  });

  test.each([
    { a: 3, b: 1.75, c: 0.4, d: 0.85 },
    { a: 2, b: 0, c: 0, d: 0.5 },
  ])('reuses one tessellation for pure rotations of fixed shear and anisotropy %j', matrix => {
    const source = new ProjectedGraphicsStroke(
      {
        points: [0, 0, 40, 0, 40, 30],
        closed: false,
        width: 2,
        options: normalizeGraphicsStrokeOptions({ widthSpace: 'screen', join: 'round', dash: [4, 3] }),
      },
      null,
    );

    try {
      expect(source.update(matrix, matrix)).toBe(true);
      const selected = source.selected!;
      const version = selected.geometry.version;

      for (let degrees = 1; degrees <= 360; degrees++) {
        const rotated = rotate(matrix, (degrees * Math.PI) / 180);
        expect(source.update(rotated, rotated)).toBe(false);
        expect(source.selected).toBe(selected);
        expect(source.selected!.geometry.version).toBe(version);
      }

      const changed = { ...matrix, b: matrix.b + 1e-10 };
      expect(source.update(changed, changed)).toBe(true);
      expect(source.selected).not.toBe(selected);
    } finally {
      source.destroy();
    }
  });

  test('refines the outline when logical width changes within one physical detail level', () => {
    const widths: number[] = [];
    const source = new ProjectedGraphicsStroke(
      {
        points: graphicsEllipsePoints(0, 0, 10, 10, 0.25),
        closed: true,
        width: 2,
        options: normalizeGraphicsStrokeOptions({ widthSpace: 'screen' }),
        flatten(tolerance, width) {
          widths.push(width);

          return graphicsEllipsePoints(0, 0, 10, 10, tolerance, width);
        },
      },
      null,
    );
    const physical = { a: 1, b: 0, c: 0, d: 1 };

    try {
      source.update(physical, { a: 100, b: 0, c: 0, d: 100 });
      const coarse = source.selected!.data.vertices.length;
      source.update(physical, { a: 0.01, b: 0, c: 0, d: 0.01 });
      expect(source.selected!.data.vertices.length).toBeGreaterThan(coarse);
      expect(widths).toHaveLength(2);
      expect(widths[0]).toBeGreaterThanOrEqual(0.02);
      expect(widths[0]).toBeLessThan(0.04);
      expect(widths[1]).toBeGreaterThanOrEqual(200);
      expect(widths[1]).toBeLessThan(400);
      source.update(physical, { a: 0.009, b: 0, c: 0, d: 0.009 });
      expect(widths).toHaveLength(2);
    } finally {
      source.destroy();
    }
  });

  test.each(['screen', 'minimum'] as const)('bounds circle, ellipse, rounded-rectangle and path outer edges for a wide %s stroke', mode => {
    const shapes = [
      { draw: (graphics: Graphics) => graphics.drawCircle(0, 0, 10), support: () => 10, center: [0, 0] },
      {
        draw: (graphics: Graphics) => graphics.drawEllipse(0, 0, 10, 2),
        support: (x: number, y: number) => Math.hypot(10 * x, 2 * y),
        center: [0, 0],
      },
      {
        draw: (graphics: Graphics) => graphics.drawRoundedRectangle(0, 0, 20, 12, 4),
        support: (x: number, y: number) => 6 * Math.abs(x) + 2 * Math.abs(y) + 4,
        center: [10, 6],
      },
      { draw: (graphics: Graphics) => graphics.drawShape(new GraphicsPath().ellipse(0, 0, 10, 10)), support: () => 10, center: [0, 0] },
    ];

    for (const shape of shapes) {
      const graphics = new Graphics();
      graphics.lineWidth = mode === 'screen' ? 20 : 2;
      graphics.strokeOptions = mode === 'screen' ? { widthSpace: 'screen' } : { minScreenWidth: 20 };
      graphics.setScale(0.01);
      shape.draw(graphics);
      const { collect, target } = collector();

      try {
        expectOuterSupport(collect(graphics.getChildAt(0)), 0.01, 10, shape.support, shape.center[0]!, shape.center[1]!);
      } finally {
        graphics.destroy();
        target.destroy();
      }
    }
  });

  test('accounts for the full width of a one-sided curved offset', () => {
    const graphics = new Graphics();
    graphics.lineWidth = 32;
    graphics.strokeOptions = { widthSpace: 'screen', alignment: 'outside' };
    graphics.setScale(1 / 64);
    graphics.drawCircle(0, 0, 10);
    const { collect, target } = collector();

    try {
      expectOuterSupport(collect(graphics.getChildAt(0)), 1 / 64, 32, () => 10);
    } finally {
      graphics.destroy();
      target.destroy();
    }
  });

  test('leaves existing children intact if a later styled contour is invalid', () => {
    const graphics = new Graphics();
    graphics.lineWidth = 1;
    graphics.drawLine(20, 20, 30, 20);
    const original = graphics.getChildAt(0);
    graphics.fillColor = Color.red;
    graphics.strokeOptions = { widthSpace: 'screen', alignment: 'inside' };
    const path = new GraphicsPath()
      .moveTo(0, 0)
      .lineTo(10, 0)
      .lineTo(10, 10)
      .lineTo(0, 10)
      .closePath()
      .moveTo(30, 0)
      .lineTo(40, 0)
      .lineTo(40, 10);

    try {
      expect(() => graphics.drawShape(path)).toThrow(RangeError);
      expect(graphics.children).toHaveLength(1);
      expect(graphics.getChildAt(0)).toBe(original);
      expect(original.destroyed).toBe(false);
    } finally {
      graphics.destroy();
    }
  });

  test('rejects projected one-sided topology before attaching any fill', () => {
    const graphics = new Graphics();
    graphics.lineWidth = 1;
    graphics.fillColor = Color.red;
    graphics.strokeOptions = { widthSpace: 'screen', alignment: 'outside' };
    const crossing = new GraphicsPath().moveTo(0, 0).lineTo(10, 10).lineTo(0, 10).lineTo(10, 0).closePath();
    const degenerate = new GraphicsPath().moveTo(0, 0).lineTo(1, 0).lineTo(2, 0).closePath();

    try {
      expect(() => graphics.drawShape(crossing)).toThrow(RangeError);
      expect(() => graphics.drawShape(degenerate)).toThrow(RangeError);
      expect(graphics.children).toHaveLength(0);
    } finally {
      graphics.destroy();
    }
  });
});
