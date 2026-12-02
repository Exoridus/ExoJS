import { afterEach, describe, expect, test, vi } from 'vitest';

import type { Application } from '#core/Application';
import { Color } from '#core/Color';
import { OutputTransform } from '#rendering/OutputTransform';
import { RenderTexture } from '#rendering/texture/RenderTexture';
import { TextureFormat } from '#rendering/types';
import { WebGpuBackend } from '#rendering/webgpu/WebGpuBackend';

import { createMockBackend, createMockWebGpuEnvironment, type MockWebGpuEnvironment } from './webgpuMockEnvironment';

const deferred = <T>(): { promise: Promise<T>; resolve: (value: T) => void } => {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>(fulfill => {
    resolve = fulfill;
  });

  return { promise, resolve };
};

describe('WebGpuOutputPass', () => {
  let environment: MockWebGpuEnvironment | null = null;
  let backend: WebGpuBackend | null = null;
  let transform: OutputTransform | null = null;

  afterEach(() => {
    transform?.destroy();
    backend?.destroy();
    environment?.restore();
    transform = null;
    backend = null;
    environment = null;
  });

  const present = (source: RenderTexture): void => {
    transform!.present(backend!, source, false, Color.black);
    backend!.flush();
  };

  test('a steady presentation of one source creates no bind groups after the first', async () => {
    environment = createMockWebGpuEnvironment();
    backend = await createMockBackend(environment);
    transform = new OutputTransform();

    const source = new RenderTexture(8, 8, { format: TextureFormat.Rgba8Srgb });

    present(source);

    const afterFirst = environment.bindGroupCount();

    for (let frame = 0; frame < 5; frame++) {
      present(source);
    }

    expect(environment.bindGroupCount()).toBe(afterFirst);

    source.destroy();
  });

  test('a different source rebuilds only the source bind group', async () => {
    environment = createMockWebGpuEnvironment();
    backend = await createMockBackend(environment);
    transform = new OutputTransform();

    const first = new RenderTexture(8, 8, { format: TextureFormat.Rgba8Srgb });
    const second = new RenderTexture(8, 8, { format: TextureFormat.Rgba8Srgb });

    present(first);

    const before = environment.bindGroupCount();

    present(second);

    expect(environment.bindGroupCount()).toBe(before + 1);

    present(second);

    expect(environment.bindGroupCount()).toBe(before + 1);

    first.destroy();
    second.destroy();
  });
  test('the same transform presenting on a backend with another device builds that device its own resources', async () => {
    const first = createMockWebGpuEnvironment();
    const firstBackend = await createMockBackend(first);
    const second = createMockWebGpuEnvironment();
    const secondBackend = await createMockBackend(second);
    const transform = new OutputTransform();
    const source = new RenderTexture(8, 8, { format: TextureFormat.Rgba8Srgb });

    try {
      transform.present(firstBackend, source, false, Color.black);
      firstBackend.flush();

      const before = second.bindGroupCount();

      transform.present(secondBackend, source, false, Color.black);
      secondBackend.flush();

      // A stale connection would present through the first device's cached bind groups
      // and create nothing on the second.
      expect(second.bindGroupCount()).toBeGreaterThan(before);
      expect(second.createBufferLabels().length).toBeGreaterThan(0);
    } finally {
      source.destroy();
      transform.destroy();
      secondBackend.destroy();
      firstBackend.destroy();
      second.restore();
      first.restore();
    }
  });
  test('a 32-bit float source the device cannot filter is refused before any GPU work', async () => {
    environment = createMockWebGpuEnvironment();
    backend = await createMockBackend(environment);
    transform = new OutputTransform();

    const source = new RenderTexture(8, 8, { format: TextureFormat.Rgba32F });

    // The mock device grants no optional features, so Rgba32F is not filterable on it.
    expect(backend.getColorFormatCapabilities(TextureFormat.Rgba32F).filterable).toBe(false);
    expect(() => present(source)).toThrow(/cannot filter Rgba32F/);
    expect(environment.bindGroupCount()).toBe(0);

    source.destroy();
  });

  test('a 16-bit float source is presented', async () => {
    environment = createMockWebGpuEnvironment();
    backend = await createMockBackend(environment);
    transform = new OutputTransform();

    const source = new RenderTexture(8, 8, { format: TextureFormat.Rgba16F });

    expect(() => present(source)).not.toThrow();

    source.destroy();
  });

  test.each(['canvas', 'render texture'] as const)(
    'presentation to a %s skips device recovery and resumes afterward',
    async destination => {
      environment = createMockWebGpuEnvironment();

      const adapter = (await navigator.gpu.requestAdapter())!;
      const firstDevice = await adapter.requestDevice();
      const loss = deferred<GPUDeviceLostInfo>();
      const recovery = deferred<GPUAdapter | null>();
      const replacementDevice = { ...firstDevice, lost: new Promise<GPUDeviceLostInfo>(() => {}) } as GPUDevice;

      Object.defineProperty(firstDevice, 'lost', { value: loss.promise });

      const requestAdapter = vi.spyOn(navigator.gpu, 'requestAdapter').mockResolvedValueOnce(adapter).mockReturnValue(recovery.promise);

      backend = await createMockBackend(environment);
      transform = new OutputTransform();

      const source = new RenderTexture(8, 8);
      const target = destination === 'render texture' ? new RenderTexture(8, 8) : undefined;

      try {
        transform.present(backend, source, false, Color.black, target);
        backend.flush();

        const restored = deferred<void>();

        backend.onDeviceRestored.add(() => restored.resolve());
        loss.resolve({ reason: 'unknown', message: 'controlled device loss' } as GPUDeviceLostInfo);
        await Promise.resolve();

        expect(backend.deviceLost).toBe(true);

        const formatRead = vi.spyOn(backend, 'format', 'get');
        const deviceRead = vi.spyOn(backend, 'device', 'get');
        const bufferCount = environment.createBufferLabels().length;
        const bindGroupCount = environment.bindGroupCount();
        const renderPassCount = environment.renderPassLabels().length;

        // Frames keep reaching the output transform while the replacement
        // adapter is pending. No device resource is usable during that interval.
        for (let frame = 0; frame < 3; frame++) {
          expect(() => transform!.present(backend!, source, false, Color.black, target)).not.toThrow();
        }

        expect(formatRead).not.toHaveBeenCalled();
        expect(deviceRead).not.toHaveBeenCalled();
        expect(environment.createBufferLabels()).toHaveLength(bufferCount);
        expect(environment.bindGroupCount()).toBe(bindGroupCount);
        expect(environment.renderPassLabels()).toHaveLength(renderPassCount);

        recovery.resolve({ requestDevice: async () => replacementDevice } as GPUAdapter);
        await restored.promise;

        expect(backend.deviceLost).toBe(false);
        expect(backend.device).toBe(replacementDevice);
        transform.present(backend, source, false, Color.black, target);
        backend.flush();
        expect(environment.renderPassLabels()).toHaveLength(renderPassCount + 1);
        expect(environment.bindGroupCount()).toBeGreaterThan(bindGroupCount);
      } finally {
        backend.destroy();
        recovery.resolve(null);
        requestAdapter.mockRestore();
        vi.restoreAllMocks();
        source.destroy();
        target?.destroy();
      }
    },
  );

  test.each(['canvas', 'render texture'] as const)('presentation to a %s still rejects an uninitialized backend', destination => {
    environment = createMockWebGpuEnvironment();
    backend = new WebGpuBackend({ canvas: environment.canvas, options: { canvas: { width: 8, height: 8 } } } as Application);
    transform = new OutputTransform();

    const source = new RenderTexture(8, 8);
    const target = destination === 'render texture' ? new RenderTexture(8, 8) : undefined;

    try {
      expect(backend.deviceLost).toBe(false);
      expect(() => transform!.present(backend!, source, false, Color.black, target)).toThrow(/not initialized yet/);
    } finally {
      source.destroy();
      target?.destroy();
    }
  });
});
