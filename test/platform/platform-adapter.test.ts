/**
 * The platform seam itself: that an application uses the adapter it was given,
 * falls back to the browser one when it was given none, and that ownership of
 * the adapter's teardown follows who created it.
 */

import { textSourceCodec } from '#assets/AssetSourceCodec';
import { BrowserPlatform } from '#platform/BrowserPlatform';
import type { NetworkHint, PlatformAdapter, PlatformSubscription } from '#platform/PlatformAdapter';

/**
 * `Application` with a stubbed render backend. jsdom has no WebGL context, so
 * the real backend cannot even be torn down - and none of this file's subject
 * matter involves rendering.
 */
const loadApplication = async (): Promise<typeof import('#core/Application').Application> => {
  const backend = {
    initialize: vi.fn().mockResolvedValue(undefined),
    flush: vi.fn(),
    resize: vi.fn(),
    destroy: vi.fn(),
    resetStats: vi.fn().mockReturnThis(),
    stats: { frameTimeMs: 0 },
    clearColor: { copy: vi.fn() },
    renderTarget: { setView: vi.fn() },
    onContextLost: { add: vi.fn(), destroy: vi.fn() },
    onContextRestored: { add: vi.fn(), destroy: vi.fn() },
    onDeviceLost: { add: vi.fn(), destroy: vi.fn() },
    onDeviceRestored: { add: vi.fn(), destroy: vi.fn() },
    onRenderError: { add: vi.fn(), destroy: vi.fn() },
    // Core renderer bindings key their factory map on backendType, so a stub
    // naming a real backend also has to accept the renderers bound to it.
    rendererRegistry: { bindRenderer: vi.fn() },
    backendType: 'webgl2',
  };

  const BackendMock = vi.fn(function () {
    return backend;
  });

  vi.resetModules();
  vi.doMock('#rendering/webgl2/WebGl2Backend', () => ({ WebGl2Backend: BackendMock }));
  vi.doMock('#rendering/webgpu/WebGpuBackend', () => ({ WebGpuBackend: BackendMock }));

  return (await import('#core/Application')).Application;
};

/** A recording adapter - enough surface for construction and a frame or two. */
const createRecordingPlatform = (): PlatformAdapter & {
  readonly calls: string[];
  visible: boolean;
  networkHint: NetworkHint;
  devicePixelRatio: number;
  emitVisibility: (visible: boolean) => void;
  emitNetworkHint: (hint: NetworkHint) => void;
  emitPixelRatio: (ratio: number) => void;
} => {
  const calls: string[] = [];
  const visibilityListeners = new Set<(visible: boolean) => void>();
  const networkListeners = new Set<(hint: NetworkHint) => void>();
  const pixelRatioListeners = new Set<(ratio: number) => void>();

  return {
    calls,
    visible: true,
    networkHint: 'online' as NetworkHint,
    devicePixelRatio: 1,
    pointerLocked: false,
    lockPointer: () => void calls.push('lockPointer'),
    unlockPointer: () => void calls.push('unlockPointer'),
    onPointerLockChange: () => () => undefined,

    surfaceFocused: false,
    textInputFocused: false,
    onPixelRatioChange(listener: (ratio: number) => void): PlatformSubscription {
      pixelRatioListeners.add(listener);

      return () => void pixelRatioListeners.delete(listener);
    },
    emitPixelRatio(ratio: number): void {
      this.devicePixelRatio = ratio;

      for (const listener of pixelRatioListeners) {
        listener(ratio);
      }
    },
    get documentVisible(): boolean {
      return this.visible;
    },
    emitVisibility(visible: boolean): void {
      this.visible = visible;

      for (const listener of visibilityListeners) {
        listener(visible);
      }
    },
    focusSurface: () => void calls.push('focusSurface'),
    createTextInput: () => null,
    getSurfaceMetrics: () => ({ left: 0, top: 0, width: 800, height: 600, backingWidth: 800, backingHeight: 600 }),
    setCursor: (value: string) => void calls.push(`setCursor:${value}`),
    setTouchAction: (value: string) => void calls.push(`setTouchAction:${value}`),
    capturePointer: (id: number) => void calls.push(`capturePointer:${id}`),
    releasePointer: (id: number) => void calls.push(`releasePointer:${id}`),
    pollGamepads: () => [],
    emitNetworkHint(hint: NetworkHint): void {
      this.networkHint = hint;

      for (const listener of networkListeners) {
        listener(hint);
      }
    },
    onVisibilityChange(listener: (visible: boolean) => void): PlatformSubscription {
      visibilityListeners.add(listener);

      return () => void visibilityListeners.delete(listener);
    },
    onNetworkHintChange(listener: (hint: NetworkHint) => void): PlatformSubscription {
      networkListeners.add(listener);

      return () => void networkListeners.delete(listener);
    },
    now: () => 0,
    requestFrame: () => {
      calls.push('requestFrame');

      return 1;
    },
    cancelFrame: (handle: number) => void calls.push(`cancelFrame:${handle}`),
    onSurfaceEvent: () => () => undefined,
    onWindowEvent: () => () => undefined,
    destroy: () => void calls.push('destroy'),
  };
};

