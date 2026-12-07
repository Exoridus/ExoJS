import { Color } from '#core/Color';
import { Container } from '#rendering/Container';
import { Filter } from '#rendering/filters/Filter';
import type { Mesh } from '#rendering/mesh/Mesh';
import { RenderEntryKind } from '#rendering/plan/renderCommand';
import { RenderPlanBuilder } from '#rendering/plan/RenderPlanBuilder';
import type { GroupScope, ScopeEntry } from '#rendering/plan/RenderScope';
import { Graphics } from '#rendering/primitives/Graphics';
import { GraphicsPath } from '#rendering/primitives/GraphicsPath';
import { RenderTarget } from '#rendering/RenderTarget';
import { RenderTexture } from '#rendering/texture/RenderTexture';

import { createRenderBackendDouble } from '../support/render-backend-double';

class IdentityFilter extends Filter {
  public override apply(): void {}
}

const flattenEntries = (scope: GroupScope): ScopeEntry[] =>
  scope.entries.flatMap(entry => (entry.kind === RenderEntryKind.Group ? flattenEntries(entry.scope) : [entry]));

const collector = (resolution = 1) => {
  const target = new RenderTarget(800, 600, true);
  const builder = {
    backend: { rootResolution: resolution, renderTarget: target },
    get view() {
      return target.view;
    },
    _targetResolution: resolution,
    _isOffscreenCapture: false,
    emitDraw() {},
  } as unknown as RenderPlanBuilder;

  return {
    target,
    builder,
    collect(mesh: Mesh) {
      mesh._collectForRenderPlan(builder);

      return mesh._renderVertices;
    },
  };
};

const extent = (vertices: Float32Array, axis: number) => {
  let min = Infinity;
  let max = -Infinity;

  for (let i = axis; i < vertices.length; i += 2) {
    min = Math.min(min, vertices[i]!);
    max = Math.max(max, vertices[i]!);
  }

  return max - min;
};

