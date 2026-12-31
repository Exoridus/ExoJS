import type { MockInstance } from 'vitest';

import { NodeDirtyIndex } from '#core/nodeDirtyIndex';
import { Time } from '#core/units';

import { installFrameLoopDoubles } from '../support/application-frame-loop';
/**
 * Tests for Application.onFrame signal (added in 0.6.17).
 */

// ---------------------------------------------------------------------------
// Minimal harness
// ---------------------------------------------------------------------------

interface OnFrameTestHarness {
  readonly Application: typeof import('#core/Application').Application;
  readonly ApplicationState: typeof import('#core/Application').ApplicationState;
  readonly sceneDirector: { update: MockInstance; setScene: MockInstance; destroy: MockInstance; _dispose: MockInstance };
  readonly backend: {
    flush: MockInstance;
    resetStats: MockInstance;
    stats: { frameTimeMs: number };
    view: object;
    setView: MockInstance;
  };
}

const loadOnFrameHarness = async (): Promise<OnFrameTestHarness> => {
  const backend = {
    initialize: vi.fn().mockResolvedValue(undefined),
    flush: vi.fn(),
    resize: vi.fn(),
    destroy: vi.fn(),
    resetStats: vi.fn().mockReturnThis(),
    stats: { frameTimeMs: 0 },
    renderTarget: { setView: vi.fn() },
    view: {},
    setView: vi.fn().mockReturnThis(),
    onContextLost: { add: vi.fn(), destroy: vi.fn() },
    onContextRestored: { add: vi.fn(), destroy: vi.fn() },
    onRenderError: { add: vi.fn(), destroy: vi.fn() },
    onDeviceLost: { add: vi.fn(), destroy: vi.fn() },
    onDeviceRestored: { add: vi.fn(), destroy: vi.fn() },
  };
  const sceneDirector = {
    update: vi.fn(),
    setScene: vi.fn().mockResolvedValue(undefined),
    destroy: vi.fn(),
    _dispose: vi.fn().mockResolvedValue(undefined),
  };
  // Plain object that satisfies the onKeyDown Signal shape needed by DebugOverlay
  // (Application itself doesn't use onKeyDown in its constructor, so a minimal stub suffices).
  const onKeyDown = { add: vi.fn(), remove: vi.fn(), dispatch: vi.fn(), destroy: vi.fn(), bindings: [] };

  vi.resetModules();

  vi.doMock('#rendering/webgl2/WebGl2Backend', () => ({
    WebGl2Backend: vi.fn(function () {
      return backend;
    }),
  }));
  vi.doMock('#rendering/webgpu/WebGpuBackend', () => ({
    WebGpuBackend: vi.fn(function () {
      return backend;
    }),
  }));
  vi.doMock('#assets/Loader', () => ({
    Loader: vi.fn(function () {
      return {
        destroy: vi.fn(),
        hasLoadable: vi.fn().mockReturnValue(false),
        hasAssetType: vi.fn().mockReturnValue(false),
        hasExtension: vi.fn().mockReturnValue(false),
        bindAsset: vi.fn(),
      };
    }),
  }));
  vi.doMock('#core/extensions/materialize', () => ({
    materializeAssetTypes: vi.fn(),
    materializeRendererBindings: vi.fn(),
    materializeSerializerBindings: vi.fn(),
  }));
  vi.doMock('#rendering/coreRendererBindings', () => ({
    buildCoreRendererBindings: vi.fn().mockReturnValue([]),
  }));
  const onCanvasFocusChange = { add: vi.fn(), remove: vi.fn(), dispatch: vi.fn(), destroy: vi.fn() };
  vi.doMock('#input/InputSystem', () => ({
    InputSystem: vi.fn(function () {
      return { update: vi.fn(), destroy: vi.fn(), onKeyDown, onCanvasFocusChange };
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

  return { Application, ApplicationState, sceneDirector, backend };
};

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

describe('Application.onFrame', () => {
  afterEach(() => {
    vi.restoreAllMocks();
    vi.resetModules();
  });

  test('app.onFrame exists and has Signal-shaped API (add / remove / dispatch / count)', async () => {
    const { Application } = await loadOnFrameHarness();
    const app = new Application({ canvas: { element: document.createElement('canvas') } });

    expect(app.onFrame).toBeDefined();
    expect(typeof app.onFrame.add).toBe('function');
    expect(typeof app.onFrame.remove).toBe('function');
    expect(typeof app.onFrame.dispatch).toBe('function');
    expect(typeof app.onFrame.count).toBe('number');

    void app.destroy();
  });

  test('app.update() dispatches onFrame after sceneDirector.update and before backend.flush', async () => {
    const { Application, ApplicationState } = await loadOnFrameHarness();
    const app = Object.create(Application.prototype) as import('#core/Application').Application;
    const rawApp = app as unknown as Record<string, unknown>;

    const callOrder: string[] = [];
    const sceneDirector = {
      _beginFrame: vi.fn(),
      _endFrame: vi.fn(),
      preFrame: vi.fn(),
      postFrame: vi.fn(),
      fixedUpdate: vi.fn(),
      update: vi.fn(() => {
        callOrder.push('sceneDirector.update');
      }),
      draw: vi.fn(),
      _updateTransition: vi.fn(),
      _transitionPlacement: vi.fn(() => null),
      _renderTransition: vi.fn(),
    };

    // Get Signal from the same module registry that Application uses.
    const { Signal } = await import('#core/Signal');

    const onFrame = new Signal<[import('#core/units').Seconds]>();

    onFrame.add(() => {
      callOrder.push('onFrame.dispatch');
    });

    const backend = {
      flush: vi.fn(() => {
        callOrder.push('backend.flush');
      }),
      resetStats: vi.fn().mockReturnThis(),
      stats: { frameTimeMs: 0 },
      view: { update: vi.fn() },
    };

    rawApp['_state'] = ApplicationState.Running;

    installFrameLoopDoubles(app);

    rawApp['pauseOnHidden'] = false;
    rawApp['_documentVisible'] = true;
    rawApp['systems'] = {
      _beginFrame: vi.fn(),
      _endFrame: vi.fn(),
      _preFrame: vi.fn(),
      _fixedUpdate: vi.fn(),
      _update: vi.fn(),
      _draw: vi.fn(),
      _postFrame: vi.fn(),
    };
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
    rawApp['onFrame'] = onFrame;
    rawApp['onFixedFrame'] = { dispatch: vi.fn() };

    rawApp['platform'] = { now: () => 0, requestFrame: vi.fn().mockReturnValue(1), cancelFrame: vi.fn() };

    app.update();

    expect(callOrder).toEqual(['sceneDirector.update', 'onFrame.dispatch', 'backend.flush']);
  });

  test('app.destroy() destroys the onFrame signal (bindings cleared)', async () => {
    const { Application } = await loadOnFrameHarness();
    const app = new Application({ canvas: { element: document.createElement('canvas') } });

    const handler = vi.fn();

    app.onFrame.add(handler);
    expect(app.onFrame.count).toBeGreaterThan(0);

    void app.destroy();

    // destroy() disposes scenes first, awaited internally in a background
    // async chain, before the rest of teardown (including onFrame.destroy())
    // runs - give it a few microtask turns to settle.
    for (let i = 0; i < 16 && app.onFrame.count > 0; i++) {
      await Promise.resolve();
    }

    expect(app.onFrame.count).toBe(0);
  });
});
