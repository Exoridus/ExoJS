import { Color } from '#core/Color';
import { Circle } from '#math/Circle';
import { Rectangle } from '#math/Rectangle';
import { Container } from '#rendering/Container';
import { Filter } from '#rendering/filters/Filter';
import type { Mesh } from '#rendering/mesh/Mesh';
import { RenderEntryKind } from '#rendering/plan/renderCommand';
import { RenderPlanBuilder } from '#rendering/plan/RenderPlanBuilder';
import type { GroupScope, ScopeEntry } from '#rendering/plan/RenderScope';
import { Graphics } from '#rendering/primitives/Graphics';
import { GraphicsPath } from '#rendering/primitives/GraphicsPath';
import { RenderTarget } from '#rendering/RenderTarget';

import { createRenderBackendDouble } from '../support/render-backend-double';

class IdentityFilter extends Filter {
  public override apply(): void {}
}

const flattenEntries = (scope: GroupScope): ScopeEntry[] =>
  scope.entries.flatMap(entry => (entry.kind === RenderEntryKind.Group ? flattenEntries(entry.scope) : [entry]));

const createCollector = (target: RenderTarget): ((mesh: Mesh) => Float32Array) => {
  const builder = {
    backend: { renderTarget: target },
    view: target.view,
    _targetResolution: 1,
    _isOffscreenCapture: false,
    emitDraw() {},
  } as unknown as RenderPlanBuilder;

  return mesh => {
    mesh._collectForRenderPlan(builder);

    return mesh._renderVertices;
  };
};

describe('Graphics cut rendering fallback', () => {
  test('captures a narrow Boolean result at its full requested resolution', () => {
    const source = new GraphicsPath().rect(0, 0, 100000, 10);
    const cut = new Rectangle(-10, -10, 100000, 30);
    const graphics = new Graphics({ fill: Color.red });
    graphics.x = -99990;
    graphics.addShape(source).cutShape(cut);
    const mesh = graphics.getChildAt(0);
    mesh.filters = [new IdentityFilter()];
    const target = new RenderTarget(100, 100, true);
    const backend = createRenderBackendDouble({ renderTarget: target, maxTextureSize: 4096 });

    try {
      expect(mesh.getBounds().width).toBe(10);
      const plan = new RenderPlanBuilder().build(graphics, backend);
      const entry = flattenEntries(plan.passes[0]!.root)[0]!;
      expect(entry.kind).toBe(RenderEntryKind.Barrier);

      if (entry.kind === RenderEntryKind.Barrier) {
        expect(entry.scope.resolution).toBe(1);
        expect([entry.scope.left, entry.scope.top, entry.scope.width, entry.scope.height]).toEqual([0, 0, 10, 10]);
      }

      expect(mesh._getRenderBounds().equals(mesh.getBounds())).toBe(true);
    } finally {
      graphics.destroy();
      cut.destroy();
      target.destroy();
    }
  });

  test('culls the Boolean result through parents without retaining the removed source extent', () => {
    const source = new GraphicsPath().rect(0, 0, 100000, 10);
    const cut = new Rectangle(-10, -10, 100000, 30);
    const graphics = new Graphics({ fill: Color.red });
    const root = new Container();
    graphics.x = -99990;
    graphics.addShape(source).cutShape(cut);
    root.addChild(graphics);
    const visible = new Rectangle(0, 0, 100, 100);
    const removed = new Rectangle(-1000, 0, 10, 10);

    try {
      expect(root._inCullRect(visible)).toBe(true);
      expect(graphics.getChildAt(0)._inCullRect(removed)).toBe(false);
      expect(root._inCullRect(removed)).toBe(false);
    } finally {
      root.destroy();
      cut.destroy();
      visible.destroy();
      removed.destroy();
    }
  });

  test.each(['circle', 'path'] as const)('keeps %s cuts fixed and restores native detail only after the final cut is removed', kind => {
    const source = kind === 'circle' ? new Circle(0, 0, 1) : new GraphicsPath().ellipse(0, 0, 1, 1);
    const first = new Rectangle(10, 10, 1, 1);
    const second = new Rectangle(20, 20, 1, 1);
    const graphics = new Graphics({ fill: Color.red });
    const handle = graphics.addShape(source);
    const mesh = graphics.getChildAt(0);
    const target = new RenderTarget(800, 600, true);
    const collect = createCollector(target);
    graphics.setScale(100);

    try {
      const native = collect(mesh);
      handle.cutShape(first).cutShape(second);
      const fixed = collect(mesh);
      const geometry = mesh._renderGeometry;
      expect(fixed).not.toBe(native);
      expect(mesh._renderMaterial).toBeNull();
      expect(mesh._autoBatchGeometry).toBe(true);
      expect(mesh._getRenderBounds().equals(mesh.getBounds())).toBe(true);

      graphics.setScale(200).setPosition(50, 50);
      target.view.setZoom(3);
      expect(collect(mesh)).toBe(fixed);
      expect(mesh._renderGeometry).toBe(geometry);

      first.destroy();
      const remaining = collect(mesh);
      graphics.setScale(100);
      expect(collect(mesh)).toBe(remaining);
      expect(mesh._renderMaterial).toBeNull();

      second.destroy();
      const restored = collect(mesh);
      expect(graphics.getChildAt(0)).toBe(mesh);
      expect(restored).not.toBe(remaining);

      if (kind === 'circle') {
        expect(mesh._renderMaterial).not.toBeNull();
        expect(mesh._getRenderBounds().width).toBe(400);
      } else {
        expect(restored.length).toBeGreaterThan(fixed.length);
        expect(mesh._getRenderBounds().width).toBe(200);
      }
    } finally {
      graphics.destroy();
      first.destroy();
      second.destroy();

      if (source instanceof Circle) {
        source.destroy();
      }

      target.destroy();
    }
  });

  test('preserves escaped cut arrays across zoom and restores in-place live rectangle edits after removal', () => {
    const source = new Rectangle(0, 0, 20, 20);
    const cut = new Rectangle(5, 5, 4, 4);
    const graphics = new Graphics({ fill: Color.red });
    graphics.addShape(source).cutShape(cut);
    const mesh = graphics.getChildAt(0);
    const vertices = mesh.vertices;
    const indices = mesh.indices;
    const target = new RenderTarget(800, 600, true);
    const collect = createCollector(target);

    try {
      graphics.setScale(100);
      expect(collect(mesh)).toBe(vertices);
      expect(mesh.vertices).toBe(vertices);
      expect(mesh.indices).toBe(indices);
      cut.width = 8;
      const edited = mesh.vertices;
      expect(edited).not.toBe(vertices);
      expect(graphics.getChildAt(0)).toBe(mesh);
      graphics.setScale(200);
      expect(collect(mesh)).toBe(edited);

      cut.destroy();
      const restored = mesh.vertices;
      const restoredIndices = mesh.indices;
      source.position.set(3, 4);
      source.width = 30;
      expect(mesh.vertices).toBe(restored);
      expect(mesh.indices).toBe(restoredIndices);
      expect(mesh.getLocalBounds().equals(source)).toBe(true);
      expect(collect(mesh)).toBe(restored);
      expect(mesh._renderMaterial).toBeNull();
      expect(mesh._autoBatchGeometry).toBe(false);
    } finally {
      graphics.destroy();
      source.destroy();
      cut.destroy();
      target.destroy();
    }
  });
});