class TestDocument {
  public constructor(public readonly text: string) {}
}

declare module '#assets/AssetDefinitions' {
  interface AssetDefinitions {
    testDocument: { resource: TestDocument; config: { source: string }; isValue: true };
  }
}

describe('application asset definitions', async () => {
  const Application = await loadApplication();

  test('startup and pre-use registration share a registry without changing an in-flight claim', async () => {
    const disposed = vi.fn();
    const destroyed = vi.fn();
    const replaced = vi.fn();
    const codec = { ...textSourceCodec, decode: async (text: string) => ({ text }) };
    const initial = { create: async (source: { text: string }) => new TestDocument(source.text), destroy: replaced };
    const active = {
      create: async (source: { text: string }) => new TestDocument(source.text.toUpperCase()),
      dispose: disposed,
      destroy: destroyed,
    };
    const initialSerializer = { serialize: (value: TestDocument) => ({ text: value.text.toLowerCase() }) };
    const activeSerializer = { serialize: (value: TestDocument) => ({ text: value.text }) };
    const parser = {
      parse(value: unknown): { text: string } {
        if (typeof value !== 'object' || value === null || !('text' in value) || typeof value.text !== 'string') {
          throw new TypeError('Expected a document body with text.');
        }

        return { text: value.text };
      },
    };
    const migration = { from: 1, to: 2, migrate: (source: { message: string }) => ({ text: source.message }) } as const;
    const app = new Application({
      loader: { basePath: 'https://assets.test/' },
      assetTypes: [
        [
          TestDocument,
          { type: 'testDocument', loader: initial, parser, version: 2, migrations: [migration], serializer: initialSerializer },
        ],
      ],
    });
    const other = new Application();
    const asset = { type: 'testDocument', source: 'message.txt' } as const;
    const first = app.loader.createScope();
    const second = app.loader.createScope();
    const fetch = vi.fn(async () => new Response(JSON.stringify({ $type: 'testDocument', $version: 1, message: 'message' })));
    vi.stubGlobal('fetch', fetch);

    try {
      expect(app.loader.hasLoadable(TestDocument)).toBe(true);
      expect(other.loader.hasLoadable(TestDocument)).toBe(false);
      expect(app.assets._serializerFor(TestDocument)).toBe(initialSerializer);
      expect(() => app.assets.define(TestDocument, { type: 'testDocument', loader: active, codec, parser } as never)).toThrow(
        /cannot specify both a codec and a document history/,
      );
      expect(() => app.assets.define(TestDocument, { type: 'testDocument', loader: active, parser, version: 2 } as never)).toThrow(
        /no migration from version 1 to 2/,
      );
      expect(app.assets._serializerFor(TestDocument)).toBe(initialSerializer);
      app.assets.define(TestDocument, {
        type: 'testDocument',
        loader: active,
        parser,
        version: 2,
        migrations: [migration],
        serializer: activeSerializer,
      });
      expect(replaced).toHaveBeenCalledOnce();

      const one = first.load(asset);
      expect(() => app.assets.define(TestDocument, { type: 'testDocument', codec, loader: initial })).toThrow(/already in use/);
      const [a, b] = await Promise.all([one, second.load(asset)]);

      expect(a).toBe(b);
      expect(a).toBeInstanceOf(TestDocument);
      expect(a.text).toBe('MESSAGE');
      expect(app.assets._serializerFor(TestDocument)?.serialize(a)).toEqual({ text: 'MESSAGE' });
      expect(fetch).toHaveBeenCalledOnce();
      first.destroy();
      expect(disposed).not.toHaveBeenCalled();
      second.destroy();
      expect(disposed).toHaveBeenCalledExactlyOnceWith(a);
    } finally {
      await app.destroy();
      await other.destroy();
      vi.unstubAllGlobals();
    }

    expect(destroyed).toHaveBeenCalledOnce();
    expect(() => app.assets.define(TestDocument, { type: 'testDocument', codec, loader: initial })).toThrow(/destroyed/);
  });
});

