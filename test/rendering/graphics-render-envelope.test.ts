import { Color } from '#core/Color';
import { buildCircle, buildPath, buildPolygon, buildRoundedRectangle } from '#math/geometry';
import { Rectangle } from '#math/Rectangle';
import { Container } from '#rendering/Container';
import { Filter } from '#rendering/filters/Filter';
import { Mesh } from '#rendering/mesh/Mesh';
import { RenderEntryKind } from '#rendering/plan/renderCommand';
import { RenderPlanBuilder } from '#rendering/plan/RenderPlanBuilder';
import { RenderPlanOptimizer } from '#rendering/plan/RenderPlanOptimizer';
import type { GroupScope, ScopeEntry } from '#rendering/plan/RenderScope';
import { createAnalyticGraphicsFill } from '#rendering/primitives/analyticGraphicsFill';
import { Graphics } from '#rendering/primitives/Graphics';
import { GraphicsPath } from '#rendering/primitives/GraphicsPath';
import { RenderTarget } from '#rendering/RenderTarget';
import { RetainedContainer } from '#rendering/RetainedContainer';

import { createRenderBackendDouble } from '../support/render-backend-double';

class IdentityFilter extends Filter {
  public override apply(): void {}
}

const flattenEntries = (scope: GroupScope): ScopeEntry[] =>
  scope.entries.flatMap(entry => (entry.kind === RenderEntryKind.Group ? flattenEntries(entry.scope) : [entry]));

const tinyCircle = (): Graphics => {
  const graphics = new Graphics();
  graphics.fillColor = Color.red;
  graphics.drawCircle(0, 0, 0.005);
  graphics.setScale(1000).setPosition(10, 104);

  return graphics;
};

