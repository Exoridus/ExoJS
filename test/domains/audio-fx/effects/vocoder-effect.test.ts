import { getAudioContext } from '@codexo/exojs/audio';
import { AudioBus } from '@codexo/exojs/audio';
import type { MockInstance } from 'vitest';

import { VocoderEffect } from '../../../../src/audio/dsp/effects/VocoderEffect';

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

const makeModulatorBus = (): AudioBus => new AudioBus('modulator-test');

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

describe('VocoderEffect', () => {
  let addModuleMock: MockInstance;

  beforeEach(() => {
    const ctx = getAudioContext();
    addModuleMock = vi.fn().mockResolvedValue(undefined);
    (ctx as unknown as { audioWorklet: { addModule: MockInstance } }).audioWorklet.addModule = addModuleMock;
    vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:vocoder-url');
    vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => undefined);
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  // -------------------------------------------------------------------------
  // 1. Constructor throws if no modulator
  // -------------------------------------------------------------------------
  describe('constructor validation', () => {
    it.each([
      { numBands: 16.5 },
      { numBands: 0 },
      { numBands: -1 },
      { numBands: NaN },
      { numBands: Infinity },
      { numBands: 65 },
      { minHz: 0 },
      { minHz: -80 },
      { minHz: NaN },
      { maxHz: Infinity },
      { minHz: 8000, maxHz: 80 },
      { bandQ: 0 },
      { bandQ: -1 },
      { bandQ: NaN },
      { bandQ: Infinity },
      { bandQ: Number.MIN_VALUE },
      { bandQ: 1e308 },
      { minHz: Number.MIN_VALUE },
    ])('rejects invalid filter-bank parameters without allocating an effect graph: %j', options => {
      const modulator = makeModulatorBus();
      const createGain = vi.spyOn(getAudioContext(), 'createGain');

      try {
        expect(() => {
          const effect = new VocoderEffect({ modulator, ...options });
          effect.destroy();
        }).toThrow(expect.objectContaining({ name: 'RangeError' }));
        expect(createGain).not.toHaveBeenCalled();
      } finally {
        modulator.destroy();
      }
    });

    it('accepts the documented maximum of 64 bands', () => {
      const modulator = makeModulatorBus();

      try {
        const effect = new VocoderEffect({ modulator, numBands: 64 });

        effect.destroy();
      } finally {
        modulator.destroy();
      }
    });

    it('rejects readiness before creating a worklet whose band centers reach Nyquist', async () => {
      const modulator = makeModulatorBus();
      const effect = new VocoderEffect({ modulator, maxHz: getAudioContext().sampleRate / 2 });

      try {
        await expect(effect.ready).rejects.toThrow(expect.objectContaining({ name: 'RangeError' }));
        expect(effect['_workletNode']).toBeNull();
      } finally {
        effect.destroy();
        modulator.destroy();
      }
    });

    it('accepts a single band whose unused upper bound exceeds Nyquist', async () => {
      const modulator = makeModulatorBus();
      const effect = new VocoderEffect({ modulator, numBands: 1, minHz: 80, maxHz: getAudioContext().sampleRate });

      try {
        await effect.ready;
        expect(effect['_workletNode']).not.toBeNull();
      } finally {
        effect.destroy();
        modulator.destroy();
      }
    });

    it('throws if no modulator is provided', () => {
      expect(() => {
        new VocoderEffect({} as never);
      }).toThrow('VocoderEffect requires a modulator AudioBus.');
    });

    it('tears down the base worklet graph when construction throws', () => {
      const destroy = vi.spyOn(VocoderEffect.prototype, 'destroy');

      expect(() => new VocoderEffect({} as never)).toThrow();
      expect(destroy).toHaveBeenCalledTimes(1);
    });

    it('throws if modulator is null', () => {
      expect(() => {
        new VocoderEffect({ modulator: null as never });
      }).toThrow('VocoderEffect requires a modulator AudioBus.');
    });
  });

  // -------------------------------------------------------------------------
  // 2. Default values
  // -------------------------------------------------------------------------
  describe('default values', () => {
    it('defaults wet to 1.0', () => {
      const modulator = makeModulatorBus();
      const filter = new VocoderEffect({ modulator });
      expect(filter.wet).toBe(1);
      filter.destroy();
    });

    it('defaults envelopeSmoothing to 0.005', () => {
      const modulator = makeModulatorBus();
      const filter = new VocoderEffect({ modulator });
      expect(filter.envelopeSmoothing).toBe(0.005);
      filter.destroy();
    });
  });

  // -------------------------------------------------------------------------
  // 3. Constructor clamping
  // -------------------------------------------------------------------------
  describe('constructor clamping', () => {
    it('clamps wet to 0 if below range', () => {
      const modulator = makeModulatorBus();
      const filter = new VocoderEffect({ modulator, wet: -1 });
      expect(filter.wet).toBe(0);
      filter.destroy();
    });

    it('clamps wet to 1 if above range', () => {
      const modulator = makeModulatorBus();
      const filter = new VocoderEffect({ modulator, wet: 5 });
      expect(filter.wet).toBe(1);
      filter.destroy();
    });

    it('clamps envelopeSmoothing to 0.0001 if below range', () => {
      const modulator = makeModulatorBus();
      const filter = new VocoderEffect({ modulator, envelopeSmoothing: 0 });
      expect(filter.envelopeSmoothing).toBe(0.0001);
      filter.destroy();
    });

    it('clamps envelopeSmoothing to 0.1 if above range', () => {
      const modulator = makeModulatorBus();
      const filter = new VocoderEffect({ modulator, envelopeSmoothing: 1 });
      expect(filter.envelopeSmoothing).toBe(0.1);
      filter.destroy();
    });
  });

  // -------------------------------------------------------------------------
  // 4. Worklet lifecycle - 2 inputs
  // -------------------------------------------------------------------------
  describe('worklet lifecycle', () => {
    it('after await filter.ready: workletNode is not null', async () => {
      const modulator = makeModulatorBus();
      const filter = new VocoderEffect({ modulator });
      await filter.ready;
      expect(filter['_workletNode']).not.toBeNull();
      filter.destroy();
    });

    it('after await filter.ready: workletNode has 2 inputs (carrier + modulator) and a stereo output', async () => {
      let capturedOptions: AudioWorkletNodeOptions | undefined;
      const OrigAWN = globalThis.AudioWorkletNode;
      (globalThis.AudioWorkletNode as unknown as MockInstance) = vi.fn(function (
        c: AudioContext,
        name: string,
        options: AudioWorkletNodeOptions,
      ) {
        capturedOptions = options;

        return new OrigAWN(c, name, options);
      });

      const modulator = makeModulatorBus();
      const filter = new VocoderEffect({ modulator });
      await filter.ready;
      expect(capturedOptions?.numberOfInputs).toBe(2);
      expect(capturedOptions?.outputChannelCount).toEqual([2]);
      filter.destroy();
    });

    it('after await filter.ready: envelopeSmoothing worklet param and wet base gain are set', async () => {
      const modulator = makeModulatorBus();
      const filter = new VocoderEffect({ modulator, wet: 0.7, envelopeSmoothing: 0.01 });
      await filter.ready;
      const node = filter['_workletNode']!;
      const esParam = node.parameters.get('envelopeSmoothing') as unknown as { setTargetAtTime: MockInstance };
      expect(esParam.setTargetAtTime).toHaveBeenCalledWith(0.01, expect.anything(), expect.anything());
      // wet is now managed by the WorkletEffect base gain nodes, not the worklet param
      expect(filter.wet).toBe(0.7);
      filter.destroy();
    });

    it('processorOptions numBands is forwarded to AudioWorkletNode', async () => {
      let capturedOptions: AudioWorkletNodeOptions | undefined;
      const OrigAWN = globalThis.AudioWorkletNode;
      (globalThis.AudioWorkletNode as unknown as MockInstance) = vi.fn(function (
        c: AudioContext,
        name: string,
        options: AudioWorkletNodeOptions,
      ) {
        capturedOptions = options;

        return new OrigAWN(c, name, options);
      });

      const modulator = makeModulatorBus();
      const filter = new VocoderEffect({ modulator, numBands: 8 });
      await filter.ready;
      expect(capturedOptions?.processorOptions?.numBands).toBe(8);
      filter.destroy();
    });

    it('processorOptions minHz and maxHz are forwarded', async () => {
      let capturedOptions: AudioWorkletNodeOptions | undefined;
      const OrigAWN = globalThis.AudioWorkletNode;
      (globalThis.AudioWorkletNode as unknown as MockInstance) = vi.fn(function (
        c: AudioContext,
        name: string,
        options: AudioWorkletNodeOptions,
      ) {
        capturedOptions = options;

        return new OrigAWN(c, name, options);
      });

      const modulator = makeModulatorBus();
      const filter = new VocoderEffect({ modulator, minHz: 100, maxHz: 6000 });
      await filter.ready;
      expect(capturedOptions?.processorOptions?.minHz).toBe(100);
      expect(capturedOptions?.processorOptions?.maxHz).toBe(6000);
      filter.destroy();
    });

    it('processorOptions bandQ is forwarded', async () => {
      let capturedOptions: AudioWorkletNodeOptions | undefined;
      const OrigAWN = globalThis.AudioWorkletNode;
      (globalThis.AudioWorkletNode as unknown as MockInstance) = vi.fn(function (
        c: AudioContext,
        name: string,
        options: AudioWorkletNodeOptions,
      ) {
        capturedOptions = options;

        return new OrigAWN(c, name, options);
      });

      const modulator = makeModulatorBus();
      const filter = new VocoderEffect({ modulator, bandQ: 8 });
      await filter.ready;
      expect(capturedOptions?.processorOptions?.bandQ).toBe(8);
      filter.destroy();
    });

    it('modulator output is connected to worklet input 1 after ready', async () => {
      const modulator = makeModulatorBus();

      // Give modulator time to set up
      const modOutputConnectSpy = vi.fn();
      vi.spyOn(modulator, 'getOutputNode').mockReturnValue({
        connect: modOutputConnectSpy,
        disconnect: vi.fn(),
      } as unknown as GainNode);

      const filter = new VocoderEffect({ modulator });
      await filter.ready;

      // The modulator's output node should have been connected to the worklet at input 1
      expect(modOutputConnectSpy).toHaveBeenCalledWith(filter['_workletNode'], 0, 1);
      filter.destroy();
    });

    it('defers the cross-connection via onceSetup when modulator output is not yet available', async () => {
      const modulator = makeModulatorBus();
      const fakeConnect = vi.fn();
      const fakeOutputNode = { connect: fakeConnect, disconnect: vi.fn() } as unknown as GainNode;

      // First call (inside _onWorkletReady) returns null so the else/onceSetup branch is
      // taken; subsequent calls (inside the deferred callback) return a real node.
      let callCount = 0;
      const getOutputNodeSpy = vi.spyOn(modulator, 'getOutputNode').mockImplementation(() => {
        callCount++;

        return callCount === 1 ? null : fakeOutputNode;
      });
      const onceSetupSpy = vi.spyOn(modulator, 'onceSetup');

      const filter = new VocoderEffect({ modulator });
      await filter.ready;

      // The AudioBus is already set up (AudioContext ready), so onceSetup's real
      // implementation invokes the deferred callback synchronously within this call.
      expect(onceSetupSpy).toHaveBeenCalledTimes(1);
      expect(getOutputNodeSpy).toHaveBeenCalledTimes(2);
      expect(fakeConnect).toHaveBeenCalledWith(filter['_workletNode'], 0, 1);
      filter.destroy();
    });

    it('deferred onceSetup callback is a no-op if the modulator output is still unavailable', async () => {
      const modulator = makeModulatorBus();
      // Always returns null: neither the immediate check nor the deferred callback
      // ever obtains a real output node, so `.connect` must never be called.
      vi.spyOn(modulator, 'getOutputNode').mockReturnValue(null);
      const onceSetupSpy = vi.spyOn(modulator, 'onceSetup');

      const filter = new VocoderEffect({ modulator });
      await filter.ready;

      expect(onceSetupSpy).toHaveBeenCalledTimes(1);
      filter.destroy();
    });
  });

  // -------------------------------------------------------------------------
  // 5. Runtime setters
  // -------------------------------------------------------------------------
  describe('setters after ready', () => {
    it('setting wet updates base gain nodes', async () => {
      const modulator = makeModulatorBus();
      const filter = new VocoderEffect({ modulator });
      await filter.ready;
      vi.spyOn(filter['_dryGain']!.gain, 'setTargetAtTime');
      vi.spyOn(filter['_wetGain']!.gain, 'setTargetAtTime');
      filter.wet = 0.4;
      expect(filter.wet).toBe(0.4);
      expect(filter['_dryGain']!.gain.setTargetAtTime).toHaveBeenCalledWith(0.6, expect.anything(), expect.anything());
      expect(filter['_wetGain']!.gain.setTargetAtTime).toHaveBeenCalledWith(0.4, expect.anything(), expect.anything());
      filter.destroy();
    });

    it('setting envelopeSmoothing updates worklet param', async () => {
      const modulator = makeModulatorBus();
      const filter = new VocoderEffect({ modulator });
      await filter.ready;
      const node = filter['_workletNode']!;
      const param = node.parameters.get('envelopeSmoothing') as unknown as { setTargetAtTime: MockInstance };
      param.setTargetAtTime.mockClear();
      filter.envelopeSmoothing = 0.02;
      expect(filter.envelopeSmoothing).toBe(0.02);
      expect(param.setTargetAtTime).toHaveBeenCalledWith(0.02, expect.anything(), expect.anything());
      filter.destroy();
    });

    it('wet setter clamps to 0 min', async () => {
      const modulator = makeModulatorBus();
      const filter = new VocoderEffect({ modulator });
      await filter.ready;
      filter.wet = -10;
      expect(filter.wet).toBe(0);
      filter.destroy();
    });

    it('wet setter clamps to 1 max', async () => {
      const modulator = makeModulatorBus();
      const filter = new VocoderEffect({ modulator });
      await filter.ready;
      filter.wet = 99;
      expect(filter.wet).toBe(1);
      filter.destroy();
    });

    it('envelopeSmoothing setter clamps to 0.0001 min', async () => {
      const modulator = makeModulatorBus();
      const filter = new VocoderEffect({ modulator });
      await filter.ready;
      filter.envelopeSmoothing = -1;
      expect(filter.envelopeSmoothing).toBe(0.0001);
      filter.destroy();
    });

    it('envelopeSmoothing setter clamps to 0.1 max', async () => {
      const modulator = makeModulatorBus();
      const filter = new VocoderEffect({ modulator });
      await filter.ready;
      filter.envelopeSmoothing = 999;
      expect(filter.envelopeSmoothing).toBe(0.1);
      filter.destroy();
    });
  });

  // -------------------------------------------------------------------------
  // 6. destroy
  // -------------------------------------------------------------------------
  describe('destroy', () => {
    it('destroy cleans up without throwing', async () => {
      const modulator = makeModulatorBus();
      const filter = new VocoderEffect({ modulator });
      await filter.ready;
      expect(() => filter.destroy()).not.toThrow();
    });

    it('after destroy, inputNode throws', async () => {
      const modulator = makeModulatorBus();
      const filter = new VocoderEffect({ modulator });
      await filter.ready;
      filter.destroy();
      expect(() => filter.inputNode).toThrow();
    });

    it('double destroy is safe', async () => {
      const modulator = makeModulatorBus();
      const filter = new VocoderEffect({ modulator });
      await filter.ready;
      filter.destroy();
      expect(() => filter.destroy()).not.toThrow();
    });
  });
});
