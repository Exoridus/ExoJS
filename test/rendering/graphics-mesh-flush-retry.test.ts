import type { Application } from '#core/Application';
import { Color } from '#core/Color';
import { materializeRendererBindings } from '#core/extensions/materialize';
import { buildCoreRendererBindings } from '#rendering/coreRendererBindings';
import { Graphics } from '#rendering/primitives/Graphics';
import { WebGl2Backend } from '#rendering/webgl2/WebGl2Backend';

import { createFakeCanvas, createFakeWebGl2Context, GlRecorder, installFakeWebGl2Globals } from '../perf/rendering/fakeWebGl2';
import { createMockBackend, createMockWebGpuEnvironment } from './webgpuMockEnvironment';

describe('native Graphics render-data leases after a failed flush', () => {
  test('WebGL2 retries pending geometry before destroying its child', () => {
    installFakeWebGl2Globals();
    const gl = createFakeWebGl2Context(new GlRecorder());
    const backend = new WebGl2Backend({
      canvas: createFakeCanvas(128, 128, gl),
      options: { canvas: { width: 128, height: 128 }, rendering: { debug: false } },
    } as unknown as Application);
    const graphics = new Graphics();
    graphics.fillColor = Color.red;
    graphics.drawRectangle(0, 0, 16, 16);
    const child = graphics.getChildAt(0);
    const geometry = child._renderGeometry!;
    const destroyGeometry = vi.spyOn(geometry, 'destroy');
    let fail = true;
    const draw = vi.spyOn(gl, 'drawElementsInstanced').mockImplementation(() => {
      if (fail) {
        throw new Error('draw failed');
      }

      expect(child.destroyed).toBe(false);
      expect(destroyGeometry).not.toHaveBeenCalled();
    });

    try {
      materializeRendererBindings(backend, buildCoreRendererBindings({}));
      backend.draw(child);

      expect(() => child.destroy()).toThrow('draw failed');
      expect(() => child.destroy()).toThrow('draw failed');
      expect(child.destroyed).toBe(false);
      expect(child._renderGeometry).toBe(geometry);

      fail = false;
      child.destroy();
      expect(child.destroyed).toBe(true);
      expect(destroyGeometry).toHaveBeenCalledOnce();
      expect(backend.stats.drawCalls).toBe(1);
      backend.flush();
      expect(draw).toHaveBeenCalledTimes(3);
    } finally {
      fail = false;
      draw.mockRestore();
      backend.destroy();
      graphics.destroy();
    }
  });

  test('WebGPU retries analytic geometry with unchanged upload sizes before destroying its child', async () => {
    const environment = createMockWebGpuEnvironment();
    const backend = await createMockBackend(environment);
    const graphics = new Graphics();
    graphics.fillColor = Color.red;
    graphics.drawCircle(24, 24, 16);
    let fail = true;

    try {
      graphics.render(backend);
      backend.flush();
      backend.resetStats();
      const child = graphics.getChildAt(0);
      const geometry = child._renderGeometry!;
      const destroyGeometry = vi.spyOn(geometry, 'destroy');
      expect(child._renderMaterial).not.toBeNull();
      const write = vi.spyOn(backend.device.queue, 'writeBuffer');
      const acquire = backend.passCoordinator.acquirePass.bind(backend.passCoordinator);
      const acquirePass = vi.spyOn(backend.passCoordinator, 'acquirePass').mockImplementation(() => {
        if (fail) {
          throw new Error('pass failed');
        }

        expect(child.destroyed).toBe(false);
        expect(destroyGeometry).not.toHaveBeenCalled();

        return acquire();
      });
      backend.draw(child);

      expect(() => child.destroy()).toThrow('pass failed');
      expect(() => child.destroy()).toThrow('pass failed');
      expect(child.destroyed).toBe(false);
      expect(child._renderGeometry).toBe(geometry);

      fail = false;
      child.destroy();
      expect(child.destroyed).toBe(true);
      expect(destroyGeometry).toHaveBeenCalledOnce();
      expect(backend.stats.drawCalls).toBe(1);
      const uploads = write.mock.calls.filter(([buffer]) => buffer.label === 'mesh:material-vertex-buffer').map(call => call[4]);
      expect(uploads).toHaveLength(3);
      expect(uploads[0]).toBeGreaterThan(0);
      expect(uploads).toEqual([uploads[0], uploads[0], uploads[0]]);
      backend.flush();
      expect(acquirePass).toHaveBeenCalledTimes(3);
      expect(backend.stats.drawCalls).toBe(1);
    } finally {
      fail = false;
      vi.restoreAllMocks();
      backend.destroy();
      graphics.destroy();
      environment.restore();
    }
  });

  test('a failed lease transfer retries the original renderer before retaining another', () => {
    const graphics = new Graphics();
    graphics.fillColor = Color.red;
    graphics.drawRectangle(0, 0, 16, 16);
    const child = graphics.getChildAt(0);
    const first = vi.fn().mockImplementationOnce(() => {
      throw new Error('first renderer failed');
    });
    const second = vi.fn();

    try {
      child._retainRenderData(first);
      expect(() => child._retainRenderData(second)).toThrow('first renderer failed');
      child._retainRenderData(second);
      expect(first).toHaveBeenCalledTimes(2);
      expect(second).not.toHaveBeenCalled();
      child.destroy();
      expect(second).toHaveBeenCalledTimes(1);
    } finally {
      graphics.destroy();
    }
  });

  test('a failing callback preserves a replacement lease installed during the flush', () => {
    const graphics = new Graphics();
    graphics.fillColor = Color.red;
    graphics.drawRectangle(0, 0, 16, 16);
    const child = graphics.getChildAt(0);
    const replacement = vi.fn();
    const first = vi.fn(() => {
      child._retainRenderData(replacement);

      throw new Error('first renderer failed');
    });

    try {
      child._retainRenderData(first);
      expect(() => child._flushRenderData()).toThrow('first renderer failed');
      child._flushRenderData();
      expect(first).toHaveBeenCalledTimes(1);
      expect(replacement).toHaveBeenCalledTimes(1);
    } finally {
      graphics.destroy();
    }
  });

  test('a failing callback cannot restore a lease that it explicitly released', () => {
    const graphics = new Graphics();
    graphics.fillColor = Color.red;
    graphics.drawRectangle(0, 0, 16, 16);
    const child = graphics.getChildAt(0);
    const flush = vi.fn(() => {
      child._releaseRenderData(flush);

      throw new Error('released renderer failed');
    });

    try {
      child._retainRenderData(flush);
      expect(() => child._flushRenderData()).toThrow('released renderer failed');
      child.destroy();
      expect(child.destroyed).toBe(true);
      expect(flush).toHaveBeenCalledTimes(1);
    } finally {
      child._releaseRenderData(flush);
      graphics.destroy();
    }
  });

  test('a callback can consume a replacement lease without recursively invoking itself', () => {
    const graphics = new Graphics();
    graphics.fillColor = Color.red;
    graphics.drawRectangle(0, 0, 16, 16);
    const child = graphics.getChildAt(0);
    const replacement = vi.fn();
    const first = vi.fn(() => {
      child._flushRenderData();
      child._retainRenderData(replacement);
      child._flushRenderData();
    });

    try {
      child._retainRenderData(first);
      child._flushRenderData();
      child.destroy();
      expect(first).toHaveBeenCalledTimes(1);
      expect(replacement).toHaveBeenCalledTimes(1);
    } finally {
      graphics.destroy();
    }
  });

  test('disconnect releases the native lease when a pending flush fails', async () => {
    const environment = createMockWebGpuEnvironment();
    const backend = await createMockBackend(environment);
    const graphics = new Graphics();
    graphics.fillColor = Color.red;
    graphics.drawRectangle(0, 0, 16, 16);
    const child = graphics.getChildAt(0);

    try {
      const renderer = backend.rendererRegistry.resolve(child);
      renderer.render(child);
      const acquirePass = vi.spyOn(backend.passCoordinator, 'acquirePass').mockImplementation(() => {
        throw new Error('pass failed');
      });
      expect(() => renderer.flush()).toThrow('pass failed');
      expect(() => renderer.disconnect()).toThrow('pass failed');
      child.destroy();
      expect(child.destroyed).toBe(true);
      expect(acquirePass).toHaveBeenCalledTimes(2);
    } finally {
      vi.restoreAllMocks();
      backend.destroy();
      graphics.destroy();
      environment.restore();
    }
  });
});
