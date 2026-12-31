import type { MockInstance } from 'vitest';

import { FrameLoop } from '#core/application/FrameLoop';
import { NodeDirtyIndex } from '#core/nodeDirtyIndex';
import { Scene } from '#core/scene/Scene';
import { Time } from '#core/units';
import type { PlatformAdapter } from '#platform/PlatformAdapter';

import { activeClockOf, frameClockOf, installFrameLoopDoubles } from '../support/application-frame-loop';

// SceneDirector is fully mocked in this file's harness (see
// loadApplicationHarness) - its change() is a plain vi.fn() that never
// validates a registry, so any Scene subclass constructor works as a
// start()/change() target here.
class DummyScene extends Scene {}

const setNavigatorGpu = (gpu: unknown): (() => void) => {
  const previousGpu = Object.getOwnPropertyDescriptor(navigator, 'gpu');
  const navigatorWithGpu = navigator as Navigator & Partial<Record<'gpu', unknown>>;

  Object.defineProperty(navigator, 'gpu', {
    configurable: true,
    value: gpu,
  });

  return (): void => {
    if (previousGpu) {
      Object.defineProperty(navigator, 'gpu', previousGpu);
    } else {
      Reflect.deleteProperty(navigatorWithGpu, 'gpu');
    }
  };
};

interface ApplicationTestHarness {
  readonly Application: typeof import('#core/Application').Application;
  readonly ApplicationState: typeof import('#core/Application').ApplicationState;
  readonly LoaderMock: MockInstance;
  readonly InputSystemMock: MockInstance;
  readonly webglManager: {
    initialize: MockInstance;
    flush: MockInstance;
    resize: MockInstance;
    destroy: MockInstance;
    resetStats: MockInstance;
    stats: { frameTimeMs: number };
    renderTarget: { setView: MockInstance };
  };
  readonly webgpuManager: {
    initialize: MockInstance;
    flush: MockInstance;
    resize: MockInstance;
    destroy: MockInstance;
    resetStats: MockInstance;
    stats: { frameTimeMs: number };
    renderTarget: { setView: MockInstance };
  };
  readonly BackendMock: MockInstance;
  readonly WebGpuBackendMock: MockInstance;
  readonly sceneDirector: {
    update: MockInstance;
    change: MockInstance;
    destroy: MockInstance;
  };
}

