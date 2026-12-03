import type { MockInstance } from 'vitest';

import { AudioBus } from '#audio/AudioBus';
import { getAudioContext } from '#audio/audioContext';
import { AudioEffect } from '#audio/AudioEffect';
import { Signal } from '#core/Signal';
import { Time } from '#core/units';

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

interface MockGainNode {
  connect: MockInstance;
  disconnect: MockInstance;
  gain: {
    setTargetAtTime: MockInstance;
    cancelScheduledValues: MockInstance;
    cancelAndHoldAtTime?: MockInstance;
    setValueAtTime: MockInstance;
    linearRampToValueAtTime: MockInstance;
    value: number;
  };
}

interface MockPannerNode {
  connect: MockInstance;
  disconnect: MockInstance;
  pan: {
    setTargetAtTime: MockInstance;
    value: number;
  };
}

const createMockGainNode = (): MockGainNode => ({
  connect: vi.fn(),
  disconnect: vi.fn(),
  gain: {
    setTargetAtTime: vi.fn(),
    cancelScheduledValues: vi.fn(),
    setValueAtTime: vi.fn(),
    linearRampToValueAtTime: vi.fn(),
    value: 1,
  },
});

const createMockPannerNode = (): MockPannerNode => ({
  connect: vi.fn(),
  disconnect: vi.fn(),
  pan: {
    setTargetAtTime: vi.fn(),
    value: 0,
  },
});

interface BusSpy {
  inputNode: MockGainNode;
  panNode: MockPannerNode;
  outputNode: MockGainNode;
  restore: () => void;
}

const spyOnBusCreation = (): BusSpy => {
  const inputNode = createMockGainNode();
  const panNode = createMockPannerNode();
  const outputNode = createMockGainNode();

  const ctx = getAudioContext() as AudioContext & {
    createGain: () => GainNode;
    createStereoPanner: () => StereoPannerNode;
  };

  let gainCallCount = 0;
  const gainSpy = vi.spyOn(ctx, 'createGain').mockImplementation(() => {
    gainCallCount++;

    return (gainCallCount % 2 === 1 ? inputNode : outputNode) as unknown as GainNode;
  });
  const pannerSpy = vi.spyOn(ctx, 'createStereoPanner').mockReturnValue(panNode as unknown as StereoPannerNode);

  return {
    inputNode,
    panNode,
    outputNode,
    restore: () => {
      gainSpy.mockRestore();
      pannerSpy.mockRestore();
    },
  };
};

// A minimal concrete AudioEffect for testing.
class StubFilter extends AudioEffect {
  public readonly inputNode: AudioNode;
  public readonly outputNode: AudioNode;
  public destroyed = false;

  public constructor() {
    super();
    const ctx = getAudioContext();
    this.inputNode = ctx.createGain();
    this.outputNode = ctx.createGain();
    this._deferSetup(() => undefined);
  }

  public override destroy(): void {
    this.destroyed = true;
  }
}

/**
 * An effect built from more than one node, like every wet/dry effect in
 * `@codexo/exojs-audio-fx`: the edges leaving `inputNode` are the effect's own
 * internal wiring, not something the bus created.
 */
class WiredFilter extends AudioEffect {
  public readonly inputNode: AudioNode;
  public readonly outputNode: AudioNode;
  public destroyed = false;

  /** Records whether anything cut the edges leaving this effect's input. */
  public readonly inputDisconnect: MockInstance;
  public readonly outputDisconnect: MockInstance;

  public constructor() {
    super();
    const ctx = getAudioContext();
    this.inputNode = ctx.createGain();
    this.outputNode = ctx.createGain();
    this.inputNode.connect(this.outputNode);
    this.inputDisconnect = vi.spyOn(this.inputNode, 'disconnect');
    this.outputDisconnect = vi.spyOn(this.outputNode, 'disconnect');
    this._deferSetup(() => undefined);
  }

  public override destroy(): void {
    this.destroyed = true;
  }
}

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

