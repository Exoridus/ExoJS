import type { Pointer } from '#input/Pointer';
import { registerPointerDragTermination } from '#input/pointerDragTermination';
import { Container } from '#rendering/Container';
import type { RenderNode } from '#rendering/RenderNode';
import { Scrollbar } from '#ui/Scrollbar';
import { Slider } from '#ui/Slider';
import { TextArea } from '#ui/TextArea';
import { TextInput } from '#ui/TextInput';
import type { UIWidgetState } from '#ui/theme';
import type { Widget } from '#ui/Widget';

import { frameDelta } from '../support/frame-delta';
import { createUIApp } from '../support/text-field-harness';

const controls = ['Slider', 'Scrollbar', 'TextInput', 'TextArea'] as const;
type ControlName = (typeof controls)[number];

interface PointerOptions {
  x?: number;
  y?: number;
  id?: number;
  buttons?: number;
  button?: number;
}

const canvases: HTMLCanvasElement[] = [];

afterEach(() => {
  for (const canvas of canvases.splice(0)) {
    canvas.remove();
  }
});

/** Use real DOM input and both native journals; synthetic node signals miss this ordering. */
const createHarness = (name: ControlName, suppliedSlider?: Slider) => {
  const { scene, im } = createUIApp(null, true);
  const app = scene.app;
  const canvas = app.canvas as HTMLCanvasElement;

  canvas.width = 800;
  canvas.height = 600;
  canvas.tabIndex = 0;
  document.body.append(canvas);
  canvases.push(canvas);
  vi.spyOn(canvas, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 0, 800, 600));
  Object.assign(app, { _backingStoreToLogical: (x: number, y: number) => ({ x, y }) });

  let widget: Widget;
  let target: RenderNode;
  let read: () => number | string;

  if (name === 'Slider') {
    const slider = suppliedSlider ?? new Slider({ width: 200, height: 24 });

    widget = slider;
    target = slider;
    read = () => slider.value;
  } else if (name === 'Scrollbar') {
    const bar = new Scrollbar({ orientation: 'horizontal', thickness: 24 }).setLength(200);

    bar.setRange(100, 400);
    widget = bar;
    target = bar.thumbNode;
    read = () => bar.offset;
  } else {
    const Field = name === 'TextInput' ? TextInput : TextArea;
    const field = new Field({ width: 200, height: 40, value: 'abcdefghijklmno' });

    widget = field;
    target = field;
    read = () => `${field.selectionStart}:${field.selectionEnd}`;
  }

  scene.ui.addChild(widget);

  const listeners = (): number[] => [app.input.onPointerMove.count, app.input.onPointerUp.count, app.input.onPointerCancel.count];
  const idleListeners = listeners();

  const fire = (type: string, options: PointerOptions = {}): void => {
    const { x = 20, y = 12, id = 1, buttons = type === 'pointerdown' ? 1 : 0 } = options;

    canvas.dispatchEvent(
      new PointerEvent(type, {
        bubbles: true,
        pointerId: id,
        pointerType: 'mouse',
        isPrimary: id === 1,
        clientX: x,
        clientY: y,
        button: options.button ?? (type === 'pointerdown' || type === 'pointerup' ? 0 : -1),
        buttons,
      }),
    );
  };

  const frame = (): void => {
    app.input.preFrame(frameDelta);
    im.preFrame(frameDelta);
  };

  const expectStopped = (): void => {
    expect(listeners()).toEqual(idleListeners);

    if (widget instanceof Slider) {
      expect(widget.dragging).toBe(false);
    }
  };

  fire('pointerover');

  return { app, scene, im, widget, target, read, fire, frame, listeners, idleListeners, expectStopped };
};