describe('platform injection', () => {
  afterEach(() => {
    vi.resetModules();
  });

  it('defaults to a BrowserPlatform bound to the application canvas', async () => {
    const Application = await loadApplication();
    const app = new Application();

    // Not `instanceof`: the harness re-imports the module graph, so the class
    // the application constructed is a different identity from the one above.
    expect(app.platform.constructor.name).toBe('BrowserPlatform');
    expect((app.platform as BrowserPlatform).surface).toBe(app.canvas);

    void app.destroy();
  });

  it('uses the injected adapter instead', async () => {
    const Application = await loadApplication();
    const platform = createRecordingPlatform();
    const app = new Application({ platform });

    expect(app.platform).toBe(platform);

    void app.destroy();
  });

  it('routes input touch-action and the cursor through the adapter', async () => {
    const Application = await loadApplication();
    const platform = createRecordingPlatform();
    const app = new Application({ platform });

    app.setCursor('crosshair');

    expect(platform.calls).toContain('setTouchAction:none');
    expect(platform.calls).toContain('setCursor:crosshair');

    void app.destroy();
  });

  it('reads document visibility from the adapter and follows its changes', async () => {
    const Application = await loadApplication();
    const platform = createRecordingPlatform();
    const app = new Application({ platform });
    const seen: boolean[] = [];

    app.onVisibilityChange.add(visible => void seen.push(visible));

    expect(app.documentVisible).toBe(true);

    platform.emitVisibility(false);

    expect(app.documentVisible).toBe(false);
    expect(seen).toEqual([false]);

    void app.destroy();
  });

  it('re-derives the backing store when the adapter reports a new device-pixel ratio', async () => {
    const Application = await loadApplication();
    const platform = createRecordingPlatform();
    const app = new Application({ platform, canvas: { width: 800, height: 600 } });

    expect(app.pixelRatio).toBe(1);
    expect(app.canvas.width).toBe(800);

    vi.useFakeTimers();
    platform.emitPixelRatio(2);

    expect(app.pixelRatio).toBe(2);
    expect(app.options.canvas?.pixelRatio).toBe(2);
    // The backing store follows once the change has settled.
    expect(app.canvas.width).toBe(800);
    vi.advanceTimersByTime(100);
    vi.useRealTimers();
    expect(app.canvas.width).toBe(1600);
    expect(app.canvas.height).toBe(1200);
    // The logical view is unaffected - only how many device pixels it is
    // rendered into changed.
    expect(app.width).toBe(800);

    void app.destroy();
  });

  it('clamps a tracked ratio to the auto ceiling', async () => {
    const Application = await loadApplication();
    const platform = createRecordingPlatform();
    const app = new Application({ platform, canvas: { width: 400, height: 400 } });

    vi.useFakeTimers();
    platform.emitPixelRatio(3);
    vi.advanceTimersByTime(100);
    vi.useRealTimers();

    expect(app.pixelRatio).toBe(2);
    expect(app.canvas.width).toBe(800);

    void app.destroy();
  });

  it('pins the ratio an explicit canvas.pixelRatio asked for', async () => {
    const Application = await loadApplication();
    const platform = createRecordingPlatform();
    const app = new Application({ platform, canvas: { width: 800, height: 600, pixelRatio: 1 } });

    platform.emitPixelRatio(2);

    expect(app.pixelRatio).toBe(1);
    expect(app.canvas.width).toBe(800);

    void app.destroy();
  });

  it('leaves an injected adapter for its owner to dispose', async () => {
    const Application = await loadApplication();
    const platform = createRecordingPlatform();
    const app = new Application({ platform });

    void app.destroy();

    expect(platform.calls).not.toContain('destroy');
  });
});

