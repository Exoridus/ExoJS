import { Color } from '#core/Color';
import { Circle } from '#math/Circle';
import { Rectangle } from '#math/Rectangle';
import { Container } from '#rendering/Container';
import { LinearGradient } from '#rendering/gradient/LinearGradient';
import type { Mesh } from '#rendering/mesh/Mesh';
import { PixelSnapMode } from '#rendering/pixelSnap';
import type { RenderPlanBuilder } from '#rendering/plan/RenderPlanBuilder';
import { buildGraphicsEllipse, buildGraphicsStroke } from '#rendering/primitives/adaptiveGraphicsGeometry';
import { Graphics } from '#rendering/primitives/Graphics';
import { GraphicsPath } from '#rendering/primitives/GraphicsPath';
import { RenderTarget } from '#rendering/RenderTarget';
import { RetainedContainer } from '#rendering/RetainedContainer';

// Collect directly so these tests measure selected geometry independently of
// culling, sorting, and either backend's upload strategy.
const createCollector = (
  resolution = 1,
  offscreen = false,
  root = true,
): { collect: (mesh: Mesh) => Float32Array; target: RenderTarget } => {
  const target = new RenderTarget(800, 600, root);
  const builder = {
    backend: { rootResolution: resolution, renderTarget: target },
    get view() {
      return target.view;
    },
    _targetResolution: resolution,
    _isOffscreenCapture: offscreen,
    emitDraw() {},
  } as unknown as RenderPlanBuilder;

  return {
    collect(mesh) {
      mesh._collectForRenderPlan(builder);

      return (mesh as Mesh & { readonly _renderVertices?: Float32Array })._renderVertices ?? mesh.vertices;
    },
    target,
  };
};

const maximumCircleChordError = (vertices: Float32Array, radius: number, scale: number): number => {
  let error = 0;

  // Native filled circles have a center followed by their perimeter.
  for (let index = 2; index < vertices.length; index += 2) {
    const next = index + 2 < vertices.length ? index + 2 : 2;
    const x = (vertices[index]! + vertices[next]!) / 2;
    const y = (vertices[index + 1]! + vertices[next + 1]!) / 2;

    error = Math.max(error, (radius - Math.hypot(x, y)) * scale);
  }

  return error;
};

const gradientPaint = (): LinearGradient =>
  new LinearGradient(
    [
      { offset: 0, color: Color.red },
      { offset: 1, color: Color.blue },
    ],
    [0, 0],
    [1, 0],
  );

const distanceToPolyline = (x: number, y: number, points: readonly number[] | Float32Array): number => {
  let distance = Infinity;

  for (let index = 2; index < points.length; index += 2) {
    const ax = points[index - 2]!;
    const ay = points[index - 1]!;
    const dx = points[index]! - ax;
    const dy = points[index + 1]! - ay;
    const length = dx * dx + dy * dy;
    const t = length === 0 ? 0 : Math.max(0, Math.min(1, ((x - ax) * dx + (y - ay) * dy) / length));
    distance = Math.min(distance, Math.hypot(x - ax - t * dx, y - ay - t * dy));
  }

  return distance;
};