describe.each(controls)('%s native drag termination', name => {
  test.each([
    { label: 'release inside', type: 'pointerup', x: 20, y: 12, buttons: 0 },
    { label: 'release outside', type: 'pointerup', x: 500, y: 300, buttons: 0 },
    { label: 'cancellation with a nonzero button mask', type: 'pointercancel', x: 500, y: 300, buttons: 1 },
    { label: 'surface exit with a nonzero button mask', type: 'pointerleave', x: 900, y: 300, buttons: 1 },
  ])('ends a same-flush $label', ({ type, x, y, buttons }) => {
    const h = createHarness(name);

    h.fire('pointerdown');
    h.fire(type, { x, y, buttons });
    h.frame();
    h.expectStopped();
    const stopped = h.read();

    h.fire('pointerover');
    h.fire('pointermove', { x: 150 });
    h.frame();
    expect(h.read()).toBe(stopped);
  });

  test('does not retain an old drag when the same flush ends with a press elsewhere', () => {
    const h = createHarness(name);
    const presses: Pointer[] = [];

    h.app.input.onPointerDown.add(pointer => presses.push(pointer));

    h.fire('pointerdown');
    h.fire('pointerup', { x: 500, y: 300 });
    h.fire('pointerdown', { x: 500, y: 300 });
    h.frame();
    expect(presses.at(-1)?.buttons).toBe(1);
    h.expectStopped();
    const stopped = h.read();

    h.fire('pointermove', { x: 150, buttons: 1 });
    h.frame();
    expect(h.read()).toBe(stopped);
  });

  test.each(['pointerup', 'pointercancel', 'pointerleave'])('preserves a later press after %s in the same flush', type => {
    const h = createHarness(name);

    h.fire('pointerdown');
    h.fire(type);
    h.fire('pointerover', { x: 35 });
    h.fire('pointerdown', { x: 35 });
    h.frame();
    expect(h.listeners()).toEqual(h.idleListeners.map(count => count + 1));
    const held = h.read();

    h.fire('pointermove', { x: 150, buttons: 1 });
    h.frame();
    expect(h.read()).not.toBe(held);
    h.fire('pointerup', { x: 500, y: 300 });
    h.frame();
    h.expectStopped();
  });

  test('ignores another pointer release and keeps existing global release ordering', () => {
    const h = createHarness(name);

    h.fire('pointerdown');
    h.frame();
    h.fire('pointerover', { id: 2 });
    h.fire('pointerup', { id: 2 });
    h.frame();
    expect(h.listeners()).toEqual(h.idleListeners.map(count => count + 1));
    const held = h.read();

    h.fire('pointerup', { x: 500, y: 300 });
    h.fire('pointermove', { x: 150 });
    h.frame();
    h.expectStopped();
    expect(h.read()).toBe(held);
  });

  test.each(['pointerdown', 'pointerup'])('fails closed without replacing a throwing %s handler', type => {
    const h = createHarness(name);
    const failure = new Error('node listener failure');
    const signal = type === 'pointerdown' ? h.target.onPointerDown : h.target.onPointerUp;

    signal.add(() => {
      throw failure;
    });
    h.fire('pointerdown');
    h.fire('pointerup');
    expect(h.frame).toThrow(failure);
    h.expectStopped();
    const stopped = h.read();

    h.fire('pointermove', { x: 150 });
    h.frame();
    expect(h.read()).toBe(stopped);
  });

  test('cleans a failing new press after a same-flush cancellation removed the live pointer', () => {
    const h = createHarness(name);
    const failure = new Error('second press failure');
    let presses = 0;

    h.target.onPointerDown.add(() => {
      if (++presses === 2) {
        throw failure;
      }
    });
    h.fire('pointerdown');
    h.fire('pointercancel');
    h.fire('pointerdown', { x: 35 });
    expect(h.frame).toThrow(failure);
    h.expectStopped();
  });

  test('ends an existing drag when a scene gate discards its pending journal', () => {
    const h = createHarness(name);

    h.fire('pointerdown');
    h.frame();
    Object.assign(h.app.scenes, { _transitionGateOpen: true });
    h.fire('pointermove', { x: 100, buttons: 1 });
    h.frame();
    h.expectStopped();
    const stopped = h.read();

    Object.assign(h.app.scenes, { _transitionGateOpen: false });
    h.fire('pointermove', { x: 150 });
    h.frame();
    expect(h.read()).toBe(stopped);
  });

  test.each(['disable', 'detach', 'destroy'])('releases ownership when a press callback requests %s', operation => {
    const h = createHarness(name);

    h.target.onPointerDown.add(() => {
      if (operation === 'disable') {
        h.widget.enabled = false;
      } else if (operation === 'detach') {
        h.scene.ui.removeChild(h.widget);
      } else {
        h.widget.destroy();
      }
    });
    h.fire('pointerdown');
    h.frame();
    h.expectStopped();
    h.fire('pointerup', { x: 500, y: 300 });
    h.frame();
    h.expectStopped();
  });
});

