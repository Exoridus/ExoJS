import { Color } from '#core/Color';
import { Filter } from '#rendering/filters/Filter';
import type { Mesh } from '#rendering/mesh/Mesh';
import { RenderEntryKind } from '#rendering/plan/renderCommand';
import { RenderPlanBuilder } from '#rendering/plan/RenderPlanBuilder';
import { inheritedScreenProjection } from '#rendering/plan/screenProjection';
import { gpuGraphicsStrokeBatchMaterial } from '#rendering/primitives/gpuGraphicsStroke';
import { Graphics } from '#rendering/primitives/Graphics';
import type { RenderBackend } from '#rendering/RenderBackend';
import { RenderBackendType } from '#rendering/RenderBackendType';
import { RenderTarget } from '#rendering/RenderTarget';
import { RenderTexture } from '#rendering/texture/RenderTexture';

import { createRenderBackendDouble } from '../support/render-backend-double';

class IdentityFilter extends Filter {
  public override apply(): void {}
}

const extentY = (vertices: Float32Array): number => {
  let low = Infinity;
  let high = -Infinity;

  for (let i = 1; i < vertices.length; i += 2) {
    low = Math.min(low, vertices[i]!);
    high = Math.max(high, vertices[i]!);
  }

  return high - low;
};

const runtime = (backendType = RenderBackendType.WebGl2, rootResolution = 1) => {
  const root = new RenderTarget(100, 100, true);
  let target: RenderTarget = root;
  const backend: RenderBackend = {
    ...createRenderBackendDouble({ renderTarget: root, backendType, rootResolution }),
    get renderTarget() {
      return target;
    },
    get view() {
      return target.view;
    },
    setRenderTarget(value) {
      target = value ?? root;

      return this;
    },
    setView(value) {
      target.setView(value);

      return this;
    },
    execute(pass) {
      pass.execute(this);

      return this;
    },
    releaseRenderTexture(texture) {
      texture.destroy();

      return this;
    },
  };

  return { root, backend };
};