describe('Graphics projected geometry', () => {
  test.each(['clear', 'destroy'] as const)('flushes pending children before %s detaches immediate and retained shapes', operation => {
    const graphics = new Graphics();
    graphics.fillColor = Color.red;
    graphics.drawCircle(0, 0, 10);
    const source = new Circle(20, 0, 10);
    graphics.addShape(source, { fill: Color.red });
    const children = [graphics.getChildAt(0), graphics.getChildAt(1)];
    const flushed: Mesh[] = [];

    for (const mesh of children) {
      let pending = true;
      Object.defineProperty(mesh, '_flushRenderData', {
        value() {
          if (pending) {
            pending = false;
            expect(mesh.parent).toBe(graphics);
            expect(mesh.destroyed).toBe(false);
            flushed.push(mesh);
          }
        },
      });
    }

    try {
      graphics[operation]();
      expect(flushed.map(mesh => children.indexOf(mesh))).toEqual([0, 1]);
    } finally {
      graphics.destroy();
      source.destroy();
    }
  });

  test('keeps native fills and strokes associated with authored subpaths when flattening drops a contour', () => {
    const path = new GraphicsPath()
      .moveTo(0, 0)
      .quadraticCurveTo(0.1, 0, 0, 0)
      .closePath()
      .moveTo(10, 10)
      .lineTo(30, 10)
      .lineTo(30, 30)
      .lineTo(10, 30)
      .closePath()
      .moveTo(40, 0)
      .quadraticCurveTo(40.1, 0, 40, 0)
      .closePath()
      .moveTo(50, 10)
      .lineTo(70, 10)
      .lineTo(70, 30)
      .lineTo(50, 30)
      .closePath();
    const graphics = new Graphics();
    graphics.fillColor = Color.red;
    graphics.lineWidth = 2;
    graphics.drawShape(path);
    const { collect, target } = createCollector();

    try {
      expect(path.contours()).toHaveLength(2);
      expect(Object.keys(path.contours()[0]!)).toEqual(['points', 'closed']);
      expect(graphics.children).toHaveLength(4);

      for (const scale of [1, 100, 0.25]) {
        graphics.setScale(scale);

        for (let index = 0; index < graphics.children.length; index++) {
          const vertices = collect(graphics.getChildAt(index));
          const left = index < 2 ? 10 : 50;
          const right = left + 20;
          expect(vertices.length).toBeGreaterThanOrEqual(8);

          for (let offset = 0; offset < vertices.length; offset += 2) {
            expect(vertices[offset]).toBeGreaterThanOrEqual(left - 1);
            expect(vertices[offset]).toBeLessThanOrEqual(right + 1);
            expect(vertices[offset + 1]).toBeGreaterThanOrEqual(9);
            expect(vertices[offset + 1]).toBeLessThanOrEqual(31);
          }
        }
      }
    } finally {
      graphics.destroy();
      target.destroy();
    }
  });

  test('bounds a wide eccentric ellipse stroke, including its high-curvature tips', () => {
    const tolerance = 0.00025;
    const rx = 10;
    const ry = 0.02;
    const width = 2;
    const ellipse = buildGraphicsEllipse(0, 0, rx, ry, tolerance, width);
    const stroke = buildGraphicsStroke(ellipse.points, width, true)!;
    const first: number[] = [];
    const second: number[] = [];

    for (let index = 0; index < stroke.vertices.length; index += 4) {
      first.push(stroke.vertices[index]!, stroke.vertices[index + 1]!);
      second.push(stroke.vertices[index + 2]!, stroke.vertices[index + 3]!);
    }

    for (let sample = 0; sample <= 200; sample++) {
      const angle = (sample * Math.PI * 2) / 200;
      const nx = Math.cos(angle) / rx;
      const ny = Math.sin(angle) / ry;
      const normalLength = Math.hypot(nx, ny);
      const x = Math.cos(angle) * rx + (width * nx) / (normalLength * 2);
      const y = Math.sin(angle) * ry + (width * ny) / (normalLength * 2);
      expect(Math.min(distanceToPolyline(x, y, first), distanceToPolyline(x, y, second))).toBeLessThanOrEqual(tolerance + 0.00001);
    }
  });

  test('bounds a magnified tiny circle to a quarter device pixel', () => {
    const graphics = new Graphics();
    graphics.fillStyle = gradientPaint();
    graphics.drawCircle(0, 0, 0.005);
    graphics.setScale(1000);
    const { collect, target } = createCollector();

    try {
      expect(maximumCircleChordError(collect(graphics.getChildAt(0)), 0.005, 1000)).toBeLessThanOrEqual(0.25001);
    } finally {
      graphics.destroy();
      target.destroy();
    }
  });

  test('changes detail with camera zoom and device resolution', () => {
    const graphics = new Graphics();
    graphics.fillStyle = gradientPaint();
    graphics.drawCircle(0, 0, 1);
    const mesh = graphics.getChildAt(0);
    const { collect, target } = createCollector(2);

    try {
      const small = collect(mesh);
      target.view.setZoom(100);
      const large = collect(mesh);

      expect(large.length).toBeGreaterThan(small.length);
      expect(maximumCircleChordError(large, 1, 200)).toBeLessThanOrEqual(0.25001);
    } finally {
      graphics.destroy();
      target.destroy();
    }
  });

  test('keeps array identity for translation, camera pan, and scale jitter', () => {
    const graphics = new Graphics();
    graphics.fillColor = Color.red;
    graphics.drawCircle(0, 0, 4);
    graphics.setScale(3);
    const mesh = graphics.getChildAt(0);
    const { collect, target } = createCollector();

    try {
      const vertices = collect(mesh);
      graphics.setPosition(20, 10);
      target.view.move(5, 6);
      expect(collect(mesh)).toBe(vertices);
      graphics.setScale(2.99);
      expect(collect(mesh)).toBe(vertices);
    } finally {
      graphics.destroy();
      target.destroy();
    }
  });

  test('retains the public arrays and their mutable fallback after magnification', () => {
    const graphics = new Graphics();
    graphics.fillColor = Color.red;
    graphics.drawCircle(0, 0, 0.01);
    const mesh = graphics.getChildAt(0);
    const vertices = mesh.vertices;
    const indices = mesh.indices;
    const { collect, target } = createCollector();

    try {
      graphics.setScale(1000);
      expect(collect(mesh)).toBe(vertices);
      expect(mesh.vertices).toBe(vertices);
      expect(mesh.indices).toBe(indices);
      vertices[0] = 0.123;
      expect(collect(mesh)[0]).toBe(vertices[0]);
    } finally {
      graphics.destroy();
      target.destroy();
    }
  });

  test('snapshots drawShape commands and respects an explicit local tolerance', () => {
    const path = new GraphicsPath().moveTo(0, 0).quadraticCurveTo(10, 20, 20, 0);
    const graphics = new Graphics();
    graphics.fillColor = Color.red;
    graphics.drawShape(path, 2);
    const mesh = graphics.getChildAt(0);
    const { collect, target } = createCollector();

    try {
      const vertices = collect(mesh);
      path.clear().rect(0, 0, 200, 200);
      graphics.setScale(100);
      target.view.setZoom(3);
      expect(collect(mesh)).toBe(vertices);
    } finally {
      graphics.destroy();
      target.destroy();
    }
  });
});