test.each(['Slider', 'Scrollbar'] as const)('%s replaces the old pointer termination registration on retarget', name => {
  const h = createHarness(name);

  h.fire('pointerdown');
  h.fire('pointerover', { id: 2, x: 35 });
  h.fire('pointerdown', { id: 2, x: 35 });
  h.fire('pointerup', { id: 1, x: 500, y: 300 });
  h.frame();
  expect(h.listeners()).toEqual(h.idleListeners.map(count => count + 1));
  const held = h.read();

  h.fire('pointermove', { id: 2, x: 150, buttons: 1 });
  h.frame();
  expect(h.read()).not.toBe(held);
  h.fire('pointerup', { id: 2, x: 500, y: 300 });
  h.frame();
  h.expectStopped();
});

test('native widget release preserves public global/node dispatch order', () => {
  const h = createHarness('Slider');
  const order: string[] = [];

  h.app.input.onPointerUp.add(() => order.push('global-up'));
  h.target.onPointerDown.add(() => order.push('node-down'));
  h.target.onPointerUp.add(() => order.push('node-up'));
  h.fire('pointerdown');
  h.fire('pointerup');
  h.frame();
  expect(order).toEqual(['global-up', 'node-down', 'node-up']);
  expect((h.widget as Slider).dragging).toBe(false);
});

test('matching pointer IDs in different applications do not share drag ownership', () => {
  const first = createHarness('Slider');
  const second = createHarness('Slider');

  first.fire('pointerdown');
  second.fire('pointerdown');
  first.frame();
  second.frame();
  first.fire('pointerup');
  first.frame();
  first.expectStopped();
  expect((second.widget as Slider).dragging).toBe(true);
  second.fire('pointerup');
  second.frame();
  second.expectStopped();
});

test('destroying the interaction owner releases native widget drag listeners', () => {
  const h = createHarness('Slider');

  h.fire('pointerdown');
  h.frame();
  h.im.destroy();
  expect((h.widget as Slider).dragging).toBe(false);
  expect(h.listeners()).toEqual([0, 0, 0]);
  expect(() => h.im.destroy()).not.toThrow();
});

const createTwoSliderHarness = () => {
  const h = createHarness('Slider');
  const second = new Slider({ width: 200, height: 24 });

  second.x = 300;
  h.scene.ui.addChild(second);
  h.fire('pointerdown');
  h.fire('pointerover', { id: 2, x: 320 });
  h.fire('pointerdown', { id: 2, x: 320 });
  h.frame();
  expect((h.widget as Slider).dragging).toBe(true);
  expect(second.dragging).toBe(true);

  return { ...h, second };
};

test('destroy releases every pointer and clears hit-test state after a drag owner throws', () => {
  const h = createTwoSliderHarness();
  const world = new Container();

  world.interactive = true;
  h.scene.root.addChild(world);

  const state = h.im as unknown as { _livePointers: Map<number, Pointer> };
  const first = state._livePointers.get(1);
  const second = state._livePointers.get(2);

  if (first === undefined || second === undefined) {
    throw new Error('Both native drag pointers must be live before destroy');
  }

  const firstFailure = new Error('first drag termination failure');
  const laterFailure = new Error('later drag termination failure');
  const terminated: number[] = [];

  const end = (pointer: Pointer): void => {
    terminated.push(pointer.id);

    throw pointer.id === 1 ? firstFailure : laterFailure;
  };

  const unregisterFirst = registerPointerDragTermination(first, end);
  const unregisterSecond = registerPointerDragTermination(second, end);

  try {
    expect(h.im._getDebugQuadtree()).not.toBeNull();
    let caught: unknown;

    try {
      h.im.destroy();
    } catch (error) {
      caught = error;
    }

    expect(caught).toBe(firstFailure);
    expect(terminated).toEqual([1, 2]);
    expect((h.widget as Slider).dragging).toBe(false);
    expect(h.second.dragging).toBe(false);
    expect(h.listeners()).toEqual([0, 0, 0]);
    expect(state._livePointers.size).toBe(0);
    expect(h.im._getDebugQuadtree()).toBeNull();
    expect(() => h.im.destroy()).not.toThrow();
    expect(terminated).toEqual([1, 2]);
  } finally {
    unregisterFirst();
    unregisterSecond();
  }
});