describe('Graphics stroke width contracts', () => {
  test('ordinary local lines retain their authored geometry without view preflight', () => {
    for (const options of [undefined, { widthSpace: 'local' }] as const) {
      const graphics = new Graphics();
      const { collect, target } = collector();

      try {
        graphics.lineWidth = 2;

        if (options !== undefined) {
          graphics.strokeOptions = options;
        }

        graphics.drawLine(0, 0, 100, 0);
        const mesh = graphics.getChildAt(0);
        const vertices = collect(mesh);
        const geometry = mesh._renderGeometry;
        const version = geometry?.version;

        expect(graphics._viewGeometryNodes).toBe(0);
        expect(mesh._renderMaterial).toBeNull();
        expect(extent(vertices, 1)).toBe(2);

        for (const zoom of [0.5, 2, 4]) {
          target.view.setCenter(380 + zoom, 290 + zoom).setZoom(zoom);
          expect(collect(mesh)).toBe(vertices);
          expect(mesh._renderGeometry).toBe(geometry);
          expect(geometry?.version).toBe(version);
        }
      } finally {
        graphics.destroy();
        target.destroy();
      }
    }
  });

  test('snapshots style and dash arrays per draw, clears only future authoring style', () => {
    const graphics = new Graphics();
    const dash = [8, 4];
    graphics.lineWidth = 2;
    graphics.strokeOptions = { widthSpace: 'screen', dash, cap: 'round' };
    dash[0] = 100;
    expect(graphics.strokeOptions.dash).toEqual([8, 4]);
    expect(Object.isFrozen(graphics.strokeOptions)).toBe(true);
    graphics.clear();
    expect(graphics.strokeOptions.widthSpace).toBe('local');
    graphics.destroy();
  });

  test.each([0.01, 0.125, 1, 8, 128])('keeps projected polyline width at zoom %s', zoom => {
    const graphics = new Graphics();
    graphics.lineWidth = 2;
    graphics.strokeOptions = { widthSpace: 'screen' };
    graphics.drawPath([0, 0, 100, 0, 200, 0]);
    graphics.setScale(zoom);
    const { collect, target } = collector();

    try {
      expect(extent(collect(graphics.getChildAt(0)), 1) * zoom).toBeCloseTo(2, 4);
    } finally {
      graphics.destroy();
      target.destroy();
    }
  });

  test('preserves local widths and applies a directional minimum under nonuniform scale', () => {
    const graphics = new Graphics();
    graphics.lineWidth = 2;
    graphics.strokeOptions = { minScreenWidth: 3 };
    graphics.drawPath([0, 0, 100, 0, 200, 0]);
    graphics.setScale(4, 0.25);
    const { collect, target } = collector();

    try {
      expect(extent(collect(graphics.getChildAt(0)), 1) * 0.25).toBeCloseTo(3, 5);
    } finally {
      graphics.destroy();
      target.destroy();
    }
  });

  test('does not rebuild a static path for camera translation', () => {
    const graphics = new Graphics();
    graphics.lineWidth = 2;
    graphics.strokeOptions = { widthSpace: 'screen', join: 'round', dash: [8, 4] };
    graphics.drawShape(new GraphicsPath().moveTo(0, 0).lineTo(100, 0).lineTo(100, 100));
    const { collect, target } = collector();
    const mesh = graphics.getChildAt(0);

    try {
      const vertices = collect(mesh);
      const geometry = mesh._renderGeometry;
      const version = geometry?.version;

      for (let frame = 0; frame < 60; frame++) {
        target.view.setCenter(400 + frame / 4, 300 + frame / 3);
        expect(collect(mesh)).toBe(vertices);
        expect(mesh._renderGeometry).toBe(geometry);
        expect(geometry?.version).toBe(version);
      }
    } finally {
      graphics.destroy();
      target.destroy();
    }
  });

  test('tracks only view-dependent subtrees across attach, move, remove and clear', () => {
    const first = new Container();
    const second = new Container();
    const graphics = new Graphics();
    graphics.lineWidth = 2;
    graphics.lineColor = Color.red;
    graphics.strokeOptions = { widthSpace: 'screen' };
    graphics.drawPath([0, 0, 100, 0, 100, 100]);
    first.addChild(graphics);
    expect(first._viewGeometryNodes).toBe(1);
    second.addChild(graphics);
    expect(first._viewGeometryNodes).toBe(0);
    expect(second._viewGeometryNodes).toBe(1);
    graphics.clear();
    expect(second._viewGeometryNodes).toBe(0);
    first.destroy();
    second.destroy();
  });

  test('prepares expanded bounds before the first nested ancestor cull', () => {
    const root = new Container();
    const nested = new Container();
    const graphics = new Graphics();
    graphics.lineWidth = 8;
    graphics.strokeOptions = { widthSpace: 'screen' };
    graphics.drawPath([10100, 0, 10100, 5000, 10100, 10000]);
    graphics.setScale(0.01);
    nested.addChild(graphics);
    root.addChild(nested);
    const target = new RenderTarget(100, 100, true);
    const backend = createRenderBackendDouble({ renderTarget: target });

    try {
      expect(root.getBounds().left).toBeGreaterThan(100);
      const plan = new RenderPlanBuilder().build(root, backend);
      const draws = flattenEntries(plan.passes[0]!.root).filter(entry => entry.kind === RenderEntryKind.Draw);
      expect(draws).toHaveLength(1);
      expect(draws[0]!.command.minX).toBeLessThan(100);
      expect(root.getBounds().left).toBeGreaterThan(100);
    } finally {
      root.destroy();
      target.destroy();
    }
  });

  test.each(['filter', 'cache'] as const)('preserves the enclosing logical metric inside a %s capture', kind => {
    const graphics = new Graphics();
    graphics.lineWidth = 6;
    graphics.strokeOptions = { widthSpace: 'screen' };
    graphics.drawPath([10, 50, 50, 50, 90, 50]);

    if (kind === 'filter') {
      const filter = new IdentityFilter();
      filter.resolution = 0.5;
      graphics.filters = [filter];
    } else {
      graphics.cacheAsTexture = true;
      graphics.cacheResolution = 0.5;
    }

    const target = new RenderTarget(100, 100, true);
    target.view.setZoom(0.25);
    const backend = createRenderBackendDouble({ renderTarget: target, rootResolution: 2 });

    try {
      const plan = new RenderPlanBuilder().build(graphics, backend);
      const entry = flattenEntries(plan.passes[0]!.root)[0]!;
      expect(entry.kind).toBe(RenderEntryKind.Barrier);

      if (entry.kind === RenderEntryKind.Barrier) {
        expect(entry.scope.resolution).toBe(0.5);
        expect(entry.scope.top).toBeLessThanOrEqual(38);
        expect(entry.scope.top + entry.scope.height).toBeGreaterThanOrEqual(62);
      }

      expect(extent(graphics.getChildAt(0)._renderVertices, 1)).toBeCloseTo(24, 5);
    } finally {
      graphics.destroy();
      target.destroy();
    }
  });

  test('flushes a queued view before switching width geometry for another view', () => {
    const graphics = new Graphics();
    graphics.lineWidth = 6;
    graphics.strokeOptions = { widthSpace: 'screen' };
    graphics.drawPath([10, 50, 50, 50, 90, 50]);
    const mesh = graphics.getChildAt(0);
    const first = collector();
    const second = collector(2);
    first.target.view.setZoom(0.5);
    second.target.view.setZoom(4);

    try {
      first.collect(mesh);
      expect(extent(mesh._renderVertices, 1)).toBeCloseTo(12, 5);
      const pending = vi.fn(() => {
        expect(extent(mesh._renderVertices, 1)).toBeCloseTo(12, 5);
      });
      mesh._retainRenderData(pending);
      second.collect(mesh);
      expect(pending).toHaveBeenCalledTimes(1);
      expect(extent(mesh._renderVertices, 1)).toBeCloseTo(1.5, 5);
      first.collect(mesh);
      expect(extent(mesh._renderVertices, 1)).toBeCloseTo(12, 5);
    } finally {
      graphics.destroy();
      first.target.destroy();
      second.target.destroy();
    }
  });

  test('keeps mutable authored Mesh geometry as the explicit escape hatch', () => {
    const graphics = new Graphics();
    graphics.lineWidth = 6;
    graphics.strokeOptions = { widthSpace: 'screen' };
    graphics.drawPath([10, 50, 50, 50, 90, 50]);
    graphics.setScale(0.1);
    const mesh = graphics.getChildAt(0);
    const { collect, target } = collector();

    try {
      expect(extent(collect(mesh), 1)).toBeCloseTo(60, 5);
      const authored = mesh.vertices;
      expect(extent(authored, 1)).toBeCloseTo(6, 5);
      authored[0] = 123;
      mesh.recomputeLocalBounds();
      expect(collect(mesh)).toBe(authored);
      expect(graphics._viewGeometryNodes).toBe(0);
    } finally {
      graphics.destroy();
      target.destroy();
    }
  });

  test('accepts zero width and fully OFF dash intervals as empty rendering selections', () => {
    const graphics = new Graphics();
    const { collect, target } = collector();

    try {
      graphics.strokeOptions = { cap: 'round' };
      expect(() => graphics.drawLine(0, 0, 10, 0)).not.toThrow();
      expect(collect(graphics.getChildAt(0))).toHaveLength(0);
      graphics.clear();
      graphics.lineWidth = 2;
      graphics.strokeOptions = { widthSpace: 'screen', dash: [1, 100], dashOffset: 10 };
      expect(() => graphics.drawLine(0, 0, 10, 0)).not.toThrow();
      expect(collect(graphics.getChildAt(0))).toHaveLength(0);
      graphics.setScale(20);
      expect(collect(graphics.getChildAt(0)).length).toBeGreaterThan(0);
    } finally {
      graphics.destroy();
      target.destroy();
    }
  });

  test('validates projected one-sided offsets in their actual screen metric', () => {
    const graphics = new Graphics();
    graphics.lineWidth = 6;
    graphics.strokeOptions = { widthSpace: 'screen', alignment: 'inside' };
    graphics.setScale(10);
    const { collect, target } = collector();

    try {
      expect(() => graphics.drawRectangle(0, 0, 10, 10)).not.toThrow();
      expect(extent(collect(graphics.getChildAt(0)), 0)).toBeCloseTo(10, 5);
    } finally {
      graphics.destroy();
      target.destroy();
    }
  });

  test('retains the final edge of an explicitly open path returning to its start', () => {
    const graphics = new Graphics();
    graphics.lineWidth = 2;
    graphics.strokeOptions = { widthSpace: 'screen', cap: 'round' };
    graphics.drawShape(new GraphicsPath().moveTo(0, 0).lineTo(10, 0).lineTo(10, 10).lineTo(0, 10).lineTo(0, 0));
    const mesh = graphics.getChildAt(0);
    const { collect, target } = collector();

    try {
      const vertices = collect(mesh);
      const indices = mesh._renderIndices!;
      const cross = (a: number, b: number, px: number, py: number): number =>
        (vertices[b * 2]! - vertices[a * 2]!) * (py - vertices[a * 2 + 1]!) -
        (vertices[b * 2 + 1]! - vertices[a * 2 + 1]!) * (px - vertices[a * 2]!);
      let covered = false;

      for (let i = 0; i < indices.length; i += 3) {
        const values = [
          cross(indices[i]!, indices[i + 1]!, 0, 5),
          cross(indices[i + 1]!, indices[i + 2]!, 0, 5),
          cross(indices[i + 2]!, indices[i]!, 0, 5),
        ];
        covered ||= values.every(value => value >= 0) || values.every(value => value <= 0);
      }

      expect(covered).toBe(true);
    } finally {
      graphics.destroy();
      target.destroy();
    }
  });

  test('reuses a static texture cache when capture density differs from camera zoom', () => {
    const graphics = new Graphics();
    graphics.lineWidth = 2;
    graphics.strokeOptions = { widthSpace: 'screen' };
    graphics.drawLine(40, 50, 60, 50);
    graphics.cacheAsTexture = true;
    const target = new RenderTarget(100, 100, true);
    target.view.setZoom(2);
    const backend = createRenderBackendDouble({ renderTarget: target });
    const builder = new RenderPlanBuilder();

    try {
      const first = flattenEntries(builder.build(graphics, backend).passes[0]!.root)[0]!;
      expect(first.kind).toBe(RenderEntryKind.Barrier);

      if (first.kind !== RenderEntryKind.Barrier) {
        return;
      }

      const { left, top, width, height, resolution } = first.scope;
      graphics._renderPlanStoreCacheTexture(new RenderTexture(width, height), left, top, width, height, resolution);
      const version = graphics.getChildAt(0)._renderGeometry!.version;
      const second = flattenEntries(builder.build(graphics, backend).passes[0]!.root)[0]!;
      expect(second.kind).toBe(RenderEntryKind.Barrier);

      if (second.kind === RenderEntryKind.Barrier) {
        expect(second.scope.childPlan).toBeNull();
      }

      expect(graphics.getChildAt(0)._renderGeometry!.version).toBe(version);
    } finally {
      graphics.destroy();
      target.destroy();
    }
  });
});