describe('Graphics stroke capture projections', () => {
  test.each([1, 0.25, 0.001])('keeps odd-sized fractional root viewport width independent of capture density %s', density => {
    const target = new RenderTarget(101, 101, true);
    target.view.viewport.set(0, 0, 0.37, 0.53);
    const backend = createRenderBackendDouble({ renderTarget: target, rootResolution: 1.25 });
    const drawing = new Graphics();
    drawing.lineWidth = 6;
    drawing.strokeOptions = { widthSpace: 'screen' };
    drawing.drawPath([40, 50, 50, 50, 60, 50]);
    const builder = new RenderPlanBuilder();

    try {
      builder.build(drawing, backend);
      const expected = extentY(drawing.getChildAt(0)._renderVertices);
      const filter = new IdentityFilter();
      filter.resolution = density;
      drawing.filters = [filter];
      builder.build(drawing, backend);
      expect(extentY(drawing.getChildAt(0)._renderVertices)).toBeCloseTo(expected, 5);
    } finally {
      drawing.destroy();
      target.destroy();
    }
  });

  test.each([
    { backendType: RenderBackendType.WebGl2, rootResolution: 1 },
    { backendType: RenderBackendType.WebGl2, rootResolution: 2 },
    { backendType: RenderBackendType.WebGpu, rootResolution: 1 },
    { backendType: RenderBackendType.WebGpu, rootResolution: 2 },
  ])('a detached node mask restores explicit-target GPU geometry and metric on $backendType at DPR $rootResolution', settings => {
    const { root, backend } = runtime(settings.backendType, settings.rootResolution);
    root.view.setZoom(10);
    const drawing = new Graphics();
    drawing.fillColor = Color.white;
    drawing.drawRectangle(0, 0, 100, 100);
    const mask = new Graphics();
    mask.lineWidth = 2;
    mask.strokeOptions = { widthSpace: 'screen' };
    mask.drawPath([40, 50, 50, 50, 60, 50]);
    drawing.mask = mask;
    const explicit = new RenderTexture(100, 100);
    const mesh = mask.getChildAt(0);

    try {
      drawing.render(backend);
      expect(mesh._renderMaterial).toBeNull();
      expect(extentY(mesh._renderVertices)).toBeCloseTo(0.2, 4);
      const captureVertices = mesh._renderVertices;
      expect(inheritedScreenProjection(backend)).toBeUndefined();
      backend.setRenderTarget(explicit);
      mask.render(backend);
      const geometry = mesh._renderGeometry!;
      const material = mesh._renderMaterial!;
      const vertices = mesh._renderVertices;
      const version = geometry.version;
      expect(gpuGraphicsStrokeBatchMaterial(material)).not.toBeNull();
      expect(geometry.usage).toBe('static');
      expect(vertices).not.toBe(captureVertices);
      expect(extentY(vertices)).toBe(0);

      // The GPU stream contains the centerline and a signed logical width,
      // not an already expanded outline. Explicit targets use one texel per
      // screen pixel, independently of the enclosing root's zoom and DPR.
      const colors = mesh._renderColors!;
      expect(new Float32Array(colors.buffer, colors.byteOffset, colors.length).every(width => width === -2)).toBe(true);
      expect(material._blocks[0]!.float32.slice(0, 2)).toEqual(new Float32Array([1, 0]));

      for (const zoom of [2, 4, 1]) {
        explicit.view.setZoom(zoom);
        mask.render(backend);
        expect(mesh._renderGeometry).toBe(geometry);
        expect(geometry.version).toBe(version);
        expect(mesh._renderVertices).toBe(vertices);
        expect(mesh._renderMaterial).toBe(material);
        expect(inheritedScreenProjection(backend)).toBeUndefined();
      }

      backend.setRenderTarget(root);
      drawing.render(backend);
      expect(mesh._renderMaterial).toBeNull();
      expect(extentY(mesh._renderVertices)).toBeCloseTo(0.2, 4);
      expect(inheritedScreenProjection(backend)).toBeUndefined();
    } finally {
      drawing.destroy();
      mask.destroy();
      explicit.destroy();
      root.destroy();
    }
  });

  test('restores inherited projection context after a throwing mask subrender', () => {
    class ThrowingMask extends Graphics {
      public override render(): this {
        throw new Error('mask failure');
      }
    }
    const { root, backend } = runtime();
    const drawing = new Graphics();
    drawing.fillColor = Color.white;
    drawing.drawRectangle(0, 0, 100, 100);
    const mask = new ThrowingMask();
    drawing.mask = mask;

    try {
      expect(() => drawing.render(backend)).toThrow('mask failure');
      expect(inheritedScreenProjection(backend)).toBeUndefined();
      expect(backend.renderTarget).toBe(root);
    } finally {
      drawing.destroy();
      mask.destroy();
      root.destroy();
    }
  });

  test('includes low-density analytic padding in capture bounds before allocating the target', () => {
    const { root, backend } = runtime();
    root.view.setZoom(2);
    const drawing = new Graphics();
    drawing.lineWidth = 2;
    drawing.strokeOptions = { widthSpace: 'screen' };
    drawing.drawLine(40, 50, 60, 50);
    const filter = new IdentityFilter();
    filter.resolution = 0.25;
    drawing.filters = [filter];

    try {
      const plan = new RenderPlanBuilder().build(drawing, backend);
      const entry = plan.passes[0]!.root.entries[0]!;
      expect(entry.kind).toBe(RenderEntryKind.Barrier);

      if (entry.kind !== RenderEntryKind.Barrier) {
        return;
      }

      const vertices = (drawing.getChildAt(0) as Mesh)._renderVertices;

      for (let index = 0; index < vertices.length; index += 2) {
        expect(vertices[index]).toBeGreaterThanOrEqual(entry.scope.left);
        expect(vertices[index]).toBeLessThanOrEqual(entry.scope.left + entry.scope.width);
        expect(vertices[index + 1]).toBeGreaterThanOrEqual(entry.scope.top);
        expect(vertices[index + 1]).toBeLessThanOrEqual(entry.scope.top + entry.scope.height);
      }
    } finally {
      drawing.destroy();
      root.destroy();
    }
  });
});