describe('Graphics rendering envelopes', () => {
  test('bounds all admitted analytic quads before choosing a transform', () => {
    const descriptors = [
      { kind: 'ellipse' as const, x: -20.3, y: -5.2, width: 40, height: 10 },
      { kind: 'roundedRectangle' as const, x: 20.3, y: 40, width: 40, height: 20, radius: 4 },
    ];
    const transforms = [
      [1, 0, 0, 1],
      [0.2, 0, 0, 0.8],
      [0, -0.5, 0.5, 0],
      [2, 1, 0, 1],
      [4, -2, 3, 5],
      [100, 0, 0, 100],
    ] as const;

    for (const descriptor of descriptors) {
      const fill = createAnalyticGraphicsFill(descriptor)!;
      const bounds = fill.bounds;
      let accepted = 0;

      try {
        for (const transform of transforms) {
          if (!fill.update(transform[0], transform[1], transform[2], transform[3])) {
            continue;
          }

          accepted++;
          expect(fill.bounds).toBe(bounds);

          for (let index = 0; index < fill.vertices.length; index += 2) {
            expect(fill.vertices[index]).toBeGreaterThanOrEqual(bounds.x);
            expect(fill.vertices[index]).toBeLessThanOrEqual(bounds.x + bounds.width);
            expect(fill.vertices[index + 1]).toBeGreaterThanOrEqual(bounds.y);
            expect(fill.vertices[index + 1]).toBeLessThanOrEqual(bounds.y + bounds.height);
          }
        }

        expect(accepted).toBeGreaterThanOrEqual(4);
        expect(bounds.width).toBeLessThanOrEqual(descriptor.width * 2 + 0.00001);
        expect(bounds.height).toBeLessThanOrEqual(descriptor.height * 2 + 0.00001);
      } finally {
        fill.destroy();
      }
    }
  });

  test('keeps separate path children bounded to their own subpath before filter capture', () => {
    const graphics = new Graphics();
    graphics.fillColor = Color.red;
    graphics.drawShape(new GraphicsPath().rect(0, 0, 10, 10).rect(100000, 0, 10, 10));
    const first = graphics.getChildAt(0);
    first.filters = [new IdentityFilter()];
    const target = new RenderTarget(100, 100, true);
    const backend = createRenderBackendDouble({ renderTarget: target });

    try {
      expect(first._getRenderBounds().width).toBe(10);
      expect(graphics.getChildAt(1)._getRenderBounds().width).toBe(10);
      expect(graphics.getChildAt(1)._inCullRect(target.view.getBounds())).toBe(false);
      const plan = new RenderPlanBuilder().build(graphics, backend);
      const entry = flattenEntries(plan.passes[0]!.root)[0]!;
      expect(entry.kind).toBe(RenderEntryKind.Barrier);

      if (entry.kind === RenderEntryKind.Barrier) {
        expect(entry.scope.width).toBe(10);
        expect(entry.scope.height).toBe(10);
      }
    } finally {
      graphics.destroy();
      target.destroy();
    }
  });

  test('includes analytic coverage before the first parent cull and effect capture', () => {
    const root = new Container();
    const nested = new Container();
    const graphics = new Graphics();
    graphics.fillColor = Color.red;
    graphics.drawCircle(55, 50, 5);
    root.addChild(nested);
    nested.addChild(graphics);
    const view = new Rectangle(0, 0, 49.8, 100);
    const target = new RenderTarget(100, 100, true);
    const backend = createRenderBackendDouble({ renderTarget: target });

    try {
      const publicLeft = graphics.getBounds().left;
      expect(publicLeft).toBeGreaterThan(49.8);
      expect(root._inCullRect(view)).toBe(true);
      graphics.filters = [new IdentityFilter()];
      const plan = new RenderPlanBuilder().build(root, backend);
      const entry = flattenEntries(plan.passes[0]!.root)[0]!;
      expect(entry.kind).toBe(RenderEntryKind.Barrier);

      if (entry.kind === RenderEntryKind.Barrier) {
        expect(entry.scope.left).toBeLessThanOrEqual(48);
        expect(entry.scope.left + entry.scope.width).toBeGreaterThanOrEqual(62);
      }

      expect(graphics.getBounds().left).toBe(publicLeft);
    } finally {
      root.destroy();
      view.destroy();
      target.destroy();
    }
  });

  test('preserves order where analytic coverage overlaps outside mathematical bounds', () => {
    const graphics = new Graphics();
    graphics.fillColor = Color.red;
    graphics.drawCircle(80, 50, 5);
    graphics.fillColor = Color.green;
    graphics.drawRoundedRectangle(20.3, 40, 20, 20, 4);
    graphics.fillColor = Color.blue;
    graphics.drawCircle(10.2, 50, 10);
    const target = new RenderTarget(100, 100, true);
    const backend = createRenderBackendDouble({ renderTarget: target });

    try {
      const plan = new RenderPlanBuilder().build(graphics, backend);
      const draws = flattenEntries(plan.passes[0]!.root).filter(entry => entry.kind === RenderEntryKind.Draw);
      expect(draws[1]!.command.minX).toBeLessThan(draws[2]!.command.maxX);
      RenderPlanOptimizer.optimize(plan);
      const order = flattenEntries(plan.passes[0]!.root).flatMap(entry =>
        entry.kind === RenderEntryKind.Draw ? [graphics.children.indexOf(entry.command.drawable as Mesh)] : [],
      );
      expect(order).toEqual([0, 1, 2]);
    } finally {
      graphics.destroy();
      target.destroy();
    }
  });

  test('preserves custom container bounds used as viewport and layout boxes', () => {
    class Viewport extends Container {
      public override updateBounds(): this {
        this._bounds.reset().addCoords(0, 0).addCoords(20, 20);

        return this;
      }
    }

    const viewport = new Viewport();
    viewport.addChild(tinyCircle());

    try {
      expect(viewport._getRenderBounds().equals(viewport.getBounds())).toBe(true);
      expect(viewport._getRenderBounds().height).toBe(20);
    } finally {
      viewport.destroy();
    }
  });

  test('preserves the authored Mesh AABB and public path bounds', () => {
    const circle = tinyCircle();
    const data = buildCircle(0, 0, 0.005);
    const authored = new Mesh({ vertices: data.vertices, indices: data.indices });
    const curve = new Graphics();
    curve.fillColor = Color.red;
    curve.drawShape(new GraphicsPath().moveTo(0, 0).bezierCurveTo(100, 100, -100, 100, 0, 0).closePath());

    try {
      expect(circle.getChildAt(0).getLocalBounds().equals(authored.getLocalBounds())).toBe(true);
      expect(curve.getBounds().height).toBe(75);
    } finally {
      circle.destroy();
      authored.destroy();
      curve.destroy();
    }
  });

  test('preserves authored ellipse, curved-stroke, and rounded-rectangle arrays', () => {
    const path = new GraphicsPath().ellipse(0, 0, 30, 10);
    const contour = path.contours()[0]!;
    const fill = buildPolygon([...contour.points]);
    const stroke = buildPath([...contour.points, contour.points[0]!, contour.points[1]!], 3);
    const graphics = new Graphics();
    graphics.fillColor = Color.red;
    graphics.lineWidth = 3;
    graphics.drawShape(path);
    graphics.drawRoundedRectangle(0, 0, 120, 36, 8);

    try {
      expect(graphics.getChildAt(0).vertices).toEqual(fill.vertices);
      expect(graphics.getChildAt(0).indices).toEqual(fill.indices);
      expect(graphics.getChildAt(1).vertices).toEqual(stroke.vertices);
      expect(graphics.getChildAt(1).indices).toEqual(stroke.indices);
      expect(graphics.getChildAt(2).vertices).toEqual(buildRoundedRectangle(0, 0, 120, 36, 8).vertices);
    } finally {
      graphics.destroy();
    }
  });

  test('admits a mathematical curve entering the view through nested parents', () => {
    const root = new Container();
    const nested = new Container();
    const circle = tinyCircle();
    root.addChild(nested);
    nested.addChild(circle);
    const view = new Rectangle(0, 0, 100, 100);

    try {
      expect(root.getBounds().top).toBeGreaterThan(100);
      expect(root._inCullRect(view)).toBe(true);
      circle.getChildAt(0).vertices[0] = 0;
      expect(root._inCullRect(view)).toBe(false);
    } finally {
      root.destroy();
      view.destroy();
    }
  });

  test('retains the envelope when a transform group moves after public bounds are read', () => {
    const root = new Container();
    const group = new RetainedContainer();
    const circle = tinyCircle();
    root.addChild(group);
    group.addChild(circle);
    const view = new Rectangle(0, 0, 100, 100);

    try {
      expect(root._inCullRect(view)).toBe(true);
      group.y = 20;
      root.getBounds();
      expect(root._inCullRect(view)).toBe(false);
      group.y = 0;
      root.getBounds();
      expect(root._inCullRect(view)).toBe(true);
    } finally {
      root.destroy();
      view.destroy();
    }
  });

  test('captures the mathematical extent for filters without changing public bounds', () => {
    const graphics = tinyCircle();
    graphics.setPosition(20, 20);
    graphics.filters = [new IdentityFilter()];
    const target = new RenderTarget(100, 100, true);
    const backend = createRenderBackendDouble({ renderTarget: target });
    const builder = new RenderPlanBuilder();

    try {
      const publicBounds = graphics.getBounds().clone();
      const plan = builder.build(graphics, backend);
      const entry = plan.passes[0]!.root.entries[0]!;
      expect(entry.kind).toBe(RenderEntryKind.Barrier);

      if (entry.kind === RenderEntryKind.Barrier) {
        expect(entry.scope.left).toBeLessThanOrEqual(15);
        expect(entry.scope.top).toBeLessThanOrEqual(15);
        expect(entry.scope.left + entry.scope.width).toBeGreaterThanOrEqual(25);
        expect(entry.scope.top + entry.scope.height).toBeGreaterThanOrEqual(25);
      }

      expect(graphics.getBounds().equals(publicBounds)).toBe(true);
      publicBounds.destroy();
    } finally {
      graphics.destroy();
      target.destroy();
    }
  });
});
