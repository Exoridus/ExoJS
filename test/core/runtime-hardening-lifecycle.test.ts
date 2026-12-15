import { Application } from '#core/Application';
import { detachedNodeDirtyIndex, DirtyChannel } from '#core/nodeDirtyIndex';
import { SceneNode } from '#core/SceneNode';
import { WebGpuBackend } from '#rendering/webgpu/WebGpuBackend';

const forceGc = async (): Promise<void> => {
  const gc = (globalThis as { gc?: () => void }).gc;

  if (gc === undefined) {
    throw new Error('Runtime hardening GC tests require --expose-gc.');
  }

  for (let attempt = 0; attempt < 4; attempt++) {
    await new Promise(resolve => setTimeout(resolve, 0));
    gc();
  }
};

const minimalWebGpuApp = (canvas: HTMLCanvasElement): Application =>
  ({
    canvas,
    options: { canvas: { width: 64, height: 64 } },
  }) as unknown as Application;

describe('D8: WebGPU initialization rollback and canvas-context lock diagnostics', () => {
  const originalGpuDescriptor = Object.getOwnPropertyDescriptor(navigator, 'gpu');
  const hadGpuTextureUsage = 'GPUTextureUsage' in globalThis;

  beforeEach(() => {
    if (!('GPUTextureUsage' in globalThis)) {
      (globalThis as Record<string, unknown>)['GPUTextureUsage'] = {
        COPY_SRC: 0x01,
        COPY_DST: 0x02,
        TEXTURE_BINDING: 0x04,
        STORAGE_BINDING: 0x08,
        RENDER_ATTACHMENT: 0x10,
      };
    }
  });

  afterEach(() => {
    if (!hadGpuTextureUsage) {
      delete (globalThis as Record<string, unknown>)['GPUTextureUsage'];
    }

    if (originalGpuDescriptor !== undefined) {
      Object.defineProperty(navigator, 'gpu', originalGpuDescriptor);
    } else {
      delete (navigator as unknown as { gpu?: unknown }).gpu;
    }
  });

  const stubNavigatorGpu = (options: {
    readonly preferredFormat?: () => GPUTextureFormat;
    readonly deviceDestroy?: () => void;
    readonly removeEventListener?: () => void;
  }): void => {
    const device = {
      features: new Set<string>(),
      limits: {},
      lost: new Promise<GPUDeviceLostInfo>(() => {}),
      destroy: options.deviceDestroy ?? vi.fn(),
      addEventListener: vi.fn(),
      removeEventListener: options.removeEventListener ?? vi.fn(),
    } as unknown as GPUDevice;

    const adapter = {
      features: new Set<string>(),
      limits: {},
      requestDevice: vi.fn(async () => device),
    } as unknown as GPUAdapter;

    Object.defineProperty(navigator, 'gpu', {
      configurable: true,
      value: {
        requestAdapter: vi.fn(async () => adapter),
        getPreferredCanvasFormat: options.preferredFormat ?? (() => 'bgra8unorm' as GPUTextureFormat),
      },
    });
  };

  test('failing getPreferredCanvasFormat rolls back device before calling getContext("webgpu")', async () => {
    const deviceDestroy = vi.fn();
    const canvas = document.createElement('canvas');
    const getContextSpy = vi.spyOn(canvas, 'getContext');

    stubNavigatorGpu({
      preferredFormat: () => {
        throw new Error('preferred format unavailable');
      },
      deviceDestroy,
    });

    const backend = new WebGpuBackend(minimalWebGpuApp(canvas));

    try {
      await expect(backend.initialize()).rejects.toThrow('preferred format unavailable');
      expect(getContextSpy).not.toHaveBeenCalled();
      expect(backend._hasAcquiredCanvasContext).toBe(false);
      expect(deviceDestroy).toHaveBeenCalledTimes(1);
    } finally {
      getContextSpy.mockRestore();
      backend.destroy();
    }
  });

  test('post-configure initialization failure unconfigures context, removes listeners and destroys device', async () => {
    const deviceDestroy = vi.fn();
    const removeEventListener = vi.fn();
    const unconfigure = vi.fn();
    const configure = vi.fn();
    const canvas = document.createElement('canvas');

    const getContextSpy = vi.spyOn(canvas, 'getContext').mockImplementation((type: string) => {
      if (type === 'webgpu') {
        return { configure, unconfigure } as unknown as GPUCanvasContext;
      }

      return null;
    });

    stubNavigatorGpu({ deviceDestroy, removeEventListener });

    const backend = new WebGpuBackend(minimalWebGpuApp(canvas));
    const disconnectSpy = vi.spyOn(backend.rendererRegistry, 'disconnect');
    const connectSpy = vi.spyOn(backend.rendererRegistry, 'connect').mockImplementation(() => {
      throw new Error('renderer connect failed');
    });

    try {
      await expect(backend.initialize()).rejects.toThrow('renderer connect failed');
      expect(backend._hasAcquiredCanvasContext).toBe(true);
      expect(configure).toHaveBeenCalledTimes(1);
      expect(unconfigure).toHaveBeenCalledTimes(1);
      expect(removeEventListener).toHaveBeenCalledWith('uncapturederror', expect.any(Function));
      expect(deviceDestroy).toHaveBeenCalledTimes(1);
      expect(disconnectSpy).toHaveBeenCalledTimes(1);
      expect(() => backend.device).toThrow();

      connectSpy.mockRestore();
      stubNavigatorGpu({});
      await expect(backend.initialize()).resolves.toBe(backend);
      expect(configure).toHaveBeenCalledTimes(2);
    } finally {
      connectSpy.mockRestore();
      getContextSpy.mockRestore();
      backend.destroy();
    }
  });

  test('Application preserves the WebGPU failure and backend after the canvas is locked', async () => {
    const canvas = document.createElement('canvas');
    const configure = vi.fn().mockImplementationOnce(() => {
      throw new Error('swapchain configure failed');
    });

    const getContextSpy = vi.spyOn(canvas, 'getContext').mockImplementation((type: string) => {
      if (type === 'webgpu') {
        return {
          configure,
          unconfigure: vi.fn(),
        } as unknown as GPUCanvasContext;
      }

      return null;
    });

    stubNavigatorGpu({});

    const app = new Application({
      canvas: { element: canvas, width: 64, height: 64 },
      backend: { type: 'auto' },
      hello: false,
    });

    try {
      let caught: Error | null = null;

      try {
        await app.start();
      } catch (error) {
        caught = error as Error;
      }

      expect(caught?.message).toContain('acquiring the canvas WebGPU context');
      expect(caught?.cause).toBeInstanceOf(Error);
      expect((caught?.cause as Error).message).toContain('Failed to configure the WebGPU canvas context');
      expect(getContextSpy.mock.calls.map(([type]) => type)).not.toContain('webgl2');
      expect(app.backend).toBeInstanceOf(WebGpuBackend);
    } finally {
      getContextSpy.mockRestore();
      await app.destroy();
    }
  });
});

