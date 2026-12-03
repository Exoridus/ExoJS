import { Color } from '#core/Color';
import { CompiledGraphics } from '#rendering/primitives/CompiledGraphics';
import { Graphics } from '#rendering/primitives/Graphics';
import type { WebGpuBackend } from '#rendering/webgpu/WebGpuBackend';

import { createWebGl2Harness, measureFrame } from '../perf/rendering/harness';
import { createCompiledGraphicsSource } from './browser/_compiledGraphicsCases';
import { createMockBackend, createMockWebGpuEnvironment, type MockWebGpuEnvironment } from './webgpuMockEnvironment';

const createThreeRuns = (): Graphics => {
  const source = new Graphics();

  for (let index = 0; index < 6; index++) {
    source.fillColor = new Color(index % 2 === 0 ? 0x713a8d : 0x29a178, index === 2 || index === 3 ? 0.38 : 1);
    source.drawRectangle(4 + index * 8, 10, 16, 20);
  }

  return source;
};

describe('CompiledGraphics native backends', () => {
  test('WebGL2 consolidates distinct source geometry and restores through the native context path', () => {
    const harness = createWebGl2Harness({ width: 96, height: 96 });
    const source = createThreeRuns();
    const compiled = new CompiledGraphics(source);

    try {
      expect(measureFrame(harness, source).drawCalls).toBe(6);
      expect(compiled.meshCount).toBe(3);
      source.destroy();

      for (let frame = 0; frame < 3; frame++) {
        expect(measureFrame(harness, compiled).drawCalls).toBe(3);
      }

      const backend = harness.backend as unknown as { _onContextLost(event: Event): void; _onContextRestored(): void };

      backend._onContextLost({ preventDefault: vi.fn() } as unknown as Event);
      backend._onContextRestored();

      for (let frame = 0; frame < 3; frame++) {
        expect(measureFrame(harness, compiled).drawCalls).toBe(3);
      }
    } finally {
      compiled.destroy();
      source.destroy();
      harness.destroy();
    }
  });

  test('WebGL2 submits the 65,536-vertex boundary as UNSIGNED_INT', () => {
    const harness = createWebGl2Harness({ width: 96, height: 96 });
    const source = createCompiledGraphicsSource('wide indices');
    const compiled = new CompiledGraphics(source);
    const formats: number[] = [];
    const context = harness.context as unknown as Record<string, unknown>;

    context['drawElements'] = (_mode: number, _count: number, type: number): void => {
      formats.push(type);
    };

    context['drawElementsInstanced'] = (_mode: number, _count: number, type: number): void => {
      formats.push(type);
    };

    source.destroy();

    try {
      for (let frame = 0; frame < 3; frame++) {
        measureFrame(harness, compiled);
      }

      // The recording context's reflected enums are synthetic; element types are real GL values.
      expect(formats).toEqual([0x1405, 0x1405, 0x1405]);
    } finally {
      compiled.destroy();
      harness.destroy();
    }
  });

  test('WebGPU consolidates distinct source geometry without retaining the source', async () => {
    const environment = createMockWebGpuEnvironment();
    const source = createThreeRuns();
    const compiled = new CompiledGraphics(source);
    let backend: WebGpuBackend | undefined;

    try {
      backend = await createMockBackend(environment);
      source.render(backend);
      backend.flush();
      expect(backend.stats.drawCalls).toBe(6);
      source.destroy();

      for (let frame = 0; frame < 3; frame++) {
        backend.resetStats();
        compiled.render(backend);
        backend.flush();
        expect(backend.stats.drawCalls).toBe(3);
      }
    } finally {
      compiled.destroy();
      source.destroy();
      backend?.destroy();
      environment.restore();
    }
  });

  test('WebGPU submits the 65,536-vertex boundary as uint32', async () => {
    const environment = createMockWebGpuEnvironment();
    const source = createCompiledGraphicsSource('wide indices');
    const compiled = new CompiledGraphics(source);
    let backend: WebGpuBackend | undefined;

    source.destroy();

    try {
      backend = await createMockBackend(environment);

      for (let frame = 0; frame < 3; frame++) {
        compiled.render(backend);
        backend.flush();
      }

      const formats = environment.indexBufferBindings().map(binding => binding.format);

      expect(formats).toHaveLength(3);
      expect(formats.every(format => format === 'uint32')).toBe(true);
    } finally {
      compiled.destroy();
      backend?.destroy();
      environment.restore();
    }
  });

  test('WebGPU native device recovery redraws the retained Geometry on a new device', async () => {
    const environment = createMockWebGpuEnvironment();
    const source = createThreeRuns();
    const compiled = new CompiledGraphics(source);
    let backend: WebGpuBackend | undefined;
    let nextEnvironment: MockWebGpuEnvironment | undefined;

    source.destroy();

    try {
      const adapter = await navigator.gpu.requestAdapter();
      const device = await adapter!.requestDevice();
      let lose: (info: GPUDeviceLostInfo) => void = () => {};

      Object.defineProperty(device, 'lost', {
        value: new Promise<GPUDeviceLostInfo>(resolve => {
          lose = resolve;
        }),
      });
      backend = await createMockBackend(environment);
      compiled.render(backend);
      backend.flush();
      expect(backend.stats.drawCalls).toBe(3);

      const restored = vi.fn();

      backend.onDeviceRestored.add(restored);
      nextEnvironment = createMockWebGpuEnvironment();
      lose({ __brand: 'GPUDeviceLostInfo', reason: 'unknown', message: 'Device removed during compiled-geometry test.' });
      await vi.waitFor(
        () => {
          expect(restored).toHaveBeenCalledTimes(1);
        },
        { timeout: 5000 },
      );
      expect(backend.device).not.toBe(device);
      expect(backend.deviceLost).toBe(false);

      for (let frame = 0; frame < 3; frame++) {
        backend.resetStats();
        compiled.render(backend);
        backend.flush();
        expect(backend.stats.drawCalls).toBe(3);
      }

      expect(nextEnvironment.drawIndexedCount()).toBe(9);
    } finally {
      compiled.destroy();
      backend?.destroy();
      nextEnvironment?.restore();
      environment.restore();
    }
  });
});
