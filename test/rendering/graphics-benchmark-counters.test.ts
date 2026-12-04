import { Color } from '#core/Color';
import { Geometry } from '#rendering/geometry/Geometry';
import { Mesh } from '#rendering/mesh/Mesh';
import type { AnalyticGraphicsFill } from '#rendering/primitives/analyticGraphicsFill';
import { Graphics } from '#rendering/primitives/Graphics';

import { graphicsGeometryWorkDelta, observeGraphicsGeometryWork } from '../perf/graphics/geometryWorkCounters';

describe('Graphics benchmark geometry counters', () => {
  test('counts native variant allocation without treating a cache hit as new geometry', () => {
    const graphics = new Graphics();
    graphics.fillColor = Color.white;
    graphics.drawRectangle(0, 0, 20, 10);
    const child = graphics.getChildAt(0);
    const originalInvalidate = Geometry.prototype.invalidate;
    const counts = observeGraphicsGeometryWork(graphics);

    try {
      const before = counts.read();
      const first = child._renderGeometry!;

      expect(child._renderGeometry).toBe(first);
      first.invalidate();
      expect(graphicsGeometryWorkDelta(counts.read(), before)).toEqual({
        graphicsVariantAllocations: 1,
        adaptiveVariantAllocations: 0,
        geometryInvalidations: 1,
        analyticEncodedGeometryUpdates: null,
      });
    } finally {
      counts.restore();
      expect(Geometry.prototype.invalidate).toBe(originalInvalidate);
      graphics.destroy();
    }
  });

  test('counts encoded analytic updates while excluding identical rotations and repeated calls', () => {
    const graphics = new Graphics();
    graphics.fillColor = Color.white;
    graphics.drawCircle(0, 0, 20);
    const child = graphics.getChildAt(0);
    const analytic = (child as unknown as { readonly _analytic: AnalyticGraphicsFill })._analytic;
    const prototype = Object.getPrototypeOf(analytic) as { update: AnalyticGraphicsFill['update'] };
    const originalUpdate = prototype.update;
    const counts = observeGraphicsGeometryWork(graphics);

    try {
      expect(analytic.update(1, 0, 0, 1)).toBe(true);
      expect(analytic.update(1, 0, 0, 1)).toBe(true);
      const angle = Math.PI / 180;
      expect(analytic.update(Math.cos(angle), -Math.sin(angle), Math.sin(angle), Math.cos(angle))).toBe(true);
      expect(analytic.update(2, 0, 0, 2)).toBe(true);
      expect(counts.read()).toEqual({
        graphicsVariantAllocations: 0,
        adaptiveVariantAllocations: 0,
        geometryInvalidations: 2,
        analyticEncodedGeometryUpdates: 2,
      });
    } finally {
      counts.restore();
      expect(prototype.update).toBe(originalUpdate);
      graphics.destroy();
    }
  });

  test('reports absent native hooks as unavailable while observing actual Geometry invalidations', () => {
    const graphics = new Graphics();
    const mesh = new Mesh({ vertices: new Float32Array([0, 0, 1, 0, 0, 1]) });
    const geometry = new Geometry({
      vertexData: new Float32Array([0, 0, 1, 0, 0, 1]),
      stride: 8,
      attributes: [{ name: 'a_position', size: 2, type: 'f32', offset: 0, normalized: false }],
    });
    graphics.addChild(mesh);
    const counts = observeGraphicsGeometryWork(graphics);

    try {
      geometry.invalidate();
      expect(counts.read()).toEqual({
        graphicsVariantAllocations: null,
        adaptiveVariantAllocations: null,
        geometryInvalidations: 1,
        analyticEncodedGeometryUpdates: null,
      });
    } finally {
      counts.restore();
      graphics.destroy();
      mesh.destroy();
      geometry.destroy();
    }
  });
});