describe('Graphics adaptive ownership and projection', () => {
  test('includes retained transform-group magnification in projected detail', () => {
    const group = new RetainedContainer();
    const graphics = new Graphics();
    graphics.fillStyle = gradientPaint();
    graphics.drawCircle(0, 0, 0.005);
    group.setScale(1000).addChild(graphics);
    const mesh = graphics.getChildAt(0);
    const { collect, target } = createCollector();

    try {
      const vertices = collect(mesh);
      expect(maximumCircleChordError(vertices, 0.005, 1000)).toBeLessThanOrEqual(0.25001);
      group.setPosition(20, 10);
      expect(collect(mesh)).toBe(vertices);
    } finally {
      group.destroy();
      target.destroy();
    }
  });

  test('uses the full inherited affine transform and rotated camera', () => {
    const parent = new Container();
    const graphics = new Graphics();
    graphics.fillStyle = gradientPaint();
    graphics.drawCircle(0, 0, 0.005);
    graphics.setScale(500, 300);
    parent.setScale(3, 0.5).setShear(55, -10).setRotation(37);
    parent.addChild(graphics);
    const mesh = graphics.getChildAt(0);
    const { collect, target } = createCollector(2);
    target.view.setRotation(19).setZoom(2);

    try {
      const vertices = collect(mesh);
      const world = mesh.getGlobalTransform();
      const view = target.view.getTransform();
      const a = (view.a * world.a + view.b * world.c) * 800;
      const b = (view.a * world.b + view.b * world.d) * 800;
      const c = (view.c * world.a + view.d * world.c) * 600;
      const d = (view.c * world.b + view.d * world.d) * 600;

      for (let index = 2; index < vertices.length; index += 2) {
        const next = index + 2 < vertices.length ? index + 2 : 2;
        let angle = Math.atan2(vertices[index + 1]!, vertices[index]!);
        let end = Math.atan2(vertices[next + 1]!, vertices[next]!);

        if (end <= angle) {
          end += Math.PI * 2;
        }

        angle = (angle + end) / 2;
        const dx = Math.cos(angle) * 0.005 - (vertices[index]! + vertices[next]!) / 2;
        const dy = Math.sin(angle) * 0.005 - (vertices[index + 1]! + vertices[next + 1]!) / 2;
        expect(Math.hypot(a * dx + b * dy, c * dx + d * dy)).toBeLessThanOrEqual(0.25001);
      }
    } finally {
      parent.destroy();
      target.destroy();
    }
  });

  test('uses offscreen raster density independently of the outer camera zoom', () => {
    const graphics = new Graphics();
    graphics.fillStyle = gradientPaint();
    graphics.drawCircle(0, 0, 1);
    graphics.setScale(20);
    const mesh = graphics.getChildAt(0);
    const { collect, target } = createCollector(2, true);

    try {
      const vertices = collect(mesh);
      target.view.setZoom(100);
      expect(collect(mesh)).toBe(vertices);
      expect(maximumCircleChordError(vertices, 1, 40)).toBeLessThanOrEqual(0.25001);
    } finally {
      graphics.destroy();
      target.destroy();
    }
  });

  test('does not apply canvas resolution twice to an explicit pixel-sized target', () => {
    const graphics = new Graphics();
    graphics.fillStyle = gradientPaint();
    graphics.drawCircle(0, 0, 1);
    graphics.setScale(20);
    const mesh = graphics.getChildAt(0);
    const direct = createCollector(4, false, false);
    const root = createCollector(4);

    try {
      const directVertices = direct.collect(mesh);
      const rootVertices = root.collect(mesh);
      expect(rootVertices.length).toBeGreaterThan(directVertices.length);
      expect(maximumCircleChordError(directVertices, 1, 20)).toBeLessThanOrEqual(0.25001);
      expect(maximumCircleChordError(rootVertices, 1, 80)).toBeLessThanOrEqual(0.25001);
    } finally {
      graphics.destroy();
      direct.target.destroy();
      root.target.destroy();
    }
  });

  test('holds detail across a threshold and reuses a previous cached level', () => {
    const graphics = new Graphics();
    graphics.fillStyle = gradientPaint();
    graphics.drawCircle(0, 0, 1);
    const mesh = graphics.getChildAt(0);
    const { collect, target } = createCollector();

    try {
      graphics.setScale(3.9);
      const first = collect(mesh);
      graphics.setScale(4.1);
      const next = collect(mesh);
      expect(next).not.toBe(first);
      graphics.setScale(3.9);
      expect(collect(mesh)).toBe(next);
      graphics.setScale(1.9);
      collect(mesh);
      graphics.setScale(3.9);
      expect(collect(mesh)).toBe(first);
    } finally {
      graphics.destroy();
      target.destroy();
    }
  });

  test('evicts old geometry variants and releases every remaining resource on clear', () => {
    const graphics = new Graphics();
    graphics.fillStyle = gradientPaint();
    graphics.drawCircle(0, 0, 1);
    const mesh = graphics.getChildAt(0);
    const { collect, target } = createCollector();
    const disposals = [0, 0, 0, 0];

    try {
      for (let index = 0; index < 4; index++) {
        graphics.setScale(8 ** index);
        collect(mesh);
        mesh._renderGeometry!._onDispose(() => (disposals[index] = disposals[index]! + 1));
      }

      expect(disposals).toEqual([1, 0, 0, 0]);
      graphics.clear();
      expect(disposals).toEqual([1, 1, 1, 1]);
      expect(mesh.destroyed).toBe(true);
    } finally {
      graphics.destroy();
      target.destroy();
    }
  });

  test('preserves public topology when arrays escape after an adaptive draw', () => {
    const graphics = new Graphics();
    graphics.fillStyle = gradientPaint();
    graphics.drawCircle(0, 0, 0.01);
    graphics.setScale(1000);
    const mesh = graphics.getChildAt(0);
    const { collect, target } = createCollector();

    try {
      const adaptive = collect(mesh);
      const geometry = mesh._renderGeometry!;
      let disposed = false;
      geometry._onDispose(() => {
        disposed = true;
      });
      const publicVertices = mesh.vertices;
      const publicIndices = mesh.indices;
      expect(publicVertices.length).toBeLessThan(adaptive.length);
      expect(disposed).toBe(true);
      expect(mesh.geometry).toBeNull();
      expect(mesh._renderGeometry).toBeNull();
      graphics.setScale(2000);
      expect(collect(mesh)).toBe(publicVertices);
      expect(mesh.indices).toBe(publicIndices);
      publicVertices[0] = 4;
      mesh.recomputeLocalBounds();
      expect(collect(mesh)[0]).toBe(4);
    } finally {
      graphics.destroy();
      target.destroy();
    }
  });

  test('keeps gradients registered once and mapped consistently across detail levels', () => {
    const graphics = new Graphics();
    graphics.fillStyle = gradientPaint();
    graphics.drawCircle(0, 0, 1);
    const mesh = graphics.getChildAt(0);
    const texture = mesh.texture!;
    const { collect, target } = createCollector();

    try {
      collect(mesh);
      const first = mesh._renderUvs!.slice(0, 4);
      const bounds = mesh.getLocalBounds().clone();
      graphics.setScale(100);
      collect(mesh);
      expect(mesh._renderUvs!.slice(0, 4)).toEqual(first);
      expect(mesh.texture).toBe(texture);
      expect(mesh.getLocalBounds().equals(bounds)).toBe(true);
      expect(mesh._renderMaterial).toBeNull();
      graphics.clear();
      expect(texture.destroyed).toBe(true);
      bounds.destroy();
    } finally {
      graphics.destroy();
      target.destroy();
    }
  });

  test('keeps a retained curved source and its cut live without replacing the child', () => {
    const source = new Circle(0, 0, 1);
    const cut = new Rectangle(10, 10, 1, 1);
    const graphics = new Graphics({ fill: Color.red });
    graphics.addShape(source).cutShape(cut);
    const mesh = graphics.getChildAt(0);
    const { collect, target } = createCollector();

    try {
      const initial = collect(mesh);
      graphics.setScale(100);
      expect(collect(mesh)).toBe(initial);
      expect(graphics.getChildAt(0)).toBe(mesh);
      source.radius = 2;
      expect(collect(mesh)).not.toBe(initial);
      expect(mesh._getRenderBounds().equals(mesh.getBounds())).toBe(true);
      cut.set(-3, -3, 6, 6);
      expect(mesh.visible).toBe(false);
      cut.destroy();
      expect(mesh.visible).toBe(true);
      expect(graphics.getChildAt(0)).toBe(mesh);
      collect(mesh);
      expect(mesh._renderMaterial).not.toBeNull();
      source.destroy();
      expect(graphics.children).toHaveLength(0);
      expect(mesh.destroyed).toBe(true);
    } finally {
      graphics.destroy();
      source.destroy();
      cut.destroy();
      target.destroy();
    }
  });

  test('keeps pixel-snapped curves on the native mesh shader path', () => {
    const graphics = new Graphics();
    graphics.fillColor = Color.red;
    graphics.drawCircle(0, 0, 10);
    const mesh = graphics.getChildAt(0);
    mesh.pixelSnapMode = PixelSnapMode.Geometry;
    const { collect, target } = createCollector();

    try {
      collect(mesh);
      expect(mesh._renderMaterial).toBeNull();
      expect(mesh._autoBatchGeometry).toBe(true);
    } finally {
      graphics.destroy();
      target.destroy();
    }
  });
});

