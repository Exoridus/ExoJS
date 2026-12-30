import type { Mock, MockInstance } from 'vitest';

import type { Application } from '#core/Application';
import type { RenderingApplicationOptions } from '#core/application/ApplicationOptions';
import { Color } from '#core/Color';
import { materializeRendererBindings } from '#extensions/materialize';
import { Rectangle } from '#math/Rectangle';
import { Container } from '#rendering/Container';
import { buildCoreRendererBindings } from '#rendering/coreRendererBindings';
import { Drawable } from '#rendering/Drawable';
import { FilterPass } from '#rendering/FilterPass';
import { ColorMatrixFilter } from '#rendering/filters/ColorMatrixFilter';
import { MultiRenderTarget } from '#rendering/MultiRenderTarget';
import { Graphics } from '#rendering/primitives/Graphics';
import { RenderBackendType } from '#rendering/RenderBackendType';
import type { Renderer } from '#rendering/Renderer';
import type { RenderError } from '#rendering/RenderError';
import { RenderingContext } from '#rendering/RenderingContext';
import { Sprite } from '#rendering/sprite/Sprite';
import { Text } from '#rendering/text/Text';
import { TextStyle } from '#rendering/text/TextStyle';
import { RenderTexture } from '#rendering/texture/RenderTexture';
import { Texture } from '#rendering/texture/Texture';
import { BlendModes, ScaleModes, TextureFormat } from '#rendering/types';
import { Video } from '#rendering/video/Video';
import { View } from '#rendering/View';
import { WebGpuBackend } from '#rendering/webgpu/WebGpuBackend';
import { WebGpuMeshRenderer } from '#rendering/webgpu/WebGpuMeshRenderer';
import { WebGpuSpriteRenderer } from '#rendering/webgpu/WebGpuSpriteRenderer';
import { WebGpuTextRenderer } from '#rendering/webgpu/WebGpuTextRenderer';

import { particlesExtension, ParticleSystem } from '../../packages/exojs-particles/src/index';
import { DistortionSource3D } from '../../packages/exojs-vfx/src/spatial/optical/DistortionSource3D';

/**
 * The 2D-context stub `test/setup-env.vitest.ts` installs globally. Tests that
 * swap in a richer context for glyph rasterisation restore this one afterwards,
 * so it has to carry `getImageData` too - the backend reads canvas-sourced
 * textures back through it, and a stub without it fails every later test in the
 * file with a TypeError rather than an assertion.
 */
const defaultContext2dStub = (): unknown => ({
  fillStyle: '',
  fillRect: () => {},
  drawImage: () => {},
  getImageData: (_x: number, _y: number, width: number, height: number) => ({
    data: new Uint8ClampedArray(width * height * 4),
    width,
    height,
  }),
});

interface MockWebGpuEnvironment {
  readonly canvas: HTMLCanvasElement;
  readonly context: GPUCanvasContext;
  readonly encoder: {
    beginRenderPass: MockInstance;
    finish: Mock<() => GPUCommandBuffer>;
  };
  readonly pass: {
    setPipeline: MockInstance;
    setBindGroup: MockInstance;
    setVertexBuffer: MockInstance;
    setIndexBuffer: MockInstance;
    setScissorRect: MockInstance;
    draw: MockInstance;
    drawIndexed: MockInstance;
    end: MockInstance;
  };
  readonly queue: {
    writeBuffer: MockInstance;
    writeTexture: MockInstance;
    submit: MockInstance;
    copyExternalImageToTexture: MockInstance;
  };
  readonly createBindGroupLayout: MockInstance;
  readonly createTexture: MockInstance;
  readonly createSampler: MockInstance;
  readonly createRenderPipeline: MockInstance;
  readonly pipelineDescriptors: GPURenderPipelineDescriptor[];
  readonly buffers: Array<{ destroy: MockInstance }>;
  readonly textures: Array<{ destroy: MockInstance; createView: MockInstance }>;
  /** `GPUDevice.destroy` - resolves `device.lost` with reason `'destroyed'`, as the platform does. */
  readonly destroyDevice: MockInstance;
  /** Resolve this to simulate the GPU device being lost. */
  simulateDeviceLost(info?: Partial<GPUDeviceLostInfo>): void;
  restore(): void;
}

interface MockTextCanvas {
  readonly canvas: HTMLCanvasElement;
  readonly context: CanvasRenderingContext2D & {
    clearRect: MockInstance;
    fillText: MockInstance;
    strokeText: MockInstance;
    measureText: MockInstance;
  };
}

interface MockVideoElement {
  readonly video: HTMLVideoElement;
  setDimensions(width: number, height: number): void;
  setCurrentTime(time: number): void;
}

class CustomDrawableA extends Drawable {
  public override render(backend: WebGpuBackend): this {
    backend.draw(this);

    return this;
  }
}

class CustomDrawableB extends Drawable {
  public override render(backend: WebGpuBackend): this {
    backend.draw(this);

    return this;
  }
}

const createMockWebGpuEnvironment = (): MockWebGpuEnvironment => {
  const previousGpu = Object.getOwnPropertyDescriptor(navigator, 'gpu');
  const previousBufferUsage = Object.getOwnPropertyDescriptor(globalThis, 'GPUBufferUsage');
  const previousShaderStage = Object.getOwnPropertyDescriptor(globalThis, 'GPUShaderStage');
  const previousColorWrite = Object.getOwnPropertyDescriptor(globalThis, 'GPUColorWrite');
  const previousTextureUsage = Object.getOwnPropertyDescriptor(globalThis, 'GPUTextureUsage');
  const pass = {
    setPipeline: vi.fn(),
    setBindGroup: vi.fn(),
    setVertexBuffer: vi.fn(),
    setIndexBuffer: vi.fn(),
    setScissorRect: vi.fn(),
    draw: vi.fn(),
    drawIndexed: vi.fn(),
    end: vi.fn(),
  };
  const encoder = {
    beginRenderPass: vi.fn(() => pass),
    finish: vi.fn(() => ({ label: 'command-buffer' }) as unknown as GPUCommandBuffer),
  };
  const queue = {
    writeBuffer: vi.fn(),
    submit: vi.fn(),
    copyExternalImageToTexture: vi.fn(),
    writeTexture: vi.fn(),
  };
  const pipelineDescriptors: GPURenderPipelineDescriptor[] = [];
  const createRenderPipeline = vi.fn((descriptor: GPURenderPipelineDescriptor) => {
    pipelineDescriptors.push(descriptor);

    return {} as GPURenderPipeline;
  });
  const createBindGroupLayout = vi.fn(() => ({}) as GPUBindGroupLayout);
  const createTexture = vi.fn(() => {
    const texture = {
      destroy: vi.fn(),
      createView: vi.fn(() => ({}) as GPUTextureView),
    };

    textures.push(texture);

    return texture as unknown as GPUTexture;
  });
  const createSampler = vi.fn(() => ({}) as GPUSampler);
  const buffers: Array<{ destroy: MockInstance }> = [];
  const textures: Array<{ destroy: MockInstance; createView: MockInstance }> = [];
  let loseCurrentDevice: ((info: GPUDeviceLostInfo) => void) | null = null;

  const simulateDeviceLost = (info: Partial<GPUDeviceLostInfo> = {}): void => {
    loseCurrentDevice?.({
      reason: 'unknown' as GPUDeviceLostReason,
      message: 'simulated device loss',
      ...info,
    } as GPUDeviceLostInfo);
  };

  const destroyDevice = vi.fn();

  const createDevice = (): GPUDevice => {
    // A replacement device has its own pending loss promise, even after the previous device is lost.
    let resolveLost!: (info: GPUDeviceLostInfo) => void;
    const lost = new Promise<GPUDeviceLostInfo>(resolve => {
      resolveLost = resolve;
    });

    loseCurrentDevice = resolveLost;

    return {
      destroy: () => {
        destroyDevice();
        resolveLost({ reason: 'destroyed', message: 'device destroyed' } as GPUDeviceLostInfo);
      },
      createShaderModule: vi.fn(() => ({}) as GPUShaderModule),
      createBindGroupLayout,
      createPipelineLayout: vi.fn(() => ({}) as GPUPipelineLayout),
      createBindGroup: vi.fn(() => ({}) as GPUBindGroup),
      createRenderPipeline,
      createCommandEncoder: vi.fn(() => encoder as unknown as GPUCommandEncoder),
      createBuffer: vi.fn(() => {
        const buffer = {
          destroy: vi.fn(),
        };

        buffers.push(buffer);

        return buffer as unknown as GPUBuffer;
      }),
      createTexture,
      createSampler,
      lost,
      queue,
    } as unknown as GPUDevice;
  };

  const context = {
    configure: vi.fn(),
    unconfigure: vi.fn(),
    getCurrentTexture: vi.fn(
      () =>
        ({
          createView: vi.fn(() => ({}) as GPUTextureView),
        }) as unknown as GPUTexture,
    ),
  } as unknown as GPUCanvasContext;
  const gpu = {
    requestAdapter: vi.fn(
      async () =>
        ({
          requestDevice: vi.fn(async () => createDevice()),
        }) as unknown as GPUAdapter,
    ),
    getPreferredCanvasFormat: vi.fn(() => 'bgra8unorm' as GPUTextureFormat),
  } as unknown as GPU;
  const canvas = document.createElement('canvas');

  Object.defineProperty(navigator, 'gpu', {
    configurable: true,
    value: gpu,
  });
  Object.defineProperty(globalThis, 'GPUBufferUsage', {
    configurable: true,
    value: {
      COPY_DST: 1,
      INDEX: 2,
      UNIFORM: 4,
      VERTEX: 8,
    },
  });
  Object.defineProperty(globalThis, 'GPUShaderStage', {
    configurable: true,
    value: {
      VERTEX: 1,
      FRAGMENT: 2,
    },
  });
  Object.defineProperty(globalThis, 'GPUColorWrite', {
    configurable: true,
    value: {
      ALL: 0xf,
    },
  });
  Object.defineProperty(globalThis, 'GPUTextureUsage', {
    configurable: true,
    value: {
      COPY_DST: 1,
      TEXTURE_BINDING: 2,
      RENDER_ATTACHMENT: 4,
    },
  });
  Object.defineProperty(canvas, 'getContext', {
    configurable: true,
    value: vi.fn((contextType: string) => (contextType === 'webgpu' ? context : null)),
  });

  return {
    canvas,
    context,
    encoder,
    pass,
    queue,
    createBindGroupLayout,
    createTexture,
    createSampler,
    createRenderPipeline,
    pipelineDescriptors,
    buffers,
    textures,
    destroyDevice,
    simulateDeviceLost,
    restore: (): void => {
      if (previousGpu) {
        Object.defineProperty(navigator, 'gpu', previousGpu);
      } else {
        Object.defineProperty(navigator, 'gpu', {
          configurable: true,
          value: undefined,
        });
      }

      if (previousBufferUsage) {
        Object.defineProperty(globalThis, 'GPUBufferUsage', previousBufferUsage);
      } else {
        Object.defineProperty(globalThis, 'GPUBufferUsage', {
          configurable: true,
          value: undefined,
        });
      }

      if (previousShaderStage) {
        Object.defineProperty(globalThis, 'GPUShaderStage', previousShaderStage);
      } else {
        Object.defineProperty(globalThis, 'GPUShaderStage', {
          configurable: true,
          value: undefined,
        });
      }

      if (previousColorWrite) {
        Object.defineProperty(globalThis, 'GPUColorWrite', previousColorWrite);
      } else {
        Object.defineProperty(globalThis, 'GPUColorWrite', {
          configurable: true,
          value: undefined,
        });
      }

      if (previousTextureUsage) {
        Object.defineProperty(globalThis, 'GPUTextureUsage', previousTextureUsage);
      } else {
        Object.defineProperty(globalThis, 'GPUTextureUsage', {
          configurable: true,
          value: undefined,
        });
      }
    },
  };
};

