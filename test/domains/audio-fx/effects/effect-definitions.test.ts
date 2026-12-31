import { AudioBus, type AudioEffect, getAudioContext } from '@codexo/exojs/audio';

import { AutoWahEffect } from '../../../../src/audio/dsp/effects/AutoWahEffect';
import { BitCrusherEffect } from '../../../../src/audio/dsp/effects/BitCrusherEffect';
import { ChorusEffect } from '../../../../src/audio/dsp/effects/ChorusEffect';
import { CompressorEffect } from '../../../../src/audio/dsp/effects/CompressorEffect';
import { ConvolutionEffect } from '../../../../src/audio/dsp/effects/ConvolutionEffect';
import { DelayEffect } from '../../../../src/audio/dsp/effects/DelayEffect';
import { DistortionEffect } from '../../../../src/audio/dsp/effects/DistortionEffect';
import { DuckingEffect } from '../../../../src/audio/dsp/effects/DuckingEffect';
import { EqualizerEffect } from '../../../../src/audio/dsp/effects/EqualizerEffect';
import { FlangerEffect } from '../../../../src/audio/dsp/effects/FlangerEffect';
import { GranularEffect } from '../../../../src/audio/dsp/effects/GranularEffect';
import { LimiterEffect } from '../../../../src/audio/dsp/effects/LimiterEffect';
import { PhaserEffect } from '../../../../src/audio/dsp/effects/PhaserEffect';
import { PingPongDelayEffect } from '../../../../src/audio/dsp/effects/PingPongDelayEffect';
import { PitchShiftEffect } from '../../../../src/audio/dsp/effects/PitchShiftEffect';
import { ReverbEffect } from '../../../../src/audio/dsp/effects/ReverbEffect';
import { RingModulatorEffect } from '../../../../src/audio/dsp/effects/RingModulatorEffect';
import { TremoloEffect } from '../../../../src/audio/dsp/effects/TremoloEffect';
import { VocoderEffect } from '../../../../src/audio/dsp/effects/VocoderEffect';

interface Fixture {
  readonly name: string;
  readonly create: (bus: AudioBus) => AudioEffect;
  readonly values: Readonly<Record<string, number | boolean | string>>;
}

const fixtures: readonly Fixture[] = [
  { name: 'auto wah', create: () => new AutoWahEffect(), values: { baseFrequency: 300, sensitivity: 3, q: 5, responseMs: 40, wet: 0.3 } },
  { name: 'bit crusher', create: () => new BitCrusherEffect(), values: { bits: 5, frequencyReduction: 0.4, wet: 0.3 } },
  { name: 'chorus', create: () => new ChorusEffect(), values: { delayMs: 10, depthMs: 2, rateHz: 2, wet: 0.3 } },
  { name: 'compressor', create: () => new CompressorEffect(), values: { threshold: -35, knee: 15, ratio: 3, attack: 0.1, release: 0.4 } },
  { name: 'convolution', create: () => new ConvolutionEffect(), values: { wet: 0.3, normalize: false, gain: 2 } },
  { name: 'delay', create: () => new DelayEffect(), values: { delaySeconds: 0.6, feedback: 0.3, wet: 0.2 } },
  { name: 'distortion', create: () => new DistortionEffect(), values: { drive: 0.7, wet: 0.3, oversample: '2x', tone: 0.2 } },
  {
    name: 'ducking',
    create: bus => new DuckingEffect({ sidechain: bus }),
    values: { threshold: -35, ratio: 7, attackMs: 15, releaseMs: 250, wet: 0.3 },
  },
  {
    name: 'equalizer',
    create: () => new EqualizerEffect(),
    values: { low: 2, mid: 3, high: 4, lowFrequency: 400, midFrequency: 1200, highFrequency: 7000 },
  },
  { name: 'flanger', create: () => new FlangerEffect(), values: { delayMs: 4, depthMs: 2, rateHz: 3, feedback: 0.4, wet: 0.3 } },
  {
    name: 'granular',
    create: () => new GranularEffect(),
    values: { grainSize: 0.1, density: 30, spread: 0.4, pitchMin: 0.5, pitchMax: 2, wet: 0.3 },
  },
  {
    name: 'limiter',
    create: () => new LimiterEffect(),
    values: { threshold: -9, attack: 0.01, release: 0.1, wet: 0.3, ratio: 15, knee: 5 },
  },
  {
    name: 'phaser',
    create: () => new PhaserEffect({ stages: 6 }),
    values: { rateHz: 2, baseFrequency: 800, depth: 0.4, feedback: 0.5, wet: 0.3 },
  },
  { name: 'ping pong delay', create: () => new PingPongDelayEffect(), values: { delayTime: 0.4, feedback: 0.2, wet: 0.3 } },
  { name: 'pitch shift', create: () => new PitchShiftEffect(), values: { pitch: 1.5, wet: 0.3 } },
  { name: 'reverb', create: () => new ReverbEffect(), values: { durationSeconds: 0.1, decay: 3, wet: 0.3 } },
  { name: 'ring modulator', create: () => new RingModulatorEffect(), values: { frequency: 800, waveform: 'square', wet: 0.3 } },
  { name: 'tremolo', create: () => new TremoloEffect(), values: { rateHz: 3, depth: 0.4, wet: 0.3 } },
  { name: 'vocoder', create: bus => new VocoderEffect({ modulator: bus }), values: { envelopeSmoothing: 0.02, wet: 0.3 } },
];