describe('Dirty-index multi-Application advancement and teardown cleanup', () => {
  afterEach(() => {
    detachedNodeDirtyIndex.reset();
  });

  test('the detached index advances at most once per animation-frame timestamp across multiple Applications', () => {
    const node = new SceneNode();

    detachedNodeDirtyIndex.retainConsumer();

    try {
      detachedNodeDirtyIndex.mark(node, DirtyChannel.Transform);
      const cursor = detachedNodeDirtyIndex.sequence;

      // Simulate 16 Applications ticking in the exact same animation frame (same vsync timestamp).
      for (let appIndex = 0; appIndex < 16; appIndex++) {
        detachedNodeDirtyIndex.advanceFrame(1000);
      }

      // Window must still cover `cursor` (only 1 generation elapsed, not 16).
      expect(detachedNodeDirtyIndex.covers(cursor)).toBe(true);

      // Mark in a subsequent generation and advance 8 distinct frame timestamps to age out `cursor`.
      detachedNodeDirtyIndex.mark(node, DirtyChannel.Transform);

      for (let frame = 1; frame <= 8; frame++) {
        detachedNodeDirtyIndex.advanceFrame(1000 + frame * 16.67);
      }

      expect(detachedNodeDirtyIndex.covers(cursor)).toBe(false);
    } finally {
      detachedNodeDirtyIndex.releaseConsumer();
      node.destroy();
    }
  });

  test('Application.destroy() resets its dirty index so marked SceneNodes are released under forced GC', async () => {
    const app = new Application({ canvas: { width: 32, height: 32 }, backend: { type: 'webgpu' }, hello: false });

    const markEphemeralNode = (): WeakRef<SceneNode> => {
      const node = new SceneNode();

      app._dirtyIndex.mark(node, DirtyChannel.Transform);

      return new WeakRef(node);
    };

    const nodeRef = markEphemeralNode();

    await app.destroy();
    await forceGc();
    expect(nodeRef.deref()).toBeUndefined();
  });
});
