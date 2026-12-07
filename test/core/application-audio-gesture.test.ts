import type { MockInstance } from 'vitest';

import type { Application as ApplicationInstance } from '#core/Application';
import type { BrowserPlatform as BrowserPlatformInstance } from '#platform/BrowserPlatform';
import type { PlatformListenerOptions, PlatformSubscription, PlatformWindowEventMap } from '#platform/PlatformAdapter';

// Retain the repository's complete Web Audio double, overriding only the native
// suspension/resume/statechange behavior this integration needs to observe.
const SetupAudioContext = globalThis.AudioContext;
class GestureAudioContext extends SetupAudioContext {
  public static readonly instances: GestureAudioContext[] = [];
  public static deferResume = false;
  public override state: AudioContextState = 'suspended';
  public resumeCalls = 0;
  private readonly events = new window.EventTarget();
  private readonly pending: Array<() => void> = [];

  public constructor() {
    super();
    GestureAudioContext.instances.push(this);
  }

  public override addEventListener(...args: Parameters<AudioContext['addEventListener']>): void {
    this.events.addEventListener(...args);
  }

  public override removeEventListener(...args: Parameters<AudioContext['removeEventListener']>): void {
    this.events.removeEventListener(...args);
  }

  public override dispatchEvent(event: Event): boolean {
    return this.events.dispatchEvent(event);
  }

  public override resume(): Promise<void> {
    this.resumeCalls++;

    if (GestureAudioContext.deferResume) {
      return new Promise(resolve => this.pending.push(resolve));
    }

    this.completeResume();

    return Promise.resolve();
  }

  public completeResume(): void {
    this.state = 'running';
    this.dispatchEvent(new Event('statechange'));

    for (const resolve of this.pending.splice(0)) {
      resolve();
    }
  }

  public interrupt(): void {
    this.state = 'suspended';
    this.dispatchEvent(new Event('statechange'));
  }
}

let Application: typeof import('#core/Application').Application;
let BrowserPlatform: typeof import('#platform/BrowserPlatform').BrowserPlatform;
let Keyboard: typeof import('#input/types').Keyboard;
let Time: typeof import('#core/units').Time;
let documentListeners: MockInstance<typeof document.addEventListener>;
const applications: ApplicationInstance[] = [];
const platforms: BrowserPlatformInstance[] = [];
const canvases: HTMLCanvasElement[] = [];
const listeners: Array<() => void> = [];

beforeEach(async () => {
  vi.resetModules();
  GestureAudioContext.instances.length = 0;
  GestureAudioContext.deferResume = false;
  vi.stubGlobal('AudioContext', GestureAudioContext);
  documentListeners = vi.spyOn(document, 'addEventListener');
  vi.spyOn(window, 'requestAnimationFrame').mockReturnValue(1);
  vi.spyOn(window, 'cancelAnimationFrame').mockImplementation(() => {});

  // Rendering is outside this test. Application, BrowserPlatform, InputSystem,
  // AudioSystem and the audio gesture machinery are all their real implementations.
  vi.doMock('#rendering/webgl2/WebGl2Backend', async () => {
    const { createRenderBackendDouble } = await import('../support/render-backend-double');
    const { Signal } = await import('#core/Signal');

    return {
      WebGl2Backend: vi.fn(function () {
        const backend = createRenderBackendDouble();
        const onContextLost = new Signal();
        const onContextRestored = new Signal();

        return {
          ...backend,
          onContextLost,
          onContextRestored,
          destroy(): void {
            backend.rendererRegistry.destroy();
            backend.renderTarget.destroy();
            backend.onRenderError.destroy();
            onContextLost.destroy();
            onContextRestored.destroy();
          },
        };
      }),
    };
  });
  ({ Application } = await import('#core/Application'));
  ({ BrowserPlatform } = await import('#platform/BrowserPlatform'));
  ({ Keyboard } = await import('#input/types'));
  ({ Time } = await import('#core/units'));
});

afterEach(async () => {
  for (const app of applications.splice(0)) {
    await app.destroy();
  }

  for (const remove of listeners.splice(0)) {
    remove();
  }

  for (const platform of platforms.splice(0)) {
    platform.destroy();
  }

  for (const canvas of canvases.splice(0)) {
    canvas.remove();
  }

  // Fresh-module tests must release their own document monitoring, including a
  // deliberately unsupported or never-unlocked context, before resetting modules.
  for (const [type, listener, options] of documentListeners.mock.calls) {
    document.removeEventListener(type, listener, options);
  }

  await Promise.resolve();
  vi.doUnmock('#rendering/webgl2/WebGl2Backend');
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.resetModules();
});