describe('BrowserPlatform', () => {
  let canvas: HTMLCanvasElement;
  let platform: BrowserPlatform;

  beforeEach(() => {
    canvas = document.createElement('canvas');
    canvas.width = 400;
    canvas.height = 300;
    platform = new BrowserPlatform(canvas);
  });

  afterEach(() => {
    platform.destroy();
  });

  it('reports surface focus against the active element', () => {
    document.body.append(canvas);
    canvas.tabIndex = -1;

    expect(platform.surfaceFocused).toBe(false);

    const focus = vi.spyOn(canvas, 'focus');

    platform.focusSurface();

    expect(platform.surfaceFocused).toBe(true);
    expect(focus).toHaveBeenCalledWith({ preventScroll: true });

    canvas.remove();
  });

  it('reports the backing store alongside the display rect', () => {
    vi.spyOn(canvas, 'getBoundingClientRect').mockReturnValue({
      left: 5,
      top: 7,
      right: 205,
      bottom: 157,
      width: 200,
      height: 150,
      x: 5,
      y: 7,
      toJSON: () => ({}),
    } as DOMRect);

    expect(platform.getSurfaceMetrics()).toEqual({ left: 5, top: 7, width: 200, height: 150, backingWidth: 400, backingHeight: 300 });
  });

  it('detaches a subscription exactly once', () => {
    const seen = vi.fn();
    const unsubscribe = platform.onSurfaceEvent('pointerdown', seen);

    canvas.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true }));
    expect(seen).toHaveBeenCalledTimes(1);

    unsubscribe();
    unsubscribe();

    canvas.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true }));
    expect(seen).toHaveBeenCalledTimes(1);
  });

  it('drops every subscription on destroy', () => {
    const seen = vi.fn();

    platform.onSurfaceEvent('pointerdown', seen);
    platform.destroy();

    canvas.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true }));

    expect(seen).not.toHaveBeenCalled();
  });

  it('reports no gamepads when the host does not provide the API', () => {
    const previous = Object.getOwnPropertyDescriptor(window.navigator, 'getGamepads');

    Reflect.deleteProperty(window.navigator as unknown as Record<string, unknown>, 'getGamepads');

    expect(platform.pollGamepads()).toEqual([]);

    if (previous) {
      Object.defineProperty(window.navigator, 'getGamepads', previous);
    }
  });

  it('survives a pointer capture the host rejects', () => {
    expect(() => platform.capturePointer(1)).not.toThrow();
    expect(() => platform.releasePointer(1)).not.toThrow();
  });

  describe('device-pixel ratio', () => {
    /**
     * A `matchMedia` whose queries can be fired by hand. Each query records the
     * media string it was built with, so a test can assert that the watch was
     * re-armed against the ratio that is now current.
     */
    const stubMatchMedia = (): { queries: Array<{ media: string; fire: () => void }> } => {
      const queries: Array<{ media: string; fire: () => void }> = [];

      vi.stubGlobal('matchMedia', (media: string) => {
        const listeners = new Set<() => void>();
        const entry = {
          media,
          fire: (): void => {
            for (const listener of [...listeners]) {
              listener();
            }
          },
        };

        queries.push(entry);

        return {
          media,
          matches: true,
          addEventListener: (_type: string, listener: () => void) => void listeners.add(listener),
          removeEventListener: (_type: string, listener: () => void) => void listeners.delete(listener),
        };
      });

      return { queries };
    };

    afterEach(() => {
      vi.unstubAllGlobals();
    });

    it('reports the host ratio, falling back to 1', () => {
      vi.stubGlobal('devicePixelRatio', 2.5);
      expect(platform.devicePixelRatio).toBe(2.5);

      vi.stubGlobal('devicePixelRatio', undefined);
      expect(platform.devicePixelRatio).toBe(1);
    });

    it('notifies on a ratio change and re-arms the watch at the new ratio', () => {
      vi.stubGlobal('devicePixelRatio', 1);

      const { queries } = stubMatchMedia();
      const seen = vi.fn();

      platform.onPixelRatioChange(seen);

      expect(queries).toHaveLength(1);
      expect(queries[0]?.media).toBe('(resolution: 1dppx)');

      vi.stubGlobal('devicePixelRatio', 2);
      queries[0]?.fire();

      expect(seen).toHaveBeenCalledExactlyOnceWith(2);
      expect(queries[1]?.media).toBe('(resolution: 2dppx)');
    });

    it('stops notifying once the subscription is undone', () => {
      vi.stubGlobal('devicePixelRatio', 1);

      const { queries } = stubMatchMedia();
      const seen = vi.fn();
      const unsubscribe = platform.onPixelRatioChange(seen);

      unsubscribe();

      vi.stubGlobal('devicePixelRatio', 2);
      queries[0]?.fire();

      expect(seen).not.toHaveBeenCalled();
    });

    it('subscribes inertly on a host without matchMedia', () => {
      vi.stubGlobal('matchMedia', undefined);

      expect(() => platform.onPixelRatioChange(vi.fn())()).not.toThrow();
    });
  });
});