describe('Graphics native curve families', () => {
  for (const cubic of [false, true]) {
    test(`adapts an immediate ${cubic ? 'cubic' : 'quadratic'} stroke to its projected size`, () => {
      const graphics = new Graphics();
      graphics.lineWidth = 0.01;
      graphics.setScale(500);

      if (cubic) {
        graphics.moveTo(0, 0).bezierCurveTo(0, 2, 2, 2, 2, 0);
      } else {
        graphics.moveTo(0, 0).quadraticCurveTo(1, 2, 2, 0);
      }

      const { collect, target } = createCollector();

      try {
        const vertices = collect(graphics.getChildAt(0));
        const centerline: number[] = [];

        for (let index = 0; index < vertices.length; index += 4) {
          centerline.push((vertices[index]! + vertices[index + 2]!) / 2, (vertices[index + 1]! + vertices[index + 3]!) / 2);
        }

        for (let sample = 0; sample <= 500; sample++) {
          const t = sample / 500;
          const x = cubic ? 6 * (1 - t) * t * t + 2 * t * t * t : 2 * t;
          const y = cubic ? 6 * t * (1 - t) : 4 * t * (1 - t);
          expect(distanceToPolyline(x, y, centerline) * 500).toBeLessThanOrEqual(0.2501);
        }
      } finally {
        graphics.destroy();
        target.destroy();
      }
    });
  }

  test('adapts circular arcs with a wide stroke at small local units', () => {
    const graphics = new Graphics();
    graphics.lineWidth = 0.02;
    graphics.drawArc(0, 0, 0.005, 0, Math.PI);
    graphics.setScale(1000);
    const { collect, target } = createCollector();

    try {
      const vertices = collect(graphics.getChildAt(0));
      const first: number[] = [];
      const second: number[] = [];

      for (let index = 0; index < vertices.length; index += 4) {
        first.push(vertices[index]!, vertices[index + 1]!);
        second.push(vertices[index + 2]!, vertices[index + 3]!);
      }

      for (let sample = 1; sample < 100; sample++) {
        const angle = (sample * Math.PI) / 100;
        const x = Math.cos(angle) * 0.015;
        const y = Math.sin(angle) * 0.015;
        expect(Math.min(distanceToPolyline(x, y, first), distanceToPolyline(x, y, second)) * 1000).toBeLessThanOrEqual(0.25001);
      }
    } finally {
      graphics.destroy();
      target.destroy();
    }
  });

  test('adapts rounded-rectangle corners without changing logical bounds', () => {
    const graphics = new Graphics();
    graphics.fillStyle = gradientPaint();
    graphics.drawRoundedRectangle(0, 0, 0.1, 0.08, 0.03);
    const mesh = graphics.getChildAt(0);
    const bounds = mesh.getLocalBounds().clone();
    graphics.setScale(10000);
    const { collect, target } = createCollector();

    try {
      const vertices = collect(mesh);
      const perimeter = [...vertices.slice(2), vertices[2]!, vertices[3]!];
      const corners = [
        [0.03, 0.03, Math.PI],
        [0.07, 0.03, Math.PI * 1.5],
        [0.07, 0.05, 0],
        [0.03, 0.05, Math.PI / 2],
      ];

      for (const [x, y, start] of corners) {
        for (let sample = 0; sample <= 100; sample++) {
          const angle = start! + (sample * Math.PI) / 200;
          expect(distanceToPolyline(x! + Math.cos(angle) * 0.03, y! + Math.sin(angle) * 0.03, perimeter) * 10000).toBeLessThanOrEqual(
            0.2501,
          );
        }
      }

      expect(mesh.getLocalBounds().equals(bounds)).toBe(true);
    } finally {
      graphics.destroy();
      target.destroy();
      bounds.destroy();
    }
  });

  test('can draw rounded rectangles authored in very small local units', () => {
    const graphics = new Graphics();
    graphics.fillStyle = gradientPaint();
    const { collect, target } = createCollector();

    try {
      graphics.drawRoundedRectangle(0, 0, 0.00005, 0.00002, 0.000005);
      graphics.setScale(1000000);
      const vertices = collect(graphics.getChildAt(0));
      expect(vertices.length).toBeGreaterThan(10);
      expect(Array.from(vertices).every(Number.isFinite)).toBe(true);
    } finally {
      graphics.destroy();
      target.destroy();
    }
  });

  test('uses the exact ellipse for native paths while keeping public contours compatible', () => {
    const path = new GraphicsPath().ellipse(0, 0, 1000, 500);
    const tolerance = 0.0001;
    const native = path._renderContours(tolerance)[0]!.points;
    const perimeter = [...native, native[0]!, native[1]!];
    const legacy = path.contours(tolerance)[0]!.points;
    let legacyError = 0;

    for (let sample = 0; sample <= 200; sample++) {
      const angle = (sample * Math.PI * 2) / 200;
      const x = Math.cos(angle) * 1000;
      const y = Math.sin(angle) * 500;
      expect(distanceToPolyline(x, y, perimeter)).toBeLessThanOrEqual(tolerance + 1e-8);
      legacyError = Math.max(legacyError, distanceToPolyline(x, y, legacy));
    }

    expect(legacyError).toBeGreaterThan(tolerance * 100);
  });

  test('retains a tiny curved fill and snapshots adaptive drawShape commands', () => {
    const path = new GraphicsPath().moveTo(0, 0).quadraticCurveTo(0.005, 0.01, 0.01, 0);
    const graphics = new Graphics();
    graphics.fillColor = Color.red;
    graphics.drawShape(path);
    expect(graphics.children).toHaveLength(1);
    const mesh = graphics.getChildAt(0);
    path.clear().rect(0, 0, 20, 20);
    graphics.setScale(10000);
    const { collect, target } = createCollector();

    try {
      const vertices = collect(mesh);

      for (let sample = 0; sample <= 200; sample++) {
        const t = sample / 200;
        expect(distanceToPolyline(t * 0.01, t * (1 - t) * 0.02, vertices) * 10000).toBeLessThanOrEqual(0.25001);
      }
    } finally {
      graphics.destroy();
      target.destroy();
    }
  });
});