const loadApplicationHarness = async (
  options: {
    webgpuInitialize?: MockInstance;
    webglInitialize?: MockInstance;
  } = {},
): Promise<ApplicationTestHarness> => {
  const rendererRegistry = {
    bindRenderer: vi.fn(),
    connect: vi.fn(),
    disconnect: vi.fn(),
    destroy: vi.fn(),
    resolve: vi.fn(),
    renderers: vi.fn().mockReturnValue([]),
    registerRenderer: vi.fn(),
  };
  const webglManager = {
    initialize: options.webglInitialize ?? vi.fn().mockResolvedValue(undefined),
    flush: vi.fn(),
    resize: vi.fn(),
    destroy: vi.fn(),
    resetStats: vi.fn().mockReturnThis(),
    stats: { frameTimeMs: 0 },
    renderTarget: { setView: vi.fn() },
    onContextLost: { add: vi.fn(), destroy: vi.fn() },
    onContextRestored: { add: vi.fn(), destroy: vi.fn() },
    onRenderError: { add: vi.fn(), destroy: vi.fn() },
    rendererRegistry,
    backendType: 'webgl2',
  };
  const webgpuManager = {
    initialize: options.webgpuInitialize ?? vi.fn().mockResolvedValue(undefined),
    flush: vi.fn(),
    resize: vi.fn(),
    destroy: vi.fn(),
    resetStats: vi.fn().mockReturnThis(),
    stats: { frameTimeMs: 0 },
    renderTarget: { setView: vi.fn() },
    onDeviceLost: { add: vi.fn(), destroy: vi.fn() },
    onDeviceRestored: { add: vi.fn(), destroy: vi.fn() },
    onRenderError: { add: vi.fn(), destroy: vi.fn() },
    rendererRegistry,
    backendType: 'webgpu',
  };
  const sceneDirector = {
    update: vi.fn(),
    change: vi.fn().mockResolvedValue(undefined),
    destroy: vi.fn(),
    _dispose: vi.fn().mockResolvedValue(undefined),
  };
  const inputSystem = {
    update: vi.fn(),
    destroy: vi.fn(),
    onCanvasFocusChange: { add: vi.fn(), remove: vi.fn(), dispatch: vi.fn(), destroy: vi.fn() },
  };
  const loader = {
    destroy: vi.fn(),
    hasLoadable: vi.fn().mockReturnValue(false),
    hasAssetType: vi.fn().mockReturnValue(false),
    hasExtension: vi.fn().mockReturnValue(false),
    bindAsset: vi.fn(),
    // The Application publishes the initialized backend's capability profile
    // here - including once more after the WebGPU-to-WebGL2 fallback.
    variants: { profile: { textureFormats: [], resolution: 1 } },
  };
  const BackendMock = vi.fn(function () {
    return webglManager;
  });
  const WebGpuBackendMock = vi.fn(function () {
    return webgpuManager;
  });
  const LoaderMock = vi.fn(function () {
    return loader;
  });
  // A fresh object per instance: a system belongs to one registry, and some tests construct two applications.
  const InputSystemMock = vi.fn(function () {
    return { ...inputSystem };
  });

  vi.resetModules();
  vi.doMock('#rendering/webgl2/WebGl2Backend', () => ({
    WebGl2Backend: BackendMock,
  }));
  vi.doMock('#rendering/webgpu/WebGpuBackend', () => ({
    WebGpuBackend: WebGpuBackendMock,
  }));
  vi.doMock('#assets/Loader', () => ({
    Loader: LoaderMock,
  }));
  vi.doMock('#core/extensions/materialize', () => ({
    materializeAssetTypes: vi.fn(),
    materializeRendererBindings: vi.fn(),
    materializeSerializerBindings: vi.fn(),
  }));
  vi.doMock('#rendering/coreRendererBindings', () => ({
    buildCoreRendererBindings: vi.fn().mockReturnValue([]),
  }));
  vi.doMock('#input/InputSystem', () => ({
    InputSystem: InputSystemMock,
  }));
  vi.doMock('#input/FocusController', () => ({
    FocusController: vi.fn(function () {
      return {
        focused: null,
        focus: vi.fn(),
        blur: vi.fn(),
        pushScope: vi.fn(),
        popScope: vi.fn(),
        clearScopes: vi.fn(),
        focusNext: vi.fn(),
        focusPrevious: vi.fn(),
        _notifyNodeRemoved: vi.fn(),
        destroy: vi.fn(),
      };
    }),
  }));
  vi.doMock('#input/InteractionSystem', () => ({
    InteractionSystem: vi.fn(function () {
      return {
        update: vi.fn(),
        destroy: vi.fn(),
        getHoveredNode: vi.fn().mockReturnValue(null),
      };
    }),
  }));
  vi.doMock('#core/scene/SceneDirector', () => ({
    SceneDirector: vi.fn(function () {
      return sceneDirector;
    }),
  }));

  const { Application, ApplicationState } = await import('#core/Application');

  return {
    Application,
    ApplicationState,
    LoaderMock,
    InputSystemMock,
    webglManager,
    webgpuManager,
    BackendMock,
    WebGpuBackendMock,
    sceneDirector,
  };
};