describe('built-in effect definitions', () => {
  let bus: AudioBus;

  beforeEach(() => {
    getAudioContext();
    bus = new AudioBus('definition-aux');
    vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:effect-definition');
    vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {});
  });

  afterEach(() => {
    bus.destroy();
    vi.restoreAllMocks();
  });

  it.each(fixtures)('$name captures current values and gives each runtime its own graph', async ({ create, values }) => {
    const effect = create(bus);
    Object.assign(effect, values);
    const definition = effect.snapshot();
    const first = definition.instantiate();
    const second = definition.instantiate();

    await Promise.all([effect.ready, first.ready, second.ready]);

    expect(first).toMatchObject(values);
    expect(second).toMatchObject(values);
    expect(first.inputNode).not.toBe(effect.inputNode);
    expect(second.inputNode).not.toBe(first.inputNode);
    expect(second.outputNode).not.toBe(first.outputNode);

    if (first instanceof PhaserEffect) {
      expect(first.stages).toBe(6);
    }

    effect.destroy();
    first.destroy();

    const later = definition.instantiate();
    await later.ready;
    expect(later).toMatchObject(values);
    expect(second.destroyed).toBe(false);
    second.destroy();
    later.destroy();
  });

  it('freezes values before a later edit to the source effect', () => {
    const effect = new DelayEffect({ delaySeconds: 0.3, feedback: 0.4, wet: 0.5 });
    const definition = effect.snapshot();
    effect.delaySeconds = 0.8;
    effect.feedback = 0.7;
    effect.wet = 0.9;
    const runtime = definition.instantiate() as DelayEffect;

    expect(runtime.delaySeconds).toBe(0.3);
    expect(runtime.feedback).toBe(0.4);
    expect(runtime.wet).toBe(0.5);
    effect.destroy();
    runtime.destroy();
  });

  it('retains the configured sidechain and modulation buses as borrowed resources', async () => {
    const connect = vi.spyOn(bus.getOutputNode()!, 'connect');
    const ducker = new DuckingEffect({ sidechain: bus });
    const vocoder = new VocoderEffect({ modulator: bus });
    const duckRuntime = ducker.snapshot().instantiate();
    const vocoderRuntime = vocoder.snapshot().instantiate();

    await Promise.all([ducker.ready, vocoder.ready, duckRuntime.ready, vocoderRuntime.ready]);
    expect(connect).toHaveBeenCalledTimes(4);

    ducker.destroy();
    vocoder.destroy();
    duckRuntime.destroy();
    vocoderRuntime.destroy();
    expect(bus.getOutputNode()).not.toBeNull();
  });

  it('preserves constructor-only options in fresh worklet instances', async () => {
    const construct = vi.spyOn(globalThis, 'AudioWorkletNode');
    const granular = new GranularEffect({ bufferSeconds: 3, normalizeGain: true });
    const vocoder = new VocoderEffect({ modulator: bus, numBands: 8, minHz: 120, maxHz: 4000, bandQ: 6 });
    const pitch = new PitchShiftEffect({ grainSize: 2048 });
    const runtimes = [granular.snapshot().instantiate(), vocoder.snapshot().instantiate(), pitch.snapshot().instantiate()];

    await Promise.all([granular.ready, vocoder.ready, pitch.ready, ...runtimes.map(effect => effect.ready)]);
    expect(construct).toHaveBeenCalledWith(
      expect.anything(),
      'exojs-granular',
      expect.objectContaining({ processorOptions: { bufferSeconds: 3, normalizeGain: true } }),
    );
    expect(construct).toHaveBeenCalledWith(
      expect.anything(),
      'exojs-vocoder',
      expect.objectContaining({ processorOptions: { numBands: 8, minHz: 120, maxHz: 4000, bandQ: 6 } }),
    );
    expect(construct).toHaveBeenCalledWith(
      expect.anything(),
      'exojs-pitch-shift',
      expect.objectContaining({ processorOptions: { grainSize: 2048 } }),
    );

    granular.destroy();
    vocoder.destroy();
    pitch.destroy();

    for (const effect of runtimes) {
      effect.destroy();
    }
  });

  it('preserves a tremolo auto-pan graph in its runtime', () => {
    const effect = new TremoloEffect({ autoPan: true });
    const createPan = vi.spyOn(getAudioContext(), 'createStereoPanner');
    const runtime = effect.snapshot().instantiate() as TremoloEffect;

    expect(runtime.autoPan).toBe(true);
    expect(createPan).toHaveBeenCalledTimes(1);
    effect.destroy();
    runtime.destroy();
  });
});
