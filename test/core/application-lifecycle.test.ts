import type { MockInstance } from 'vitest';

/**
 * Coverage-focused tests for the parts of Application.ts not exercised by the
 * other test/core/application*.test.ts files: the simple getter cluster,
 * capabilities gating, setCursor()/cursor, `sizing` (get/set + the geometry
 * and ResizeObserver ownership of each built-in policy), resize(),
 * `_mountCanvas`, `_backingStoreToLogical`, the constructor's
 * materialize-bindings failure paths, createBackend()'s
 * materializeRendererBindings failure paths, the onContextLost/Restored and
 * onDeviceLost/Restored → onBackendLost/onBackendRestored relay, and
 * capture() delegation.
 */
import { Color } from '#core/Color';
import { Scene } from '#core/scene/Scene';
import { HostTracker } from '#core/sizing/HostTracker';

import { setFrameLoopActive } from '../support/application-frame-loop';

// SceneDirector is fully mocked in this file's harness (see loadHarness) -
// its change() is a plain vi.fn() that never validates a registry, so any
// Scene subclass constructor works as a start() target here.
class DummyScene extends Scene {}

// ---------------------------------------------------------------------------
// ResizeObserver mock - jsdom does not implement it. Exposed as a class so
// individual tests can inspect `.instances` and manually fire `.trigger()`
// instead of relying on a real layout engine.
// ---------------------------------------------------------------------------

class MockResizeObserver implements ResizeObserver {
  public static instances: MockResizeObserver[] = [];

  private readonly _callback: ResizeObserverCallback;
  public readonly observe = vi.fn<ResizeObserver['observe']>();
  public readonly unobserve = vi.fn<ResizeObserver['unobserve']>();
  public readonly disconnect = vi.fn<ResizeObserver['disconnect']>();

  public constructor(callback: ResizeObserverCallback) {
    this._callback = callback;
    MockResizeObserver.instances.push(this);
  }

  /** Manually invoke the observer callback (entries/observer args are unused by Application). */
  public trigger(): void {
    this._callback([], this);
  }
}

/**
 * Clear an options field the way a stray caller still can at runtime -
 * `exactOptionalPropertyTypes` forbids writing `undefined` through the
 * declared type, which is exactly what the defensive fallbacks guard against.
 */
const clearOption = <T extends object, K extends keyof T>(options: T, key: K): void => {
  (options as Record<K, T[K] | undefined>)[key] = undefined;
};

// ---------------------------------------------------------------------------
// Harness - mirrors application.test.ts's loadApplicationHarness, extended
// with override hooks for the failure-path and destroy-spy tests below.
// ---------------------------------------------------------------------------

interface LifecycleHarnessOptions {
  materializeAssetTypes?: MockInstance;
  materializeRendererBindings?: MockInstance;
  materializeSerializerBindings?: MockInstance;
  loaderDestroy?: MockInstance;
  webglDestroy?: MockInstance;
  webgpuDestroy?: MockInstance;
  webglInitialize?: MockInstance;
  webgpuInitialize?: MockInstance;
}

/** Temporarily override `navigator.gpu`; returns a restore function. */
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

interface LifecycleHarness {
  readonly Application: typeof import('#core/Application').Application;
  readonly ApplicationState: typeof import('#core/Application').ApplicationState;
  readonly CappedResolutionCanvasSizing: typeof import('#core/sizing/CappedResolutionCanvasSizing').CappedResolutionCanvasSizing;
  readonly FixedResolutionCanvasSizing: typeof import('#core/sizing/FixedResolutionCanvasSizing').FixedResolutionCanvasSizing;
  readonly ManualCanvasSizing: typeof import('#core/sizing/ManualCanvasSizing').ManualCanvasSizing;
  readonly ResponsiveCanvasSizing: typeof import('#core/sizing/ResponsiveCanvasSizing').ResponsiveCanvasSizing;
  readonly Texture: typeof import('#rendering/texture/Texture').Texture;
  readonly loader: { destroy: MockInstance; variants: { profile: unknown } };
  readonly webglManager: {
    initialize: MockInstance;
    flush: MockInstance;
    resize: MockInstance;
    destroy: MockInstance;
    resetStats: MockInstance;
    stats: { frameTimeMs: number };
    renderTarget: { setView: MockInstance };
    clearColor: Color;
    onContextLost: { add: MockInstance };
    onContextRestored: { add: MockInstance };
  };
  readonly webgpuManager: {
    initialize: MockInstance;
    flush: MockInstance;
    resize: MockInstance;
    destroy: MockInstance;
    resetStats: MockInstance;
    stats: { frameTimeMs: number };
    renderTarget: { setView: MockInstance };
    clearColor: Color;
    onDeviceLost: { add: MockInstance };
    onDeviceRestored: { add: MockInstance };
  };
  readonly sceneDirector: {
    update: MockInstance;
    change: MockInstance;
    currentScene: unknown;
    _clearScene: MockInstance;
    _stopAndClearActiveScene: MockInstance;
    _abortInFlightNavigation: MockInstance;
    _dispose: MockInstance;
    destroy: MockInstance;
  };
}