describe('Application', () => {
  afterEach(() => {
    vi.restoreAllMocks();
    vi.resetModules();
  });

  test('update flushes renderer once per frame while running', async () => {
    const { Application, ApplicationState } = await loadApplicationHarness();
    const app = Object.create(Application.prototype) as import('#core/Application').Application;
    const rawApp = app as unknown as Record<string, unknown>;
    const systemsUpdate = vi.fn();
    const systems = {
      _beginFrame: vi.fn(),
      _endFrame: vi.fn(),
      _preFrame: vi.fn(),
      _fixedUpdate: vi.fn(),
      _update: systemsUpdate,
      _draw: vi.fn(),
      _postFrame: vi.fn(),
    };
    const sceneDirector = {
      _beginFrame: vi.fn(),
      _endFrame: vi.fn(),
      preFrame: vi.fn(),
      postFrame: vi.fn(),
      fixedUpdate: vi.fn(),
      update: vi.fn(),
      draw: vi.fn(),
      _updateTransition: vi.fn(),
      _transitionPlacement: vi.fn(() => null),
      _renderTransition: vi.fn(),
    };
    const backend = {
      flush: vi.fn(),
      resetStats: vi.fn().mockReturnThis(),
      stats: { frameTimeMs: 0 },
    };
    rawApp['_state'] = ApplicationState.Running;

    const { scheduler } = installFrameLoopDoubles(app);

    rawApp['pauseOnHidden'] = false;
    rawApp['_documentVisible'] = true;
    rawApp['systems'] = systems;
    rawApp['scenes'] = sceneDirector;
    rawApp['input'] = { _prepareFrame: vi.fn(), _finishInteractionFrame: vi.fn() };
    rawApp['_inputTickClock'] = { open: vi.fn(), close: vi.fn(), retire: vi.fn() };
    rawApp['interaction'] = { _prepareFrame: vi.fn() };
    rawApp['_audio'] = { _prepareFrame: vi.fn() };
    rawApp['tweens'] = { _prepareFrame: vi.fn() };
    rawApp['_rendering'] = { _prepareFrame: vi.fn() };
    rawApp['_backend'] = backend;
    // Object.create() bypasses the constructor, so the real field
    // initializer (`= Time.seconds(0)`) never runs - stand in with a real Time so
    // the frame path stays type-honest.
    rawApp['_frameDelta'] = Time.seconds(0);
    rawApp['_dirtyIndex'] = new NodeDirtyIndex();
    // Same reason: the frame's draw path reads the frame-pass pipeline, and an
    // uninitialised field is not the `null` an application without one holds.
    rawApp['_framePasses'] = null;
    // The stubbed backend has no working target to draw the frame into.
    rawApp['_drawFrame'] = vi.fn();
    rawApp['onFrame'] = { dispatch: vi.fn() };
    rawApp['onFixedFrame'] = { dispatch: vi.fn() };

    const rafSpy = vi.fn().mockReturnValue(1);

    rawApp['platform'] = { now: () => 0, requestFrame: rafSpy, cancelFrame: vi.fn() };

    app.update();

    expect(systemsUpdate).toHaveBeenCalledTimes(1);
    expect(sceneDirector.update).toHaveBeenCalledTimes(1);
    expect(backend.resetStats).toHaveBeenCalledTimes(1);
    expect(backend.flush).toHaveBeenCalledTimes(1);
    expect(backend.stats.frameTimeMs).toBeGreaterThanOrEqual(0);
    expect(scheduler.beginFrame).toHaveBeenCalledTimes(1);
    // Scheduling is the loop's, not update()'s: a manual tick runs one frame
    // and leaves the RAF chain alone.
    expect(rafSpy).not.toHaveBeenCalled();
  });

  test('defaults to WebGPU when available', async () => {
    const restoreGpu = setNavigatorGpu({});

    try {
      const { Application, BackendMock, WebGpuBackendMock } = await loadApplicationHarness();

      new Application({
        canvas: { element: document.createElement('canvas') },
      });

      expect(WebGpuBackendMock).toHaveBeenCalledTimes(1);
      expect(BackendMock).not.toHaveBeenCalled();
    } finally {
      restoreGpu();
    }
  });

  test('defaults to WebGL2 when WebGPU is unavailable', async () => {
    const restoreGpu = setNavigatorGpu(undefined);

    try {
      const { Application, BackendMock, WebGpuBackendMock } = await loadApplicationHarness();

      new Application({
        canvas: { element: document.createElement('canvas') },
      });

      expect(BackendMock).toHaveBeenCalledTimes(1);
      expect(WebGpuBackendMock).not.toHaveBeenCalled();
    } finally {
      restoreGpu();
    }
  });

  test('explicit webgl2 selection still bypasses WebGPU', async () => {
    const restoreGpu = setNavigatorGpu({});

    try {
      const { Application, BackendMock, WebGpuBackendMock } = await loadApplicationHarness();

      new Application({
        canvas: { element: document.createElement('canvas') },
        backend: { type: 'webgl2' },
      });

      expect(BackendMock).toHaveBeenCalledTimes(1);
      expect(WebGpuBackendMock).not.toHaveBeenCalled();
    } finally {
      restoreGpu();
    }
  });

  test('auto backend falls back to WebGL2 when WebGPU initialization fails', async () => {
    const restoreGpu = setNavigatorGpu({});
    const webgpuError = new Error('webgpu failed');
    const webgpuInitialize = vi.fn().mockRejectedValue(webgpuError);
    const webglInitialize = vi.fn().mockResolvedValue(undefined);
    const rafSpy = vi.spyOn(window, 'requestAnimationFrame').mockImplementation(() => 1);

    try {
      const { Application, webglManager, webgpuManager, BackendMock, WebGpuBackendMock, sceneDirector } = await loadApplicationHarness({
        webgpuInitialize,
        webglInitialize,
      });
      const app = new Application({
        canvas: { element: document.createElement('canvas') },
      });

      await app.start(DummyScene);

      expect(WebGpuBackendMock).toHaveBeenCalledTimes(1);
      expect(webgpuManager.initialize).toHaveBeenCalledTimes(1);
      expect(webgpuManager.destroy).toHaveBeenCalledTimes(1);
      expect(BackendMock).toHaveBeenCalledTimes(1);
      expect(webglManager.initialize).toHaveBeenCalledTimes(1);
      expect(sceneDirector.change).toHaveBeenCalledTimes(1);
      expect(app.backend).toBe(webglManager);
    } finally {
      restoreGpu();
      rafSpy.mockRestore();
    }
  });

  test('auto backend does not create a fallback after destroy while WebGPU initializes', async () => {
    const restoreGpu = setNavigatorGpu({});
    let failInitialize: (error: Error) => void = () => {};
    const webgpuInitialize = vi.fn(
      () =>
        new Promise<void>((_resolve, reject) => {
          failInitialize = reject;
        }),
    );
    const rafSpy = vi.spyOn(window, 'requestAnimationFrame').mockImplementation(() => 1);

    try {
      const { Application, ApplicationState, BackendMock, sceneDirector } = await loadApplicationHarness({ webgpuInitialize });
      const app = new Application({ backend: { type: 'auto' } });
      const startPromise = app.start(DummyScene).catch(() => undefined);

      await app.destroy();

      failInitialize(new Error('late WebGPU initialization failure'));

      await startPromise;

      expect(app.state).toBe(ApplicationState.Destroyed);
      expect(BackendMock).not.toHaveBeenCalled();
      expect(sceneDirector.change).not.toHaveBeenCalled();
      expect(rafSpy).not.toHaveBeenCalled();
    } finally {
      restoreGpu();
      rafSpy.mockRestore();
    }
  });

  test('the WebGL2 fallback registers the rebuilt rendering context in place of the discarded one', async () => {
    const restoreGpu = setNavigatorGpu({});
    const webgpuInitialize = vi.fn().mockRejectedValue(new Error('webgpu failed'));
    const rafSpy = vi.spyOn(window, 'requestAnimationFrame').mockImplementation(() => 1);

    try {
      const { Application } = await loadApplicationHarness({ webgpuInitialize });
      const app = new Application({
        canvas: { element: document.createElement('canvas') },
      });
      const discardedRendering = app.rendering;
      const registeredCount = app.systems.size;

      await app.start(DummyScene);

      // The registry holds the system objects handed to it at registration
      // time, so swapping `app.rendering` alone would leave it ticking the
      // destroyed context and never the live one.
      expect(app.rendering).not.toBe(discardedRendering);
      expect(app.systems.has(discardedRendering)).toBe(false);
      expect(app.systems.has(app.rendering)).toBe(true);
      expect(app.systems.size).toBe(registeredCount);
    } finally {
      restoreGpu();
      rafSpy.mockRestore();
    }
  });

  test('explicit webgpu selection still fails instead of falling back', async () => {
    const restoreGpu = setNavigatorGpu({});
    const webgpuError = new Error('webgpu failed');
    const webgpuInitialize = vi.fn().mockRejectedValue(webgpuError);
    const rafSpy = vi.spyOn(window, 'requestAnimationFrame').mockImplementation(() => 1);

    try {
      const { Application, webgpuManager, BackendMock } = await loadApplicationHarness({ webgpuInitialize });
      const app = new Application({
        canvas: { element: document.createElement('canvas') },
        backend: { type: 'webgpu' },
      });

      await expect(app.start(DummyScene)).rejects.toThrow(webgpuError);
      expect(webgpuManager.initialize).toHaveBeenCalledTimes(1);
      expect(webgpuManager.destroy).not.toHaveBeenCalled();
      expect(BackendMock).not.toHaveBeenCalled();
    } finally {
      restoreGpu();
      rafSpy.mockRestore();
    }
  });

  test('backend exposes a renderTarget on both backend paths', async () => {
    const restoreGpu = setNavigatorGpu({});

    try {
      const { Application } = await loadApplicationHarness();
      const webgpuApp = new Application({
        canvas: { element: document.createElement('canvas') },
        backend: { type: 'webgpu' },
      });
      const webglApp = new Application({
        canvas: { element: document.createElement('canvas') },
        backend: { type: 'webgl2' },
      });

      expect(webgpuApp.backend.renderTarget).toBeDefined();
      expect(typeof webgpuApp.backend.renderTarget.setView).toBe('function');
      expect(webglApp.backend.renderTarget).toBeDefined();
      expect(typeof webglApp.backend.renderTarget.setView).toBe('function');
    } finally {
      restoreGpu();
    }
  });

  test('constructs canvas from grouped canvas options (width/height + element)', async () => {
    const { Application } = await loadApplicationHarness();
    const canvas = document.createElement('canvas');
    const app = new Application({
      canvas: {
        element: canvas,
        width: 320,
        height: 180,
      },
    });

    expect(app.canvas).toBe(canvas);
    expect(canvas.width).toBe(320);
    expect(canvas.height).toBe(180);
    expect(canvas.style.width).toBe('320px');
    expect(canvas.style.height).toBe('180px');
    expect(canvas.tabIndex).toBe(-1);
  });

  test('passes grouped loader options through to Loader constructor', async () => {
    const { Application, LoaderMock } = await loadApplicationHarness();
    const fetchOptions: RequestInit = { credentials: 'include' };
    const cache = {} as import('#assets/cache/CacheStore').CacheStore;

    new Application({
      loader: {
        basePath: '/assets/',
        fetchOptions,
        cache,
        concurrency: 3,
      },
    });

    // The application also hands the loader its own connectivity, which is what
    // makes a cache configured with a ConnectivityPolicyResolver follow
    // `app.connectivity` without the caller wiring anything.
    expect(LoaderMock).toHaveBeenCalledWith({
      basePath: '/assets/',
      fetchOptions,
      cache,
      concurrency: 3,
      // Asserted by contract rather than by class: the harness resets modules
      // before re-importing Application, so an `instanceof` here would compare
      // two different module instances of the same class.
      connectivity: expect.objectContaining({ snapshot: expect.any(Function) }),
    });
  });

  test('passes grouped input options to InputSystem', async () => {
    const { Application, InputSystemMock } = await loadApplicationHarness();

    new Application({
      input: {
        gamepadDefinitions: [],
        gamepadSlotStrategy: 'compact',
        pointerDistanceThreshold: 24,
      },
    });

    const appArg = InputSystemMock.mock.calls[0][0] as import('#core/Application').Application;

    expect(appArg.options.input?.gamepadSlotStrategy).toBe('compact');
    expect(appArg.options.input?.pointerDistanceThreshold).toBe(24);
    expect(appArg.options.input?.gamepadDefinitions).toEqual([]);
  });

  test('passes grouped rendering options to WebGl2Backend path', async () => {
    const { Application, BackendMock } = await loadApplicationHarness();

    new Application({
      backend: { type: 'webgl2' },
      rendering: {
        debug: true,
        webglAttributes: { antialias: true },
        spriteRendererBatchSize: 128,
      },
    });

    const appArg = BackendMock.mock.calls[0][0] as import('#core/Application').Application;

    expect(appArg.options.rendering?.debug).toBe(true);
    // A partial webglAttributes override merges on top of ExoJS's own WebGL
    // defaults - it does not replace them wholesale.
    expect(appArg.options.rendering?.webglAttributes).toEqual({
      antialias: true,
      depth: false,
      preserveDrawingBuffer: false,
    });
    expect(appArg.options.rendering?.spriteRendererBatchSize).toBe(128);
  });

  test('resolves the canvas alpha mode to opaque by default', async () => {
    const { Application, BackendMock } = await loadApplicationHarness();

    new Application({ backend: { type: 'webgl2' } });

    const appArg = BackendMock.mock.calls[0][0] as import('#core/Application').Application;

    expect(appArg.options.rendering?.alphaMode).toBe('opaque');
  });

  test('passes an explicit canvas alpha mode through to the backend', async () => {
    const { Application, BackendMock } = await loadApplicationHarness();

    new Application({ backend: { type: 'webgl2' }, rendering: { alphaMode: 'premultiplied' } });

    const appArg = BackendMock.mock.calls[0][0] as import('#core/Application').Application;

    expect(appArg.options.rendering?.alphaMode).toBe('premultiplied');
  });

  test('applies canvas pixelRatio to backing size and keeps resize logical', async () => {
    const { Application, webglManager } = await loadApplicationHarness();
    const app = new Application({
      backend: { type: 'webgl2' },
      canvas: {
        width: 200,
        height: 100,
        pixelRatio: 2,
      },
    });

    expect(app.canvas.width).toBe(400);
    expect(app.canvas.height).toBe(200);
    expect(app.element!.style.width).toBe('200px');
    expect(app.element!.style.height).toBe('100px');

    app.resize(300, 150);

    expect(app.canvas.width).toBe(600);
    expect(app.canvas.height).toBe(300);
    expect(app.element!.style.width).toBe('300px');
    expect(app.element!.style.height).toBe('150px');
    expect(webglManager.resize).toHaveBeenCalledWith(300, 150);
  });

  test('applies tabIndex/imageRendering from canvas options', async () => {
    const { Application } = await loadApplicationHarness();
    const canvas = document.createElement('canvas');
    const app = new Application({
      canvas: {
        element: canvas,
        tabIndex: 0,
        imageRendering: 'pixelated',
      },
    });

    expect(app.element!.tabIndex).toBe(0);
    expect(app.element!.style.imageRendering).toBe('pixelated');
  });

  test('ignores removed flat options at runtime (no compatibility shim)', async () => {
    const { Application } = await loadApplicationHarness();
    const app = new Application({ width: 123, height: 45 } as unknown as import('#core/application/ApplicationOptions').ApplicationOptions);

    expect(app.canvas.width).toBe(800);
    expect(app.canvas.height).toBe(600);
  });

  test('stop() catches async scene teardown failures instead of leaking rejections', async () => {
    const { Application, ApplicationState } = await loadApplicationHarness();
    const app = Object.create(Application.prototype) as import('#core/Application').Application;
    const rawApp = app as unknown as Record<string, unknown>;
    const sceneTeardownError = new Error('scene teardown failed');
    const sceneDirector = {
      // stop() delegates everything scene-related to this one operation; a
      // rejection from it is a genuine scene-teardown failure and must be
      // caught rather than leaked as an unhandled rejection.
      _stopAndClearActiveScene: vi.fn().mockRejectedValue(sceneTeardownError),
      _abortInFlightNavigation: vi.fn().mockReturnValue(false),
    };
    const cancelSpy = vi.fn();
    const consoleErrorSpy = vi.spyOn(console, 'error').mockImplementation(() => undefined);

    rawApp['platform'] = { now: () => 0, requestFrame: vi.fn().mockReturnValue(99), cancelFrame: cancelSpy };
    rawApp['_state'] = ApplicationState.Running;
    rawApp['scenes'] = sceneDirector;
    rawApp['_inputTickClock'] = { open: vi.fn(), close: vi.fn(), retire: vi.fn() };
    const errors = { report: vi.fn() };

    rawApp['_errors'] = errors;

    // A real scheduler rather than a double: this spec is about `stop()`
    // reaching the pending frame request and both running clocks, which are
    // the scheduler's own state.
    const scheduler = new FrameLoop(rawApp['platform'] as PlatformAdapter, vi.fn(), 1000 / 60);

    rawApp['_scheduler'] = scheduler;

    const activeClockStop = vi.spyOn(activeClockOf(app), 'stop');
    const frameClockStop = vi.spyOn(frameClockOf(app), 'stop');

    scheduler.start();

    app.stop();
    await Promise.resolve();

    expect(sceneDirector._stopAndClearActiveScene).toHaveBeenCalledTimes(1);
    expect(cancelSpy).toHaveBeenCalledWith(99);
    expect(activeClockStop).toHaveBeenCalledTimes(1);
    expect(frameClockStop).toHaveBeenCalledTimes(1);
    expect(app.state).toBe(ApplicationState.Stopped);
    expect(errors.report).toHaveBeenCalledWith(sceneTeardownError, false, true);
    expect(consoleErrorSpy).toHaveBeenCalledWith(
      '%c[ExoJS][Application]',
      expect.stringContaining('color'),
      'Application.stop() failed to unload the active scene.',
      sceneTeardownError,
    );

    consoleErrorSpy.mockRestore();
  });
});