const createMockTextCanvas = (width = 0, height = 0): MockTextCanvas => {
  const canvas = document.createElement('canvas');
  const context = {
    font: '',
    fillStyle: 'black',
    strokeStyle: 'black',
    lineWidth: 1,
    textBaseline: 'alphabetic',
    lineJoin: 'miter',
    miterLimit: 10,
    clearRect: vi.fn(),
    fillText: vi.fn(),
    strokeText: vi.fn(),
    measureText: vi.fn((text: string) => ({
      width: text.length * 10,
      actualBoundingBoxLeft: 0,
      actualBoundingBoxAscent: 10,
    })),
  } as unknown as CanvasRenderingContext2D & {
    clearRect: MockInstance;
    fillText: MockInstance;
    strokeText: MockInstance;
    measureText: MockInstance;
  };

  canvas.width = width;
  canvas.height = height;

  Object.defineProperty(canvas, 'getContext', {
    configurable: true,
    value: vi.fn((contextType: string) => (contextType === '2d' ? context : null)),
  });

  return {
    canvas,
    context,
  };
};

const createMockVideoElement = (): MockVideoElement => {
  const video = document.createElement('video');
  let videoWidth = 0;
  let videoHeight = 0;
  let currentTime = 0;

  Object.defineProperty(video, 'videoWidth', {
    configurable: true,
    get: () => videoWidth,
  });
  Object.defineProperty(video, 'videoHeight', {
    configurable: true,
    get: () => videoHeight,
  });
  Object.defineProperty(video, 'duration', {
    configurable: true,
    value: 12,
  });
  Object.defineProperty(video, 'volume', {
    configurable: true,
    writable: true,
    value: 1,
  });
  Object.defineProperty(video, 'playbackRate', {
    configurable: true,
    writable: true,
    value: 1,
  });
  Object.defineProperty(video, 'loop', {
    configurable: true,
    writable: true,
    value: false,
  });
  Object.defineProperty(video, 'muted', {
    configurable: true,
    writable: true,
    value: false,
  });
  Object.defineProperty(video, 'currentTime', {
    configurable: true,
    get: () => currentTime,
    set: (value: number) => {
      currentTime = value;
    },
  });

  return {
    video,
    setDimensions: (width: number, height: number): void => {
      videoWidth = width;
      videoHeight = height;
    },
    setCurrentTime: (time: number): void => {
      currentTime = time;
    },
  };
};

const createCustomRenderer = <Target extends Drawable>(): Renderer<WebGpuBackend, Target> => ({
  backendType: RenderBackendType.WebGpu,
  connect: vi.fn(),
  disconnect: vi.fn(),
  render: vi.fn(),
  flush: vi.fn(),
});

/**
 * Install core renderer bindings on a directly-constructed WebGpuBackend.
 * Core renderers are no longer registered in the backend constructor.
 */
const installCoreRenderers = (backend: WebGpuBackend, renderingOptions: RenderingApplicationOptions = {}): void => {
  const bindings = buildCoreRendererBindings(renderingOptions);
  materializeRendererBindings(backend, bindings);
};

/**
 * Install core + particle renderer bindings on a directly-constructed WebGpuBackend.
 */
const installCoreAndParticleRenderers = (backend: WebGpuBackend, renderingOptions: RenderingApplicationOptions = {}): void => {
  const coreBindings = buildCoreRendererBindings(renderingOptions);
  const particleBindings = particlesExtension.renderers ?? [];
  materializeRendererBindings(backend, [...coreBindings, ...particleBindings]);
};

