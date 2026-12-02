import type { Application } from '#core/Application';
import { logger } from '#core/Logger';
import { Signal } from '#core/Signal';
import { ActionMap } from '#input/actions/ActionMap';
import { ButtonAction } from '#input/actions/ButtonAction';
import { GamepadButton } from '#input/GamepadButton';
import type { BrowserGamepad } from '#input/gamepadDefinitions';
import type { InputCapture } from '#input/InputCapture';
import { InputSystem } from '#input/InputSystem';
import { InputTickClock } from '#input/InputTickClock';
import { Pointer } from '#input/Pointer';
import { Keyboard, PointerButton } from '#input/types';
import { BrowserPlatform } from '#platform/BrowserPlatform';
import { OffscreenPlatform } from '#platform/OffscreenPlatform';
import type { PlatformEventData, PlatformKeyboardEvent, PlatformPointerEvent } from '#platform/PlatformAdapter';
import type { RenderSurface } from '#platform/RenderSurface';
import { Container } from '#rendering/Container';

import { TimingControls } from '../../examples/guides/keyboard-and-actions/capture-timing';

const origin = 1_700_000_000_000;
const leftChannel: number = Keyboard.Left;
const cleanups: Array<() => void> = [];

const setup = (focused = true) => {
  const platform = new OffscreenPlatform({ width: 800, height: 600 } as RenderSurface);
  const now = vi.spyOn(platform, 'now').mockReturnValue(200);

  Object.defineProperty(platform, 'timeOrigin', { configurable: true, value: origin });
  platform.setSurfaceFocused(focused);

  const clock = new InputTickClock();
  const onError = new Signal<[Error]>();
  const fields = {
    platform,
    width: 800,
    height: 600,
    options: {},
    _inputTickClock: clock,
    onError,
    input: null as unknown as InputSystem,
    scenes: { paused: false },
    _backingStoreToLogical: (x: number, y: number) => ({ x, y }),
  };
  const app = fields as unknown as Application;
  const input = new InputSystem(app);
  fields.input = input;

  cleanups.push(() => {
    input.destroy();
    platform.destroy();
    onError.destroy();
  });

  const key = (type: 'keydown' | 'keyup', data: Partial<PlatformEventData<PlatformKeyboardEvent>> = {}): void => {
    platform.emitWindowEvent(type, { code: 'Space', repeat: false, ...data });
  };

  const frame = (): void => {
    input.preFrame(0 as never);
    input._finishInteractionFrame();
  };

  return { app, input, platform, now, clock, onError, key, frame };
};

afterEach(() => {
  for (const cleanup of cleanups.splice(0)) {
    cleanup();
  }

  vi.restoreAllMocks();
});

const pointerEvent = (overrides: Partial<PlatformEventData<PlatformPointerEvent>> = {}): PlatformEventData<PlatformPointerEvent> => ({
  pointerId: 7,
  pointerType: 'mouse',
  clientX: 80,
  clientY: 120,
  width: 1,
  height: 1,
  tiltX: 0,
  tiltY: 0,
  twist: 0,
  pressure: 0,
  buttons: 0,
  isPrimary: true,
  timeStamp: 150,
  ...overrides,
});

const nativePad = (value: number): BrowserGamepad =>
  ({
    id: 'Vendor: 045e Product: 0b13',
    index: 0,
    connected: true,
    mapping: 'standard',
    timestamp: 100,
    axes: [0, 0, 0, 0],
    buttons: Array.from({ length: 17 }, (_, i) => ({ value: i === 0 ? value : 0, pressed: i === 0 && value > 0, touched: false })),
    vibrationActuator: null,
  }) as unknown as BrowserGamepad;

