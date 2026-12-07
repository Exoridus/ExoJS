import type { MockInstance } from 'vitest';

import { AudioBus } from '#audio/AudioBus';
import { getAudioContext, onAudioContextReady } from '#audio/audioContext';
import { WorkletEffect } from '#audio/WorkletEffect';

import { mutable } from '../../support/mutable';

// ---------------------------------------------------------------------------
// Test subclass
// ---------------------------------------------------------------------------

class TestWorkletEffect extends WorkletEffect {
  protected get _workletName(): string {
    return 'test-worklet';
  }

  protected get _workletSource(): string {
    return '/* test */';
  }
}

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

describe('WorkletEffect', () => {
  let addModuleMock: MockInstance;

  beforeEach(() => {
    const ctx = getAudioContext();
    addModuleMock = vi.fn().mockResolvedValue(undefined);
    (ctx as unknown as { audioWorklet: { addModule: MockInstance } }).audioWorklet.addModule = addModuleMock;

    vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:test-url');
    vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => undefined);
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('construction creates input/output gains immediately (sync)', () => {
    const ctx = getAudioContext();
    const gainSpy = vi.spyOn(ctx, 'createGain');
    const filter = new TestWorkletEffect();
    // At least 2 gains: input and output
    expect(gainSpy.mock.calls.length).toBeGreaterThanOrEqual(2);
    expect(filter['_inputGain']).not.toBeNull();
    expect(filter['_outputGain']).not.toBeNull();
    filter.destroy();
  });

  it('inputNode and outputNode are accessible immediately after construction', () => {
    const filter = new TestWorkletEffect();
    expect(() => filter.inputNode).not.toThrow();
    expect(() => filter.outputNode).not.toThrow();
    filter.destroy();
  });

  it('inputNode and outputNode return stable references that do not change after worklet loads', async () => {
    const filter = new TestWorkletEffect();
    const inputBefore = filter.inputNode;
    const outputBefore = filter.outputNode;
    await filter.ready;
    expect(filter.inputNode).toBe(inputBefore);
    expect(filter.outputNode).toBe(outputBefore);
    filter.destroy();
  });

  it('initial passthrough: inputGain connects to outputGain before worklet loads', () => {
    const ctx = getAudioContext();
    let capturedInputGain: { connect: MockInstance } | null = null;
    const originalCreateGain = ctx.createGain.bind(ctx);
    let callCount = 0;
    vi.spyOn(ctx, 'createGain').mockImplementation(() => {
      const node = originalCreateGain() as unknown as { connect: MockInstance; disconnect: MockInstance; gain: unknown };
      node.connect = vi.fn();
      node.disconnect = vi.fn();
      callCount++;

      if (callCount === 1) {
        capturedInputGain = node;
      }

      return node as unknown as GainNode;
    });

    const filter = new TestWorkletEffect();
    // Input gain should have connected to something (the output gain) synchronously
    expect(capturedInputGain).not.toBeNull();
    expect(capturedInputGain!.connect).toHaveBeenCalled();
    filter.destroy();
  });

  it('after await filter.ready: workletNode exists and is wired correctly', async () => {
    const filter = new TestWorkletEffect();
    await filter.ready;
    expect(filter['_workletNode']).not.toBeNull();
    filter.destroy();
  });

  it('destroy disconnects all nodes', () => {
    const ctx = getAudioContext();
    const nodes: Array<{ disconnect: MockInstance }> = [];
    const originalCreateGain = ctx.createGain.bind(ctx);
    vi.spyOn(ctx, 'createGain').mockImplementation(() => {
      const node = originalCreateGain() as unknown as { connect: MockInstance; disconnect: MockInstance; gain: unknown };
      node.connect = vi.fn();
      node.disconnect = vi.fn();
      nodes.push(node);

      return node as unknown as GainNode;
    });

    const filter = new TestWorkletEffect();
    filter.destroy();

    for (const node of nodes) {
      expect(node.disconnect).toHaveBeenCalled();
    }
  });

  it('second destroy after first is safe (no throw)', () => {
    const filter = new TestWorkletEffect();
    filter.destroy();
    expect(() => filter.destroy()).not.toThrow();
  });

  it('inputNode/outputNode throw after destroy', () => {
    const filter = new TestWorkletEffect();
    filter.destroy();
    expect(() => filter.inputNode).toThrow('input node accessed before audio context is ready');
    expect(() => filter.outputNode).toThrow('output node accessed before audio context is ready');
  });

  describe('aux inputs', () => {
    interface FakeBus {
      getOutputNode: () => AudioNode | null;
      onceSetup: MockInstance;
    }

    const makeOutput = (): AudioNode & { connect: MockInstance; disconnect: MockInstance } =>
      ({ connect: vi.fn(), disconnect: vi.fn() }) as unknown as AudioNode & { connect: MockInstance; disconnect: MockInstance };

    const auxEffect = (bus: FakeBus): TestWorkletEffect => {
      class AuxWorkletEffect extends TestWorkletEffect {
        protected override _onWorkletReady(): void {
          this._connectAuxInput(bus as never, 1);
        }
      }

      return new AuxWorkletEffect();
    };

    it('connects a ready bus to the requested input and cuts that edge on destroy', async () => {
      const output = makeOutput();
      const filter = auxEffect({ getOutputNode: () => output, onceSetup: vi.fn() });
      await filter.ready;
      const node = filter['_workletNode'];

      expect(output.connect).toHaveBeenCalledWith(node, 0, 1);

      filter.destroy();

      expect(output.disconnect).toHaveBeenCalledWith(node, 0, 1);
    });

    it('releases its processor and graph when the borrowed bus was destroyed first', async () => {
      const bus = new AudioBus('borrowed-aux');
      const output = bus.getOutputNode()!;
      let disconnected = false;

      // Match native Web Audio: disconnecting a specific edge after
      // AudioBus.destroy() has disconnected all output edges throws.
      vi.spyOn(output, 'disconnect').mockImplementation((destination?: AudioNode | AudioParam | number) => {
        if (destination !== undefined && disconnected) {
          throw new DOMException('The connection no longer exists.', 'InvalidAccessError');
        }

        disconnected = true;
      });

      class BorrowingEffect extends TestWorkletEffect {
        protected override get _workletOptions(): AudioWorkletNodeOptions {
          return { numberOfInputs: 2, numberOfOutputs: 1 };
        }

        protected override _onWorkletReady(): void {
          this._connectAuxInput(bus, 1);
        }
      }

      const filter = new BorrowingEffect();

      await filter.ready;
      const node = filter['_workletNode']!;
      const input = filter.inputNode;
      const outputGain = filter.outputNode;
      const disconnectInput = vi.spyOn(input, 'disconnect');
      const disconnectOutput = vi.spyOn(outputGain, 'disconnect');

      bus.destroy();
      expect(() => filter.destroy()).not.toThrow();
      expect(node.port.postMessage).toHaveBeenCalledWith({ type: 'destroy' });
      expect(node.disconnect).toHaveBeenCalled();
      expect(disconnectInput).toHaveBeenCalledWith();
      expect(disconnectOutput).toHaveBeenCalledWith();
      expect(filter['_workletNode']).toBeNull();
    });

    it('waits for a bus that has no nodes yet and connects once it is set up', async () => {
      const output = makeOutput();
      let ready = false;
      let finishSetup: (() => void) | null = null;
      const bus: FakeBus = {
        getOutputNode: () => (ready ? output : null),
        onceSetup: vi.fn((callback: () => void) => {
          finishSetup = callback;

          return vi.fn();
        }),
      };
      const filter = auxEffect(bus);
      await filter.ready;

      expect(output.connect).not.toHaveBeenCalled();

      ready = true;
      finishSetup!();

      expect(output.connect).toHaveBeenCalledWith(filter['_workletNode'], 0, 1);
      filter.destroy();
    });

    it('destroy unregisters a bus setup callback that is still waiting', async () => {
      const cancel = vi.fn();
      const filter = auxEffect({ getOutputNode: () => null, onceSetup: vi.fn(() => cancel) });
      await filter.ready;

      filter.destroy();

      expect(cancel).toHaveBeenCalledTimes(1);
    });
  });

  it('a processor error after load is reported as one warning', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const filter = new TestWorkletEffect();

    await filter.ready;

    const node = filter['_workletNode'] as unknown as { onprocessorerror: (() => void) | null };

    node.onprocessorerror?.();
    node.onprocessorerror?.();

    expect(warn).toHaveBeenCalledTimes(1);
    filter.destroy();
  });

  it('destroy tells the processor to stop before disconnecting it', async () => {
    const filter = new TestWorkletEffect();
    await filter.ready;
    const node = filter['_workletNode'] as unknown as { port: { postMessage: MockInstance }; disconnect: MockInstance };

    filter.destroy();

    expect(node.port.postMessage).toHaveBeenCalledWith({ type: 'destroy' });
    expect(node.port.postMessage.mock.invocationCallOrder[0]!).toBeLessThan(node.disconnect.mock.invocationCallOrder[0]!);
  });

  it('a worklet that fails to load rejects ready and leaves a passthrough', async () => {
    const failure = new Error('blocked by CSP');
    class FailingWorkletEffect extends TestWorkletEffect {
      protected override get _workletName(): string {
        return 'test-worklet-load-failure';
      }
    }
    addModuleMock.mockRejectedValue(failure);

    const filter = new FailingWorkletEffect();

    await expect(filter.ready).rejects.toBe(failure);
    expect(filter['_workletNode']).toBeNull();
    expect(() => filter.inputNode).not.toThrow();
    filter.destroy();
  });

  it('destroying during async load does not throw when worklet finishes loading', async () => {
    let resolveModule!: () => void;
    addModuleMock.mockReturnValue(
      new Promise<void>(res => {
        resolveModule = res;
      }),
    );

    const filter = new TestWorkletEffect();
    filter.destroy(); // destroy before worklet loads

    // Now resolve the module load - should not throw
    await expect(
      new Promise<void>((res, rej) => {
        resolveModule();
        // Give microtask queue time to flush
        Promise.resolve().then(res).catch(rej);
      }),
    ).resolves.toBeUndefined();
  });

  it('_setAudioParam is a no-op if worklet node not ready yet', () => {
    const filter = new TestWorkletEffect();
    // Before worklet loads, _workletNode is null - should not throw
    expect(() => filter['_setAudioParam']('threshold', -10)).not.toThrow();
    filter.destroy();
  });

  it('ready rejects with an AbortError when destroyed before the worklet loaded', async () => {
    const filter = new TestWorkletEffect();
    filter.destroy();
    await expect(filter.ready).rejects.toMatchObject({ name: 'AbortError' });
  });

  it('registration is cached: addModule not called again for same context+name after first load', async () => {
    // Use a fresh unique worklet name to avoid cross-test cache contamination.
    const uniqueName = `test-worklet-cache-${Date.now()}`;
    class CacheTestFilter extends TestWorkletEffect {
      protected override get _workletName(): string {
        return uniqueName;
      }
    }

    // First load
    const filter1 = new CacheTestFilter();
    await filter1.ready;
    const countAfterFirst = addModuleMock.mock.calls.length;

    // Second filter with the same name - should not call addModule again
    const filter2 = new CacheTestFilter();
    await filter2.ready;
    expect(addModuleMock.mock.calls.length).toBe(countAfterFirst);

    filter1.destroy();
    filter2.destroy();
  });

  // ---------------------------------------------------------------------------
  // Dry/wet gain staging (Task 1)
  // ---------------------------------------------------------------------------

  it('creates dry and wet gains; wet path is silent before the worklet loads', () => {
    const ctx = getAudioContext();
    const originalCreateGain = ctx.createGain.bind(ctx);
    let callCount = 0;
    let dryGainNode: GainNode | null = null;
    let wetGainNode: GainNode | null = null;

    vi.spyOn(ctx, 'createGain').mockImplementation(() => {
      const node = originalCreateGain();
      vi.spyOn(node.gain, 'setValueAtTime');
      callCount++;

      if (callCount === 3) {
        dryGainNode = node;
      }

      if (callCount === 4) {
        wetGainNode = node;
      }

      return node;
    });

    const filter = new TestWorkletEffect();
    // input, output, dry, wet - at least 4 gains
    expect(callCount).toBeGreaterThanOrEqual(4);
    expect(filter['_dryGain']).not.toBeNull();
    expect(filter['_wetGain']).not.toBeNull();
    // dry initialized to 1, wet initialized to 0 (silent until worklet loads)
    expect(dryGainNode!.gain.setValueAtTime as unknown as MockInstance).toHaveBeenCalledWith(1, expect.anything());
    expect(wetGainNode!.gain.setValueAtTime as unknown as MockInstance).toHaveBeenCalledWith(0, expect.anything());
    filter.destroy();
  });

  it('wet setter clamps to [0,1] and is reflected once the worklet is ready', async () => {
    const filter = new TestWorkletEffect();
    await filter.ready;

    vi.spyOn(filter['_dryGain']!.gain, 'setTargetAtTime');
    vi.spyOn(filter['_wetGain']!.gain, 'setTargetAtTime');

    filter.wet = 0.25;
    expect(filter.wet).toBe(0.25);
    expect(filter['_dryGain']!.gain.setTargetAtTime).toHaveBeenCalledWith(0.75, expect.anything(), expect.anything());
    expect(filter['_wetGain']!.gain.setTargetAtTime).toHaveBeenCalledWith(0.25, expect.anything(), expect.anything());
    filter.wet = 5;
    expect(filter.wet).toBe(1);
    filter.wet = -1;
    expect(filter.wet).toBe(0);
    filter.destroy();
  });

  it('keeps the unity dry bypass while a configured wet mix is waiting for its worklet', async () => {
    let finish!: () => void;
    addModuleMock.mockReturnValue(
      new Promise<void>(resolve => {
        finish = resolve;
      }),
    );

    class LoadingEffect extends TestWorkletEffect {
      protected override get _workletName(): string {
        return 'test-pending-wet-mix';
      }
    }

    const filter = new LoadingEffect();
    const dry = vi.spyOn(filter['_dryGain']!.gain, 'setTargetAtTime');
    const wet = vi.spyOn(filter['_wetGain']!.gain, 'setTargetAtTime');
    filter.wet = 0.75;

    expect(dry).not.toHaveBeenCalled();
    expect(wet).not.toHaveBeenCalled();
    expect(filter._isInitialized).toBe(false);

    finish();
    await filter.ready;

    expect(dry).toHaveBeenCalledWith(0.25, expect.any(Number), 0.01);
    expect(wet).toHaveBeenCalledWith(0.75, expect.any(Number), 0.01);
    expect(filter._isInitialized).toBe(true);
    filter.destroy();
  });

  it('a failing setup hook restores dry bypass and retires its partial processor', async () => {
    const failure = new Error('auxiliary setup failed');
    class BrokenHookEffect extends TestWorkletEffect {
      protected override get _workletName(): string {
        return 'test-broken-ready-hook';
      }

      protected override get _dryLatencySeconds(): number {
        return 0.02;
      }

      protected override _onWorkletReady(): void {
        throw failure;
      }
    }

    const filter = new BrokenHookEffect();
    const dry = vi.spyOn(filter['_dryGain']!.gain, 'setValueAtTime');
    const wet = vi.spyOn(filter['_wetGain']!.gain, 'setValueAtTime');
    filter.wet = 0.75;

    await expect(filter.ready).rejects.toBe(failure);

    expect(filter['_workletNode']).toBeNull();
    expect(filter['_dryDelay']).toBeNull();
    expect(dry).toHaveBeenLastCalledWith(1, expect.any(Number));
    expect(wet).toHaveBeenLastCalledWith(0, expect.any(Number));
    expect(filter._isInitialized).toBe(false);
    filter.destroy();
  });

  it('after the worklet loads, the configured wet mix is applied (default wet=1)', async () => {
    const ctx = getAudioContext();
    const originalCreateGain = ctx.createGain.bind(ctx);
    let callCount = 0;
    let dryGainNode: GainNode | null = null;
    let wetGainNode: GainNode | null = null;

    vi.spyOn(ctx, 'createGain').mockImplementation(() => {
      const node = originalCreateGain();
      vi.spyOn(node.gain, 'setTargetAtTime');
      callCount++;

      if (callCount === 3) {
        dryGainNode = node;
      }

      if (callCount === 4) {
        wetGainNode = node;
      }

      return node;
    });

    const filter = new TestWorkletEffect();
    await filter.ready;
    // Default wet=1: dryGain.setTargetAtTime(0, ...), wetGain.setTargetAtTime(1, ...)
    expect(dryGainNode!.gain.setTargetAtTime as unknown as MockInstance).toHaveBeenCalledWith(0, expect.anything(), expect.anything());
    expect(wetGainNode!.gain.setTargetAtTime as unknown as MockInstance).toHaveBeenCalledWith(1, expect.anything(), expect.anything());
    filter.destroy();
  });

  // ---------------------------------------------------------------------------
  // Dry-latency compensation (Task 2)
  // ---------------------------------------------------------------------------

  it('inserts a dry-path DelayNode when _dryLatencySeconds > 0', async () => {
    const ctx = getAudioContext();
    const delaySpy = vi.spyOn(ctx, 'createDelay');
    class DelayedFilter extends TestWorkletEffect {
      protected override get _dryLatencySeconds(): number {
        return 0.02;
      }
    }
    const filter = new DelayedFilter();
    // Delay is created in the worklet-ready callback, not synchronously.
    expect(delaySpy).not.toHaveBeenCalled();
    await filter.ready;
    expect(delaySpy).toHaveBeenCalled();
    expect(filter['_dryDelay']).not.toBeNull();
    expect(filter['_dryDelay']!.delayTime.value).toBeCloseTo(0.02, 5);
    filter.destroy();
  });

  it('does not create a DelayNode when _dryLatencySeconds is 0 (default)', async () => {
    const ctx = getAudioContext();
    const delaySpy = vi.spyOn(ctx, 'createDelay');
    const filter = new TestWorkletEffect();
    await filter.ready;
    expect(delaySpy).not.toHaveBeenCalled();
    expect(filter['_dryDelay']).toBeNull();
    filter.destroy();
  });

  it('_sampleRate uses the real context rate (not the 48000 fallback) when _dryLatencySeconds is read at worklet-ready', async () => {
    // The mock AudioContext has sampleRate=44100 (not 48000). A subclass that
    // derives _dryLatencySeconds from this._sampleRate must see 44100, so the
    // resulting delayTime reflects 1000/44100, NOT the wrong 1000/48000.
    // _dryLatencySeconds is now read in the worklet-ready callback (async),
    // where _outputGain.context.sampleRate is already 44100.
    class SampleRateFilter extends TestWorkletEffect {
      protected override get _dryLatencySeconds(): number {
        return 1000 / this._sampleRate;
      }
    }
    const filter = new SampleRateFilter();
    await filter.ready;
    const expected = 1000 / 44100; // ~0.022676
    const wrong = 1000 / 48000; // ~0.020833
    expect(filter['_dryDelay']).not.toBeNull();
    // Must be close to the 44100-based value, not the 48000 fallback.
    expect(filter['_dryDelay']!.delayTime.value).toBeCloseTo(expected, 5);
    expect(filter['_dryDelay']!.delayTime.value).not.toBeCloseTo(wrong, 5);
    filter.destroy();
  });

  // ---------------------------------------------------------------------------
  // Construction before the audio context is ready
  // ---------------------------------------------------------------------------

  it('defers setup when constructed before the audio context is ready', () => {
    const ctx = getAudioContext();
    const gainSpy = vi.spyOn(ctx, 'createGain');
    const originalState = ctx.state;
    mutable(ctx).state = 'suspended';

    const filter = new TestWorkletEffect();
    // Nothing set up yet - inputNode/outputNode still throw.
    expect(gainSpy).not.toHaveBeenCalled();
    expect(() => filter.inputNode).toThrow('input node accessed before audio context is ready.');
    expect(() => filter.outputNode).toThrow('output node accessed before audio context is ready.');
    // _sampleRate falls back to 48000 before the output gain exists.
    expect(filter['_sampleRate']).toBe(48000);

    mutable(ctx).state = originalState;
    filter.destroy();
  });

  it('sets up once the context becomes ready, running the pending handler', async () => {
    const ctx = getAudioContext();
    const gainSpy = vi.spyOn(ctx, 'createGain');
    const originalState = ctx.state;
    mutable(ctx).state = 'suspended';

    const filter = new TestWorkletEffect();
    expect(gainSpy).not.toHaveBeenCalled();

    mutable(ctx).state = originalState;
    onAudioContextReady.dispatch(ctx);

    expect(gainSpy).toHaveBeenCalled();
    expect(() => filter.inputNode).not.toThrow();
    await filter.ready;
    expect(filter['_workletNode']).not.toBeNull();

    filter.destroy();
  });

  it('wet setter no-ops safely before the dry/wet gains exist', () => {
    const ctx = getAudioContext();
    const originalState = ctx.state;
    mutable(ctx).state = 'suspended';

    const filter = new TestWorkletEffect();
    expect(() => (filter.wet = 0.5)).not.toThrow();
    expect(filter.wet).toBe(0.5);

    mutable(ctx).state = originalState;
    filter.destroy();
  });

  it('_setAudioParam ramps a known worklet parameter and is a no-op for an unknown one', async () => {
    const filter = new TestWorkletEffect();
    await filter.ready;

    const node = filter['_workletNode']!;
    const knownParam = node.parameters.get('threshold')!;
    const setTargetSpy = vi.spyOn(knownParam, 'setTargetAtTime');

    filter['_setAudioParam']('threshold', -10);
    expect(setTargetSpy).toHaveBeenCalledWith(-10, expect.any(Number), expect.any(Number));

    // Unknown parameter name: parameters.get() returns undefined, no-op.
    expect(() => filter['_setAudioParam']('does-not-exist', 1)).not.toThrow();

    filter.destroy();
  });
});