const createCanvas = (): HTMLCanvasElement => {
  const canvas = document.createElement('canvas');
  canvas.tabIndex = 0;
  document.body.append(canvas);
  canvases.push(canvas);

  return canvas;
};

const createApp = (canvas = createCanvas(), platform?: BrowserPlatformInstance): ApplicationInstance => {
  const app = new Application({
    hello: false,
    backend: { type: 'webgl2' },
    canvas: { element: canvas },
    ...(platform === undefined ? {} : { platform }),
  });
  applications.push(app);

  return app;
};

const key = (canvas: HTMLCanvasElement, type: 'keydown' | 'keyup', code = 'KeyD'): KeyboardEvent => {
  const event = new KeyboardEvent(type, { code, bubbles: true, cancelable: true });
  canvas.dispatchEvent(event);

  return event;
};

const flush = async (): Promise<void> => {
  await Promise.resolve();
  await Promise.resolve();
};

const watchWindowAfterInput = () => {
  const observer = vi.fn();
  window.addEventListener('keydown', observer, true);
  listeners.push(() => window.removeEventListener('keydown', observer, true));

  return observer;
};

const recordedPlatform = (canvas: HTMLCanvasElement) => {
  const registrations: Array<{ type: string; released: boolean }> = [];
  class RecordingPlatform extends BrowserPlatform {
    public override onWindowEvent<K extends keyof PlatformWindowEventMap>(
      type: K,
      listener: (event: PlatformWindowEventMap[K]) => void,
      options?: PlatformListenerOptions,
    ): PlatformSubscription {
      const release = super.onWindowEvent(type, listener, options);
      const record = { type, released: false };
      registrations.push(record);

      return () => {
        record.released = true;
        release();
      };
    }
  }
  const platform = new RecordingPlatform(canvas);
  platforms.push(platform);

  return { platform, registrations };
};