describe('accepted input capture', () => {
  test('preserves capture and receipt time before frame delivery without consuming fixed input', () => {
    const { input, platform, now, key, frame, clock } = setup();
    const controls = input.attach(new ActionMap({ jump: new ButtonAction(Keyboard.Space) }));
    const captures: InputCapture[] = [];
    const delivered: number[] = [];

    input.onCapture.add(capture => captures.push(capture));
    input.onKeyDown.add(() => delivered.push(platform.now()));
    key('keydown', { timeStamp: 25 });

    expect(captures).toHaveLength(1);
    expect(captures[0]).toMatchObject({
      sequence: 1,
      channels: [{ channel: Keyboard.Space, value: 1 }],
      device: 'keyboard',
      capturedAt: 25,
      receivedAt: 200,
      timestampSource: 'platform',
      synthetic: false,
    });
    expect(delivered).toEqual([]);
    expect(controls.jump.pressed).toBe(false);
    expect(controls.jump.tick.pressCount).toBe(0);

    now.mockReturnValue(400);
    frame();

    expect(delivered).toEqual([400]);
    expect(controls.jump.pressed).toBe(true);
    expect(controls.jump.tick.pressCount).toBe(0);

    clock.open();
    expect(controls.jump.tick.pressCount).toBe(1);
    clock.close();
    clock.open();
    expect(controls.jump.tick.pressCount).toBe(0);
    clock.close();
    expect(captures[0].receivedAt).toBe(200);
    expect(captures[0].capturedAt).toBe(25);
  });

  test('reports accepted changes only, with atomic modifiers and synthetic focus releases', () => {
    const { input, platform, key, now, frame } = setup(false);
    const captures: InputCapture[] = [];

    input.onCapture.add(capture => captures.push(capture));
    key('keydown', { timeStamp: 10 });
    platform.emitSurfaceEvent('focus', {});
    key('keydown', { code: 'Unidentified', timeStamp: 11 });
    key('keydown', { code: 'ShiftLeft', timeStamp: 12 });
    key('keydown', { code: 'ShiftLeft', timeStamp: 13, repeat: true });
    key('keydown', { code: 'ShiftLeft', timeStamp: 14 });

    expect(captures).toHaveLength(1);
    expect(captures[0].channels).toEqual(
      expect.arrayContaining([
        { channel: Keyboard.Shift, value: 1 },
        { channel: Keyboard.ShiftLeft, value: 1 },
      ]),
    );
    expect(captures[0].channels).toHaveLength(2);

    now.mockReturnValue(250);
    platform.emitWindowEvent('blur', {});
    key('keyup', { code: 'ShiftLeft', timeStamp: 240 });
    frame();

    expect(captures).toHaveLength(2);
    expect(captures[1]).toMatchObject({ sequence: 2, capturedAt: 250, receivedAt: 250, timestampSource: 'observed', synthetic: true });
    expect(captures[1].channels).toEqual(
      expect.arrayContaining([
        { channel: Keyboard.Shift, value: 0 },
        { channel: Keyboard.ShiftLeft, value: 0 },
      ]),
    );
  });

  describe('focus transition capture', () => {
    test.each(['surface', 'window', 'inferred text'] as const)(
      'publishes %s focus loss before a synthetic capture observer refocuses',
      route => {
        const { input, platform, key } = setup();
        const notifications: Array<{ focused: boolean; actual: boolean }> = [];
        const captures: InputCapture[] = [];

        input.onCanvasFocusChange.add(focused => notifications.push({ focused, actual: input.canvasFocused }));
        input.onCapture.add(capture => {
          captures.push(capture);

          if (capture.synthetic) {
            platform.setSurfaceFocused(true);
            platform.emitSurfaceEvent('focus', {});
          }
        });
        key('keydown');
        platform.setSurfaceFocused(false);

        if (route === 'inferred text') {
          let textFocused = true;

          Object.defineProperty(platform, 'textInputFocused', { get: () => textFocused });
          platform.emitSurfaceEvent('blur', {});
          expect(input.canvasFocused).toBe(true);
          expect(notifications).toEqual([]);
          textFocused = false;
          // The next keyboard event discovers that focus left the transport.
          key('keydown', { code: 'Unidentified' });
        } else if (route === 'surface') {
          platform.emitSurfaceEvent('blur', {});
        } else {
          platform.emitWindowEvent('blur', {});
        }

        expect(notifications).toEqual([
          { focused: false, actual: false },
          { focused: true, actual: true },
        ]);
        expect(input.canvasFocused).toBe(true);
        expect(captures.map(capture => capture.sequence)).toEqual([1, 2]);
        expect(captures[1]).toMatchObject({ synthetic: true, channels: [{ channel: Keyboard.Space, value: 0 }] });
      },
    );

    test('journals the release before input raised by a native focus listener', () => {
      const { input, platform, key, frame, clock, now } = setup();
      const controls = input.attach(new ActionMap({ space: new ButtonAction(Keyboard.Space), confirm: new ButtonAction(Keyboard.Enter) }));
      const captures: InputCapture[] = [];
      const trace: string[] = [];
      const keys: Array<readonly [string, number]> = [];

      input.onCapture.add(capture => {
        captures.push(capture);
        trace.push(`capture:${capture.sequence}`);
      });
      input.onCanvasFocusChange.add(focused => {
        trace.push(`focus:${focused}`);

        if (!focused) {
          now.mockReturnValue(250);
          platform.setSurfaceFocused(true);
          platform.emitSurfaceEvent('focus', {});
          key('keydown', { code: 'Enter' });
        }
      });
      input.onKeyDown.add(channel => keys.push(['down', channel]));
      input.onKeyUp.add(channel => keys.push(['up', channel]));
      key('keydown');
      platform.setSurfaceFocused(false);
      platform.emitSurfaceEvent('blur', {});

      expect(trace).toEqual(['capture:1', 'focus:false', 'focus:true', 'capture:2', 'capture:3']);
      expect(captures.map(capture => capture.channels)).toEqual([
        [{ channel: Keyboard.Space, value: 1 }],
        [{ channel: Keyboard.Space, value: 0 }],
        [{ channel: Keyboard.Enter, value: 1 }],
      ]);
      expect(captures.map(capture => capture.synthetic)).toEqual([false, true, false]);
      expect(captures.map(capture => capture.receivedAt)).toEqual([200, 200, 250]);
      frame();
      expect(keys).toEqual([
        ['down', Keyboard.Space],
        ['up', Keyboard.Space],
        ['down', Keyboard.Enter],
      ]);
      expect(controls.space.active).toBe(false);
      expect(controls.confirm.active).toBe(true);
      clock.open();
      expect(controls.space.tick.pressCount).toBe(1);
      expect(controls.space.tick.releaseCount).toBe(1);
      expect(controls.confirm.tick.pressCount).toBe(1);
      clock.close();
    });

    test('flushes deferred captures after a throwing focus listener and continues with later input', () => {
      const { input, platform, key, onError } = setup();
      const failure = new Error('focus listener failed');
      const errors: Error[] = [];
      const notifications: boolean[] = [];
      const captures: InputCapture[] = [];

      vi.spyOn(logger, 'error').mockImplementation(() => {});
      onError.add(error => errors.push(error));
      input.onCanvasFocusChange.add(focused => {
        if (!focused) {
          throw failure;
        }
      });
      input.onCanvasFocusChange.add(focused => notifications.push(focused));
      input.onCapture.add(capture => {
        captures.push(capture);

        if (capture.synthetic) {
          platform.setSurfaceFocused(true);
          platform.emitSurfaceEvent('focus', {});
        }
      });
      key('keydown');
      platform.setSurfaceFocused(false);

      expect(() => platform.emitWindowEvent('blur', {})).not.toThrow();
      expect(errors).toEqual([failure]);
      expect(notifications).toEqual([false, true]);
      key('keydown', { code: 'Enter' });
      expect(captures.map(capture => capture.sequence)).toEqual([1, 2, 3]);
    });

    test('finishes focus publication before destruction from a synthetic capture observer', () => {
      const { input, platform, key } = setup();
      const notifications: boolean[] = [];
      const first: number[] = [];
      const later: number[] = [];

      input.onCanvasFocusChange.add(focused => notifications.push(focused));
      input.onCapture.add(capture => {
        first.push(capture.sequence);

        if (capture.synthetic) {
          input.destroy();
        }
      });
      input.onCapture.add(capture => later.push(capture.sequence));
      key('keydown');
      platform.setSurfaceFocused(false);

      expect(() => platform.emitSurfaceEvent('blur', {})).not.toThrow();
      expect(notifications).toEqual([false]);
      expect(input.canvasFocused).toBe(false);
      expect(first).toEqual([1, 2]);
      expect(later).toEqual([1]);
      expect(input.onCapture.count).toBe(0);
      key('keydown', { code: 'Enter' });
      expect(first).toEqual([1, 2]);
    });
  });

  test.each([
    ['relative', { timeStamp: 50 }, 50, 'platform'],
    ['epoch', { timeStamp: origin + 50 }, 50, 'platform'],
    ['forwarded realm', { timeStamp: 25, timeOrigin: origin + 50 }, 75, 'platform'],
    ['zero', { timeStamp: 0 }, 0, 'platform'],
    ['missing', {}, 200, 'observed'],
    ['negative', { timeStamp: -1 }, 200, 'observed'],
    ['not finite', { timeStamp: Number.POSITIVE_INFINITY }, 200, 'observed'],
    ['NaN', { timeStamp: Number.NaN }, 200, 'observed'],
    ['future', { timeStamp: 201 }, 200, 'observed'],
    ['future epoch', { timeStamp: origin + 201 }, 200, 'observed'],
    ['invalid origin', { timeStamp: 25, timeOrigin: Number.NaN }, 200, 'observed'],
    ['earlier realm', { timeStamp: 25, timeOrigin: origin - 50 }, 200, 'observed'],
  ] as const)('normalizes %s timestamps without changing receipt time', (_name, metadata, capturedAt, timestampSource) => {
    const { input, key } = setup();
    const captures: InputCapture[] = [];

    input.onCapture.add(capture => captures.push(capture));
    key('keydown', metadata);

    expect(captures[0]).toMatchObject({ capturedAt, receivedAt: 200, timestampSource });
  });

  test('does not infer an epoch or forwarded timeline for an adapter without an epoch origin', () => {
    const { input, platform, key } = setup();
    const captures: InputCapture[] = [];

    Object.defineProperty(platform, 'timeOrigin', { value: undefined });
    input.onCapture.add(capture => captures.push(capture));
    key('keydown', { timeStamp: origin + 20 });
    key('keyup', { timeStamp: 20, timeOrigin: origin });

    expect(captures.map(capture => [capture.capturedAt, capture.timestampSource])).toEqual([
      [200, 'observed'],
      [200, 'observed'],
    ]);
  });

  test('keeps global sequence order across subframe events and subsequent frames', () => {
    const { input, platform, key, frame } = setup();
    const captures: InputCapture[] = [];

    input.onCapture.add(capture => captures.push(capture));
    key('keydown', { timeStamp: 40 });
    platform.emitSurfaceEvent('pointerover', pointerEvent());
    key('keyup', { timeStamp: 30 });
    frame();
    key('keydown', { timeStamp: 45 });

    expect(captures.map(capture => capture.sequence)).toEqual([1, 2, 3, 4]);
    expect(captures.map(capture => capture.device)).toEqual(['keyboard', 'pointer', 'keyboard', 'keyboard']);
    expect(captures.map(capture => capture.capturedAt)).toEqual([40, 150, 30, 45]);
  });

  test.each(['mouse', 'touch', 'pen'])('keeps %s pointer changes atomic and independent of later movement', pointerType => {
    const { input, platform, frame } = setup();
    const captures: InputCapture[] = [];

    input.onCapture.add(capture => captures.push(capture));
    platform.emitSurfaceEvent('pointerover', pointerEvent({ pointerType }));
    platform.emitSurfaceEvent('pointerdown', pointerEvent({ pointerType, pressure: 0.5, buttons: 1, timeStamp: 155 }));
    const down = captures[1];
    const retained = structuredClone(down);
    platform.emitSurfaceEvent('pointermove', pointerEvent({ pointerType, clientX: 400, pressure: 0.5, buttons: 1, timeStamp: 160 }));
    platform.emitSurfaceEvent('pointercancel', pointerEvent({ pointerType, timeStamp: 165 }));
    frame();

    expect(captures).toHaveLength(4);
    expect(down).toMatchObject(retained);
    expect(down.channels).toEqual(expect.arrayContaining([{ channel: PointerButton.Primary, value: 1 }]));
    expect(captures[2].channels).toEqual(expect.arrayContaining([{ channel: Pointer.X, value: 0.5 }]));
    expect(captures[3].capturedAt).toBe(165);
  });

  test('observes analog changes without adding native gamepad press edges', () => {
    const { input, platform, frame } = setup();
    const captures: InputCapture[] = [];
    const downs: number[] = [];
    const ups: number[] = [];

    input.onCapture.add(capture => captures.push(capture));
    input.gamepads[0].onButtonDown.add((button, value) => {
      if (button.channel === GamepadButton.South) {
        downs.push(value);
      }
    });
    input.gamepads[0].onButtonUp.add((button, value) => {
      if (button.channel === GamepadButton.South) {
        ups.push(value);
      }
    });

    for (const value of [0, 0.4, 0.7, 0.7, 0]) {
      platform.setGamepads([nativePad(value)]);
      frame();
    }

    expect(captures).toHaveLength(3);
    expect(captures.map(capture => capture.channels[0].value)).toEqual([Math.fround(0.4), Math.fround(0.7), 0]);
    expect(
      captures.every(
        capture => capture.device === 'gamepad' && capture.timestampSource === 'observed' && capture.capturedAt === capture.receivedAt,
      ),
    ).toBe(true);
    expect(downs).toEqual([0.4]);
    expect(ups).toEqual([0]);
  });

  test('finishes native journaling before callbacks and keeps nested capture delivery ordered for every observer', () => {
    const { input, key, frame } = setup();
    const first: number[] = [];
    const second: number[] = [];
    const native: string[] = [];

    input.onCapture.add(capture => {
      first.push(capture.sequence);

      if (capture.channels[0].value === 1) {
        key('keyup', { timeStamp: 180 });
      }
    });
    input.onCapture.add(capture => second.push(capture.sequence));
    input.onKeyDown.add(() => native.push('down'));
    input.onKeyUp.add(() => native.push('up'));
    key('keydown', { timeStamp: 170 });
    frame();

    expect(first).toEqual([1, 2]);
    expect(second).toEqual([1, 2]);
    expect(native).toEqual(['down', 'up']);
  });

  test('isolates throwing capture listeners while preserving the original native input', () => {
    const { input, key, onError, frame } = setup();
    const errors: Error[] = [];
    const observed: number[] = [];
    const native: number[] = [];
    const failure = new Error('capture observer failed');

    vi.spyOn(logger, 'error').mockImplementation(() => {});
    onError.add(error => errors.push(error));
    input.onCapture.add(() => {
      throw failure;
    });
    input.onCapture.add(capture => observed.push(capture.sequence));
    input.onKeyDown.add(channel => native.push(channel));

    expect(() => key('keydown')).not.toThrow();
    expect(errors).toEqual([failure]);
    frame();
    expect(observed).toEqual([1]);
    expect(native).toEqual([Keyboard.Space]);
  });

  test('finishes native text editing before an observer can inject another key transition', () => {
    const { input, key } = setup();
    const shifts: boolean[] = [];
    const owner = new Container();

    cleanups.push(() => owner.destroy());
    input._textEditKeyCapture = {
      owner,
      mode: channel => (channel === leftChannel ? 'edit' : null),
      handle: (_channel, shift) => shifts.push(shift),
    };
    input.onCapture.add(capture => {
      if (capture.channels.some(change => change.channel === leftChannel && change.value === 1)) {
        key('keyup', { code: 'ShiftLeft' });
      }
    });

    key('keydown', { code: 'ShiftLeft' });
    key('keydown', { code: 'ArrowLeft' });

    expect(shifts).toEqual([true]);
  });

  test('keeps capture order when a native text model callback raises more input', () => {
    const { input, key, frame } = setup();
    const order: string[] = [];
    const owner = new Container();

    cleanups.push(() => owner.destroy());
    input._textEditKeyCapture = {
      owner,
      mode: channel => (channel === leftChannel ? 'edit' : null),
      handle: () => {
        order.push('edit');
        key('keyup', { code: 'ArrowLeft' });
      },
    };
    input.onCapture.add(capture => order.push(`capture:${capture.sequence}`));
    input.onKeyDown.add(() => order.push('down'));
    input.onKeyUp.add(() => order.push('up'));
    key('keydown', { code: 'ArrowLeft' });
    frame();

    expect(order).toEqual(['edit', 'capture:1', 'capture:2', 'down', 'up']);
  });

  test('does not send the original key into a text transport focused by its capture observer', () => {
    const { input, key } = setup();
    const edits: number[] = [];
    const owner = new Container();

    cleanups.push(() => owner.destroy());
    input.onCapture.add(() => {
      input._textEditKeyCapture = { owner, mode: () => 'edit', handle: channel => edits.push(channel) };
    });
    key('keydown', { code: 'ArrowLeft' });

    expect(edits).toEqual([]);
  });

  test('keeps gamepad capture failures in the existing frame error window', () => {
    const { input, platform, frame } = setup();
    const presses: number[] = [];
    const failure = new Error('poll observer failed');

    input.onCapture.add(() => {
      throw failure;
    });
    input.gamepads[0].onButtonDown.add((_button, value) => presses.push(value));
    platform.setGamepads([nativePad(0.7)]);

    expect(frame).toThrow(failure);
    expect(presses).toEqual([0.7]);
    expect(frame).not.toThrow();
    expect(presses).toEqual([0.7]);
  });

  test('does not replay old captures to a new subscriber and stops observing on destruction', () => {
    const { input, key, now } = setup();
    const captures: InputCapture[] = [];

    key('keydown');
    const subscription = input.onCapture.subscribe(capture => captures.push(capture));
    expect(captures).toEqual([]);
    key('keyup');
    expect(captures.map(capture => capture.sequence)).toEqual([2]);
    subscription.destroy();
    now.mockClear();
    key('keydown');
    expect(now).not.toHaveBeenCalled();
    input.onCapture.add(capture => captures.push(capture));
    input.destroy();
    key('keyup');
    expect(captures).toHaveLength(1);
    expect(input.onCapture.count).toBe(0);
  });

  test('does not let a retained capture alias the native action journal', () => {
    const { input, key, frame } = setup();
    const controls = input.attach(new ActionMap({ jump: new ButtonAction(Keyboard.Space) }));
    const captures: InputCapture[] = [];

    input.onCapture.add(capture => captures.push(capture));
    key('keydown', { timeStamp: 100 });
    const retained = captures[0];
    (retained.channels[0] as { value: number }).value = 0;
    frame();

    expect(controls.jump.pressed).toBe(true);
    expect(controls.jump.active).toBe(true);
    key('keyup', { timeStamp: 120 });
    expect(captures[1].channels).not.toBe(retained.channels);
    expect(captures[1].channels[0]).not.toBe(retained.channels[0]);
  });

  test('does not read timestamp metadata or the capture clock without observers', () => {
    const { input, platform, now } = setup();
    const readStamp = vi.fn(() => 100);
    const event: PlatformKeyboardEvent = {
      code: 'Space',
      repeat: false,
      preventDefault: () => {},
      stopImmediatePropagation: () => {},
      get timeStamp() {
        return readStamp();
      },
    };
    const handlers: Array<(event: PlatformKeyboardEvent) => void> = [];

    input.destroy();
    vi.spyOn(platform, 'onWindowEvent').mockImplementation((type, listener) => {
      if (type === 'keydown') {
        handlers.push(listener as (event: PlatformKeyboardEvent) => void);
      }

      return () => {};
    });
    const other = new InputSystem({ platform, options: {} } as unknown as Application);
    cleanups.push(() => other.destroy());
    now.mockClear();
    handlers[0](event);

    expect(readStamp).not.toHaveBeenCalled();
    expect(now).not.toHaveBeenCalled();
  });

  test('uses the browser surface realm origin for native epoch timestamps', () => {
    const canvas = document.createElement('canvas');
    const platform = new BrowserPlatform(canvas);
    const input = new InputSystem({ platform, options: {} } as unknown as Application);
    const captures: InputCapture[] = [];

    cleanups.push(() => {
      input.destroy();
      platform.destroy();
    });
    vi.spyOn(platform, 'now').mockReturnValue(300);
    input.onCapture.add(capture => captures.push(capture));
    canvas.dispatchEvent(new FocusEvent('focus'));
    const event = new KeyboardEvent('keydown', { code: 'Space' });
    Object.defineProperty(event, 'timeStamp', { value: window.performance.timeOrigin + 100 });
    window.dispatchEvent(event);

    expect(captures[0]).toMatchObject({ capturedAt: 100, receivedAt: 300, timestampSource: 'platform' });
    expect(platform.timeOrigin).toBe(window.performance.timeOrigin);
  });

  test('the guide keeps one keyboard and one native pad scoring route with focus and teardown ownership', () => {
    const { app, input, platform, key, frame } = setup();
    const keyboardPresses: InputCapture[] = [];
    const padPresses: number[] = [];
    let enabled = false;
    const controls = new TimingControls(
      app,
      () => enabled,
      capture => keyboardPresses.push(capture),
      time => padPresses.push(time),
    );

    cleanups.push(() => controls.destroy());
    key('keydown');
    enabled = true;
    key('keydown', { repeat: true });
    platform.emitWindowEvent('blur', {});
    platform.emitSurfaceEvent('focus', {});
    key('keydown', { timeStamp: 75 });
    key('keydown', { repeat: true });
    key('keyup');

    for (const value of [0, 0.4, 0.7, 0.7, 0]) {
      platform.setGamepads([nativePad(value)]);
      frame();
    }

    expect(keyboardPresses).toHaveLength(1);
    expect(keyboardPresses[0].capturedAt).toBe(75);
    expect(padPresses).toEqual([200]);
    controls.destroy();
    key('keydown');
    platform.setGamepads([nativePad(0.7)]);
    frame();

    expect(keyboardPresses).toHaveLength(1);
    expect(padPresses).toEqual([200]);
    expect(input.onCapture.count).toBe(0);
  });
});