it('a failing browser detacher does not strand later subscriptions', () => {
  const canvas = document.createElement('canvas');
  const platform = new BrowserPlatform(canvas);
  const seen = vi.fn();
  platform.onSurfaceEvent('pointerdown', seen);
  platform.onSurfaceEvent('pointerup', seen);
  const remove = vi.spyOn(canvas, 'removeEventListener').mockImplementationOnce(() => {
    throw new Error('host failure');
  });
  expect(() => platform.destroy()).toThrow('host failure');
  canvas.dispatchEvent(new PointerEvent('pointerup'));
  expect(seen).not.toHaveBeenCalled();
  platform.destroy();
  canvas.dispatchEvent(new PointerEvent('pointerdown'));
  expect(seen).not.toHaveBeenCalled();
  expect(remove).toHaveBeenCalledTimes(3);
  remove.mockRestore();
});

it.each(['visibilitychange', 'pointerlockchange', 'change', 'online', 'offline'])('retries failed shared %s removal', type => {
  const platform = new BrowserPlatform(document.createElement('canvas'));
  const query = new EventTarget();
  vi.stubGlobal('matchMedia', () => query);
  const target: EventTarget = type === 'change' ? query : type === 'online' || type === 'offline' ? window : document;
  const original = target.removeEventListener.bind(target);
  let failed = false;
  const remove = vi.spyOn(target, 'removeEventListener').mockImplementation((event, handler, options) => {
    if (event === type && !failed) {
      failed = true;

      throw new Error('removal failed');
    }

    original(event, handler, options);
  });

  try {
    if (type === 'visibilitychange') {
      platform.onVisibilityChange(vi.fn());
    } else if (type === 'pointerlockchange') {
      platform.onPointerLockChange(vi.fn());
    } else if (type === 'change') {
      platform.onPixelRatioChange(vi.fn());
    } else {
      platform.onNetworkHintChange(vi.fn());
    }

    expect(() => platform.destroy()).toThrow('removal failed');
    platform.destroy();
    const removals = remove.mock.calls.filter(call => call[0] === type);
    expect(removals).toHaveLength(2);
    expect(removals[0]?.[1]).toBe(removals[1]?.[1]);
  } finally {
    remove.mockRestore();
    vi.unstubAllGlobals();
  }
});