describe('Application keyboard audio gestures', () => {
  test('a captured first key unlocks audio without eager creation or weakening input consumption', async () => {
    const canvas = createCanvas();
    const app = createApp(canvas);
    const unlocked = vi.fn();
    const input = vi.fn();
    app.audio.onUnlock.add(unlocked);
    app.input.onStart(Keyboard.D, input);
    canvas.focus();
    const afterInput = watchWindowAfterInput();

    expect(GestureAudioContext.instances).toHaveLength(0);
    expect(app.audio.locked).toBe(true);
    const down = key(canvas, 'keydown');
    expect(down.defaultPrevented).toBe(true);
    expect(afterInput).not.toHaveBeenCalled();
    app.input.preFrame(Time.seconds(1 / 60));
    expect(input).toHaveBeenCalledTimes(1);
    await flush();
    expect(GestureAudioContext.instances).toHaveLength(1);
    expect(app.audio.locked).toBe(false);
    expect(unlocked).toHaveBeenCalledTimes(1);
    key(canvas, 'keyup');
  });

  test('the same captured key resumes after interruption without losing listener precedence', async () => {
    const canvas = createCanvas();
    const app = createApp(canvas);
    app.input.onStart(Keyboard.D, () => {});
    canvas.focus();
    const afterInput = watchWindowAfterInput();
    key(canvas, 'keydown');
    key(canvas, 'keyup');
    await flush();
    const context = GestureAudioContext.instances[0];
    expect(context).toBeDefined();
    context!.interrupt();
    app.audio.preFrame(Time.seconds(1 / 60));
    const unlockedAgain = vi.fn();
    app.audio.onUnlock.add(unlockedAgain);

    expect(app.audio.locked).toBe(true);
    expect(key(canvas, 'keydown').defaultPrevented).toBe(true);
    await flush();
    expect(app.audio.locked).toBe(false);
    expect(context!.resumeCalls).toBe(2);
    expect(unlockedAgain).toHaveBeenCalledTimes(1);
    expect(afterInput).not.toHaveBeenCalled();
  });

  test('an unbound key reaching both gesture paths dispatches readiness only once', async () => {
    GestureAudioContext.deferResume = true;
    const canvas = createCanvas();
    const app = createApp(canvas);
    const unlocked = vi.fn();
    app.audio.onUnlock.add(unlocked);
    canvas.focus();
    const afterInput = watchWindowAfterInput();
    expect(key(canvas, 'keydown', 'KeyU').defaultPrevented).toBe(false);
    expect(afterInput).toHaveBeenCalledTimes(1);
    const context = GestureAudioContext.instances[0];
    expect(context).toBeDefined();
    expect(app.audio.locked).toBe(true);
    expect(unlocked).not.toHaveBeenCalled();
    context!.completeResume();
    await flush();
    expect(GestureAudioContext.instances).toHaveLength(1);
    expect(app.audio.locked).toBe(false);
    expect(unlocked).toHaveBeenCalledTimes(1);
  });

  test('two applications share unlock, and destroying one does not block the surviving input owner', async () => {
    const firstCanvas = createCanvas();
    const secondCanvas = createCanvas();
    const first = createApp(firstCanvas);
    const second = createApp(secondCanvas);
    const firstUnlocked = vi.fn();
    const secondUnlocked = vi.fn();
    first.audio.onUnlock.add(firstUnlocked);
    second.audio.onUnlock.add(secondUnlocked);
    first.input.onStart(Keyboard.D, () => {});
    second.input.onStart(Keyboard.D, () => {});
    secondCanvas.focus();
    key(secondCanvas, 'keydown');
    key(secondCanvas, 'keyup');
    await flush();
    expect(GestureAudioContext.instances).toHaveLength(1);
    expect(firstUnlocked).toHaveBeenCalledTimes(1);
    expect(secondUnlocked).toHaveBeenCalledTimes(1);
    const context = GestureAudioContext.instances[0]!;
    context.interrupt();
    first.audio.preFrame(Time.seconds(1 / 60));
    second.audio.preFrame(Time.seconds(1 / 60));
    const removedOwner = vi.fn();
    const survivingOwner = vi.fn();
    first.audio.onUnlock.add(removedOwner);
    second.audio.onUnlock.add(survivingOwner);
    await first.destroy();
    secondCanvas.focus();
    expect(key(secondCanvas, 'keydown').defaultPrevented).toBe(true);
    await flush();
    expect(second.audio.locked).toBe(false);
    expect(removedOwner).not.toHaveBeenCalled();
    expect(survivingOwner).toHaveBeenCalledTimes(1);
  });

  test('destroy releases every application-owned window subscription on an injected platform', async () => {
    const canvas = createCanvas();
    const { platform, registrations } = recordedPlatform(canvas);
    const platformDestroy = vi.spyOn(platform, 'destroy');
    const app = createApp(canvas, platform);
    expect(registrations.some(entry => entry.type === 'keydown' && !entry.released)).toBe(true);
    await app.destroy();
    expect(platformDestroy).not.toHaveBeenCalled();
    expect(registrations.every(entry => entry.released)).toBe(true);
    expect(app.destroyOutcome?.status).toBe('completed');
    const stillUsable = vi.fn();
    const release = platform.onWindowEvent('keydown', stillUsable, { capture: true });
    key(canvas, 'keydown');
    expect(stillUsable).toHaveBeenCalledTimes(1);
    release();
  });

  test('construction rollback releases its window subscription while preserving the caller platform', () => {
    const canvas = createCanvas();
    const { platform, registrations } = recordedPlatform(canvas);
    const platformDestroy = vi.spyOn(platform, 'destroy');
    const failure = new Error('installer failed after input construction');
    expect(
      () =>
        new Application({
          hello: false,
          backend: { type: 'webgl2' },
          canvas: { element: canvas },
          platform,
          extensions: [
            {
              id: 'test.audio-gesture-rollback',
              install: () => {
                throw failure;
              },
            },
          ],
        }),
    ).toThrow(failure);
    expect(platformDestroy).not.toHaveBeenCalled();
    expect(registrations.length).toBeGreaterThan(0);
    expect(registrations.every(entry => entry.released)).toBe(true);
    expect(GestureAudioContext.instances).toHaveLength(0);
  });

  test('a destroyed AudioSystem ignores captured keys while native input still works', async () => {
    const canvas = createCanvas();
    const app = createApp(canvas);
    const input = vi.fn();
    app.input.onStart(Keyboard.D, input);
    app.audio.destroy();
    canvas.focus();
    expect(key(canvas, 'keydown').defaultPrevented).toBe(true);
    app.input.preFrame(Time.seconds(1 / 60));
    await flush();
    expect(input).toHaveBeenCalledTimes(1);
    expect(GestureAudioContext.instances).toHaveLength(0);
  });

  test('unsupported Web Audio does not interrupt captured native input', async () => {
    vi.resetModules();
    vi.stubGlobal('AudioContext', undefined);
    ({ Application } = await import('#core/Application'));
    const canvas = createCanvas();
    const app = createApp(canvas);
    const input = vi.fn();
    app.input.onStart(Keyboard.D, input);
    canvas.focus();
    expect(key(canvas, 'keydown').defaultPrevented).toBe(true);
    app.input.preFrame(Time.seconds(1 / 60));
    await flush();
    expect(input).toHaveBeenCalledTimes(1);
    expect(app.audio.locked).toBe(true);
    expect(GestureAudioContext.instances).toHaveLength(0);
  });
});