describe('WebGpuBackend', () => {
  test.each([
    [0.5, 0, 0, 1, 100, 0, 0, 100],
    [0, 0.5, 1, 0, 0, 50, 200, 0],
    [1, 0, 0, 1, 200, 0, 0, 100],
    [0, 0, 0.002, 0.004, 0, 0, 0, 0],
    [-0.25, 0, 1, 1, -50, 0, 200, 100],
  ])(
    'snap viewport preserves (%s, %s, %s, %s) in device pixels',
    async (x, y, width, height, expectedX, expectedY, expectedWidth, expectedHeight) => {
      const environment = createMockWebGpuEnvironment();

      environment.canvas.width = 200;
      environment.canvas.height = 100;

      const manager = new WebGpuBackend({ canvas: environment.canvas, options: {} } as Application);
      const view = new View(100, 50, 200, 100).setViewport(x, y, width, height);

      try {
        await manager.initialize();
        manager.setView(view);

        expect(manager._snapViewport).toEqual({ x: expectedX, y: expectedY, width: expectedWidth, height: expectedHeight });
      } finally {
        manager.destroy();
        view.destroy();
        environment.restore();
      }
    },
  );

  test('destroy during pipeline prewarm rejects initialization without repopulating renderer caches', async () => {
    const environment = createMockWebGpuEnvironment();
    const adapter = (await navigator.gpu.requestAdapter())!;
    const device = await adapter.requestDevice();
    const pending: Array<() => void> = [];

    Object.defineProperty(device, 'createRenderPipelineAsync', {
      value: vi.fn(() => new Promise<GPURenderPipeline>(resolve => pending.push(() => resolve({} as GPURenderPipeline)))),
    });
    vi.mocked(adapter.requestDevice).mockResolvedValueOnce(device);
    vi.mocked(navigator.gpu.requestAdapter).mockResolvedValueOnce(adapter);

    const manager = new WebGpuBackend({ canvas: environment.canvas, options: {} } as Application);

    installCoreRenderers(manager);

    const renderers = [...manager.rendererRegistry.renderers()];
    const sprite = renderers.find(renderer => renderer instanceof WebGpuSpriteRenderer) as unknown as {
      _pipelines: { has(format: GPUTextureFormat, variant: number): boolean };
    };
    const mesh = renderers.find(renderer => renderer instanceof WebGpuMeshRenderer) as unknown as {
      _pipelines: Map<string, GPURenderPipeline>;
      _instancedPipelines: Map<string, GPURenderPipeline>;
    };
    const text = renderers.find(renderer => renderer instanceof WebGpuTextRenderer) as unknown as {
      _pipelines: Map<string, GPURenderPipeline>;
    };
    const initialization = manager.initialize().then(
      () => 'resolved',
      () => 'rejected',
    );

    try {
      await vi.waitFor(() => expect(pending.length).toBeGreaterThan(0));
      manager.destroy();

      for (const finish of pending) {
        finish();
      }

      expect.soft(await initialization).toBe('rejected');
      expect.soft(sprite._pipelines.has('bgra8unorm', BlendModes.Normal << 1)).toBe(false);
      expect.soft(mesh._pipelines.size).toBe(0);
      expect.soft(mesh._instancedPipelines.size).toBe(0);
      expect.soft(text._pipelines.size).toBe(0);
      expect(environment.destroyDevice).toHaveBeenCalledTimes(1);
    } finally {
      manager.destroy();
      environment.restore();
    }
  });

  test('destroy during adapter acquisition prevents device creation and reinitialization', async () => {
    const environment = createMockWebGpuEnvironment();
    const adapter = await navigator.gpu.requestAdapter();
    let resolveAdapter!: (adapter: GPUAdapter | null) => void;

    vi.mocked(navigator.gpu.requestAdapter).mockReturnValueOnce(
      new Promise(resolve => {
        resolveAdapter = resolve;
      }),
    );

    const manager = new WebGpuBackend({ canvas: environment.canvas, options: {} } as Application);
    const initialization = manager.initialize().catch((error: unknown) => error);

    try {
      manager.destroy();
      resolveAdapter(adapter);

      expect(await initialization).toBeInstanceOf(Error);
      expect(adapter!.requestDevice).not.toHaveBeenCalled();
      expect(environment.context.configure).not.toHaveBeenCalled();
      await expect(manager.initialize()).rejects.toThrow(/destroy/i);
    } finally {
      manager.destroy();
      environment.restore();
    }
  });

  test.each(['resolve', 'reject'])('destroy during device acquisition settles a late %s without publishing or retrying', async outcome => {
    const environment = createMockWebGpuEnvironment();
    const adapter = (await navigator.gpu.requestAdapter())!;
    const device = await adapter.requestDevice();
    let resolveDevice!: (device: GPUDevice) => void;
    let rejectDevice!: (error: Error) => void;

    vi.mocked(adapter.requestDevice).mockReturnValueOnce(
      new Promise((resolve, reject) => {
        resolveDevice = resolve;
        rejectDevice = reject;
      }),
    );
    vi.mocked(navigator.gpu.requestAdapter).mockResolvedValue(adapter);

    const manager = new WebGpuBackend({ canvas: environment.canvas, options: {} } as Application);
    const initialization = manager.initialize().catch((error: unknown) => error);

    try {
      await Promise.resolve();
      manager.destroy();

      const requests = vi.mocked(navigator.gpu.requestAdapter).mock.calls.length;

      if (outcome === 'resolve') {
        resolveDevice(device);
      } else {
        rejectDevice(new Error('late device rejection'));
      }

      expect(await initialization).toBeInstanceOf(Error);
      expect(environment.context.configure).not.toHaveBeenCalled();
      expect(navigator.gpu.requestAdapter).toHaveBeenCalledTimes(requests);
      expect(environment.destroyDevice).toHaveBeenCalledTimes(outcome === 'resolve' ? 1 : 0);
      expect(() => manager.device).toThrow(/not initialized/);
    } finally {
      manager.destroy();
      environment.restore();
    }
  });

  test('device teardown discards the normalizer before the next device is installed', async () => {
    const environment = createMockWebGpuEnvironment();
    const manager = new WebGpuBackend({ canvas: environment.canvas, options: {} } as Application);
    const internal = manager as unknown as {
      _getTextureNormalizer(): object;
      _initialize(): Promise<WebGpuBackend>;
      _teardownDeviceState(): void;
      _textureNormalizer: object | null;
    };

    try {
      await manager.initialize();

      const first = internal._getTextureNormalizer();
      const restoredDevice = { ...manager.device } as GPUDevice;

      vi.mocked(navigator.gpu.requestAdapter).mockResolvedValue({
        requestDevice: vi.fn(async () => restoredDevice),
      } as unknown as GPUAdapter);

      internal._teardownDeviceState();

      expect(internal._textureNormalizer).toBeNull();

      await internal._initialize();

      expect(manager.device).toBe(restoredDevice);
      expect(internal._getTextureNormalizer()).not.toBe(first);
    } finally {
      manager.destroy();
      environment.restore();
    }
  });

  test('flushes the active renderer when switching renderer types', async () => {
    const environment = createMockWebGpuEnvironment();

    try {
      const app = {
        canvas: environment.canvas,
        options: {
          canvas: { width: 320, height: 240 },
          clearColor: Color.black,
        },
      } as unknown as Application;
      const manager = new WebGpuBackend(app);
      installCoreRenderers(manager);
      const firstRenderer = createCustomRenderer<CustomDrawableA>();
      const secondRenderer = createCustomRenderer<CustomDrawableB>();

      await manager.initialize();

      manager.rendererRegistry.registerRenderer(CustomDrawableA, firstRenderer);
      manager.rendererRegistry.registerRenderer(CustomDrawableB, secondRenderer);

      manager.draw(new CustomDrawableA());
      manager.draw(new CustomDrawableB());

      expect(firstRenderer.render).toHaveBeenCalledTimes(1);
      expect(firstRenderer.flush).toHaveBeenCalledTimes(1);
      expect(secondRenderer.render).toHaveBeenCalledTimes(1);
    } finally {
      environment.restore();
    }
  });

  test('flushes the active renderer before execute(pass)', async () => {
    const environment = createMockWebGpuEnvironment();

    try {
      const app = {
        canvas: environment.canvas,
        options: {
          canvas: { width: 320, height: 240 },
          clearColor: Color.black,
        },
      } as unknown as Application;
      const manager = new WebGpuBackend(app);
      installCoreRenderers(manager);
      const renderer = createCustomRenderer<CustomDrawableA>();
      const pass = {
        execute: vi.fn(),
      };

      await manager.initialize();

      manager.rendererRegistry.registerRenderer(CustomDrawableA, renderer);
      manager.draw(new CustomDrawableA());
      manager.execute(pass);

      expect(renderer.flush).toHaveBeenCalledTimes(1);
      expect(pass.execute).toHaveBeenCalledWith(manager);
    } finally {
      environment.restore();
    }
  });

  test('flushes the active renderer during flush()', async () => {
    const environment = createMockWebGpuEnvironment();

    try {
      const app = {
        canvas: environment.canvas,
        options: {
          canvas: { width: 320, height: 240 },
          clearColor: Color.black,
        },
      } as unknown as Application;
      const manager = new WebGpuBackend(app);
      installCoreRenderers(manager);
      const renderer = createCustomRenderer<CustomDrawableA>();

      await manager.initialize();

      manager.rendererRegistry.registerRenderer(CustomDrawableA, renderer);
      manager.draw(new CustomDrawableA());
      manager.flush();

      expect(renderer.flush).toHaveBeenCalledTimes(1);
    } finally {
      environment.restore();
    }
  });

  test('initializes using pre-sized canvas backbuffer plus application logical size', async () => {
    const environment = createMockWebGpuEnvironment();

    try {
      environment.canvas.width = 640;
      environment.canvas.height = 360;
      const app = {
        canvas: environment.canvas,
        options: {
          canvas: { width: 640, height: 360 },
          clearColor: Color.black,
        },
      } as unknown as Application;
      const manager = new WebGpuBackend(app);
      installCoreRenderers(manager);

      expect(environment.canvas.width).toBe(640);
      expect(environment.canvas.height).toBe(360);

      await manager.initialize();

      expect(environment.canvas.width).toBe(640);
      expect(environment.canvas.height).toBe(360);
      expect(manager.view.width).toBe(640);
      expect(manager.view.height).toBe(360);
    } finally {
      environment.restore();
    }
  });

  test('exposes the current RenderTarget for explicit view management on WebGPU', async () => {
    const environment = createMockWebGpuEnvironment();

    try {
      const app = {
        canvas: environment.canvas,
        options: {
          canvas: { width: 640, height: 360 },
          clearColor: Color.black,
        },
      } as unknown as Application;
      const manager = new WebGpuBackend(app);
      installCoreRenderers(manager);

      await manager.initialize();

      expect(manager.renderTarget).toBeDefined();
      expect(manager.renderTarget.view).toBe(manager.view);
      expect(typeof manager.renderTarget.setView).toBe('function');
    } finally {
      environment.restore();
    }
  });

  test('renders Graphics through the built-in WebGPU mesh path', async () => {
    const environment = createMockWebGpuEnvironment();

    try {
      const app = {
        canvas: environment.canvas,
        options: {
          canvas: { width: 128, height: 128 },
          clearColor: Color.black,
        },
      } as unknown as Application;
      const manager = new WebGpuBackend(app);
      installCoreRenderers(manager);
      const graphics = new Graphics();

      graphics.fillColor = Color.red;
      graphics.drawRectangle(0, 0, 32, 32);

      await manager.initialize();

      manager.clear();
      graphics.render(manager);
      manager.flush();
      manager.destroy();

      expect(environment.encoder.beginRenderPass).toHaveBeenCalled();
      expect(environment.pass.drawIndexed).toHaveBeenCalled();
      expect(environment.queue.submit).toHaveBeenCalled();
      expect(environment.context.configure).toHaveBeenCalledTimes(1);
      expect(environment.context.unconfigure).toHaveBeenCalledTimes(1);
      expect(environment.buffers.length).toBeGreaterThan(0);
      expect(environment.buffers.every(buffer => buffer.destroy.mock.calls.length > 0)).toBe(true);
    } finally {
      environment.restore();
    }
  });

  test('configures the canvas opaque by default', async () => {
    const environment = createMockWebGpuEnvironment();

    try {
      const app = {
        canvas: environment.canvas,
        options: {
          canvas: { width: 64, height: 64 },
          clearColor: Color.black,
        },
      } as unknown as Application;
      const manager = new WebGpuBackend(app);

      await manager.initialize();

      const configuration = (environment.context.configure as unknown as MockInstance).mock.calls[0]![0] as GPUCanvasConfiguration;

      expect(configuration.alphaMode).toBe('opaque');

      manager.destroy();
    } finally {
      environment.restore();
    }
  });

  test('maps rendering.alphaMode onto the canvas configuration', async () => {
    const environment = createMockWebGpuEnvironment();

    try {
      const app = {
        canvas: environment.canvas,
        options: {
          canvas: { width: 64, height: 64 },
          clearColor: Color.black,
          rendering: { alphaMode: 'premultiplied' },
        },
      } as unknown as Application;
      const manager = new WebGpuBackend(app);

      await manager.initialize();

      const configuration = (environment.context.configure as unknown as MockInstance).mock.calls[0]![0] as GPUCanvasConfiguration;

      expect(configuration.alphaMode).toBe('premultiplied');

      manager.destroy();
    } finally {
      environment.restore();
    }
  });

  test.each([
    ['opaque', true],
    ['premultiplied', false],
  ] as const)('alphaMode %s reports the root canvas as opaque=%o', async (alphaMode, expected) => {
    const environment = createMockWebGpuEnvironment();

    try {
      const app = {
        canvas: environment.canvas,
        options: {
          canvas: { width: 64, height: 64 },
          clearColor: Color.black,
          rendering: { alphaMode },
        },
      } as unknown as Application;
      const manager = new WebGpuBackend(app);

      await manager.initialize();

      // The flag the backdrop-blend compositor reads to decide whether a root
      // target may be treated as a fully covered backdrop.
      expect(manager._rootCanvasOpaque).toBe(expected);

      manager.destroy();
    } finally {
      environment.restore();
    }
  });

  test('supports additive blending for the built-in WebGPU primitive path', async () => {
    const environment = createMockWebGpuEnvironment();

    try {
      const app = {
        canvas: environment.canvas,
        options: {
          canvas: { width: 128, height: 128 },
          clearColor: Color.black,
        },
      } as unknown as Application;
      const manager = new WebGpuBackend(app);
      installCoreRenderers(manager);
      const graphics = new Graphics();

      graphics.fillColor = Color.red;
      graphics.drawRectangle(0, 0, 32, 32);
      graphics.getChildAt(0).blendMode = BlendModes.Additive;

      await manager.initialize();

      manager.clear();
      graphics.render(manager);
      manager.flush();

      const additiveTarget = environment.pipelineDescriptors.find(descriptor =>
        Array.from(descriptor.fragment?.targets ?? []).some(
          target =>
            target?.blend?.color.srcFactor === 'one' &&
            target.blend.color.dstFactor === 'one' &&
            target.blend.alpha.srcFactor === 'one' &&
            target.blend.alpha.dstFactor === 'one-minus-src-alpha',
        ),
      );

      expect(additiveTarget).toBeDefined();
      manager.destroy();
    } finally {
      environment.restore();
    }
  });

  test('supports subtract blending for the built-in WebGPU primitive path', async () => {
    const environment = createMockWebGpuEnvironment();

    try {
      const app = {
        canvas: environment.canvas,
        options: {
          canvas: { width: 128, height: 128 },
          clearColor: Color.black,
        },
      } as unknown as Application;
      const manager = new WebGpuBackend(app);
      installCoreRenderers(manager);
      const graphics = new Graphics();

      graphics.fillColor = Color.red;
      graphics.drawRectangle(0, 0, 32, 32);
      graphics.getChildAt(0).blendMode = BlendModes.Subtract;

      await manager.initialize();

      manager.clear();
      graphics.render(manager);
      manager.flush();

      const subtractTarget = environment.pipelineDescriptors.find(descriptor =>
        Array.from(descriptor.fragment?.targets ?? []).some(
          target =>
            target?.blend?.color.srcFactor === 'zero' &&
            target.blend.color.dstFactor === 'one-minus-src' &&
            target.blend.alpha.srcFactor === 'zero' &&
            target.blend.alpha.dstFactor === 'one',
        ),
      );

      expect(subtractTarget).toBeDefined();
      manager.destroy();
    } finally {
      environment.restore();
    }
  });

  test('renders Sprite through the built-in WebGPU sprite path', async () => {
    const environment = createMockWebGpuEnvironment();

    try {
      const app = {
        canvas: environment.canvas,
        options: {
          canvas: { width: 128, height: 128 },
          clearColor: Color.black,
        },
      } as unknown as Application;
      const manager = new WebGpuBackend(app);
      installCoreRenderers(manager);
      const sourceCanvas = document.createElement('canvas');
      const texture = new Texture(sourceCanvas);
      const sprite = new Sprite(texture);

      sourceCanvas.width = 16;
      sourceCanvas.height = 16;
      texture.updateSource();
      sprite.x = 12;
      sprite.y = 16;

      await manager.initialize();

      manager.clear();
      sprite.render(manager);
      manager.flush();
      manager.destroy();

      expect(environment.pass.drawIndexed).toHaveBeenCalledWith(6, 1, 0, 0, 0);
      // Canvas-sourced textures upload through `writeTexture`, not
      // `copyExternalImageToTexture`: the backend routes them via `getImageData`
      // until its one-off probe confirms the direct copy actually writes pixels,
      // and that probe needs a real device, so it never resolves under these
      // mocks. Every canvas-upload assertion in this file counts the same call.
      expect(environment.queue.writeTexture).toHaveBeenCalledTimes(1);
      expect(environment.textures.length).toBeGreaterThan(0);
      expect(environment.textures.every(gpuTexture => gpuTexture.destroy.mock.calls.length > 0)).toBe(true);
    } finally {
      environment.restore();
    }
  });

  test('restores the caller camera and discards a blit batch rejected during the final flush', async () => {
    const environment = createMockWebGpuEnvironment();
    const backend = new WebGpuBackend({
      canvas: environment.canvas,
      options: { canvas: { width: 128, height: 128 } },
    } as unknown as Application);
    const camera = View.from({ center: { x: 300, y: 200 }, size: { width: 20, height: 10 }, rotation: 35 });
    const source = new RenderTexture(128, 128, { format: TextureFormat.Rgba32F, scaleMode: ScaleModes.Linear });
    const pass = new FilterPass(source);
    const healthySource = new RenderTexture(16, 16);
    const sprite = new Sprite(healthySource).setPosition(300, 200);

    try {
      installCoreRenderers(backend);
      await backend.initialize();
      backend.setView(camera);

      expect(() => pass.execute(new RenderingContext(backend))).toThrow('float32-filterable');
      expect.soft(backend.view).toBe(camera);
      expect
        .soft([backend.view.center.x, backend.view.center.y, backend.view.size.width, backend.view.size.height, backend.view.rotation])
        .toEqual([300, 200, 20, 10, 35]);
      expect.soft(backend.passCoordinator.hasActivePass).toBe(false);
      pass.destroy();
      expect.soft(backend.view).toBe(camera);
      expect.soft(() => backend.flush()).not.toThrow();
      expect.soft(backend.stats.drawCalls).toBe(0);
      expect
        .soft(() => {
          sprite.render(backend);
          backend.flush();
        })
        .not.toThrow();
      expect.soft(backend.stats.drawCalls).toBe(1);
    } finally {
      source.scaleMode = ScaleModes.Nearest;
      backend.setView(camera);
      pass.destroy();
      sprite.destroy();
      backend.destroy();
      source.destroy();
      healthySource.destroy();
      camera.destroy();
      environment.restore();
    }
  });

  test('a single sprite flush opens exactly one coordinator pass and one submit', async () => {
    const environment = createMockWebGpuEnvironment();

    try {
      const app = {
        canvas: environment.canvas,
        options: {
          canvas: { width: 128, height: 128 },
          clearColor: Color.black,
        },
      } as unknown as Application;
      const manager = new WebGpuBackend(app);
      installCoreRenderers(manager);
      const sourceCanvas = document.createElement('canvas');
      const texture = new Texture(sourceCanvas, { colorSpace: 'none' });
      const first = new Sprite(texture);
      const second = new Sprite(texture);

      sourceCanvas.width = 16;
      sourceCanvas.height = 16;
      // Disable mipmaps and the colour normalization pass so the only render
      // passes are content passes - both legitimately open their own
      // (non-coordinator) passes, which would otherwise inflate the raw mock counts.
      texture.generateMipMap = false;
      texture.updateSource();
      second.x = 20;

      await manager.initialize();

      manager.clear();
      first.render(manager);
      second.render(manager);
      manager.flush();

      // Pass ownership is centralized in the coordinator: two batched sprites
      // produce exactly one render pass and one submit (no extra passes from
      // moving ownership out of the renderer).
      expect(environment.encoder.beginRenderPass).toHaveBeenCalledTimes(1);
      expect(environment.queue.submit).toHaveBeenCalledTimes(1);
      expect(manager.stats.renderPasses).toBe(1);

      manager.destroy();
    } finally {
      environment.restore();
    }
  });

  test('batches contiguous same-texture WebGPU sprites into one indexed draw', async () => {
    const environment = createMockWebGpuEnvironment();

    try {
      const app = {
        canvas: environment.canvas,
        options: {
          canvas: { width: 128, height: 128 },
          clearColor: Color.black,
        },
      } as unknown as Application;
      const manager = new WebGpuBackend(app);
      installCoreRenderers(manager);
      const sourceCanvas = document.createElement('canvas');
      const texture = new Texture(sourceCanvas);
      const firstSprite = new Sprite(texture);
      const secondSprite = new Sprite(texture);

      sourceCanvas.width = 16;
      sourceCanvas.height = 16;
      texture.updateSource();
      secondSprite.x = 20;

      await manager.initialize();

      manager.clear();
      firstSprite.render(manager);
      secondSprite.render(manager);
      manager.flush();

      expect(environment.pass.drawIndexed).toHaveBeenCalledTimes(1);
      expect(environment.pass.drawIndexed).toHaveBeenCalledWith(6, 2, 0, 0, 0);
      expect(environment.queue.writeTexture).toHaveBeenCalledTimes(1);
    } finally {
      environment.restore();
    }
  });

  test('batches WebGPU sprites across texture changes when blend mode matches', async () => {
    const environment = createMockWebGpuEnvironment();

    try {
      const app = {
        canvas: environment.canvas,
        options: {
          canvas: { width: 128, height: 128 },
          clearColor: Color.black,
        },
      } as unknown as Application;
      const manager = new WebGpuBackend(app);
      installCoreRenderers(manager);
      const firstCanvas = document.createElement('canvas');
      const secondCanvas = document.createElement('canvas');
      const firstTexture = new Texture(firstCanvas);
      const secondTexture = new Texture(secondCanvas);
      const firstSprite = new Sprite(firstTexture);
      const secondSprite = new Sprite(secondTexture);

      firstCanvas.width = 16;
      firstCanvas.height = 16;
      secondCanvas.width = 16;
      secondCanvas.height = 16;
      firstTexture.updateSource();
      secondTexture.updateSource();

      await manager.initialize();

      manager.clear();
      firstSprite.render(manager);
      secondSprite.render(manager);
      manager.flush();

      expect(environment.pass.drawIndexed).toHaveBeenCalledTimes(1);
      expect(environment.pass.drawIndexed).toHaveBeenCalledWith(6, 2, 0, 0, 0);
      expect(environment.queue.writeTexture).toHaveBeenCalledTimes(2);
    } finally {
      environment.restore();
    }
  });

  test('keeps same-texture WebGPU sprite batching even when sampler settings are non-default', async () => {
    const environment = createMockWebGpuEnvironment();

    try {
      const app = {
        canvas: environment.canvas,
        options: {
          canvas: { width: 128, height: 128 },
          clearColor: Color.black,
        },
      } as unknown as Application;
      const manager = new WebGpuBackend(app);
      installCoreRenderers(manager);
      const firstCanvas = document.createElement('canvas');
      const texture = new Texture(firstCanvas);
      const firstSprite = new Sprite(texture);
      const secondSprite = new Sprite(texture);

      firstCanvas.width = 16;
      firstCanvas.height = 16;
      texture.updateSource();
      texture.scaleMode = ScaleModes.Nearest;

      await manager.initialize();

      manager.clear();
      firstSprite.render(manager);
      secondSprite.render(manager);
      manager.flush();

      expect(environment.pass.drawIndexed).toHaveBeenCalledTimes(1);
      expect(environment.pass.drawIndexed).toHaveBeenCalledWith(6, 2, 0, 0, 0);
    } finally {
      environment.restore();
    }
  });

  test('batches interleaved multi-texture WebGPU sprites into one draw when within texture slot budget', async () => {
    const environment = createMockWebGpuEnvironment();

    try {
      const app = {
        canvas: environment.canvas,
        options: {
          canvas: { width: 128, height: 128 },
          clearColor: Color.black,
        },
      } as unknown as Application;
      const manager = new WebGpuBackend(app);
      installCoreRenderers(manager);
      const firstCanvas = document.createElement('canvas');
      const secondCanvas = document.createElement('canvas');
      const firstTexture = new Texture(firstCanvas);
      const secondTexture = new Texture(secondCanvas);
      const firstSprite = new Sprite(firstTexture);
      const secondSprite = new Sprite(secondTexture);
      const thirdSprite = new Sprite(firstTexture);

      firstCanvas.width = 16;
      firstCanvas.height = 16;
      secondCanvas.width = 16;
      secondCanvas.height = 16;
      firstTexture.updateSource();
      secondTexture.updateSource();

      await manager.initialize();

      manager.clear();
      firstSprite.render(manager);
      secondSprite.render(manager);
      thirdSprite.render(manager);
      manager.flush();

      expect(environment.pass.drawIndexed).toHaveBeenCalledTimes(1);
      expect(environment.pass.drawIndexed).toHaveBeenCalledWith(6, 3, 0, 0, 0);
    } finally {
      environment.restore();
    }
  });

  test('splits WebGPU sprite batches when the texture slot budget is exceeded', async () => {
    const environment = createMockWebGpuEnvironment();

    try {
      const app = {
        canvas: environment.canvas,
        options: {
          canvas: { width: 128, height: 128 },
          clearColor: Color.black,
        },
      } as unknown as Application;
      const manager = new WebGpuBackend(app);
      installCoreRenderers(manager);
      const sprites: Sprite[] = [];

      for (let index = 0; index < 9; index++) {
        const canvas = document.createElement('canvas');

        canvas.width = 16;
        canvas.height = 16;

        const texture = new Texture(canvas);
        const sprite = new Sprite(texture);

        texture.updateSource();
        sprite.x = index * 4;
        sprites.push(sprite);
      }

      await manager.initialize();

      manager.clear();

      for (const sprite of sprites) {
        sprite.render(manager);
      }

      manager.flush();

      expect(environment.pass.drawIndexed).toHaveBeenCalledTimes(2);
      expect(environment.pass.drawIndexed.mock.calls[0][1]).toBe(8);
      expect(environment.pass.drawIndexed.mock.calls[1][1]).toBe(1);
    } finally {
      environment.restore();
    }
  });

  test('flushes WebGPU sprite batches when blend mode changes', async () => {
    const environment = createMockWebGpuEnvironment();

    try {
      const app = {
        canvas: environment.canvas,
        options: {
          canvas: { width: 128, height: 128 },
          clearColor: Color.black,
        },
      } as unknown as Application;
      const manager = new WebGpuBackend(app);
      installCoreRenderers(manager);
      const sourceCanvas = document.createElement('canvas');
      const texture = new Texture(sourceCanvas);
      const firstSprite = new Sprite(texture);
      const secondSprite = new Sprite(texture);

      sourceCanvas.width = 16;
      sourceCanvas.height = 16;
      texture.updateSource();
      secondSprite.blendMode = BlendModes.Additive;

      await manager.initialize();

      manager.clear();
      firstSprite.render(manager);
      secondSprite.render(manager);
      manager.flush();

      expect(environment.pass.drawIndexed).toHaveBeenCalledTimes(2);
      expect(environment.pass.drawIndexed.mock.calls[0][1]).toBe(1);
      expect(environment.pass.drawIndexed.mock.calls[1][1]).toBe(1);
    } finally {
      environment.restore();
    }
  });

  test('supports additive blending for the built-in WebGPU sprite path', async () => {
    const environment = createMockWebGpuEnvironment();

    try {
      const app = {
        canvas: environment.canvas,
        options: {
          canvas: { width: 128, height: 128 },
          clearColor: Color.black,
        },
      } as unknown as Application;
      const manager = new WebGpuBackend(app);
      installCoreRenderers(manager);
      const sourceCanvas = document.createElement('canvas');
      const texture = new Texture(sourceCanvas);
      const sprite = new Sprite(texture);

      sourceCanvas.width = 16;
      sourceCanvas.height = 16;
      texture.updateSource();
      sprite.blendMode = BlendModes.Additive;

      await manager.initialize();

      manager.clear();
      sprite.render(manager);
      manager.flush();

      const additiveTarget = environment.pipelineDescriptors.find(
        descriptor =>
          descriptor.primitive?.topology === 'triangle-list' &&
          Array.from(descriptor.fragment?.targets ?? []).some(
            target =>
              target?.blend?.color.srcFactor === 'one' &&
              target.blend.color.dstFactor === 'one' &&
              target.blend.alpha.srcFactor === 'one' &&
              target.blend.alpha.dstFactor === 'one-minus-src-alpha',
          ),
      );

      expect(additiveTarget).toBeDefined();
    } finally {
      environment.restore();
    }
  });

  test('supports multiply blending for the built-in WebGPU sprite path', async () => {
    const environment = createMockWebGpuEnvironment();

    try {
      const app = {
        canvas: environment.canvas,
        options: {
          canvas: { width: 128, height: 128 },
          clearColor: Color.black,
        },
      } as unknown as Application;
      const manager = new WebGpuBackend(app);
      installCoreRenderers(manager);
      const sourceCanvas = document.createElement('canvas');
      const texture = new Texture(sourceCanvas);
      const sprite = new Sprite(texture);

      sourceCanvas.width = 16;
      sourceCanvas.height = 16;
      texture.updateSource();
      sprite.blendMode = BlendModes.Multiply;

      await manager.initialize();

      manager.clear();
      sprite.render(manager);
      manager.flush();

      const multiplyTarget = environment.pipelineDescriptors.find(
        descriptor =>
          descriptor.primitive?.topology === 'triangle-list' &&
          Array.from(descriptor.fragment?.targets ?? []).some(
            target =>
              target?.blend?.color.srcFactor === 'dst' &&
              target.blend.color.dstFactor === 'one-minus-src-alpha' &&
              target.blend.alpha.srcFactor === 'one' &&
              target.blend.alpha.dstFactor === 'one-minus-src-alpha',
          ),
      );

      expect(multiplyTarget).toBeDefined();
    } finally {
      environment.restore();
    }
  });

  test('configures real WebGPU mipmap state for mipmapped sprite textures', async () => {
    const environment = createMockWebGpuEnvironment();

    try {
      const app = {
        canvas: environment.canvas,
        options: {
          canvas: { width: 128, height: 128 },
          clearColor: Color.black,
        },
      } as unknown as Application;
      const manager = new WebGpuBackend(app);
      installCoreRenderers(manager);
      const sourceCanvas = document.createElement('canvas');
      const texture = new Texture(sourceCanvas);
      const sprite = new Sprite(texture);

      sourceCanvas.width = 16;
      sourceCanvas.height = 8;
      texture.scaleMode = ScaleModes.LinearMipmapLinear;
      texture.generateMipMap = true;
      texture.updateSource();

      await manager.initialize();

      manager.clear();
      sprite.render(manager);
      manager.flush();

      expect(
        environment.createTexture.mock.calls.some(
          ([descriptor]) =>
            descriptor.mipLevelCount === 5 && (descriptor.usage & GPUTextureUsage.RENDER_ATTACHMENT) === GPUTextureUsage.RENDER_ATTACHMENT,
        ),
      ).toBe(true);
      expect(
        environment.createSampler.mock.calls.some(
          ([descriptor]) => descriptor.minFilter === 'linear' && descriptor.magFilter === 'linear' && descriptor.mipmapFilter === 'linear',
        ),
      ).toBe(true);
      expect(environment.encoder.beginRenderPass.mock.calls.length).toBeGreaterThan(1);
    } finally {
      environment.restore();
    }
  });

  test('does not premultiply WebGPU sprite samples when premultiplyAlpha is disabled', async () => {
    const environment = createMockWebGpuEnvironment();

    try {
      const app = {
        canvas: environment.canvas,
        options: {
          canvas: { width: 128, height: 128 },
          clearColor: Color.black,
        },
      } as unknown as Application;
      const manager = new WebGpuBackend(app);
      installCoreRenderers(manager);
      const sourceCanvas = document.createElement('canvas');
      const texture = new Texture(sourceCanvas);
      const sprite = new Sprite(texture);

      sourceCanvas.width = 16;
      sourceCanvas.height = 16;
      texture.premultiplyAlpha = false;
      texture.updateSource();

      await manager.initialize();

      manager.clear();
      sprite.render(manager);
      manager.flush();

      const vertexWrite = environment.queue.writeBuffer.mock.calls[environment.queue.writeBuffer.mock.calls.length - 1];
      const data = new Uint32Array(vertexWrite[2] as ArrayBuffer);

      expect(data[5]).toBe(0);
    } finally {
      environment.restore();
    }
  });

  test('renders Text through the built-in WebGPU mesh path', async () => {
    const environment = createMockWebGpuEnvironment();

    // Install a full canvas2d mock so GlyphAtlas can rasterize glyphs.
    const glyphCtx = {
      font: '',
      textBaseline: 'alphabetic',
      fillStyle: '#ffffff',
      measureText: (_text: string) =>
        ({
          width: 10,
          actualBoundingBoxLeft: 0,
          actualBoundingBoxRight: 9,
          actualBoundingBoxAscent: 13,
          actualBoundingBoxDescent: 3,
          fontBoundingBoxAscent: 14,
          fontBoundingBoxDescent: 4,
        }) as TextMetrics,
      fillText: vi.fn(),
      clearRect: vi.fn(),
      getImageData: (_x: number, _y: number, w: number, h: number) => ({ data: new Uint8ClampedArray(w * h * 4), width: w, height: h }),
    } as unknown as CanvasRenderingContext2D;

    Object.defineProperty(HTMLCanvasElement.prototype, 'getContext', {
      configurable: true,
      value: (type: string) => (type === '2d' ? glyphCtx : null),
    });

    try {
      const app = {
        canvas: environment.canvas,
        options: {
          canvas: { width: 128, height: 128 },
          clearColor: Color.black,
        },
      } as unknown as Application;
      const manager = new WebGpuBackend(app);
      installCoreRenderers(manager);

      // "Hi" → 2 glyphs → 2 quads → 12 indices, batched into 1 drawIndexed
      const text = new Text('Hi', { fontSize: 16 });

      await manager.initialize();

      manager.clear();
      text.render(manager);
      manager.flush();
      manager.destroy();

      // Text renders its internal Mesh child through the mesh renderer.
      expect(environment.pass.drawIndexed).toHaveBeenCalled();
    } finally {
      Object.defineProperty(HTMLCanvasElement.prototype, 'getContext', {
        configurable: true,
        value: defaultContext2dStub,
      });
      environment.restore();
    }
  });

  test('re-renders Text after setText rebuilds the internal mesh', async () => {
    const environment = createMockWebGpuEnvironment();

    const glyphCtx = {
      font: '',
      textBaseline: 'alphabetic',
      fillStyle: '#ffffff',
      measureText: (_text: string) =>
        ({
          width: 10,
          actualBoundingBoxLeft: 0,
          actualBoundingBoxRight: 9,
          actualBoundingBoxAscent: 13,
          actualBoundingBoxDescent: 3,
          fontBoundingBoxAscent: 14,
          fontBoundingBoxDescent: 4,
        }) as TextMetrics,
      fillText: vi.fn(),
      clearRect: vi.fn(),
      getImageData: (_x: number, _y: number, w: number, h: number) => ({ data: new Uint8ClampedArray(w * h * 4), width: w, height: h }),
    } as unknown as CanvasRenderingContext2D;

    Object.defineProperty(HTMLCanvasElement.prototype, 'getContext', {
      configurable: true,
      value: (type: string) => (type === '2d' ? glyphCtx : null),
    });

    try {
      const app = {
        canvas: environment.canvas,
        options: {
          canvas: { width: 128, height: 128 },
          clearColor: Color.black,
        },
      } as unknown as Application;
      const manager = new WebGpuBackend(app);
      installCoreRenderers(manager);
      const text = new Text('Hi', { fontSize: 16 });
      const firstQuads = text.pageQuads[0];

      await manager.initialize();

      manager.clear();
      text.render(manager);
      manager.flush();

      // Changing text rebuilds the internal geometry.
      text.text = 'Bye';

      expect(text.pageQuads[0]).not.toBe(firstQuads);

      text.render(manager);
      manager.flush();
    } finally {
      Object.defineProperty(HTMLCanvasElement.prototype, 'getContext', {
        configurable: true,
        value: defaultContext2dStub,
      });
      environment.restore();
    }
  });

  test('Text setStyle rebuilds the internal mesh with updated properties', async () => {
    const environment = createMockWebGpuEnvironment();

    const glyphCtx = {
      font: '',
      textBaseline: 'alphabetic',
      fillStyle: '#ffffff',
      measureText: (_text: string) =>
        ({
          width: 10,
          actualBoundingBoxLeft: 0,
          actualBoundingBoxRight: 9,
          actualBoundingBoxAscent: 13,
          actualBoundingBoxDescent: 3,
          fontBoundingBoxAscent: 14,
          fontBoundingBoxDescent: 4,
        }) as TextMetrics,
      fillText: vi.fn(),
      clearRect: vi.fn(),
      getImageData: (_x: number, _y: number, w: number, h: number) => ({ data: new Uint8ClampedArray(w * h * 4), width: w, height: h }),
    } as unknown as CanvasRenderingContext2D;

    Object.defineProperty(HTMLCanvasElement.prototype, 'getContext', {
      configurable: true,
      value: (type: string) => (type === '2d' ? glyphCtx : null),
    });

    try {
      const app = {
        canvas: environment.canvas,
        options: {
          canvas: { width: 128, height: 128 },
          clearColor: Color.black,
        },
      } as unknown as Application;
      const manager = new WebGpuBackend(app);
      installCoreRenderers(manager);
      const text = new Text('Hi', { fontSize: 16 });
      const firstQuads = text.pageQuads[0];

      await manager.initialize();

      manager.clear();
      text.render(manager);
      manager.flush();

      // Changing style rebuilds the geometry.
      text.style = new TextStyle({ fontSize: 32 });

      expect(text.pageQuads[0]).not.toBe(firstQuads);

      text.render(manager);
      manager.flush();

      expect(environment.pass.drawIndexed.mock.calls.length).toBeGreaterThanOrEqual(2);
    } finally {
      Object.defineProperty(HTMLCanvasElement.prototype, 'getContext', {
        configurable: true,
        value: defaultContext2dStub,
      });
      environment.restore();
    }
  });

  test('does not upload WebGPU video textures before video dimensions are available', async () => {
    const environment = createMockWebGpuEnvironment();
    const mockVideo = createMockVideoElement();

    try {
      const app = {
        canvas: environment.canvas,
        options: {
          canvas: { width: 128, height: 128 },
          clearColor: Color.black,
        },
      } as unknown as Application;
      const manager = new WebGpuBackend(app);
      installCoreRenderers(manager);
      const video = new Video(mockVideo.video);

      await manager.initialize();

      manager.clear();
      video.render(manager);
      manager.flush();
      video.destroy();
      manager.destroy();

      expect(environment.queue.writeTexture).not.toHaveBeenCalled();
      expect(environment.pass.drawIndexed).not.toHaveBeenCalled();
    } finally {
      environment.restore();
    }
  });

  test('renders Video through the built-in WebGPU sprite path once video dimensions are available', async () => {
    const environment = createMockWebGpuEnvironment();
    const mockVideo = createMockVideoElement();

    try {
      const app = {
        canvas: environment.canvas,
        options: {
          canvas: { width: 128, height: 128 },
          clearColor: Color.black,
        },
      } as unknown as Application;
      const manager = new WebGpuBackend(app);
      installCoreRenderers(manager);
      const video = new Video(mockVideo.video);

      await manager.initialize();

      mockVideo.setDimensions(64, 32);
      manager.clear();
      video.render(manager);
      manager.flush();
      video.destroy();
      manager.destroy();

      expect(environment.queue.copyExternalImageToTexture).toHaveBeenCalledTimes(1);
      expect(environment.pass.drawIndexed).toHaveBeenCalledWith(6, 1, 0, 0, 0);
      expect(video.textureFrame.width).toBe(64);
      expect(video.textureFrame.height).toBe(32);
    } finally {
      environment.restore();
    }
  });

  test('re-uploads WebGPU video textures as frames advance', async () => {
    const environment = createMockWebGpuEnvironment();
    const mockVideo = createMockVideoElement();

    try {
      const app = {
        canvas: environment.canvas,
        options: {
          canvas: { width: 128, height: 128 },
          clearColor: Color.black,
        },
      } as unknown as Application;
      const manager = new WebGpuBackend(app);
      installCoreRenderers(manager);
      const video = new Video(mockVideo.video);

      await manager.initialize();

      mockVideo.setDimensions(48, 48);
      mockVideo.setCurrentTime(0);
      manager.clear();
      video.render(manager);
      manager.flush();

      mockVideo.setCurrentTime(0.033);
      video.render(manager);
      manager.flush();
      video.destroy();
      manager.destroy();

      expect(environment.queue.copyExternalImageToTexture).toHaveBeenCalledTimes(2);
      expect(environment.pass.drawIndexed).toHaveBeenCalledWith(6, 1, 0, 0, 0);
    } finally {
      environment.restore();
    }
  });

  test('preserves explicit Video display size while syncing intrinsic frame size on WebGPU', async () => {
    const environment = createMockWebGpuEnvironment();
    const mockVideo = createMockVideoElement();

    try {
      const app = {
        canvas: environment.canvas,
        options: {
          canvas: { width: 128, height: 128 },
          clearColor: Color.black,
        },
      } as unknown as Application;
      const manager = new WebGpuBackend(app);
      installCoreRenderers(manager);

      mockVideo.setDimensions(64, 32);

      const video = new Video(mockVideo.video);
      video.width = 256;
      video.height = 128;

      await manager.initialize();

      manager.clear();
      video.render(manager);
      manager.flush();

      video.render(manager);
      manager.flush();

      expect(video.width).toBe(256);
      expect(video.height).toBe(128);
      expect(video.textureFrame.width).toBe(64);
      expect(video.textureFrame.height).toBe(32);
      expect(environment.queue.copyExternalImageToTexture).toHaveBeenCalledTimes(1);
    } finally {
      environment.restore();
    }
  });

  test('renders ParticleSystem through the built-in WebGPU particle path', async () => {
    const environment = createMockWebGpuEnvironment();

    try {
      const app = {
        canvas: environment.canvas,
        options: {
          canvas: { width: 128, height: 128 },
          clearColor: Color.black,
        },
      } as unknown as Application;
      const manager = new WebGpuBackend(app);
      installCoreAndParticleRenderers(manager);
      const sourceCanvas = document.createElement('canvas');
      const texture = new Texture(sourceCanvas);
      const system = new ParticleSystem(texture);
      const particle = system.emit()!;

      sourceCanvas.width = 16;
      sourceCanvas.height = 16;
      texture.updateSource();

      particle.position.x = 10;
      particle.position.y = 12;
      particle.scale.x = 2;
      particle.scale.y = 3;
      particle.rotation = 45;
      particle.color = Color.red.toRgba8();

      await manager.initialize();

      manager.clear();
      system.render(manager);
      manager.flush();
      manager.destroy();

      expect(environment.pass.drawIndexed).toHaveBeenCalledWith(6, 1, 0, 0, 0);
      expect(environment.queue.writeTexture).toHaveBeenCalledTimes(1);
      expect(environment.queue.submit).toHaveBeenCalled();
    } finally {
      environment.restore();
    }
  });

  test('renders WebGPU particles with one instanced draw per system', async () => {
    const environment = createMockWebGpuEnvironment();

    try {
      const app = {
        canvas: environment.canvas,
        options: {
          canvas: { width: 128, height: 128 },
          clearColor: Color.black,
        },
      } as unknown as Application;
      const manager = new WebGpuBackend(app);
      installCoreAndParticleRenderers(manager);
      const sourceCanvas = document.createElement('canvas');
      const texture = new Texture(sourceCanvas);
      const system = new ParticleSystem(texture);
      // One writer at a time: the cursor rebinds on the next emit, so each
      // particle is filled before the following one is emitted.
      const firstParticle = system.emit()!;

      firstParticle.position.set(10, 12);

      const secondParticle = system.emit()!;

      secondParticle.position.set(20, 24);
      secondParticle.rotation = 20;
      secondParticle.scale.set(2, 2);
      secondParticle.color = Color.red.toRgba8();

      sourceCanvas.width = 16;
      sourceCanvas.height = 16;
      texture.updateSource();

      await manager.initialize();

      manager.clear();
      system.render(manager);
      manager.flush();

      expect(environment.pass.drawIndexed).toHaveBeenCalledTimes(1);
      expect(environment.pass.drawIndexed).toHaveBeenCalledWith(6, 2, 0, 0, 0);
    } finally {
      environment.restore();
    }
  });

  test('supports additive blending for the built-in WebGPU particle path', async () => {
    const environment = createMockWebGpuEnvironment();

    try {
      const app = {
        canvas: environment.canvas,
        options: {
          canvas: { width: 128, height: 128 },
          clearColor: Color.black,
        },
      } as unknown as Application;
      const manager = new WebGpuBackend(app);
      installCoreAndParticleRenderers(manager);
      const sourceCanvas = document.createElement('canvas');
      const texture = new Texture(sourceCanvas);
      const system = new ParticleSystem(texture);
      const particle = system.emit()!;

      sourceCanvas.width = 16;
      sourceCanvas.height = 16;
      texture.updateSource();

      particle.color = Color.red.toRgba8();
      system.blendMode = BlendModes.Additive;

      await manager.initialize();

      manager.clear();
      system.render(manager);
      manager.flush();

      const additiveTarget = environment.pipelineDescriptors.find(
        descriptor =>
          descriptor.primitive?.topology === 'triangle-list' &&
          Array.from(descriptor.fragment?.targets ?? []).some(
            target =>
              target?.blend?.color.srcFactor === 'one' &&
              target.blend.color.dstFactor === 'one' &&
              target.blend.alpha.srcFactor === 'one' &&
              target.blend.alpha.dstFactor === 'one-minus-src-alpha',
          ),
      );

      expect(additiveTarget).toBeDefined();
    } finally {
      environment.restore();
    }
  });

  test('supports screen blending for the built-in WebGPU particle path', async () => {
    const environment = createMockWebGpuEnvironment();

    try {
      const app = {
        canvas: environment.canvas,
        options: {
          canvas: { width: 128, height: 128 },
          clearColor: Color.black,
        },
      } as unknown as Application;
      const manager = new WebGpuBackend(app);
      installCoreAndParticleRenderers(manager);
      const sourceCanvas = document.createElement('canvas');
      const texture = new Texture(sourceCanvas);
      const system = new ParticleSystem(texture);
      const particle = system.emit()!;

      sourceCanvas.width = 16;
      sourceCanvas.height = 16;
      texture.updateSource();

      particle.color = Color.red.toRgba8();
      system.blendMode = BlendModes.Screen;

      await manager.initialize();

      manager.clear();
      system.render(manager);
      manager.flush();

      const screenTarget = environment.pipelineDescriptors.find(
        descriptor =>
          descriptor.primitive?.topology === 'triangle-list' &&
          Array.from(descriptor.fragment?.targets ?? []).some(
            target =>
              target?.blend?.color.srcFactor === 'one' &&
              target.blend.color.dstFactor === 'one-minus-src' &&
              target.blend.alpha.srcFactor === 'one' &&
              target.blend.alpha.dstFactor === 'one-minus-src-alpha',
          ),
      );

      expect(screenTarget).toBeDefined();
    } finally {
      environment.restore();
    }
  });

  test('uses fragment-visible particle uniforms for the built-in WebGPU particle path', async () => {
    const environment = createMockWebGpuEnvironment();

    try {
      const app = {
        canvas: environment.canvas,
        options: {
          canvas: { width: 128, height: 128 },
          clearColor: Color.black,
        },
      } as unknown as Application;
      const manager = new WebGpuBackend(app);
      installCoreAndParticleRenderers(manager);
      const sourceCanvas = document.createElement('canvas');
      const texture = new Texture(sourceCanvas);
      const system = new ParticleSystem(texture);
      const particle = system.emit()!;

      sourceCanvas.width = 16;
      sourceCanvas.height = 16;
      texture.updateSource();

      await manager.initialize();

      manager.clear();
      system.render(manager);
      manager.flush();

      expect(environment.createBindGroupLayout).toHaveBeenCalledWith(
        expect.objectContaining({
          entries: expect.arrayContaining([
            expect.objectContaining({
              binding: 0,
              visibility: GPUShaderStage.VERTEX | GPUShaderStage.FRAGMENT,
            }),
          ]),
        }),
      );
    } finally {
      environment.restore();
    }
  });

  test('renders into a WebGPU RenderTexture and displays it through the built-in Sprite path', async () => {
    const environment = createMockWebGpuEnvironment();

    try {
      const app = {
        canvas: environment.canvas,
        options: {
          canvas: { width: 128, height: 128 },
          clearColor: Color.black,
        },
      } as unknown as Application;
      const manager = new WebGpuBackend(app);
      installCoreAndParticleRenderers(manager);
      const renderTexture = new RenderTexture(64, 64);
      const graphics = new Graphics();
      const sprite = new Sprite(renderTexture);

      graphics.fillColor = Color.red;
      graphics.drawRectangle(0, 0, 32, 32);
      sprite.x = 24;
      sprite.y = 18;

      await manager.initialize();

      manager.setRenderTarget(renderTexture);
      manager.clear(new Color(0x6495ed));
      graphics.render(manager);
      manager.setRenderTarget(null);
      manager.clear(Color.black);
      sprite.render(manager);
      manager.flush();
      manager.destroy();

      // The sprite's world transform lives in the shared transform storage buffer
      // (not inline in the instance buffer). The buffer is frame-scoped
      // (cross-call batching): the graphics rendered into the RenderTexture is the
      // first shared-buffer write (slot 0), so the sprite is the second and lands
      // in slot 1. Each slot is 8 floats (a, b, c, d, tx, ty, snapMode, 0); tint
      // now uploads separately, right after the transform write (see
      // WebGpuTransformStorage.getBuffer) - so the transform write is the
      // second-to-last call, not the last (that's the tint upload).
      const slotFloats = 8;
      const spriteBase = 1 * slotFloats; // slot 1
      const transformWrite = environment.queue.writeBuffer.mock.calls[environment.queue.writeBuffer.mock.calls.length - 2];
      const data = new Float32Array(transformWrite[2] as ArrayBuffer);

      expect(environment.encoder.beginRenderPass.mock.calls.length).toBeGreaterThanOrEqual(2);
      expect(environment.pass.drawIndexed).toHaveBeenCalled();
      expect(environment.queue.submit.mock.calls.length).toBeGreaterThanOrEqual(2);
      expect(environment.textures.length).toBeGreaterThan(0);
      expect(data[spriteBase + 1]).toBe(0);
      expect(data[spriteBase + 4]).toBe(24);
      expect(data[spriteBase + 5]).toBe(18);
    } finally {
      environment.restore();
    }
  });

  test('creates separate WebGPU pipelines for root and RenderTexture attachment formats', async () => {
    const environment = createMockWebGpuEnvironment();

    try {
      const app = {
        canvas: environment.canvas,
        options: {
          canvas: { width: 128, height: 128 },
          clearColor: Color.black,
        },
      } as unknown as Application;
      const manager = new WebGpuBackend(app);
      installCoreAndParticleRenderers(manager);
      const renderTexture = new RenderTexture(64, 64);
      const graphics = new Graphics();
      const sourceCanvas = document.createElement('canvas');
      const texture = new Texture(sourceCanvas);
      const sprite = new Sprite(texture);

      graphics.fillColor = Color.red;
      graphics.drawRectangle(0, 0, 32, 32);
      sourceCanvas.width = 16;
      sourceCanvas.height = 16;
      texture.updateSource();

      await manager.initialize();

      manager.setRenderTarget(renderTexture);
      manager.clear(new Color(0x6495ed));
      graphics.render(manager);
      manager.setRenderTarget(null);
      manager.clear(Color.black);
      sprite.render(manager);
      manager.flush();

      const targetFormats = environment.pipelineDescriptors
        .flatMap(descriptor => Array.from(descriptor.fragment?.targets ?? []))
        .map(target => target?.format)
        .filter((format): format is GPUTextureFormat => format !== undefined);

      expect(targetFormats).toContain('rgba8unorm');
      expect(targetFormats).toContain('bgra8unorm');
    } finally {
      environment.restore();
    }
  });

  test('RenderTexture content survives across passes in a frame: clear first use, then load', async () => {
    const environment = createMockWebGpuEnvironment();

    try {
      const app = {
        canvas: environment.canvas,
        options: {
          canvas: { width: 128, height: 128 },
          clearColor: Color.black,
        },
      } as unknown as Application;
      const manager = new WebGpuBackend(app);
      installCoreAndParticleRenderers(manager);
      const renderTexture = new RenderTexture(32, 32);

      await manager.initialize();

      manager.setRenderTarget(renderTexture);

      // First use of the target this frame: nothing to preserve → clear.
      expect(manager.createColorAttachment().loadOp).toBe('clear');

      // A submitted frame marks the target as holding content.
      manager.submit(environment.encoder.finish());

      // Next pass into the same target without an explicit clear must load,
      // preserving the previous contents (the v0.10 content-preservation
      // invariant, now owned by the pass coordinator's resolveLoad).
      expect(manager.createColorAttachment().loadOp).toBe('load');

      // An explicit clear still forces a clear even when content exists.
      manager.clear(Color.red);
      expect(manager.createColorAttachment().loadOp).toBe('clear');

      manager.destroy();
    } finally {
      environment.restore();
    }
  });

  test('applies WebGPU filters through render-target passes', async () => {
    const environment = createMockWebGpuEnvironment();

    try {
      const app = {
        canvas: environment.canvas,
        options: {
          canvas: { width: 128, height: 128 },
          clearColor: Color.black,
        },
      } as unknown as Application;
      const manager = new WebGpuBackend(app);
      installCoreAndParticleRenderers(manager);
      const sourceCanvas = document.createElement('canvas');
      const texture = new Texture(sourceCanvas);
      const sprite = new Sprite(texture);

      sourceCanvas.width = 16;
      sourceCanvas.height = 16;
      texture.updateSource();
      sprite.addFilter(new ColorMatrixFilter().tint(Color.red));

      await manager.initialize();

      manager.clear();
      sprite.render(manager);
      manager.flush();

      expect(environment.encoder.beginRenderPass.mock.calls.length).toBeGreaterThanOrEqual(3);
      // The subject into the capture and the composite back out are indexed
      // quads; the filter's own pass is a shader over a fullscreen
      // triangle-strip, so it lands on `draw` rather than `drawIndexed`.
      expect(environment.pass.drawIndexed.mock.calls.length).toBeGreaterThanOrEqual(2);
      expect(environment.pass.draw.mock.calls.length).toBeGreaterThanOrEqual(1);
      sprite.destroy();
      manager.destroy();
    } finally {
      environment.restore();
    }
  });

  test('applies WebGPU scissor state for masked drawables', async () => {
    const environment = createMockWebGpuEnvironment();

    try {
      const app = {
        canvas: environment.canvas,
        options: {
          canvas: { width: 128, height: 128 },
          clearColor: Color.black,
        },
      } as unknown as Application;
      const manager = new WebGpuBackend(app);
      installCoreAndParticleRenderers(manager);
      const sourceCanvas = document.createElement('canvas');
      const texture = new Texture(sourceCanvas);
      const sprite = new Sprite(texture);

      sourceCanvas.width = 16;
      sourceCanvas.height = 16;
      texture.updateSource();

      sprite.mask = new Rectangle(4, 5, 8, 8);

      await manager.initialize();

      manager.clear();
      sprite.render(manager);
      manager.flush();

      expect(environment.pass.setScissorRect).toHaveBeenCalled();
      const scissorCall = environment.pass.setScissorRect.mock.calls[0];

      expect(scissorCall[2]).toBeGreaterThan(0);
      expect(scissorCall[3]).toBeGreaterThan(0);
      sprite.destroy();
      manager.destroy();
    } finally {
      environment.restore();
    }
  });

  test('reuses WebGPU cache-as-bitmap output until invalidated', async () => {
    const environment = createMockWebGpuEnvironment();

    try {
      const app = {
        canvas: environment.canvas,
        options: {
          canvas: { width: 128, height: 128 },
          clearColor: Color.black,
        },
      } as unknown as Application;
      const manager = new WebGpuBackend(app);
      installCoreAndParticleRenderers(manager);
      const sourceCanvas = document.createElement('canvas');
      const texture = new Texture(sourceCanvas);
      const container = new Container();
      const sprite = new Sprite(texture);

      sourceCanvas.width = 16;
      sourceCanvas.height = 16;
      texture.updateSource();

      container.cacheAsTexture = true;
      container.addChild(sprite);

      await manager.initialize();

      manager.clear();
      container.render(manager);
      manager.flush();
      const firstFrameDrawCalls = environment.pass.drawIndexed.mock.calls.length;

      environment.pass.drawIndexed.mockClear();
      environment.encoder.beginRenderPass.mockClear();

      manager.clear();
      container.render(manager);
      manager.flush();

      expect(firstFrameDrawCalls).toBeGreaterThanOrEqual(2);
      expect(environment.encoder.beginRenderPass).toHaveBeenCalledTimes(1);
      expect(environment.pass.drawIndexed).toHaveBeenCalledTimes(1);
      sprite.destroy();
      container.destroy();
      manager.destroy();
    } finally {
      environment.restore();
    }
  });

  test('tracks sprite batching and draw statistics per frame', async () => {
    const environment = createMockWebGpuEnvironment();

    try {
      const app = {
        canvas: environment.canvas,
        options: {
          canvas: { width: 128, height: 128 },
          clearColor: Color.black,
        },
      } as unknown as Application;
      const manager = new WebGpuBackend(app);
      installCoreAndParticleRenderers(manager);
      const sourceCanvas = document.createElement('canvas');
      const texture = new Texture(sourceCanvas);
      const first = new Sprite(texture);
      const second = new Sprite(texture);

      sourceCanvas.width = 16;
      sourceCanvas.height = 16;
      texture.updateSource();
      second.x = 20;

      await manager.initialize();

      manager.resetStats();
      manager.clear();
      first.render(manager);
      second.render(manager);
      manager.flush();

      expect(manager.stats.submittedNodes).toBe(2);
      expect(manager.stats.culledNodes).toBe(0);
      expect(manager.stats.batches).toBe(1);
      expect(manager.stats.drawCalls).toBe(1);
      expect(manager.stats.renderPasses).toBeGreaterThanOrEqual(1);
    } finally {
      environment.restore();
    }
  });

  test('resetStats clears counters and advances frame', async () => {
    const environment = createMockWebGpuEnvironment();

    try {
      const app = {
        canvas: environment.canvas,
        options: {
          canvas: { width: 128, height: 128 },
          clearColor: Color.black,
        },
      } as unknown as Application;
      const manager = new WebGpuBackend(app);
      installCoreAndParticleRenderers(manager);
      const sourceCanvas = document.createElement('canvas');
      const texture = new Texture(sourceCanvas);
      const sprite = new Sprite(texture);
      const target = new RenderTexture(32, 32);

      sourceCanvas.width = 16;
      sourceCanvas.height = 16;
      texture.updateSource();

      await manager.initialize();

      manager.resetStats();
      const frame = manager.stats.frame;

      manager.setRenderTarget(target);
      manager.setRenderTarget(null);
      manager.clear();
      sprite.render(manager);
      manager.flush();

      expect(manager.stats.renderTargetChanges).toBe(2);
      expect(manager.stats.drawCalls).toBeGreaterThan(0);
      expect(manager.stats.batches).toBeGreaterThan(0);

      manager.resetStats();

      expect(manager.stats.frame).toBe(frame + 1);
      expect(manager.stats.submittedNodes).toBe(0);
      expect(manager.stats.culledNodes).toBe(0);
      expect(manager.stats.drawCalls).toBe(0);
      expect(manager.stats.batches).toBe(0);
      expect(manager.stats.renderPasses).toBe(0);
      expect(manager.stats.renderTargetChanges).toBe(0);
    } finally {
      environment.restore();
    }
  });

  test('reports a clear initialization error when preferred canvas format is unavailable', async () => {
    const environment = createMockWebGpuEnvironment();

    try {
      const gpuNavigator = navigator as Navigator & { gpu?: Partial<GPU> };

      if (gpuNavigator.gpu) {
        Object.assign(gpuNavigator.gpu, {
          getPreferredCanvasFormat: undefined,
        });
      }

      const app = {
        canvas: environment.canvas,
        options: {
          canvas: { width: 128, height: 128 },
          clearColor: Color.black,
        },
      } as unknown as Application;
      const manager = new WebGpuBackend(app);
      installCoreAndParticleRenderers(manager);

      await expect(manager.initialize()).rejects.toThrow('getPreferredCanvasFormat');
    } finally {
      environment.restore();
    }
  });

  test('reports a clear initialization error when requesting a WebGPU device fails', async () => {
    const environment = createMockWebGpuEnvironment();

    try {
      const gpuNavigator = navigator as Navigator & { gpu?: Partial<GPU> };

      if (gpuNavigator.gpu) {
        Object.assign(gpuNavigator.gpu, {
          requestAdapter: vi.fn(
            async () =>
              ({
                requestDevice: vi.fn(async () => {
                  throw new Error('device request denied');
                }),
              }) as unknown as GPUAdapter,
          ),
        });
      }

      const app = {
        canvas: environment.canvas,
        options: {
          canvas: { width: 128, height: 128 },
          clearColor: Color.black,
        },
      } as unknown as Application;
      const manager = new WebGpuBackend(app);
      installCoreAndParticleRenderers(manager);

      await expect(manager.initialize()).rejects.toThrow('Failed to request a WebGPU device.');
    } finally {
      environment.restore();
    }
  });

  test('allows retrying WebGPU initialization after a transient adapter failure', async () => {
    const environment = createMockWebGpuEnvironment();

    try {
      const gpuNavigator = navigator as Navigator & { gpu?: Partial<GPU> };
      const originalRequestAdapter = gpuNavigator.gpu?.requestAdapter;
      let shouldFail = true;

      if (gpuNavigator.gpu && originalRequestAdapter) {
        Object.assign(gpuNavigator.gpu, {
          requestAdapter: vi.fn(async () => {
            if (shouldFail) {
              shouldFail = false;

              return null;
            }

            return originalRequestAdapter.call(gpuNavigator.gpu);
          }),
        });
      }

      const app = {
        canvas: environment.canvas,
        options: {
          canvas: { width: 128, height: 128 },
          clearColor: Color.black,
        },
      } as unknown as Application;
      const manager = new WebGpuBackend(app);
      installCoreAndParticleRenderers(manager);

      await expect(manager.initialize()).rejects.toThrow('Could not acquire a WebGPU adapter.');
      await expect(manager.initialize()).resolves.toBe(manager);
    } finally {
      environment.restore();
    }
  });

  test('setClearColor persists and clearColor getter returns the set color', async () => {
    const environment = createMockWebGpuEnvironment();

    try {
      const app = {
        canvas: environment.canvas,
        options: {
          canvas: { width: 128, height: 128 },
          clearColor: Color.black,
        },
      } as unknown as Application;
      const manager = new WebGpuBackend(app);
      installCoreAndParticleRenderers(manager);

      await manager.initialize();

      manager.setClearColor(Color.red);

      expect(manager.clearColor.r).toBe(Color.red.r);
      expect(manager.clearColor.g).toBe(Color.red.g);
      expect(manager.clearColor.b).toBe(Color.red.b);
    } finally {
      environment.restore();
    }
  });

  test('clear() without argument uses the persistent clearColor', async () => {
    const environment = createMockWebGpuEnvironment();

    try {
      const app = {
        canvas: environment.canvas,
        options: {
          canvas: { width: 128, height: 128 },
          clearColor: Color.black,
        },
      } as unknown as Application;
      const manager = new WebGpuBackend(app);
      installCoreAndParticleRenderers(manager);

      await manager.initialize();

      manager.setClearColor(new Color(0x6495ed));
      manager.clear(); // no arg — should use stored clearColor
      manager.flush();

      // createColorAttachment uses _clearColor; verify the value propagated
      expect(manager.clearColor.r).toBe(new Color(0x6495ed).r);
      expect(manager.clearColor.g).toBe(new Color(0x6495ed).g);
      expect(manager.clearColor.b).toBe(new Color(0x6495ed).b);
    } finally {
      environment.restore();
    }
  });

  test('onDeviceLost signal fires when the GPU device is lost', async () => {
    const environment = createMockWebGpuEnvironment();
    let manager: WebGpuBackend | null = null;

    try {
      const app = {
        canvas: environment.canvas,
        options: {
          canvas: { width: 128, height: 128 },
          clearColor: Color.black,
        },
      } as unknown as Application;

      manager = new WebGpuBackend(app);
      installCoreAndParticleRenderers(manager);
      const lostHandler = vi.fn();

      await manager.initialize();

      manager.onDeviceLost.add(lostHandler);

      expect(manager.deviceLost).toBe(false);

      environment.simulateDeviceLost({ message: 'gpu removed' });

      // The lost promise is async - flush the microtask queue.
      await Promise.resolve();

      expect(lostHandler).toHaveBeenCalledTimes(1);
      expect(lostHandler.mock.calls[0][0]).toMatchObject({ message: 'gpu removed' });
      expect(manager.deviceLost).toBe(true);
    } finally {
      // The device loss above kicked off a background recovery attempt
      // (real setTimeout-driven, not awaited by this test). destroy() before
      // teardown so it cannot keep running against a torn-down/replaced
      // navigator.gpu mock in a later test.
      manager?.destroy();
      environment.restore();
    }
  });

  test('destroy releases the GPUDevice explicitly instead of leaving it to garbage collection', async () => {
    const environment = createMockWebGpuEnvironment();

    try {
      const app = {
        canvas: environment.canvas,
        options: { canvas: { width: 128, height: 128 }, clearColor: Color.black },
      } as unknown as Application;
      const manager = new WebGpuBackend(app);

      installCoreAndParticleRenderers(manager);

      await manager.initialize();

      expect(environment.destroyDevice).not.toHaveBeenCalled();

      manager.destroy();

      expect(environment.destroyDevice).toHaveBeenCalledTimes(1);
    } finally {
      environment.restore();
    }
  });

  test('destroy releases the device only after the resources it owns', async () => {
    const environment = createMockWebGpuEnvironment();

    try {
      const app = {
        canvas: environment.canvas,
        options: { canvas: { width: 128, height: 128 }, clearColor: Color.black },
      } as unknown as Application;
      const manager = new WebGpuBackend(app);

      installCoreAndParticleRenderers(manager);

      await manager.initialize();

      const order: string[] = [];

      for (const buffer of environment.buffers) {
        buffer.destroy.mockImplementation(() => order.push('buffer'));
      }

      environment.destroyDevice.mockImplementation(() => order.push('device'));

      manager.destroy();

      // Buffer/texture teardown must still run against a live device: once the
      // device is destroyed every handle it owns is already invalid.
      expect(order.at(-1)).toBe('device');
      expect(order.indexOf('buffer')).toBeGreaterThanOrEqual(0);
    } finally {
      environment.restore();
    }
  });

  test('an intentional destroy does not start a device-recovery attempt', async () => {
    const environment = createMockWebGpuEnvironment();

    try {
      const app = {
        canvas: environment.canvas,
        options: { canvas: { width: 128, height: 128 }, clearColor: Color.black },
      } as unknown as Application;
      const manager = new WebGpuBackend(app);

      installCoreAndParticleRenderers(manager);

      await manager.initialize();

      const restored = vi.fn();
      const lost = vi.fn();

      manager.onDeviceRestored.add(restored);
      manager.onDeviceLost.add(lost);

      const requestsBeforeDestroy = (navigator.gpu.requestAdapter as unknown as MockInstance).mock.calls.length;

      manager.destroy();

      // The `lost` promise resolves a microtask later, and a recovery attempt
      // would show up as a fresh requestAdapter() call.
      await Promise.resolve();
      await Promise.resolve();

      expect((navigator.gpu.requestAdapter as unknown as MockInstance).mock.calls.length).toBe(requestsBeforeDestroy);
      expect(restored).not.toHaveBeenCalled();
      expect(lost).not.toHaveBeenCalled();
    } finally {
      environment.restore();
    }
  });

  test('an unintentional device loss still recovers after the explicit-destroy guard', async () => {
    const environment = createMockWebGpuEnvironment();
    let manager: WebGpuBackend | null = null;

    try {
      const app = {
        canvas: environment.canvas,
        options: { canvas: { width: 128, height: 128 }, clearColor: Color.black },
      } as unknown as Application;

      manager = new WebGpuBackend(app);
      installCoreAndParticleRenderers(manager);

      await manager.initialize();

      const lostDevice = manager.device;
      const restored = vi.fn();

      const stats = manager.stats;
      Object.assign(stats, { gpuSampleMs: 22, gpuSampleFrame: 1, gpuFrameTimeMs: 22, gpuTimingScope: 'render-passes' });
      const loss = vi.fn(() => stats.gpuSampleMs);
      manager.onDeviceLost.add(loss);
      manager.onDeviceRestored.add(restored);

      environment.simulateDeviceLost({ message: 'gpu removed' });

      await vi.waitFor(
        () => {
          expect(restored).toHaveBeenCalledTimes(1);
        },
        { timeout: 5000, interval: 25 },
      );

      expect(manager.deviceLost).toBe(false);
      expect(loss).toHaveReturnedWith(null);
      expect(stats).toMatchObject({ gpuSampleMs: null, gpuSampleFrame: null, gpuFrameTimeMs: null, gpuTimingScope: null });
      expect(manager.device).not.toBe(lostDevice);
    } finally {
      manager?.destroy();
      environment.restore();
    }
  });

  test('a throwing device-loss observer cannot block native cleanup or recovery', async () => {
    const environment = createMockWebGpuEnvironment();
    const manager = new WebGpuBackend({
      canvas: environment.canvas,
      options: { canvas: { width: 128, height: 128 }, clearColor: Color.black },
    } as unknown as Application);
    const source = new DistortionSource3D();
    const renderer = (): unknown => (source as unknown as { _renderer: unknown })._renderer;

    try {
      installCoreAndParticleRenderers(manager);
      await manager.initialize();
      const oldDevice = manager.device;
      manager.onDeviceLost.add(() => {
        throw new Error('device lost listener');
      });
      source.prepareSpatial(manager);
      const oldRenderer = renderer();
      const restored = vi.fn();
      manager.onDeviceRestored.add(restored);
      const internals = manager as unknown as { _handleDeviceLoss(info: GPUDeviceLostInfo): void };
      // Invoke the actual device-loss callback at its native boundary to capture
      // synchronous observer exceptions without leaving an unhandled test promise.
      expect(() => internals._handleDeviceLoss({ reason: 'unknown', message: 'device reset' } as GPUDeviceLostInfo)).not.toThrow();
      expect(renderer()).toBeNull();
      await vi.waitFor(() => expect(restored).toHaveBeenCalledTimes(1));
      expect(manager.deviceLost).toBe(false);
      expect(manager.device).not.toBe(oldDevice);
      source.prepareSpatial(manager);
      expect(renderer()).not.toBeNull();
      expect(renderer()).not.toBe(oldRenderer);
    } finally {
      source.destroy();
      manager.destroy();
      environment.restore();
    }
  });

  test('a throwing device-restored observer does not retry a successful recovery', async () => {
    const environment = createMockWebGpuEnvironment();
    const manager = new WebGpuBackend({
      canvas: environment.canvas,
      options: { canvas: { width: 128, height: 128 }, clearColor: Color.black },
    } as unknown as Application);

    try {
      installCoreAndParticleRenderers(manager);
      await manager.initialize();
      const originalRequests = (navigator.gpu.requestAdapter as unknown as MockInstance).mock.calls.length;
      const failures = vi.fn(() => {
        throw new Error('device restored listener');
      });
      const restored = vi.fn();
      manager.onDeviceRestored.add(failures);
      manager.onDeviceRestored.add(restored);

      vi.useFakeTimers();
      environment.simulateDeviceLost();
      await vi.advanceTimersByTimeAsync(1000);
      expect.soft(failures).toHaveBeenCalledTimes(1);
      expect.soft(restored).toHaveBeenCalledTimes(1);
      expect((navigator.gpu.requestAdapter as unknown as MockInstance).mock.calls.length).toBe(originalRequests + 1);
      expect(manager.deviceLost).toBe(false);
    } finally {
      manager.destroy();
      vi.useRealTimers();
      environment.restore();
    }
  });

  test('a failure after device acquisition releases the device instead of stranding it', async () => {
    const environment = createMockWebGpuEnvironment();

    try {
      // The canvas hands out no WebGPU context: initialization fails at a point
      // where the device exists but `destroy()` cannot reach it any more.
      Object.defineProperty(environment.canvas, 'getContext', {
        configurable: true,
        value: vi.fn(() => null),
      });

      const app = {
        canvas: environment.canvas,
        options: { canvas: { width: 128, height: 128 }, clearColor: Color.black },
      } as unknown as Application;
      const manager = new WebGpuBackend(app);

      installCoreAndParticleRenderers(manager);

      await expect(manager.initialize()).rejects.toThrow('Could not create WebGPU canvas context.');
      expect(environment.destroyDevice).toHaveBeenCalledTimes(1);
    } finally {
      environment.restore();
    }
  });

  test('destroy discards pending draw work and the open render pass', async () => {
    const environment = createMockWebGpuEnvironment();

    try {
      const app = {
        canvas: environment.canvas,
        options: {
          canvas: { width: 128, height: 128 },
          clearColor: Color.black,
        },
      } as unknown as Application;
      const manager = new WebGpuBackend(app);

      installCoreAndParticleRenderers(manager);

      await manager.initialize();

      const renderer = createCustomRenderer<CustomDrawableA>();

      manager.rendererRegistry.registerRenderer(CustomDrawableA, renderer);
      manager.draw(new CustomDrawableA());
      manager.passCoordinator.acquirePass();

      const submissions = vi.mocked(environment.queue.submit).mock.calls.length;

      expect(manager.passCoordinator.hasActivePass).toBe(true);

      manager.destroy();

      expect(manager.passCoordinator.hasActivePass).toBe(false);
      expect(renderer.flush).not.toHaveBeenCalled();
      expect(renderer.disconnect).toHaveBeenCalledTimes(1);
      expect(environment.queue.submit).toHaveBeenCalledTimes(submissions);
    } finally {
      environment.restore();
    }
  });

  test('device-loss teardown drops the open pass so the restored device does not inherit it', async () => {
    const environment = createMockWebGpuEnvironment();
    let manager: WebGpuBackend | null = null;

    try {
      const app = {
        canvas: environment.canvas,
        options: {
          canvas: { width: 128, height: 128 },
          clearColor: Color.black,
        },
      } as unknown as Application;

      manager = new WebGpuBackend(app);
      installCoreAndParticleRenderers(manager);

      await manager.initialize();

      const restored = vi.fn();

      manager.onDeviceRestored.add(restored);

      const deadPass = manager.passCoordinator.acquirePass();

      environment.simulateDeviceLost({ message: 'gpu removed' });
      await Promise.resolve();

      await vi.waitFor(
        () => {
          expect(restored).toHaveBeenCalledTimes(1);
        },
        { timeout: 5000, interval: 25 },
      );

      // The coordinator survives recovery and acquirePass short-circuits on an
      // already-open pass. Inheriting the dead device's pass would record every
      // later frame into an encoder that can never be submitted - silently,
      // since operations on a lost device do not throw.
      expect(manager.passCoordinator.hasActivePass).toBe(false);
      expect(manager.passCoordinator.acquirePass()).not.toBe(deadPass);
    } finally {
      manager?.destroy();
      environment.restore();
    }
  });

  test('exhausting all device-recovery attempts reports an aggregated error instead of failing silently', async () => {
    const environment = createMockWebGpuEnvironment();

    try {
      const app = {
        canvas: environment.canvas,
        options: {
          canvas: { width: 128, height: 128 },
          clearColor: Color.black,
        },
      } as unknown as Application;
      const manager = new WebGpuBackend(app);
      installCoreAndParticleRenderers(manager);

      await manager.initialize();

      const renderErrorHandler = vi.fn();

      manager.onRenderError.add(renderErrorHandler);

      // Every recovery attempt re-requests an adapter via _initialize(); make
      // each one fail with a distinct message so the fix can be checked against
      // the FULL set of per-attempt causes, not just the last one.
      let attempt = 0;
      const gpuNavigator = navigator as unknown as { gpu: { requestAdapter: MockInstance } };

      gpuNavigator.gpu.requestAdapter = vi.fn(() => {
        attempt++;

        return Promise.reject(new Error(`adapter request failed (attempt ${attempt})`));
      });

      environment.simulateDeviceLost({ message: 'gpu removed' });
      await Promise.resolve();

      // 5 retries with exponential backoff (100/200/400/800/1600ms of real
      // timers) run before recovery gives up - wait for the final dispatch.
      await vi.waitFor(
        () => {
          expect(renderErrorHandler).toHaveBeenCalledTimes(1);
        },
        { timeout: 5000, interval: 25 },
      );

      const error = renderErrorHandler.mock.calls[0]?.[0] as RenderError;

      expect(error.code).toBe('device-recovery-failed');
      expect(error.cause).toBeInstanceOf(AggregateError);

      const aggregate = error.cause as AggregateError;

      // Every one of the 5 attempts must be represented - not just the last
      // failure - since an earlier attempt can fail for a different reason
      // than the final one.
      expect(aggregate.errors).toHaveLength(5);

      for (const cause of aggregate.errors) {
        expect(cause).toBeInstanceOf(Error);
        expect((cause as Error).message).toMatch(/^Failed to request a WebGPU adapter\. adapter request failed \(attempt \d+\)$/);
      }
    } finally {
      environment.restore();
    }
  });

  test('setBlendMode is a no-op on WebGPU (blend is baked into pipelines)', async () => {
    const environment = createMockWebGpuEnvironment();

    try {
      const app = {
        canvas: environment.canvas,
        options: {
          canvas: { width: 128, height: 128 },
          clearColor: Color.black,
        },
      } as unknown as Application;
      const manager = new WebGpuBackend(app);
      installCoreAndParticleRenderers(manager);

      await manager.initialize();

      // All blend modes - including out-of-range values - are silently
      // accepted. Blend state is baked into GPU pipelines at creation time
      // and is not set imperatively on the backend.
      expect(() => manager.setBlendMode(BlendModes.Normal)).not.toThrow();
      expect(() => manager.setBlendMode(BlendModes.Additive)).not.toThrow();
      expect(() => manager.setBlendMode(999 as BlendModes)).not.toThrow();
    } finally {
      environment.restore();
    }
  });
});