test('gated cleanup surfaces its first failure after every pointer owner is released', () => {
  const h = createTwoSliderHarness();
  const firstFailure = new Error('first capture release failure');
  const laterFailure = new Error('later capture release failure');
  const released: number[] = [];
  const release = vi.spyOn(h.app.platform, 'releasePointer').mockImplementation(id => {
    released.push(id);

    throw id === 1 ? firstFailure : laterFailure;
  });

  try {
    Object.assign(h.app.scenes, { _transitionGateOpen: true });
    h.fire('pointermove', { x: 100, buttons: 1 });
    h.fire('pointermove', { id: 2, x: 400, buttons: 1 });
    let caught: unknown;

    try {
      h.frame();
    } catch (error) {
      caught = error;
    }

    expect(released).toEqual([1, 2]);
    h.expectStopped();
    expect(h.second.dragging).toBe(false);
    expect(caught).toBe(firstFailure);
  } finally {
    release.mockRestore();
  }
});

test.each(['pointerdown', 'pointerup'])('a %s dispatch failure remains primary after all pointer cleanup failures', type => {
  const h = createTwoSliderHarness();
  const dispatchFailure = new Error('original dispatch failure');
  const cleanupFailure = new Error('capture release failure');
  const released: number[] = [];
  const release = vi.spyOn(h.app.platform, 'releasePointer').mockImplementation(id => {
    released.push(id);

    throw cleanupFailure;
  });
  const signal = type === 'pointerdown' ? h.target.onPointerDown : h.target.onPointerUp;

  signal.add(() => {
    throw dispatchFailure;
  });

  try {
    h.fire(type);
    h.fire('pointermove', { id: 2, x: 400, buttons: 1 });
    let caught: unknown;

    try {
      h.frame();
    } catch (error) {
      caught = error;
    }

    expect(released).toEqual([1, 2]);
    h.expectStopped();
    expect(h.second.dragging).toBe(false);
    expect(caught).toBe(dispatchFailure);
  } finally {
    release.mockRestore();
  }
});

test.each(['gated', 'dispatch'] as const)('same-pointer cleanup failures preserve the first %s error', mode => {
  const releaseFailure = new Error('capture release failure');
  const widgetFailure = new Error('terminal skin refresh failure');
  const dispatchFailure = new Error('original node-down failure');
  const cleanupOrder: string[] = [];

  class TerminalFailureSlider extends Slider {
    public failTerminalRefresh = false;

    protected override _setSkinState(state: UIWidgetState): void {
      super._setSkinState(state);

      if (this.failTerminalRefresh && !this.dragging) {
        cleanupOrder.push('widget');

        throw widgetFailure;
      }
    }
  }

  const slider = new TerminalFailureSlider({ width: 200, height: 24 });
  const h = createHarness('Slider', slider);

  h.fire('pointerdown');
  h.frame();
  slider.failTerminalRefresh = true;
  const release = vi.spyOn(h.app.platform, 'releasePointer').mockImplementation(() => {
    cleanupOrder.push('release');

    throw releaseFailure;
  });

  try {
    if (mode === 'gated') {
      Object.assign(h.app.scenes, { _transitionGateOpen: true });
      h.fire('pointermove', { x: 100, buttons: 1 });
    } else {
      slider.onPointerDown.add(() => {
        throw dispatchFailure;
      });
      h.fire('pointerdown');
    }

    let caught: unknown;

    try {
      h.frame();
    } catch (error) {
      caught = error;
    }

    expect(cleanupOrder).toEqual(['release', 'widget']);
    h.expectStopped();
    expect(caught).toBe(mode === 'gated' ? releaseFailure : dispatchFailure);
  } finally {
    slider.failTerminalRefresh = false;
    release.mockRestore();
  }
});