const loadHarness = async (options: LifecycleHarnessOptions = {}): Promise<LifecycleHarness> => {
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
    destroy: options.webglDestroy ?? vi.fn(),
    resetStats: vi.fn().mockReturnThis(),
    stats: { frameTimeMs: 0 },
    renderTarget: { setView: vi.fn() },
    clearColor: new Color(100, 149, 237, 1),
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
    destroy: options.webgpuDestroy ?? vi.fn(),
    resetStats: vi.fn().mockReturnThis(),
    stats: { frameTimeMs: 0 },
    renderTarget: { setView: vi.fn() },
    clearColor: new Color(10, 20, 30, 1),
    onDeviceLost: { add: vi.fn(), destroy: vi.fn() },
    onDeviceRestored: { add: vi.fn(), destroy: vi.fn() },
    onRenderError: { add: vi.fn(), destroy: vi.fn() },
    rendererRegistry,
    backendType: 'webgpu',
  };
  const sceneDirector = {
    update: vi.fn(),
    change: vi.fn().mockResolvedValue(undefined),
    // Non-null stand-in - a real SceneDirector's currentScene is whatever
    // scene is active; most of this harness's tests don't drive an actual
    // scene through `change()`. stop() no longer branches on it (the
    // director's own stop-and-clear operation decides what to unload), but
    // other tests in this suite still read it.
    currentScene: {} as unknown,
    _clearScene: vi.fn().mockResolvedValue(undefined),
    _stopAndClearActiveScene: vi.fn().mockResolvedValue(undefined),
    _abortInFlightNavigation: vi.fn().mockReturnValue(false),
    _dispose: vi.fn().mockResolvedValue(undefined),
    destroy: vi.fn(),
  };
  const inputSystem = {
    update: vi.fn(),
    destroy: vi.fn(),
    canvasFocused: false,
    onCanvasFocusChange: { add: vi.fn(), remove: vi.fn(), dispatch: vi.fn(), destroy: vi.fn() },
  };
  const loader = {
    destroy: options.loaderDestroy ?? vi.fn(),
    hasLoadable: vi.fn().mockReturnValue(false),
    hasAssetType: vi.fn().mockReturnValue(false),
    hasExtension: vi.fn().mockReturnValue(false),
    bindAsset: vi.fn(),
    // The Application publishes the initialized backend's capability profile
    // here, so the double needs somewhere to receive it.
    variants: { profile: { textureFormats: [], resolution: 1 } },
  };

  vi.resetModules();
  vi.doMock('#rendering/webgl2/WebGl2Backend', () => ({
    WebGl2Backend: vi.fn(function () {
      return webglManager;
    }),
  }));
  vi.doMock('#rendering/webgpu/WebGpuBackend', () => ({
    WebGpuBackend: vi.fn(function () {
      return webgpuManager;
    }),
  }));
  vi.doMock('#assets/Loader', () => ({
    Loader: vi.fn(function () {
      return loader;
    }),
  }));
  vi.doMock('#core/extensions/materialize', () => ({
    materializeAssetTypes: options.materializeAssetTypes ?? vi.fn(),
    materializeRendererBindings: options.materializeRendererBindings ?? vi.fn(),
    materializeSerializerBindings: options.materializeSerializerBindings ?? vi.fn(),
  }));
  vi.doMock('#rendering/coreRendererBindings', () => ({
    buildCoreRendererBindings: vi.fn().mockReturnValue([]),
  }));
  vi.doMock('#input/InputSystem', () => ({
    InputSystem: vi.fn(function () {
      return inputSystem;
    }),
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
  const { CappedResolutionCanvasSizing } = await import('#core/sizing/CappedResolutionCanvasSizing');
  const { FixedResolutionCanvasSizing } = await import('#core/sizing/FixedResolutionCanvasSizing');
  const { ManualCanvasSizing } = await import('#core/sizing/ManualCanvasSizing');
  const { ResponsiveCanvasSizing } = await import('#core/sizing/ResponsiveCanvasSizing');
  const { Texture } = await import('#rendering/texture/Texture');

  return {
    Application,
    ApplicationState,
    CappedResolutionCanvasSizing,
    FixedResolutionCanvasSizing,
    ManualCanvasSizing,
    ResponsiveCanvasSizing,
    Texture,
    loader,
    webglManager,
    webgpuManager,
    sceneDirector,
  };
};

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

describe('Application lifecycle / getters / sizing', () => {
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    vi.resetModules();
    MockResizeObserver.instances = [];
  });

  // -------------------------------------------------------------------------
  // Simple getters
  // -------------------------------------------------------------------------

  test('a tracker stopped during its initial measurement leaves no observer or probe', () => {
    vi.stubGlobal('ResizeObserver', MockResizeObserver);
    const probe = vi.spyOn(globalThis, 'setInterval');
    const tracker = new HostTracker();
    tracker.start(
      document.body,
      () => tracker.stop(),
      () => null,
    );
    expect(MockResizeObserver.instances).toHaveLength(0);
    expect(probe).not.toHaveBeenCalled();
  });

  test('reattaching a tracker invalidates queued callbacks from every previous host', () => {
    vi.stubGlobal('ResizeObserver', MockResizeObserver);
    const tracker = new HostTracker();
    const measure = vi.fn();

    for (let i = 0; i < 20; i++) {
      tracker.start(document.createElement('div'), measure);
    }

    for (const observer of MockResizeObserver.instances) {
      observer.trigger();
    }

    tracker.stop();
    expect(measure).toHaveBeenCalledTimes(21);

    for (const observer of MockResizeObserver.instances) {
      expect(observer.disconnect).toHaveBeenCalledOnce();
    }
  });

  describe('simple getters', () => {
    test('exposes sane values for every read-only stat/config getter before start()', async () => {
      const { Application } = await loadHarness();
      const app = new Application({ backend: { type: 'webgl2' } });

      expect(app.startupSeconds).toBeGreaterThanOrEqual(0);
      expect(app.activeSeconds).toBe(0);
      expect(app.frameSeconds).toBe(0);
      expect(app.frameCount).toBe(0);
      expect(app.frameAlpha).toBe(0);
      expect(app.fixedTimeStep).toBeCloseTo(1 / 60, 5);
      expect(app.backend).toBeDefined();
      expect(app.rendering).toBeDefined();
      expect(app.canvasFocused).toBe(false);
      expect(app.documentVisible).toBe(true);
      expect(app.cursor).toBe('default');
      expect(app.sizing).toBeNull();
      expect(app.clearColor).toBeInstanceOf(Color);
      expect(app.audio).toBeDefined();
      expect(app.width).toBe(800);
      expect(app.height).toBe(600);
      expect(app.pixelRatio).toBe(1);
    });

    test('fixedTimeStep constructor option configures the fixed-step size', async () => {
      const { Application } = await loadHarness();
      const app = new Application({ backend: { type: 'webgl2' }, fixedTimeStep: 0.02 });

      expect(app.fixedTimeStep).toBeCloseTo(0.02, 5);
    });

    test('omitting fixedTimeStep falls back to the 60Hz default', async () => {
      const { Application } = await loadHarness();
      const app = new Application({ backend: { type: 'webgl2' } });

      expect(app.fixedTimeStep).toBeCloseTo(1 / 60, 5);
    });

    test('seed constructor option makes app.random deterministic', async () => {
      const { Application } = await loadHarness();
      const app = new Application({ backend: { type: 'webgl2' }, seed: 42 });

      expect(app.random.seed).toBe(42);
    });

    test('clearColor getter returns the backend clearColor instance', async () => {
      const { Application, webglManager } = await loadHarness();
      const app = new Application({ backend: { type: 'webgl2' } });

      expect(app.clearColor).toBe(webglManager.clearColor);
    });

    test('clearColor setter copies into the backend clearColor rather than replacing it', async () => {
      const { Application, webglManager } = await loadHarness();
      const app = new Application({ backend: { type: 'webgl2' } });
      const original = webglManager.clearColor;

      app.clearColor = new Color(1, 2, 3, 0.5);

      expect(app.clearColor).toBe(original); // same instance, mutated in place
      expect(original.r).toBe(1);
      expect(original.g).toBe(2);
      expect(original.b).toBe(3);
      expect(original.a).toBeCloseTo(0.5, 5);
    });
  });

  // -------------------------------------------------------------------------
  // capabilities getter
  // -------------------------------------------------------------------------

  describe('capabilities getter', () => {
    test('throws before start() resolves', async () => {
      const { Application } = await loadHarness();
      const app = new Application({ backend: { type: 'webgl2' } });

      expect(() => app.capabilities).toThrow('Application.capabilities is unavailable before start() resolves.');
    });

    test('returns the resolved Capabilities instance after start() resolves', async () => {
      const { Application } = await loadHarness();
      const app = new Application({ backend: { type: 'webgl2' } });
      const rafSpy = vi.spyOn(window, 'requestAnimationFrame').mockImplementation(() => 1);

      try {
        await app.start();

        expect(() => app.capabilities).not.toThrow();
        expect(typeof app.capabilities.webgl2).toBe('boolean');
      } finally {
        rafSpy.mockRestore();
      }
    });
  });

  // -------------------------------------------------------------------------
  // cursor / setCursor
  // -------------------------------------------------------------------------

  describe('cursor / setCursor', () => {
    test('a plain string cursor value passes through verbatim', async () => {
      const { Application } = await loadHarness();
      const app = new Application({ backend: { type: 'webgl2' } });

      app.cursor = 'pointer';

      expect(app.cursor).toBe('pointer');
      expect(app.element!.style.cursor).toBe('pointer');
    });

    test('setCursor with a Texture that has a source rasterizes it to a data: URL', async () => {
      const { Application, Texture } = await loadHarness();
      const app = new Application({ backend: { type: 'webgl2' } });
      const source = document.createElement('canvas');
      const texture = new Texture(source);

      app.setCursor(texture);

      expect(app.cursor).toMatch(/^url\(data:image\/png;base64,.*\), auto$/);
      expect(app.element!.style.cursor).toBe(app.cursor);
    });

    test('setCursor with a Texture that has no source throws', async () => {
      const { Application, Texture } = await loadHarness();
      const app = new Application({ backend: { type: 'webgl2' } });
      const emptyTexture = new Texture(null);

      expect(() => app.setCursor(emptyTexture)).toThrow('Provided Texture has no source.');
    });

    test('setCursor with a raw HTMLCanvasElement source rasterizes it too', async () => {
      const { Application } = await loadHarness();
      const app = new Application({ backend: { type: 'webgl2' } });
      const source = document.createElement('canvas');

      app.setCursor(source);

      expect(app.cursor).toMatch(/^url\(data:image\/png;base64,.*\), auto$/);
    });

    test('setCursor returns `this` (fluent)', async () => {
      const { Application } = await loadHarness();
      const app = new Application({ backend: { type: 'webgl2' } });

      expect(app.setCursor('crosshair')).toBe(app);
    });
  });

  // -------------------------------------------------------------------------
  // sizing getter/setter
  // -------------------------------------------------------------------------

  describe('sizing setter', () => {
    test('detaches the outgoing policy and returns the canvas to the base geometry', async () => {
      vi.stubGlobal('ResizeObserver', MockResizeObserver);
      const { Application, FixedResolutionCanvasSizing } = await loadHarness();
      const parent = document.createElement('div');
      const canvas = document.createElement('canvas');

      parent.appendChild(canvas);
      Object.defineProperty(parent, 'clientWidth', { value: 400, configurable: true });
      Object.defineProperty(parent, 'clientHeight', { value: 600, configurable: true });

      const app = new Application({
        canvas: { element: canvas, width: 800, height: 600, pixelRatio: 1, sizing: new FixedResolutionCanvasSizing() },
        backend: { type: 'webgl2' },
      });
      const observer = MockResizeObserver.instances[0]!;

      expect(canvas.style.width).toBe('400px');

      app.sizing = null;

      expect(observer.disconnect).toHaveBeenCalledTimes(1);
      expect(app.sizing).toBeNull();
      expect(canvas.style.width).toBe('800px');
      expect(canvas.style.height).toBe('600px');
    });

    test('re-attaching the same policy makes it re-read the host', async () => {
      vi.stubGlobal('ResizeObserver', MockResizeObserver);
      const { Application, FixedResolutionCanvasSizing } = await loadHarness();
      const parent = document.createElement('div');
      const canvas = document.createElement('canvas');

      parent.appendChild(canvas);
      Object.defineProperty(parent, 'clientWidth', { value: 400, configurable: true });
      Object.defineProperty(parent, 'clientHeight', { value: 600, configurable: true });

      const sizing = new FixedResolutionCanvasSizing();
      const app = new Application({
        canvas: { element: canvas, width: 800, height: 600, pixelRatio: 1, sizing },
        backend: { type: 'webgl2' },
      });

      Object.defineProperty(parent, 'clientWidth', { value: 200, configurable: true });
      Object.defineProperty(parent, 'clientHeight', { value: 600, configurable: true });

      app.sizing = sizing;

      expect(app.sizing).toBe(sizing);
      expect(canvas.style.width).toBe('200px');
      expect(canvas.style.height).toBe('150px');
      expect(MockResizeObserver.instances).toHaveLength(2);
    });
  });

  // -------------------------------------------------------------------------
  // _mountCanvas
  // -------------------------------------------------------------------------

  describe('_mountCanvas', () => {
    test('appends the canvas to a CSS selector target', async () => {
      const { Application } = await loadHarness();
      const container = document.createElement('div');
      container.id = 'lifecycle-test-root';
      document.body.appendChild(container);

      try {
        const app = new Application({ canvas: { mount: '#lifecycle-test-root' }, backend: { type: 'webgl2' } });

        expect(container.contains(app.element)).toBe(true);
      } finally {
        document.body.removeChild(container);
      }
    });

    test('appends the canvas to an element target', async () => {
      const { Application } = await loadHarness();
      const container = document.createElement('div');

      const app = new Application({ canvas: { mount: container }, backend: { type: 'webgl2' } });

      expect(container.contains(app.element)).toBe(true);
    });

    test('is a no-op when mount is omitted (canvas stays unattached)', async () => {
      const { Application } = await loadHarness();
      const app = new Application({ backend: { type: 'webgl2' } });

      expect(app.element!.parentElement).toBeNull();
    });

    test('warns once and leaves the canvas unattached when the mount selector matches no element', async () => {
      const { Application } = await loadHarness();
      // `loadHarness()` calls `vi.resetModules()`, so `Application` resolved its
      // `#core/logging` singleton fresh - grab THAT instance, not the one bound
      // by this file's static top-level import.
      const { logger: freshLogger, LogSeverity: freshLogSeverity } = await import('#core/Logger');
      const messages: string[] = [];
      const removeSink = freshLogger.addSink(entry => {
        if (entry.severity >= freshLogSeverity.Warning) {
          messages.push(entry.message);
        }
      });

      try {
        const app = new Application({ canvas: { mount: '#does-not-exist-anywhere' }, backend: { type: 'webgl2' } });

        expect(app.element!.parentElement).toBeNull();
        expect(messages).toEqual([
          'Application canvas.mount selector "#does-not-exist-anywhere" did not match any element — the canvas was created but never attached to the page. Check the selector for typos, or append `app.element` to the DOM yourself.',
        ]);
      } finally {
        removeSink();
        freshLogger._resetOnce();
      }
    });
  });

  // -------------------------------------------------------------------------
  // Sizing policies - the geometry each built-in commits, and who observes what
  // -------------------------------------------------------------------------

  const mountedCanvas = (hostWidth: number, hostHeight: number): { parent: HTMLDivElement; canvas: HTMLCanvasElement } => {
    const parent = document.createElement('div');
    const canvas = document.createElement('canvas');

    parent.appendChild(canvas);
    Object.defineProperty(parent, 'clientWidth', { value: hostWidth, configurable: true });
    Object.defineProperty(parent, 'clientHeight', { value: hostHeight, configurable: true });

    return { parent, canvas };
  };

  describe('sizing: omitted', () => {
    test('keeps the base resolution in all three axes and observes nothing', async () => {
      vi.stubGlobal('ResizeObserver', MockResizeObserver);
      const { Application } = await loadHarness();
      const { canvas } = mountedCanvas(400, 600);
      const app = new Application({ canvas: { element: canvas, width: 800, height: 600, pixelRatio: 2 }, backend: { type: 'webgl2' } });

      expect(app.sizing).toBeNull();
      expect(canvas.style.width).toBe('800px');
      expect(canvas.style.height).toBe('600px');
      expect(app.canvas.width).toBe(1600);
      expect(app.canvas.height).toBe(1200);
      expect(app.width).toBe(800);
      expect(app.height).toBe(600);
      expect(MockResizeObserver.instances).toHaveLength(0);
    });
  });

  describe('ManualCanvasSizing', () => {
    test('sizes the backing store once and never touches the CSS box or the host', async () => {
      vi.stubGlobal('ResizeObserver', MockResizeObserver);
      const { Application, ManualCanvasSizing } = await loadHarness();
      const { canvas } = mountedCanvas(400, 600);
      const app = new Application({
        canvas: { element: canvas, width: 800, height: 600, pixelRatio: 2, sizing: new ManualCanvasSizing() },
        backend: { type: 'webgl2' },
      });

      expect(canvas.style.width).toBe('');
      expect(canvas.style.height).toBe('');
      expect(app.canvas.width).toBe(1600);
      expect(app.canvas.height).toBe(1200);
      expect(app.width).toBe(800);
      expect(MockResizeObserver.instances).toHaveLength(0);
    });

    test('follows Application.resize() without writing CSS', async () => {
      const { Application, ManualCanvasSizing, webglManager } = await loadHarness();
      const { canvas } = mountedCanvas(400, 600);
      const app = new Application({
        canvas: { element: canvas, width: 800, height: 600, pixelRatio: 1, sizing: new ManualCanvasSizing() },
        backend: { type: 'webgl2' },
      });

      app.resize(320, 240);

      expect(app.width).toBe(320);
      expect(app.height).toBe(240);
      expect(app.canvas.width).toBe(320);
      expect(canvas.style.width).toBe('');
      expect(webglManager.resize).toHaveBeenLastCalledWith(320, 240);
    });
  });

  describe('FixedResolutionCanvasSizing', () => {
    test('fits the CSS box to the host and holds the backing store at the base resolution', async () => {
      vi.stubGlobal('ResizeObserver', MockResizeObserver);
      const { Application, FixedResolutionCanvasSizing } = await loadHarness();
      const { parent, canvas } = mountedCanvas(400, 600);
      const app = new Application({
        canvas: { element: canvas, width: 800, height: 600, pixelRatio: 2, sizing: new FixedResolutionCanvasSizing() },
        backend: { type: 'webgl2' },
      });

      expect(MockResizeObserver.instances).toHaveLength(1);
      expect(MockResizeObserver.instances[0]!.observe).toHaveBeenCalledWith(parent);
      // 800x600 into 400x600: scale 0.5, so the host keeps 300px of unused height.
      expect(canvas.style.width).toBe('400px');
      expect(canvas.style.height).toBe('300px');
      expect(app.canvas.width).toBe(1600);
      expect(app.canvas.height).toBe(1200);
      expect(app.width).toBe(800);
      expect(app.height).toBe(600);
    });

    test('grows the CSS box past the base resolution without growing the backing store', async () => {
      vi.stubGlobal('ResizeObserver', MockResizeObserver);
      const { Application, FixedResolutionCanvasSizing } = await loadHarness();
      const { parent, canvas } = mountedCanvas(1600, 1600);
      const app = new Application({
        canvas: { element: canvas, width: 800, height: 600, pixelRatio: 1, sizing: new FixedResolutionCanvasSizing() },
        backend: { type: 'webgl2' },
      });

      expect(canvas.style.width).toBe('1600px');
      expect(canvas.style.height).toBe('1200px');
      expect(app.canvas.width).toBe(800);

      Object.defineProperty(parent, 'clientWidth', { value: 2400, configurable: true });
      MockResizeObserver.instances[0]!.trigger();

      // Height-limited now: 800x600 into 2400x1600 scales by 8/3.
      expect(Number.parseFloat(canvas.style.width)).toBeCloseTo(2133.333, 3);
      expect(canvas.style.height).toBe('1600px');
      expect(app.canvas.width).toBe(800);
    });

    test('leaves the geometry alone while the host has no size', async () => {
      vi.stubGlobal('ResizeObserver', MockResizeObserver);
      const { Application, FixedResolutionCanvasSizing } = await loadHarness();
      const { parent, canvas } = mountedCanvas(400, 600);
      const app = new Application({
        canvas: { element: canvas, width: 800, height: 600, pixelRatio: 1, sizing: new FixedResolutionCanvasSizing() },
        backend: { type: 'webgl2' },
      });

      Object.defineProperty(parent, 'clientWidth', { value: 0, configurable: true });
      Object.defineProperty(parent, 'clientHeight', { value: 0, configurable: true });
      MockResizeObserver.instances[0]!.trigger();

      expect(canvas.style.width).toBe('400px');
      expect(app.canvas.width).toBe(800);
    });

    test('sizes from the host once even where the realm has no ResizeObserver', async () => {
      expect(typeof ResizeObserver).toBe('undefined');

      const { Application, FixedResolutionCanvasSizing } = await loadHarness();
      const { canvas } = mountedCanvas(400, 600);
      const app = new Application({
        canvas: { element: canvas, width: 800, height: 600, pixelRatio: 1, sizing: new FixedResolutionCanvasSizing() },
        backend: { type: 'webgl2' },
      });

      expect(canvas.style.width).toBe('400px');
      expect(app.canvas.width).toBe(800);
    });

    test('rejects a canvas with no parent to measure', async () => {
      const { Application, FixedResolutionCanvasSizing } = await loadHarness();
      const canvas = document.createElement('canvas');

      expect(
        () => new Application({ canvas: { element: canvas, sizing: new FixedResolutionCanvasSizing() }, backend: { type: 'webgl2' } }),
      ).toThrow(/no parent element/);
    });
  });

  describe('CappedResolutionCanvasSizing', () => {
    test('lets the backing store follow a host smaller than the base resolution', async () => {
      vi.stubGlobal('ResizeObserver', MockResizeObserver);
      const { Application, CappedResolutionCanvasSizing } = await loadHarness();
      const { canvas } = mountedCanvas(400, 600);
      const app = new Application({
        canvas: { element: canvas, width: 800, height: 600, pixelRatio: 2, sizing: new CappedResolutionCanvasSizing() },
        backend: { type: 'webgl2' },
      });

      expect(canvas.style.width).toBe('400px');
      expect(canvas.style.height).toBe('300px');
      expect(app.canvas.width).toBe(800);
      expect(app.canvas.height).toBe(600);
      expect(app.width).toBe(800);
      expect(app.height).toBe(600);
    });

    test('caps the backing store at the base resolution on a larger host', async () => {
      vi.stubGlobal('ResizeObserver', MockResizeObserver);
      const { Application, CappedResolutionCanvasSizing } = await loadHarness();
      const { canvas } = mountedCanvas(1600, 1600);
      const app = new Application({
        canvas: { element: canvas, width: 800, height: 600, pixelRatio: 2, sizing: new CappedResolutionCanvasSizing() },
        backend: { type: 'webgl2' },
      });

      expect(canvas.style.width).toBe('1600px');
      expect(canvas.style.height).toBe('1200px');
      expect(app.canvas.width).toBe(1600);
      expect(app.canvas.height).toBe(1200);
      expect(app.width).toBe(800);
    });
  });

  describe('ResponsiveCanvasSizing', () => {
    test('takes the whole host and widens the logical view with it', async () => {
      vi.stubGlobal('ResizeObserver', MockResizeObserver);
      const { Application, ResponsiveCanvasSizing, webglManager } = await loadHarness();
      const { canvas } = mountedCanvas(1200, 600);
      const app = new Application({
        canvas: { element: canvas, width: 800, height: 600, pixelRatio: 2, sizing: new ResponsiveCanvasSizing() },
        backend: { type: 'webgl2' },
      });

      expect(canvas.style.width).toBe('1200px');
      expect(canvas.style.height).toBe('600px');
      expect(app.canvas.width).toBe(2400);
      expect(app.canvas.height).toBe(1200);
      // Host aspect 2:1 against a 4:3 base: the base height is held and the
      // view widens to match.
      expect(app.width).toBe(1200);
      expect(app.height).toBe(600);
      expect(webglManager.resize).toHaveBeenLastCalledWith(1200, 600);
    });

    test('grows the logical view vertically on a host narrower than the base aspect', async () => {
      vi.stubGlobal('ResizeObserver', MockResizeObserver);
      const { Application, ResponsiveCanvasSizing } = await loadHarness();
      const { canvas } = mountedCanvas(300, 600);
      const app = new Application({
        canvas: { element: canvas, width: 800, height: 600, pixelRatio: 1, sizing: new ResponsiveCanvasSizing() },
        backend: { type: 'webgl2' },
      });

      expect(app.width).toBe(800);
      expect(app.height).toBe(1600);
      expect(app.canvas.width).toBe(300);
      expect(app.canvas.height).toBe(600);
    });

    test('narrows the logical view down to minAspect before growing it vertically', async () => {
      vi.stubGlobal('ResizeObserver', MockResizeObserver);
      const { Application, ResponsiveCanvasSizing } = await loadHarness();
      const { parent, canvas } = mountedCanvas(600, 600);
      const app = new Application({
        canvas: { element: canvas, width: 800, height: 600, pixelRatio: 1, sizing: new ResponsiveCanvasSizing({ minAspect: 1 }) },
        backend: { type: 'webgl2' },
      });

      // At exactly minAspect the base height still holds and the view is square.
      expect(app.width).toBe(600);
      expect(app.height).toBe(600);

      vi.useFakeTimers();
      Object.defineProperty(parent, 'clientWidth', { value: 300, configurable: true });
      MockResizeObserver.instances[0]!.trigger();
      // A host resize settles before the logical view moves.
      vi.advanceTimersByTime(250);
      vi.useRealTimers();

      expect(app.width).toBe(600);
      expect(app.height).toBe(1200);
    });

    test.each([0, -1, NaN, 2])('rejects invalid minAspect %s', async minAspect => {
      const { Application, ResponsiveCanvasSizing } = await loadHarness();
      const { canvas } = mountedCanvas(600, 600);

      expect(
        () =>
          new Application({
            canvas: { element: canvas, width: 800, height: 600, sizing: new ResponsiveCanvasSizing({ minAspect }) },
            backend: { type: 'webgl2' },
          }),
      ).toThrow(/minAspect/);
    });
  });

  describe('sizing teardown', () => {
    test('destroy() disconnects the observer and a later callback commits nothing', async () => {
      vi.stubGlobal('ResizeObserver', MockResizeObserver);
      const { Application, FixedResolutionCanvasSizing, webglManager } = await loadHarness();
      const { parent, canvas } = mountedCanvas(400, 600);
      const app = new Application({
        canvas: { element: canvas, width: 800, height: 600, pixelRatio: 1, sizing: new FixedResolutionCanvasSizing() },
        backend: { type: 'webgl2' },
      });
      const observer = MockResizeObserver.instances[0]!;

      void app.destroy();

      expect(observer.disconnect).toHaveBeenCalledTimes(1);
      expect(app.sizing).toBeNull();

      webglManager.resize.mockClear();
      Object.defineProperty(parent, 'clientWidth', { value: 1200, configurable: true });
      observer.trigger();

      expect(webglManager.resize).not.toHaveBeenCalled();
    });

    test('an observer callback that changes nothing commits nothing', async () => {
      vi.stubGlobal('ResizeObserver', MockResizeObserver);
      const { Application, FixedResolutionCanvasSizing, webglManager } = await loadHarness();
      const { canvas } = mountedCanvas(400, 600);
      const app = new Application({
        canvas: { element: canvas, width: 800, height: 600, pixelRatio: 1, sizing: new FixedResolutionCanvasSizing() },
        backend: { type: 'webgl2' },
      });
      const observer = MockResizeObserver.instances[0]!;

      webglManager.resize.mockClear();

      // A ResizeObserver fires for changes that leave the observed box the size
      // it was, and assigning `canvas.width` discards the drawing buffer even
      // when the value does not move.
      observer.trigger();
      observer.trigger();
      observer.trigger();

      expect(webglManager.resize).not.toHaveBeenCalled();
      expect(app.canvas.width).toBe(800);
      expect(canvas.style.width).toBe('400px');
    });

    test('a host taken out of the document freezes the geometry rather than collapsing it', async () => {
      vi.stubGlobal('ResizeObserver', MockResizeObserver);
      const { Application, FixedResolutionCanvasSizing } = await loadHarness();
      const { parent, canvas } = mountedCanvas(400, 600);
      const app = new Application({
        canvas: { element: canvas, width: 800, height: 600, pixelRatio: 1, sizing: new FixedResolutionCanvasSizing() },
        backend: { type: 'webgl2' },
      });

      parent.remove();
      Object.defineProperty(parent, 'clientWidth', { value: 0, configurable: true });
      Object.defineProperty(parent, 'clientHeight', { value: 0, configurable: true });
      MockResizeObserver.instances[0]!.trigger();

      expect(canvas.style.width).toBe('400px');
      expect(app.canvas.width).toBe(800);
      expect(app.width).toBe(800);
    });

    test('a replacement policy committing the same geometry still writes the CSS box', async () => {
      vi.stubGlobal('ResizeObserver', MockResizeObserver);
      const { Application, FixedResolutionCanvasSizing } = await loadHarness();
      const { canvas } = mountedCanvas(400, 600);
      const app = new Application({
        canvas: { element: canvas, width: 800, height: 600, pixelRatio: 1, sizing: new FixedResolutionCanvasSizing() },
        backend: { type: 'webgl2' },
      });

      expect(canvas.style.width).toBe('400px');

      // Detaching clears the box, so the incoming policy's identical commit is
      // a change even though the number did not move.
      app.sizing = new FixedResolutionCanvasSizing();

      expect(canvas.style.width).toBe('400px');
      expect(canvas.style.height).toBe('300px');
    });

    test('a detached policy takes its CSS box with it', async () => {
      vi.stubGlobal('ResizeObserver', MockResizeObserver);
      const { Application, ManualCanvasSizing, ResponsiveCanvasSizing } = await loadHarness();
      const { canvas } = mountedCanvas(400, 600);
      const app = new Application({
        canvas: { element: canvas, width: 800, height: 600, pixelRatio: 1, sizing: new ResponsiveCanvasSizing() },
        backend: { type: 'webgl2' },
      });

      expect(canvas.style.width).toBe('400px');

      app.sizing = new ManualCanvasSizing();

      expect(canvas.style.width).toBe('');
      expect(canvas.style.height).toBe('');
    });
  });

  // -------------------------------------------------------------------------
  // destroy(): DOM release
  // -------------------------------------------------------------------------

  describe('destroy(): DOM release', () => {
    test('removes a canvas the engine created itself', async () => {
      const { Application } = await loadHarness();
      const container = document.createElement('div');

      document.body.appendChild(container);

      try {
        const app = new Application({ canvas: { mount: container }, backend: { type: 'webgl2' } });

        expect(container.contains(app.element)).toBe(true);

        void app.destroy();

        expect(container.contains(app.element)).toBe(false);
        expect(app.element!.parentElement).toBeNull();
      } finally {
        container.remove();
      }
    });

    test('leaves a caller-supplied canvas in the document', async () => {
      const { Application } = await loadHarness();
      const container = document.createElement('div');
      const canvas = document.createElement('canvas');

      container.appendChild(canvas);
      document.body.appendChild(container);

      try {
        const app = new Application({ canvas: { element: canvas }, backend: { type: 'webgl2' } });

        void app.destroy();

        expect(container.contains(canvas)).toBe(true);
      } finally {
        container.remove();
      }
    });

    test('leaves the parent element untouched throughout', async () => {
      vi.stubGlobal('ResizeObserver', MockResizeObserver);
      const { Application, FixedResolutionCanvasSizing } = await loadHarness();
      const parent = document.createElement('div');
      const canvas = document.createElement('canvas');

      parent.style.overflow = 'scroll';
      parent.style.border = '2px solid rgb(0, 0, 0)';
      parent.appendChild(canvas);
      Object.defineProperty(parent, 'clientWidth', { value: 400, configurable: true });
      Object.defineProperty(parent, 'clientHeight', { value: 400, configurable: true });

      const app = new Application({
        canvas: { element: canvas, width: 800, height: 600, sizing: new FixedResolutionCanvasSizing() },
        backend: { type: 'webgl2' },
      });

      // Fitting a 4:3 canvas into a square host leaves the parent with unused
      // space, and how that space looks is the page's business, not ours.
      expect(parent.style.display).toBe('');
      expect(parent.style.background).toBe('');
      expect(parent.style.overflow).toBe('scroll');

      void app.destroy();

      expect(parent.style.overflow).toBe('scroll');
      expect(parent.style.border).toBe('2px solid rgb(0, 0, 0)');
      expect(parent.style.display).toBe('');
    });
  });

  // -------------------------------------------------------------------------
  // resize()
  // -------------------------------------------------------------------------

  describe('resize()', () => {
    test('asserts positive dimensions', async () => {
      const { Application } = await loadHarness();
      const app = new Application({ backend: { type: 'webgl2' } });

      expect(() => app.resize(0, 100)).toThrow(/must be positive/);
      expect(() => app.resize(100, -5)).toThrow(/must be positive/);
    });

    test('updates canvas/backend/rendering, updates options.canvas, and dispatches onResize', async () => {
      const { Application, webglManager } = await loadHarness();
      const app = new Application({ backend: { type: 'webgl2' }, canvas: { width: 200, height: 100 } });
      const onResizeHandler = vi.fn();
      app.onResize.add(onResizeHandler);

      app.resize(400, 300);

      expect(app.width).toBe(400);
      expect(app.height).toBe(300);
      expect(app.canvas.width).toBe(400);
      expect(app.canvas.height).toBe(300);
      expect(webglManager.resize).toHaveBeenCalledWith(400, 300);
      expect(app.options.canvas?.width).toBe(400);
      expect(app.options.canvas?.height).toBe(300);
      expect(onResizeHandler).toHaveBeenCalledWith(400, 300, app);
    });

    test('an onResize listener already sees the new base resolution in options.canvas', async () => {
      const { Application } = await loadHarness();
      const app = new Application({ backend: { type: 'webgl2' }, canvas: { width: 200, height: 100 } });
      const seen: Array<[number | undefined, number | undefined]> = [];

      app.onResize.add(() => {
        seen.push([app.options.canvas?.width, app.options.canvas?.height]);
      });

      app.resize(400, 300);

      expect(seen).toEqual([[400, 300]]);
    });

    test('construction without a sizing policy commits the base geometry once, silently', async () => {
      const { Application, webglManager } = await loadHarness();
      const app = new Application({ backend: { type: 'webgl2' }, canvas: { width: 200, height: 100 } });

      // The base commit runs ahead of the backend, so the backend never hears
      // about geometry it was created at - and there is no policy whose attach
      // could move it.
      expect(webglManager.resize).not.toHaveBeenCalled();
      expect(app.width).toBe(200);
      expect(app.canvas.width).toBe(200);
    });
  });

  // -------------------------------------------------------------------------
  // _backingStoreToLogical
  // -------------------------------------------------------------------------

  describe('_backingStoreToLogical', () => {
    test('falls back to a 1px backing size when canvas.width/height are 0', async () => {
      const { Application } = await loadHarness();
      const app = new Application({ backend: { type: 'webgl2' }, canvas: { width: 800, height: 600 } });

      app.canvas.width = 0;
      app.canvas.height = 0;

      const point = app._backingStoreToLogical(10, 20);

      // backingWidth/backingHeight fall back to 1 -> straight multiply by design size.
      expect(point.x).toBe(10 * 800);
      expect(point.y).toBe(20 * 600);
    });

    test('maps a real backing-store coordinate into design space', async () => {
      const { Application } = await loadHarness();
      const app = new Application({ backend: { type: 'webgl2' }, canvas: { width: 800, height: 600, pixelRatio: 2 } });

      // backing store is 1600x1200 at pixelRatio 2; the center maps to the design center.
      const point = app._backingStoreToLogical(800, 600);

      expect(point.x).toBeCloseTo(400, 5);
      expect(point.y).toBeCloseTo(300, 5);
    });
  });

  // -------------------------------------------------------------------------
  // Constructor materialization failure paths
  // -------------------------------------------------------------------------

  describe('constructor materialization failures', () => {
    test('rethrows and destroys the loader when materializeAssetTypes throws', async () => {
      const materializeError = new Error('asset materialize failed');
      const materializeAssetTypes = vi.fn(() => {
        throw materializeError;
      });
      const { Application, loader } = await loadHarness({ materializeAssetTypes });

      expect(() => new Application({ backend: { type: 'webgl2' } })).toThrow(materializeError);
      expect(loader.destroy).toHaveBeenCalledTimes(1);
    });

    test('swallows a secondary loader.destroy() failure and still rethrows the original error', async () => {
      const materializeError = new Error('asset materialize failed');
      const materializeAssetTypes = vi.fn(() => {
        throw materializeError;
      });
      const loaderDestroy = vi.fn(() => {
        throw new Error('destroy also failed');
      });
      const { Application, loader } = await loadHarness({ materializeAssetTypes, loaderDestroy });

      expect(() => new Application({ backend: { type: 'webgl2' } })).toThrow(materializeError);
      expect(loader.destroy).toHaveBeenCalledTimes(1);
    });
  });

  // -------------------------------------------------------------------------
  // createBackend() materializeRendererBindings failure paths
  // -------------------------------------------------------------------------

  describe('createBackend() materializeRendererBindings failures', () => {
    test('webgpu path: rethrows and destroys the backend', async () => {
      const err = new Error('renderer materialize failed (webgpu)');
      const materializeRendererBindings = vi.fn(() => {
        throw err;
      });
      const { Application, webgpuManager } = await loadHarness({ materializeRendererBindings });

      expect(() => new Application({ backend: { type: 'webgpu' } })).toThrow(err);
      expect(webgpuManager.destroy).toHaveBeenCalledTimes(1);
    });

    test('webgpu path: swallows a secondary backend.destroy() failure and still rethrows the original error', async () => {
      const err = new Error('renderer materialize failed (webgpu)');
      const materializeRendererBindings = vi.fn(() => {
        throw err;
      });
      const webgpuDestroy = vi.fn(() => {
        throw new Error('destroy also failed');
      });
      const { Application, webgpuManager } = await loadHarness({ materializeRendererBindings, webgpuDestroy });

      expect(() => new Application({ backend: { type: 'webgpu' } })).toThrow(err);
      expect(webgpuManager.destroy).toHaveBeenCalledTimes(1);
    });

    test('webgl2 path: rethrows and destroys the backend', async () => {
      const err = new Error('renderer materialize failed (webgl2)');
      const materializeRendererBindings = vi.fn(() => {
        throw err;
      });
      const { Application, webglManager } = await loadHarness({ materializeRendererBindings });

      expect(() => new Application({ backend: { type: 'webgl2' } })).toThrow(err);
      expect(webglManager.destroy).toHaveBeenCalledTimes(1);
    });

    test('webgl2 path: swallows a secondary backend.destroy() failure and still rethrows the original error', async () => {
      const err = new Error('renderer materialize failed (webgl2)');
      const materializeRendererBindings = vi.fn(() => {
        throw err;
      });
      const webglDestroy = vi.fn(() => {
        throw new Error('destroy also failed');
      });
      const { Application, webglManager } = await loadHarness({ materializeRendererBindings, webglDestroy });

      expect(() => new Application({ backend: { type: 'webgl2' } })).toThrow(err);
      expect(webglManager.destroy).toHaveBeenCalledTimes(1);
    });
  });

  // -------------------------------------------------------------------------
  // onBackendLost / onBackendRestored relay
  // -------------------------------------------------------------------------

  describe('onBackendLost / onBackendRestored relay', () => {
    test('webgl2: onContextLost/onContextRestored dispatch onBackendLost/onBackendRestored', async () => {
      const { Application, webglManager } = await loadHarness();
      const app = new Application({ backend: { type: 'webgl2' } });

      const lostHandler = vi.fn();
      const restoredHandler = vi.fn();
      app.onBackendLost.add(lostHandler);
      app.onBackendRestored.add(restoredHandler);

      const onContextLostCallback = webglManager.onContextLost.add.mock.calls[0][0] as () => void;
      const onContextRestoredCallback = webglManager.onContextRestored.add.mock.calls[0][0] as () => void;

      onContextLostCallback();
      onContextRestoredCallback();

      expect(lostHandler).toHaveBeenCalledTimes(1);
      expect(restoredHandler).toHaveBeenCalledTimes(1);
    });

    test('webgpu: onDeviceLost/onDeviceRestored dispatch onBackendLost/onBackendRestored', async () => {
      const { Application, webgpuManager } = await loadHarness();
      const app = new Application({ backend: { type: 'webgpu' } });

      const lostHandler = vi.fn();
      const restoredHandler = vi.fn();
      app.onBackendLost.add(lostHandler);
      app.onBackendRestored.add(restoredHandler);

      const onDeviceLostCallback = webgpuManager.onDeviceLost.add.mock.calls[0][0] as () => void;
      const onDeviceRestoredCallback = webgpuManager.onDeviceRestored.add.mock.calls[0][0] as () => void;

      onDeviceLostCallback();
      onDeviceRestoredCallback();

      expect(lostHandler).toHaveBeenCalledTimes(1);
      expect(restoredHandler).toHaveBeenCalledTimes(1);
    });
  });

  // -------------------------------------------------------------------------
  // capture()
  // -------------------------------------------------------------------------

  describe('capture()', () => {
    test('delegates to rendering.capture with the same args and return value', async () => {
      const { Application } = await loadHarness();
      const app = new Application({ backend: { type: 'webgl2' } });
      const fakeTexture = {} as import('#rendering/texture/RenderTexture').RenderTexture;
      const captureSpy = vi.spyOn(app.rendering, 'capture').mockReturnValue(fakeTexture);
      const node = {} as import('#rendering/RenderNode').RenderNode;
      const options: import('#rendering/RenderingContext').CaptureOptions = { width: 64, height: 64 };

      const result = app.capture(node, options);

      expect(captureSpy).toHaveBeenCalledWith(node, options);
      expect(result).toBe(fakeTexture);
    });
  });

  // -------------------------------------------------------------------------
  // screenToWorld
  // -------------------------------------------------------------------------

  describe('screenToWorld()', () => {
    test('delegates to rendering.view.screenToWorld over the logical surface', async () => {
      const { Application } = await loadHarness();
      const app = new Application({ backend: { type: 'webgl2' } });
      const fakePoint = { x: 42, y: 24 };
      const spy = vi.spyOn(app.rendering.view, 'screenToWorld').mockReturnValue(fakePoint);

      const result = app.screenToWorld(10, 20);

      expect(spy).toHaveBeenCalledWith(10, 20, app.width, app.height);
      expect(result).toBe(fakePoint);
    });

    test('maps a design point through a zoomed active camera', async () => {
      const { Application } = await loadHarness();
      const { View } = await import('#rendering/View');
      const app = new Application({ backend: { type: 'webgl2' } });
      const view = new View(300, 200, app.width, app.height).setZoom(2);

      app.rendering.view = view;

      const centre = app.screenToWorld(app.width / 2, app.height / 2);
      const quarter = app.screenToWorld(app.width / 4, app.height / 4);

      expect(centre.x).toBeCloseTo(view.center.x, 2);
      expect(centre.y).toBeCloseTo(view.center.y, 2);
      expect(quarter.x).toBeCloseTo(view.center.x - app.width / 8, 2);
      expect(quarter.y).toBeCloseTo(view.center.y - app.height / 8, 2);
    });

    test('maps a design point through a split-screen active camera', async () => {
      const { Application } = await loadHarness();
      const { View } = await import('#rendering/View');
      const app = new Application({ backend: { type: 'webgl2' } });
      const view = new View(1000, 0, app.width / 2, app.height).setViewport(0.5, 0, 0.5, 1);

      app.rendering.view = view;

      const centre = app.screenToWorld(app.width * 0.75, app.height / 2);

      expect(centre.x).toBeCloseTo(1000, 2);
      expect(centre.y).toBeCloseTo(0, 2);
    });
  });

  // -------------------------------------------------------------------------
  // resolveAutoPixelRatio fallback (no explicit canvas.pixelRatio option)
  // -------------------------------------------------------------------------

  describe('pixelRatio auto-resolution', () => {
    test('falls back to 1 when devicePixelRatio is unavailable', async () => {
      const previousDpr = Object.getOwnPropertyDescriptor(globalThis, 'devicePixelRatio');
      Object.defineProperty(globalThis, 'devicePixelRatio', { configurable: true, value: undefined });

      try {
        const { Application } = await loadHarness();
        const app = new Application({ backend: { type: 'webgl2' } });

        expect(app.pixelRatio).toBe(1);
      } finally {
        if (previousDpr) {
          Object.defineProperty(globalThis, 'devicePixelRatio', previousDpr);
        } else {
          Reflect.deleteProperty(globalThis as Record<string, unknown>, 'devicePixelRatio');
        }
      }
    });
  });

  // -------------------------------------------------------------------------
  // Constructor defaults / edge inputs
  // -------------------------------------------------------------------------

  describe('constructor defaults / edge inputs', () => {
    test('constructs with zero arguments, using the default {} options', async () => {
      const { Application } = await loadHarness();

      expect(() => new Application()).not.toThrow();
    });

    test('preserves a pre-existing tabindex attribute when no tabIndex option is given', async () => {
      const { Application } = await loadHarness();
      const canvas = document.createElement('canvas');
      canvas.setAttribute('tabindex', '7');

      const app = new Application({ canvas: { element: canvas }, backend: { type: 'webgl2' } });

      expect(app.element!.tabIndex).toBe(7);
    });

    test('an explicit (empty) extensions list takes the buildSnapshot() path', async () => {
      const { Application } = await loadHarness();

      expect(() => new Application({ backend: { type: 'webgl2' }, extensions: [] })).not.toThrow();
    });

    test('defensive fallback: a null extensions value (bypassing the type system) still falls back to an empty array', async () => {
      // `extensions` is typed `readonly Extension[] | undefined`, so a well-typed caller
      // can never pass `null`. A caller that bypasses the type system still hits
      // `appSettings.extensions === undefined` as false (null !== undefined) and takes
      // the buildSnapshot() branch, where `appSettings.extensions ?? []` guards against
      // exactly this null case.
      const { Application } = await loadHarness();

      expect(
        () =>
          new Application({
            backend: { type: 'webgl2' },
            extensions: null as unknown as ReadonlyArray<import('#core/extensions/Extension').Extension>,
          }),
      ).not.toThrow();
    });

    test('throws a targeted message when canvas.element is not a render surface', async () => {
      const { Application } = await loadHarness();
      const div = document.createElement('div');

      expect(() => new Application({ canvas: { element: div as unknown as HTMLCanvasElement }, backend: { type: 'webgl2' } })).toThrow(
        'Application canvas.element must be an HTMLCanvasElement or an OffscreenCanvas (got HTMLDivElement). Pass a real canvas, or omit canvas.element to let Application create one.',
      );
    });
  });

  // -------------------------------------------------------------------------
  // start(): idempotency + hello banner branches
  // -------------------------------------------------------------------------

  describe('start()', () => {
    test('is idempotent — a second call while already Running does not re-initialize', async () => {
      const { Application, webglManager, sceneDirector } = await loadHarness();
      const app = new Application({ backend: { type: 'webgl2' } });
      const rafSpy = vi.spyOn(window, 'requestAnimationFrame').mockImplementation(() => 1);

      try {
        await app.start(DummyScene);
        expect(webglManager.initialize).toHaveBeenCalledTimes(1);
        expect(sceneDirector.change).toHaveBeenCalledTimes(1);

        await app.start(DummyScene);

        expect(webglManager.initialize).toHaveBeenCalledTimes(1);
        expect(sceneDirector.change).toHaveBeenCalledTimes(1);
      } finally {
        rafSpy.mockRestore();
      }
    });

    test('prints the startup banner by default (hello: true)', async () => {
      const { Application } = await loadHarness();
      const app = new Application({ backend: { type: 'webgl2' } });
      const rafSpy = vi.spyOn(window, 'requestAnimationFrame').mockImplementation(() => 1);
      const logSpy = vi.spyOn(console, 'log').mockImplementation(() => undefined);

      try {
        await app.start();

        expect(logSpy).toHaveBeenCalled();
      } finally {
        rafSpy.mockRestore();
        logSpy.mockRestore();
      }
    });

    test('suppresses the startup banner when hello: false', async () => {
      const { Application } = await loadHarness();
      const app = new Application({ backend: { type: 'webgl2' }, hello: false });
      const rafSpy = vi.spyOn(window, 'requestAnimationFrame').mockImplementation(() => 1);
      const logSpy = vi.spyOn(console, 'log').mockImplementation(() => undefined);

      try {
        await app.start();

        expect(logSpy).not.toHaveBeenCalled();
      } finally {
        rafSpy.mockRestore();
        logSpy.mockRestore();
      }
    });
  });

  // -------------------------------------------------------------------------
  // stop(): onError dispatch ternary (error instanceof Error ? error : new Error(...))
  // -------------------------------------------------------------------------

  describe('stop(): onError dispatch on scene-teardown failure', () => {
    test('dispatches the original Error instance when the rejection value is already an Error', async () => {
      const { Application, ApplicationState, sceneDirector } = await loadHarness();
      const app = new Application({ backend: { type: 'webgl2' } });
      const consoleErrorSpy = vi.spyOn(console, 'error').mockImplementation(() => undefined);
      const teardownError = new Error('scene teardown failed');
      sceneDirector._stopAndClearActiveScene.mockRejectedValueOnce(teardownError);

      const rawApp = app as unknown as Record<string, unknown>;
      rawApp['_state'] = ApplicationState.Running;
      setFrameLoopActive(app, true);
      const errorHandler = vi.fn();
      app.onError.add(errorHandler);

      app.stop();
      await Promise.resolve();
      await Promise.resolve();

      expect(errorHandler).toHaveBeenCalledWith(teardownError);
      consoleErrorSpy.mockRestore();
    });

    test('a throwing onError listener does not become an unhandled rejection', async () => {
      const { Application, ApplicationState, sceneDirector } = await loadHarness();
      const app = new Application({ backend: { type: 'webgl2' } });
      const consoleErrorSpy = vi.spyOn(console, 'error').mockImplementation(() => undefined);
      const unhandled = vi.fn();
      sceneDirector._stopAndClearActiveScene.mockRejectedValueOnce(new Error('scene teardown failed'));

      const rawApp = app as unknown as Record<string, unknown>;
      rawApp['_state'] = ApplicationState.Running;
      setFrameLoopActive(app, true);
      app.onError.add(() => {
        throw new Error('listener failed');
      });
      process.on('unhandledRejection', unhandled);

      try {
        app.stop();
        await new Promise(resolve => setTimeout(resolve, 10));

        expect(unhandled).not.toHaveBeenCalled();
      } finally {
        process.off('unhandledRejection', unhandled);
        consoleErrorSpy.mockRestore();
      }
    });

    test('wraps a non-Error rejection value into a new Error', async () => {
      const { Application, ApplicationState, sceneDirector } = await loadHarness();
      const app = new Application({ backend: { type: 'webgl2' } });
      const consoleErrorSpy = vi.spyOn(console, 'error').mockImplementation(() => undefined);
      sceneDirector._stopAndClearActiveScene.mockRejectedValueOnce('a plain string rejection');

      const rawApp = app as unknown as Record<string, unknown>;
      rawApp['_state'] = ApplicationState.Running;
      setFrameLoopActive(app, true);
      const errorHandler = vi.fn();
      app.onError.add(errorHandler);

      app.stop();
      await Promise.resolve();
      await Promise.resolve();

      expect(errorHandler).toHaveBeenCalledTimes(1);
      const receivedError = errorHandler.mock.calls[0][0] as Error;
      expect(receivedError).toBeInstanceOf(Error);
      expect(receivedError.message).toBe('a plain string rejection');
      consoleErrorSpy.mockRestore();
    });
  });

  // -------------------------------------------------------------------------
  // _stopFrameLoop() -> scenes._abortInFlightNavigation() wiring
  // -------------------------------------------------------------------------

  describe('_stopFrameLoop() -> scenes._abortInFlightNavigation() wiring', () => {
    test('stop() halts the loop (aborting any in-flight navigation) and then delegates the scene side to the single stop-and-clear operation', async () => {
      const { Application, ApplicationState, sceneDirector } = await loadHarness();
      const app = new Application({ backend: { type: 'webgl2' } });
      const rafSpy = vi.spyOn(window, 'requestAnimationFrame').mockImplementation(() => 1);

      try {
        await app.start();
        (app as unknown as Record<string, unknown>)['_state'] = ApplicationState.Running;

        app.stop();

        expect(sceneDirector._abortInFlightNavigation).toHaveBeenCalledTimes(1);
        expect(sceneDirector._stopAndClearActiveScene).toHaveBeenCalledTimes(1);
        // The ordinary, lock-taking navigation path is never the stop path -
        // an interrupted navigation still holds the lock, and _clearScene()
        // would reject with ConcurrentSceneNavigationError against it.
        expect(sceneDirector._clearScene).not.toHaveBeenCalled();
      } finally {
        rafSpy.mockRestore();
      }
    });

    test('stop() delegates unconditionally — it does not pre-decide anything from currentScene', async () => {
      // The "is there anything to unload?" decision belongs to the single
      // director operation, which no-ops on the scene side when nothing is
      // active. stop() branching on `currentScene` itself is what used to
      // split the stop into two steps racing the navigation lock.
      const { Application, ApplicationState, sceneDirector } = await loadHarness();
      sceneDirector.currentScene = null;

      const app = new Application({ backend: { type: 'webgl2' } });
      const rafSpy = vi.spyOn(window, 'requestAnimationFrame').mockImplementation(() => 1);

      try {
        await app.start();
        (app as unknown as Record<string, unknown>)['_state'] = ApplicationState.Running;

        app.stop();

        expect(sceneDirector._abortInFlightNavigation).toHaveBeenCalledTimes(1);
        expect(sceneDirector._stopAndClearActiveScene).toHaveBeenCalledTimes(1);
        expect(sceneDirector._clearScene).not.toHaveBeenCalled();
      } finally {
        rafSpy.mockRestore();
      }
    });

    test('the stop-and-clear operation is handed a SceneNavigationAbortedError as its reason', async () => {
      const { Application, ApplicationState, sceneDirector } = await loadHarness();
      const app = new Application({ backend: { type: 'webgl2' } });
      const rafSpy = vi.spyOn(window, 'requestAnimationFrame').mockImplementation(() => 1);

      try {
        await app.start();
        (app as unknown as Record<string, unknown>)['_state'] = ApplicationState.Running;

        app.stop();

        const [reason] = sceneDirector._stopAndClearActiveScene.mock.calls[0] as [Error];
        expect(reason.name).toBe('SceneNavigationAbortedError');

        // One abort, one reason: the error the aborted navigation actually
        // rejects with is the same instance stop() hands to the stop-and-clear
        // operation, not a throwaway constructed alongside it.
        const [abortReason] = sceneDirector._abortInFlightNavigation.mock.calls[0] as [Error];
        expect(abortReason).toBe(reason);
      } finally {
        rafSpy.mockRestore();
      }
    });

    test('_abortInFlightNavigation() is called with a SceneNavigationAbortedError', async () => {
      const { Application, ApplicationState, sceneDirector } = await loadHarness();
      const app = new Application({ backend: { type: 'webgl2' } });
      const rafSpy = vi.spyOn(window, 'requestAnimationFrame').mockImplementation(() => 1);

      try {
        await app.start();
        (app as unknown as Record<string, unknown>)['_state'] = ApplicationState.Running;

        app.stop();

        const [reason] = sceneDirector._abortInFlightNavigation.mock.calls[0] as [Error];
        expect(reason.name).toBe('SceneNavigationAbortedError');
      } finally {
        rafSpy.mockRestore();
      }
    });
  });

  // -------------------------------------------------------------------------
  // resize(): defensive `options.canvas ?? {}` fallback
  // -------------------------------------------------------------------------

  describe('resize(): options.canvas defensive fallback', () => {
    test('rebuilds options.canvas from {} if it was cleared out from under it', async () => {
      const { Application } = await loadHarness();
      const app = new Application({ backend: { type: 'webgl2' } });

      clearOption(app.options, 'canvas');

      expect(() => app.resize(320, 240)).not.toThrow();
      expect(app.options.canvas).toEqual({ width: 320, height: 240, pixelRatio: 1 });
    });
  });

  // -------------------------------------------------------------------------
  // _onDocumentVisibilityChange: no-op when visibilityState didn't actually change
  // -------------------------------------------------------------------------

  describe('_onDocumentVisibilityChange', () => {
    test('does not dispatch onVisibilityChange when the visibility value is unchanged', async () => {
      const { Application } = await loadHarness();
      const app = new Application({ backend: { type: 'webgl2' } });

      // jsdom's default document.visibilityState is 'visible', matching the
      // Application's default `_documentVisible = true` - so this event fires
      // with no actual change.
      expect(app.documentVisible).toBe(true);

      const handler = vi.fn();
      app.onVisibilityChange.add(handler);

      document.dispatchEvent(new Event('visibilitychange'));

      expect(handler).not.toHaveBeenCalled();
      expect(app.documentVisible).toBe(true);
    });
  });

  // -------------------------------------------------------------------------
  // createBackend(): defensive `options.rendering ?? {}` fallback, reached via
  // the webgpu -> webgl2 auto-fallback retry in initializeBackend().
  // -------------------------------------------------------------------------

  describe('createBackend(): options.rendering defensive fallback', () => {
    test('re-invocation during the webgpu -> webgl2 fallback falls back to {} if options.rendering was cleared', async () => {
      const restoreGpu = setNavigatorGpu({});
      const webgpuInitialize = vi.fn().mockRejectedValue(new Error('webgpu init failed'));
      const rafSpy = vi.spyOn(window, 'requestAnimationFrame').mockImplementation(() => 1);

      try {
        const { Application, webglManager } = await loadHarness({ webgpuInitialize });
        const app = new Application({ canvas: { element: document.createElement('canvas') } });

        clearOption(app.options, 'rendering');

        await app.start();

        expect(webglManager.initialize).toHaveBeenCalledTimes(1);
        expect(app.backend).toBe(webglManager);
      } finally {
        restoreGpu();
        rafSpy.mockRestore();
      }
    });

    test('teardown after the fallback destroys the surviving rendering context exactly once', async () => {
      const restoreGpu = setNavigatorGpu({});
      const webgpuInitialize = vi.fn().mockRejectedValue(new Error('webgpu init failed'));
      const rafSpy = vi.spyOn(window, 'requestAnimationFrame').mockImplementation(() => 1);

      try {
        const { Application } = await loadHarness({ webgpuInitialize });
        const { RenderingContext } = await import('#rendering/RenderingContext');
        const destroyedContexts: unknown[] = [];

        vi.spyOn(RenderingContext.prototype, 'destroy').mockImplementation(function (this: unknown) {
          destroyedContexts.push(this);
        });

        const app = new Application({ canvas: { element: document.createElement('canvas') } });

        await app.start();

        const survivingRendering = app.rendering;

        // Ignore the fallback's own teardown of the context it discarded.
        destroyedContexts.length = 0;

        void app.destroy();

        // destroy() halts the frame loop synchronously and finishes the rest
        // of teardown on an async chain it awaits internally.
        await new Promise(resolve => setTimeout(resolve, 0));

        // The application unregisters its own core systems so that it, and
        // not the registry, destroys them - a stale entry in that list would
        // leave the live context to be destroyed from both sides.
        expect(destroyedContexts.filter(context => context === survivingRendering)).toHaveLength(1);
      } finally {
        restoreGpu();
        rafSpy.mockRestore();
      }
    });
  });
});

test('a failed successor frame request leaves the application restartable', async () => {
  const { Application, ApplicationState } = await loadHarness();
  const app = new Application({ backend: { type: 'webgl2' } });
  const requests: Array<(timestamp: number) => void> = [];
  const failure = new Error('scheduler unavailable');
  const error = vi.fn();
  app.onError.add(error);
  vi.spyOn(app.platform, 'requestFrame').mockImplementation(callback => {
    requests.push(callback);

    if (requests.length === 2) {
      throw failure;
    }

    return requests.length;
  });
  vi.spyOn(app, 'update').mockReturnValue(app);
  await app.start();
  expect(() => requests[0]!(16)).toThrow(failure);
  expect(app.state).toBe(ApplicationState.Stopped);
  expect(error).toHaveBeenCalledWith(failure);
  await app.start();
  expect(app.state).toBe(ApplicationState.Running);
  expect(requests).toHaveLength(3);
  await app.destroy();
});