test('rejecting an oversized render target preserves the current target and its destroy subscription', async () => {
  const environment = createMockWebGpuEnvironment();
  const backend = new WebGpuBackend({ canvas: environment.canvas, options: {} } as Application);
  const current = new RenderTexture(32, 32);
  let oversized: MultiRenderTarget | null = null;

  try {
    await backend.initialize();
    const root = backend.renderTarget;

    backend.setRenderTarget(current);
    const changes = backend.stats.renderTargetChanges;

    oversized = new MultiRenderTarget(32, 32, {
      formats: Array.from({ length: backend.maxColorAttachments + 1 }, () => TextureFormat.Rgba8),
    });
    expect(() => backend.setRenderTarget(oversized)).toThrow('colour attachment');
    expect(backend.renderTarget).toBe(current);
    expect(backend.stats.renderTargetChanges).toBe(changes);
    current.destroy();
    expect(backend.renderTarget).toBe(root);
  } finally {
    backend.destroy();
    current.destroy();
    oversized?.destroy();
    environment.restore();
  }
});

test.each(['uninitialized', 'lost'])('scissor state silently no-ops while the device is %s', async state => {
  const environment = createMockWebGpuEnvironment();
  const backend = new WebGpuBackend({ canvas: environment.canvas, options: {} } as Application);
  const internals = backend as unknown as { _deviceLost: boolean; _flushActiveRendererAndEndPass(): void; _clipDepth: number };

  try {
    if (state === 'lost') {
      await backend.initialize();
      internals._deviceLost = true;
    }

    const flush = vi.spyOn(internals, '_flushActiveRendererAndEndPass').mockImplementation(() => {
      throw new Error('unavailable device touched');
    });

    expect(() => backend.pushScissorRect(new Rectangle(0, 0, 10, 10))).not.toThrow();
    expect(() => backend.popScissorRect()).not.toThrow();
    expect(internals._clipDepth).toBe(0);
    expect(flush).not.toHaveBeenCalled();
    flush.mockRestore();
  } finally {
    backend.destroy();
    environment.restore();
  }
});