describe('AudioBus', () => {
  afterEach(() => {
    vi.restoreAllMocks();
    vi.useRealTimers();
  });

  // 1. Basic construction
  test('constructs without throwing given valid options', () => {
    expect(() => new AudioBus('foo', { volume: 0.5, muted: false, pan: 0.3 })).not.toThrow();
  });

  // 2. Name validation
  test('throws when name is empty string', () => {
    expect(() => new AudioBus('')).toThrow('AudioBus requires a non-empty string name.');
  });

  test('throws when name is non-string', () => {
    expect(() => new AudioBus(null as unknown as string)).toThrow('AudioBus requires a non-empty string name.');
  });

  // 3. Volume clamping
  test('volume is clamped to [0, 2]', () => {
    const bus = new AudioBus('vol-clamp');
    bus.volume = 5;
    expect(bus.volume).toBe(2);
    bus.volume = -1;
    expect(bus.volume).toBe(0);
    bus.volume = 1;
    expect(bus.volume).toBe(1);
  });

  // 4. Pan clamping
  test('pan is clamped to [-1, 1]', () => {
    const bus = new AudioBus('pan-clamp');
    bus.pan = 3;
    expect(bus.pan).toBe(1);
    bus.pan = -2;
    expect(bus.pan).toBe(-1);
    bus.pan = 0.5;
    expect(bus.pan).toBe(0.5);
  });

  test('a new bus starts at its volume instead of ramping down from unity', () => {
    const spy = spyOnBusCreation();

    const bus = new AudioBus('initial-volume-test', { volume: 0.4 });

    expect(spy.outputNode.gain.setValueAtTime).toHaveBeenCalledWith(0.4, expect.any(Number));
    expect(spy.outputNode.gain.setTargetAtTime).not.toHaveBeenCalled();
    expect(spy.outputNode.gain.linearRampToValueAtTime).not.toHaveBeenCalled();

    spy.restore();
    bus.destroy();
  });

  test('a bus created muted starts silent', () => {
    const spy = spyOnBusCreation();

    const bus = new AudioBus('initial-muted-test', { volume: 0.4, muted: true });

    expect(spy.outputNode.gain.setValueAtTime).toHaveBeenCalledWith(0, expect.any(Number));

    spy.restore();
    bus.destroy();
  });

  test('muting schedules a finite ramp ending at exact zero', () => {
    const spy = spyOnBusCreation();

    const bus = new AudioBus('muted-test', { muted: false });
    bus.muted = true;

    expect(spy.outputNode.gain.linearRampToValueAtTime).toHaveBeenCalledTimes(1);
    const [target, end] = spy.outputNode.gain.linearRampToValueAtTime.mock.calls[0]!;
    expect(target).toBe(0);
    expect(end).toBeGreaterThan(getAudioContext().currentTime);
    expect(end).toBeLessThanOrEqual(getAudioContext().currentTime + 0.1);

    spy.restore();
    bus.destroy();
  });

  test('unmuting ramps back to the configured volume', () => {
    const spy = spyOnBusCreation();

    const bus = new AudioBus('unmuted-test', { volume: 0.8, muted: true });
    bus.muted = false;

    expect(spy.outputNode.gain.linearRampToValueAtTime).toHaveBeenCalledWith(0.8, expect.any(Number));

    spy.restore();
    bus.destroy();
  });

  test('replacing volume automation holds the current gain and cancels the old endpoint', () => {
    const spy = spyOnBusCreation();
    const gain = spy.outputNode.gain;
    gain.cancelAndHoldAtTime = vi.fn();
    const bus = new AudioBus('replace-volume');
    const now = getAudioContext().currentTime;
    gain.setValueAtTime.mockClear();

    bus.volume = 0;
    gain.value = 0.35;
    gain.cancelAndHoldAtTime.mockImplementation(() => {
      gain.value = 1;
    });
    bus.volume = 0.6;

    expect(gain.setValueAtTime).not.toHaveBeenCalled();
    expect(gain.setTargetAtTime).toHaveBeenLastCalledWith(0.6, now, 0.02);
    expect(gain.cancelAndHoldAtTime).toHaveBeenCalledTimes(2);
    expect(gain.cancelAndHoldAtTime).toHaveBeenLastCalledWith(now);
    expect(gain.linearRampToValueAtTime).toHaveBeenLastCalledWith(0.6, expect.any(Number));
    expect(gain.cancelAndHoldAtTime.mock.invocationCallOrder[1]).toBeLessThan(gain.linearRampToValueAtTime.mock.invocationCallOrder[1]!);
    expect(gain.cancelScheduledValues).not.toHaveBeenCalled();

    spy.restore();
    bus.destroy();
  });

  test('without cancelAndHoldAtTime a replacement starts at the gain before cancellation', () => {
    const spy = spyOnBusCreation();
    const gain = spy.outputNode.gain;
    const bus = new AudioBus('replace-volume-fallback');
    bus.volume = 0;
    gain.value = 0.35;
    gain.cancelScheduledValues.mockImplementation(() => {
      gain.value = 1;
    });

    bus.volume = 0.6;

    expect(gain.cancelScheduledValues).toHaveBeenCalledTimes(2);
    expect(gain.cancelScheduledValues).toHaveBeenLastCalledWith(getAudioContext().currentTime);
    expect(gain.setValueAtTime).toHaveBeenLastCalledWith(0.35, getAudioContext().currentTime);
    expect(gain.linearRampToValueAtTime).toHaveBeenLastCalledWith(0.6, expect.any(Number));

    spy.restore();
    bus.destroy();
  });

  // 6. Filter add / remove reconnects chain
  test('addEffect connects filter into chain and removeEffect removes it', () => {
    const spy = spyOnBusCreation();
    const bus = new AudioBus('filter-test');

    // The spied nodes are used in _rebuildFilterChain.
    // After construction: inputNode → panNode → outputNode
    // connect calls: inputNode.connect(panNode), panNode.connect(outputNode)
    const connectsBefore = spy.inputNode.connect.mock.calls.length;

    const filter = new StubFilter();
    bus.addEffect(filter);

    // After addEffect: inputNode → filter.input → filter.output → pan → output
    // _rebuildFilterChain disconnects then reconnects
    expect(spy.inputNode.connect).toHaveBeenCalledWith(filter.inputNode);

    const connectsAfterAdd = spy.inputNode.connect.mock.calls.length;
    expect(connectsAfterAdd).toBeGreaterThan(connectsBefore);

    bus.removeEffect(filter);

    // After removeEffect: inputNode → panNode again
    const connectsAfterRemove = spy.inputNode.connect.mock.calls.length;
    expect(connectsAfterRemove).toBeGreaterThan(connectsAfterAdd);

    spy.restore();
    bus.destroy();
  });

  test('addEffect refuses the same effect twice - a second attach would feed the effect its own output', () => {
    const bus = new AudioBus('duplicate-effect');
    const filter = new StubFilter();

    bus.addEffect(filter);

    expect(() => bus.addEffect(filter)).toThrow('already attached to the bus');

    bus.removeEffect(filter);
    bus.destroy();
  });

  // 7. fadeIn / fadeOut schedule ramps
  test('fadeIn(500) schedules linearRamp on outputNode', () => {
    const spy = spyOnBusCreation();
    const ctx = getAudioContext();
    const bus = new AudioBus('fade-in-test', { volume: 0.7 });

    bus.fadeIn(Time.seconds(0.5));

    expect(spy.outputNode.gain.cancelScheduledValues).toHaveBeenCalledWith(ctx.currentTime);
    expect(spy.outputNode.gain.setValueAtTime).toHaveBeenCalledWith(0, ctx.currentTime);
    expect(spy.outputNode.gain.linearRampToValueAtTime).toHaveBeenCalledWith(0.7, ctx.currentTime + 0.5);

    spy.restore();
    bus.destroy();
  });

  test('fadeOut(500) schedules ramp to 0 and then mutes', () => {
    vi.useFakeTimers();
    const spy = spyOnBusCreation();
    const ctx = getAudioContext();
    const bus = new AudioBus('fade-out-test', { volume: 1 });

    bus.fadeOut(Time.seconds(0.5));

    expect(spy.outputNode.gain.cancelScheduledValues).toHaveBeenCalled();
    expect(spy.outputNode.gain.linearRampToValueAtTime).toHaveBeenCalledWith(0, ctx.currentTime + 0.5);

    expect(bus.muted).toBe(false);
    vi.advanceTimersByTime(500);
    expect(bus.muted).toBe(true);

    spy.restore();
    bus.destroy();
  });

  test.each([false, true])('fadeOut holds gain before cancelling an active ramp (native hold: %s)', nativeHold => {
    const spy = spyOnBusCreation();
    const bus = new AudioBus('interrupted-fade');
    const gain = spy.outputNode.gain;
    gain.setValueAtTime.mockClear();
    gain.value = 0.35;
    const cancel = vi.fn(() => {
      gain.value = 1;
    });

    if (nativeHold) {
      gain.cancelAndHoldAtTime = cancel;
    } else {
      gain.cancelScheduledValues = cancel;
    }

    bus.fadeOut(Time.seconds(0.05), { stopAfter: false });

    expect(cancel).toHaveBeenCalledWith(getAudioContext().currentTime);

    if (nativeHold) {
      expect(gain.setValueAtTime).not.toHaveBeenCalled();
      expect(gain.setTargetAtTime).toHaveBeenLastCalledWith(0, getAudioContext().currentTime, 0.05);
    } else {
      expect(gain.setValueAtTime).toHaveBeenLastCalledWith(0.35, getAudioContext().currentTime);
    }

    expect(gain.linearRampToValueAtTime).toHaveBeenLastCalledWith(0, getAudioContext().currentTime + 0.05);
    spy.restore();
    bus.destroy();
  });

  test('fadeOut(500, { stopAfter: false }) does NOT mute after duration', () => {
    vi.useFakeTimers();
    const spy = spyOnBusCreation();
    const bus = new AudioBus('fade-out-no-stop');

    bus.fadeOut(Time.seconds(0.5), { stopAfter: false });
    vi.advanceTimersByTime(600);
    expect(bus.muted).toBe(false);

    spy.restore();
    bus.destroy();
  });

  test('fadeIn cancels a previously scheduled fadeOut mute', () => {
    vi.useFakeTimers();
    const spy = spyOnBusCreation();
    const bus = new AudioBus('cancel-fade');

    bus.fadeOut(Time.seconds(0.5));
    vi.advanceTimersByTime(100);
    bus.fadeIn(Time.seconds(0.5));
    vi.advanceTimersByTime(500);

    expect(bus.muted).toBe(false);

    spy.restore();
    bus.destroy();
  });

  // 8. destroy disconnects nodes and detaches (but does not destroy) effects
  test('destroy disconnects all nodes and detaches its effects without destroying them', () => {
    // Built before the spy so it gets real nodes - while `spyOnBusCreation` is
    // active every `createGain()` returns one of the two bus mocks.
    const filter = new WiredFilter();
    const spy = spyOnBusCreation();
    const bus = new AudioBus('destroy-test');
    bus.addEffect(filter);
    filter.outputDisconnect.mockClear();
    filter.inputDisconnect.mockClear();

    bus.destroy();

    expect(spy.inputNode.disconnect).toHaveBeenCalled();
    expect(spy.outputNode.disconnect).toHaveBeenCalled();
    expect(spy.panNode.disconnect).toHaveBeenCalled();

    // Same contract as `removeEffect` and `BaseVoice._finish`: cut the outgoing
    // edge, leave the effect's own internal wiring alone, and leave ownership
    // (and therefore `destroy()`) with the caller.
    expect(filter.outputDisconnect).toHaveBeenCalled();
    expect(filter.inputDisconnect).not.toHaveBeenCalled();
    expect(filter.destroyed).toBe(false);

    spy.restore();
    filter.destroy();
  });

  test('destroy tolerates an effect whose own nodes were never created', () => {
    const spy = spyOnBusCreation();
    const bus = new AudioBus('destroy-unready');
    const destroySpy = vi.fn();
    const unready = {
      get inputNode(): AudioNode {
        throw new Error('not yet initialized');
      },
      get outputNode(): AudioNode {
        throw new Error('not yet initialized');
      },
      ready: Promise.resolve(),
      destroy: destroySpy,
    } as unknown as AudioEffect;

    bus.addEffect(unready);

    expect(() => bus.destroy()).not.toThrow();
    expect(destroySpy).not.toHaveBeenCalled();

    spy.restore();
  });

  test('destroy does not throw when called before audio context is ready', () => {
    // This bus won't have _setup because we're not triggering the context ready signal.
    // But in our test env the context is always running, so we test destruction of a fresh bus.
    const spy = spyOnBusCreation();
    const bus = new AudioBus('early-destroy');
    expect(() => bus.destroy()).not.toThrow();
    spy.restore();
  });

  // parent linkage
  test('parent property returns the parent bus', () => {
    const master = new AudioBus('master-bus');
    const child = new AudioBus('child-bus', { parent: master });

    expect(child.parent).toBe(master);

    master.destroy();
    child.destroy();
  });

  test('bus with no parent has null parent', () => {
    const bus = new AudioBus('root-bus');
    expect(bus.parent).toBeNull();
    bus.destroy();
  });

  // ---- effects constructor option ----

  test('constructor options.effects seeds the initial effect chain', () => {
    const spy = spyOnBusCreation();
    const filter = new StubFilter();

    const bus = new AudioBus('seeded-effects', { effects: [filter] });

    // The seeded effect is wired into the chain at construction time.
    expect(spy.inputNode.connect).toHaveBeenCalledWith(filter.inputNode);

    bus.removeEffect(filter);
    spy.restore();
    bus.destroy();
  });

  // ---- volume / muted / pan setters: no-op when the value is unchanged ----

  test('setting volume to its current value does not re-apply the gain', () => {
    const spy = spyOnBusCreation();
    const bus = new AudioBus('volume-noop', { volume: 0.5 });
    spy.outputNode.gain.linearRampToValueAtTime.mockClear();

    bus.volume = 0.5;

    expect(spy.outputNode.gain.linearRampToValueAtTime).not.toHaveBeenCalled();

    spy.restore();
    bus.destroy();
  });

  test('setting muted to its current value does not re-apply the gain', () => {
    const spy = spyOnBusCreation();
    const bus = new AudioBus('muted-noop', { muted: true });
    spy.outputNode.gain.linearRampToValueAtTime.mockClear();

    bus.muted = true;

    expect(spy.outputNode.gain.linearRampToValueAtTime).not.toHaveBeenCalled();

    spy.restore();
    bus.destroy();
  });

  test('setting pan to its current value does not re-apply the pan', () => {
    const spy = spyOnBusCreation();
    const bus = new AudioBus('pan-noop', { pan: 0.25 });
    spy.panNode.pan.setTargetAtTime.mockClear();

    bus.pan = 0.25;

    expect(spy.panNode.pan.setTargetAtTime).not.toHaveBeenCalled();

    spy.restore();
    bus.destroy();
  });

  // ---- inputNode / getInputNode / getOutputNode getters ----

  test('inputNode getter returns the live GainNode once set up', () => {
    const spy = spyOnBusCreation();
    const bus = new AudioBus('input-node-getter');

    expect(bus.inputNode).toBe(spy.inputNode as unknown as GainNode);

    spy.restore();
    bus.destroy();
  });

  test('inputNode getter returns null before setup', () => {
    const bus = new AudioBus('input-node-not-ready');
    // Force the internal setup slot back to null without going through destroy(),
    // to observe the getter's fallback independent of the deferred-context path.
    (bus as unknown as { _setup: unknown })._setup = null;

    expect(bus.inputNode).toBeNull();
    expect(bus.getInputNode()).toBeNull();
    expect(bus.getOutputNode()).toBeNull();
  });

  test('getInputNode / getOutputNode return the live nodes once set up', () => {
    const spy = spyOnBusCreation();
    const bus = new AudioBus('internal-node-getters');

    expect(bus.getInputNode()).toBe(spy.inputNode as unknown as GainNode);
    expect(bus.getOutputNode()).toBe(spy.outputNode as unknown as GainNode);

    spy.restore();
    bus.destroy();
  });

  // ---- Setters/internals guarded by `if (this._setup)` / `if (!this._setup)` ----
  //
  // These exercise the "not set up yet" arm of internal guards by nulling out
  // `_setup` directly rather than going through the deferred-context signal
  // machinery - the observable contract is simply "no-op / does not throw".

  test('pan setter updates _pan but skips the panNode write when not yet set up', () => {
    const bus = new AudioBus('pan-not-ready', { pan: 0 });
    (bus as unknown as { _setup: unknown })._setup = null;

    expect(() => (bus.pan = 0.6)).not.toThrow();
    expect(bus.pan).toBe(0.6);
  });

  test('volume setter updates _volume but skips the gain write when not yet set up', () => {
    const bus = new AudioBus('volume-not-ready', { volume: 0.2 });
    (bus as unknown as { _setup: unknown })._setup = null;

    expect(() => (bus.volume = 0.9)).not.toThrow();
    expect(bus.volume).toBe(0.9);
  });

  test('addEffect() rebuilds without throwing when not yet set up', () => {
    const bus = new AudioBus('add-effect-not-ready');
    (bus as unknown as { _setup: unknown })._setup = null;
    const filter = new StubFilter();

    expect(() => bus.addEffect(filter)).not.toThrow();
  });

  test('removeEffect() is a no-op when the effect was never added', () => {
    const spy = spyOnBusCreation();
    const bus = new AudioBus('remove-effect-not-found');
    const filter = new StubFilter();

    const connectsBefore = spy.inputNode.connect.mock.calls.length;
    expect(bus.removeEffect(filter)).toBe(bus);
    // No chain rebuild happened - connect call count is unchanged.
    expect(spy.inputNode.connect.mock.calls.length).toBe(connectsBefore);

    spy.restore();
    bus.destroy();
  });

  test('destroy() does not throw and skips node disconnection when not yet set up', () => {
    const bus = new AudioBus('destroy-not-ready');
    (bus as unknown as { _setup: unknown })._setup = null;

    expect(() => bus.destroy()).not.toThrow();
  });

  // ---- addEffect() after destroy() must not leak onto a dead bus ----

  test('addEffect() after destroy() is a no-op — the effect list does not grow on a dead bus', () => {
    const spy = spyOnBusCreation();
    const bus = new AudioBus('add-effect-after-destroy');

    bus.destroy();
    bus.addEffect(new StubFilter());
    bus.addEffect(new StubFilter());

    expect((bus as unknown as { _effects: AudioEffect[] })._effects.length).toBe(0);

    spy.restore();
  });

  test('addEffect() after destroy() returns the bus for chaining without throwing', () => {
    const spy = spyOnBusCreation();
    const bus = new AudioBus('add-effect-after-destroy-chain');

    bus.destroy();

    expect(() => bus.addEffect(new StubFilter())).not.toThrow();
    expect(bus.addEffect(new StubFilter())).toBe(bus);

    spy.restore();
  });

  test('fadeIn schedules a ramp to 0 (not the raw volume) when the bus is muted', () => {
    const spy = spyOnBusCreation();
    const ctx = getAudioContext();
    const bus = new AudioBus('fade-in-muted', { volume: 0.9, muted: true });

    bus.fadeIn(Time.seconds(0.5));

    expect(spy.outputNode.gain.linearRampToValueAtTime).toHaveBeenCalledWith(0, ctx.currentTime + 0.5);

    spy.restore();
    bus.destroy();
  });

  // ---- _connectUpstream()'s deferred-connect callback: defensive false arms ----
  //
  // By construction, a real AudioBus's `_setup` and its `inputNode` are always
  // assigned together, so once the outer `this._setup` guard passes, the inner
  // `node` lookup can never actually be null. These two branches are exercised
  // with a duck-typed fake parent so the callback can be invoked directly with
  // full control over each guard, purely for coverage of this defensive code.

  test("_connectUpstream()'s deferred callback skips connecting if this bus was destroyed before the parent became ready", () => {
    const spy = spyOnBusCreation();
    let capturedCallback: (() => void) | undefined;
    const fakeParent = {
      getInputNode: vi.fn().mockReturnValue(null),
      onceSetup: vi.fn((cb: () => void) => {
        capturedCallback = cb;
      }),
    } as unknown as AudioBus;

    const child = new AudioBus('destroyed-before-parent-ready', { parent: fakeParent });
    expect(fakeParent.onceSetup).toHaveBeenCalledTimes(1);

    child.destroy();

    expect(() => capturedCallback?.()).not.toThrow();

    spy.restore();
  });

  test("_connectUpstream()'s deferred callback skips connecting if the parent's input node is still absent", () => {
    const spy = spyOnBusCreation();
    let capturedCallback: (() => void) | undefined;
    const fakeParent = {
      getInputNode: vi.fn().mockReturnValue(null),
      onceSetup: vi.fn((cb: () => void) => {
        capturedCallback = cb;
      }),
    } as unknown as AudioBus;

    const child = new AudioBus('parent-input-still-absent', { parent: fakeParent });
    const childOutput = child.getOutputNode() as unknown as { connect: MockInstance };

    expect(() => capturedCallback?.()).not.toThrow();
    expect(childOutput.connect).not.toHaveBeenCalled();

    spy.restore();
    child.destroy();
  });

  // ---- fadeIn / fadeOut: duration <= 0 short-circuits ----

  test('fadeIn(0) returns immediately without scheduling a ramp', () => {
    const spy = spyOnBusCreation();
    const bus = new AudioBus('fade-in-zero');

    const result = bus.fadeIn(Time.seconds(0));

    expect(result).toBe(bus);
    expect(spy.outputNode.gain.linearRampToValueAtTime).not.toHaveBeenCalled();

    spy.restore();
    bus.destroy();
  });

  test('fadeOut(0) mutes immediately using the bounded de-click ramp', () => {
    const spy = spyOnBusCreation();
    const bus = new AudioBus('fade-out-zero');

    const result = bus.fadeOut(Time.seconds(0));

    expect(result).toBe(bus);
    expect(bus.muted).toBe(true);
    expect(spy.outputNode.gain.linearRampToValueAtTime).toHaveBeenCalledWith(0, expect.any(Number));

    spy.restore();
    bus.destroy();
  });

  test('fadeOut(0, { stopAfter: false }) neither mutes nor schedules a ramp', () => {
    const spy = spyOnBusCreation();
    const bus = new AudioBus('fade-out-zero-no-stop');

    bus.fadeOut(Time.seconds(0), { stopAfter: false });

    expect(bus.muted).toBe(false);
    expect(spy.outputNode.gain.linearRampToValueAtTime).not.toHaveBeenCalled();

    spy.restore();
    bus.destroy();
  });

  // ---- onceSetup() ----

  test('onceSetup() invokes the callback immediately when already set up', () => {
    const spy = spyOnBusCreation();
    const bus = new AudioBus('once-setup-immediate');
    const callback = vi.fn();

    bus.onceSetup(callback);

    expect(callback).toHaveBeenCalledTimes(1);

    spy.restore();
    bus.destroy();
  });

  test('onceSetup() queues the callback on the bus (NOT the global unlock signal) while locked — no per-callback accumulation (AU3)', async () => {
    vi.resetModules();
    const fakeSignal = new Signal<[AudioContext]>();

    vi.doMock('#audio/audioContext', () => ({
      getAudioContext: () => ({}) as AudioContext,
      isAudioContextReady: () => false,
      onAudioContextReady: fakeSignal,
    }));

    const { AudioBus: DeferredAudioBus } = await import('#audio/AudioBus');
    const bus = new DeferredAudioBus('deferred-once-setup');

    // The bus's own setup handler is the ONLY listener on the global signal.
    // onceSetup must not add another per registered callback - deferrals are
    // queued on the bus itself, so a chatty pre-unlock game does not pile
    // closures onto the singleton (AU3).
    const countAfterConstruct = fakeSignal.count;
    bus.onceSetup(vi.fn());
    bus.onceSetup(vi.fn());
    bus.onceSetup(vi.fn());
    expect(fakeSignal.count).toBe(countAfterConstruct);

    vi.doUnmock('#audio/audioContext');
    vi.resetModules();
  });

  test('onceSetup() drops a still-pending callback on destroy() so it never fires (AU3 leak fix)', async () => {
    vi.resetModules();
    const fakeSignal = new Signal<[AudioContext]>();

    const makeFakeGain = () => ({ connect: vi.fn(), disconnect: vi.fn(), gain: { setTargetAtTime: vi.fn(), setValueAtTime: vi.fn() } });
    const fakeCtx = {
      currentTime: 0,
      destination: {},
      createGain: makeFakeGain,
      createStereoPanner: () => ({ connect: vi.fn(), disconnect: vi.fn(), pan: { setTargetAtTime: vi.fn() } }),
    } as unknown as AudioContext;

    vi.doMock('#audio/audioContext', () => ({
      getAudioContext: () => fakeCtx,
      isAudioContextReady: () => false,
      onAudioContextReady: fakeSignal,
    }));

    const { AudioBus: DeferredAudioBus } = await import('#audio/AudioBus');
    const bus = new DeferredAudioBus('deferred-destroyed');
    const callback = vi.fn();

    bus.onceSetup(callback);
    // Destroying before the context unlocks drops the queued callback...
    bus.destroy();

    // ...so when the bus would have set up, nothing fires.
    const ready = (bus as unknown as { _onAudioContextReady: (ctx: AudioContext) => void })._onAudioContextReady;
    ready(fakeCtx);
    fakeSignal.dispatch(fakeCtx);

    expect(callback).not.toHaveBeenCalled();

    vi.doUnmock('#audio/audioContext');
    vi.resetModules();
  });

  test('onceSetup() after destroy() queues nothing, and a late ready signal builds no nodes', async () => {
    vi.resetModules();
    const fakeSignal = new Signal<[AudioContext]>();
    const createGain = vi.fn();
    const fakeCtx = { currentTime: 0, destination: {}, createGain, createStereoPanner: vi.fn() } as unknown as AudioContext;

    vi.doMock('#audio/audioContext', () => ({
      getAudioContext: () => fakeCtx,
      isAudioContextReady: () => false,
      onAudioContextReady: fakeSignal,
    }));

    const { AudioBus: DeferredAudioBus } = await import('#audio/AudioBus');
    const bus = new DeferredAudioBus('late-setup');
    const callback = vi.fn();

    bus.destroy();
    bus.onceSetup(callback);

    expect((bus as unknown as { _pendingSetup: unknown })._pendingSetup).toBeNull();

    (bus as unknown as { _onAudioContextReady: (ctx: AudioContext) => void })._onAudioContextReady(fakeCtx);

    expect(callback).not.toHaveBeenCalled();
    expect(createGain).not.toHaveBeenCalled();

    vi.doUnmock('#audio/audioContext');
    vi.resetModules();
  });

  test('a throwing setup callback does not skip the next one or the rest of the unlock dispatch', async () => {
    vi.resetModules();
    const fakeSignal = new Signal<[AudioContext]>();
    const makeFakeGain = () => ({ connect: vi.fn(), disconnect: vi.fn(), gain: { setTargetAtTime: vi.fn(), setValueAtTime: vi.fn() } });
    const fakeCtx = {
      currentTime: 0,
      destination: {},
      createGain: makeFakeGain,
      createStereoPanner: () => ({ connect: vi.fn(), disconnect: vi.fn(), pan: { setTargetAtTime: vi.fn() } }),
    } as unknown as AudioContext;

    vi.doMock('#audio/audioContext', () => ({
      getAudioContext: () => fakeCtx,
      isAudioContextReady: () => false,
      onAudioContextReady: fakeSignal,
    }));

    const consoleErrorSpy = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const { AudioBus: DeferredAudioBus } = await import('#audio/AudioBus');
    const bus = new DeferredAudioBus('throwing-setup');
    const second = vi.fn();
    const laterListener = vi.fn();

    bus.onceSetup(() => {
      throw new Error('first failed');
    });
    bus.onceSetup(second);
    fakeSignal.add(laterListener);

    expect(() => fakeSignal.dispatch(fakeCtx)).not.toThrow();
    expect(second).toHaveBeenCalledTimes(1);
    expect(laterListener).toHaveBeenCalledTimes(1);

    consoleErrorSpy.mockRestore();
    vi.doUnmock('#audio/audioContext');
    vi.resetModules();
  });

  test('onceSetup() flushes queued callbacks once the bus sets up (AU3)', async () => {
    vi.resetModules();
    const fakeSignal = new Signal<[AudioContext]>();

    const makeFakeGain = () => ({ connect: vi.fn(), disconnect: vi.fn(), gain: { setTargetAtTime: vi.fn(), setValueAtTime: vi.fn() } });
    const fakeCtx = {
      currentTime: 0,
      destination: {},
      createGain: makeFakeGain,
      createStereoPanner: () => ({ connect: vi.fn(), disconnect: vi.fn(), pan: { setTargetAtTime: vi.fn() } }),
    } as unknown as AudioContext;

    vi.doMock('#audio/audioContext', () => ({
      getAudioContext: () => fakeCtx,
      isAudioContextReady: () => false,
      onAudioContextReady: fakeSignal,
    }));

    const { AudioBus: DeferredAudioBus } = await import('#audio/AudioBus');
    const bus = new DeferredAudioBus('deferred-flush');
    const callback = vi.fn();

    bus.onceSetup(callback);
    expect(callback).not.toHaveBeenCalled();

    // The bus sets up when the context unlocks - its queued callbacks flush then.
    const ready = (bus as unknown as { _onAudioContextReady: (ctx: AudioContext) => void })._onAudioContextReady;
    ready(fakeCtx);

    expect(callback).toHaveBeenCalledTimes(1);

    // The unsubscribe handle is inert once the callback has fired.
    const dispose = bus.onceSetup(vi.fn()); // already set up → fires immediately, returns a no-op disposer
    expect(() => dispose()).not.toThrow();

    vi.doUnmock('#audio/audioContext');
    vi.resetModules();
  });

  // ---- _connectUpstream(): parent not yet set up -> subscribe, then connect once it is ----

  test('a child bus whose parent is not yet set up subscribes via onceSetup and connects when the parent sets up (flush)', async () => {
    vi.resetModules();
    const fakeSignal = new Signal<[AudioContext]>();

    const makeFakeGain = () => ({ connect: vi.fn(), disconnect: vi.fn(), gain: { setTargetAtTime: vi.fn(), setValueAtTime: vi.fn() } });
    const fakeCtx = {
      currentTime: 0,
      destination: {},
      createGain: makeFakeGain,
      createStereoPanner: () => ({ connect: vi.fn(), disconnect: vi.fn(), pan: { setTargetAtTime: vi.fn() } }),
    } as unknown as AudioContext;

    vi.doMock('#audio/audioContext', () => ({
      getAudioContext: () => fakeCtx,
      isAudioContextReady: () => false,
      onAudioContextReady: fakeSignal,
    }));

    const { AudioBus: DeferredAudioBus } = await import('#audio/AudioBus');

    const parent = new DeferredAudioBus('deferred-parent');
    const child = new DeferredAudioBus('deferred-child', { parent });

    type ReadyHandler = (ctx: AudioContext) => void;
    const parentReady = (parent as unknown as { _onAudioContextReady: ReadyHandler })._onAudioContextReady;
    const childReady = (child as unknown as { _onAudioContextReady: ReadyHandler })._onAudioContextReady;

    // Force the CHILD to set up before its parent (bypassing signal-registration
    // order, which - since a parent must exist before it can be passed in -
    // can never naturally place the child's handler ahead of the parent's).
    // This is the scenario `_connectUpstream`'s "parent not ready" branch
    // guards: `parentInput` is null, so the child subscribes via
    // `parent.onceSetup(...)` instead of connecting directly.
    childReady(fakeCtx);
    expect(child.getInputNode()).not.toBeNull();
    expect(parent.getInputNode()).toBeNull();
    // The child's output has not been connected upstream yet - it queued a
    // reconnect on the parent via parent.onceSetup(...).
    const childOutput = child.getOutputNode() as unknown as { connect: MockInstance };
    expect(childOutput.connect).not.toHaveBeenCalled();

    // Now the parent becomes ready - its own setup runs and flushes the queued
    // onceSetup callback, which connects the child's output into the parent's
    // freshly-created input node (AU3: the flush happens on the bus's own setup,
    // not on a separate global dispatch).
    parentReady(fakeCtx);
    expect(parent.getInputNode()).not.toBeNull();
    expect(childOutput.connect).toHaveBeenCalledWith(parent.getInputNode());

    vi.doUnmock('#audio/audioContext');
    vi.resetModules();
  });

  // ---- _connectUpstream(): defensive early-return when _setup is null ----
  //
  // `_connectUpstream` is only ever invoked from `_setupAudio`, immediately
  // after `this._setup` is assigned - so this guard cannot be reached through
  // the public API. Exercised directly here purely for coverage.
  test('_connectUpstream() is a no-op when _setup is null', () => {
    const bus = new AudioBus('connect-upstream-no-setup');
    (bus as unknown as { _setup: unknown })._setup = null;

    expect(() => (bus as unknown as { _connectUpstream: () => void })._connectUpstream()).not.toThrow();
  });

  // Rebuilding the chain must only cut the edges the bus itself created. An
  // effect's input node is off limits: for any effect made of more than one
  // node, the edges leaving it are the effect's internal wiring, and cutting
  // them silences the effect for good - every rebuild would leave the bus
  // passing dead effects.
  test('a chain rebuild leaves each effect internal wiring intact', () => {
    const bus = new AudioBus('wiring-test');
    const first = new WiredFilter();
    const second = new WiredFilter();

    bus.addEffect(first);
    // A second insertion rebuilds the whole chain, which is where `first`
    // used to lose its wiring.
    bus.addEffect(second);
    bus.removeEffect(second);

    expect(first.inputDisconnect).not.toHaveBeenCalled();
    expect(second.inputDisconnect).not.toHaveBeenCalled();

    // The edges the bus does own are still cut on every rebuild.
    expect(first.outputDisconnect).toHaveBeenCalled();

    bus.destroy();
  });

  // A removed effect is no longer part of the chain, so the rebuild never
  // touches it - leaving its outgoing edge live would let a delay/reverb tail
  // keep bleeding into the pan stage after the effect was taken out.
  test('removeEffect() cuts the removed effect outgoing edge', () => {
    const bus = new AudioBus('remove-effect-edge');
    const filter = new WiredFilter();

    bus.addEffect(filter);
    filter.outputDisconnect.mockClear();

    bus.removeEffect(filter);

    expect(filter.outputDisconnect).toHaveBeenCalled();
    // The caller still owns the effect, so its internal wiring stays intact.
    expect(filter.inputDisconnect).not.toHaveBeenCalled();

    bus.destroy();
  });

  test('removeEffect() cuts the outgoing edge of an effect removed from the middle of the chain', () => {
    const bus = new AudioBus('remove-effect-middle');
    const first = new WiredFilter();
    const middle = new WiredFilter();
    const last = new WiredFilter();

    bus.addEffect(first);
    bus.addEffect(middle);
    bus.addEffect(last);
    middle.outputDisconnect.mockClear();

    bus.removeEffect(middle);

    expect(middle.outputDisconnect).toHaveBeenCalled();
    expect(middle.inputDisconnect).not.toHaveBeenCalled();

    bus.destroy();
  });

  test('an effect that never becomes ready is bypassed instead of silencing the bus', async () => {
    const spy = spyOnBusCreation();
    const bus = new AudioBus('unready-effect-bypass');
    const unready = {
      get inputNode(): AudioNode {
        throw new Error('not yet initialized');
      },
      get outputNode(): AudioNode {
        throw new Error('not yet initialized');
      },
      ready: Promise.resolve(),
      destroy: (): void => undefined,
    } as unknown as AudioEffect;

    bus.addEffect(unready);
    spy.inputNode.connect.mockClear();

    // The first pass defers to a microtask; the retry pass is where the effect
    // is still unready and used to throw after the graph had been torn down.
    await Promise.resolve();

    // The bus input reaches the pan stage again, so the subtree still passes audio.
    expect(spy.inputNode.connect).toHaveBeenCalledWith(spy.panNode);

    spy.restore();
    bus.destroy();
  });

  test('removeEffect() tolerates an effect whose nodes are not ready yet', () => {
    const bus = new AudioBus('remove-effect-unready');
    const unready = {
      get inputNode(): AudioNode {
        throw new Error('not yet initialized');
      },
      get outputNode(): AudioNode {
        throw new Error('not yet initialized');
      },
      ready: Promise.resolve(),
      destroy: (): void => undefined,
    } as unknown as AudioEffect;

    bus.addEffect(unready);

    expect(() => bus.removeEffect(unready)).not.toThrow();

    bus.destroy();
  });
});
