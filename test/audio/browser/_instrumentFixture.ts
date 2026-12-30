import { server } from 'vitest/browser';

import type { AudioBus } from '#audio/AudioBus';
import type { AudioSystem } from '#audio/AudioSystem';
import { Envelope } from '#audio/Envelope';
import type { Voice } from '#audio/Playable';
import { type InstrumentLayer, SampleInstrumentVoice } from '#audio/SampleInstrumentVoice';
import { seconds } from '#core/units';

declare module 'vitest/browser' {
  interface BrowserCommands {
    recordInstrumentEvidence(name: string, value: unknown, sampleRate: number, channels: readonly number[][]): Promise<void>;
  }
}

/** Registry ownership is a fixture; native sources, parameters, graph and PCM are real. */
export const instrumentVoice = (context: OfflineAudioContext, layers: readonly InstrumentLayer[], startAt = 0, output?: GainNode) => {
  const active = new Set<Voice>();
  const system = {
    _registerVoice(voice: Voice) {
      active.add(voice);
    },
    _unregisterVoice(voice: Voice) {
      active.delete(voice);
    },
  } as unknown as AudioSystem;
  const destination = output ?? context.createGain();

  if (!output) {
    destination.connect(context.destination);
  }

  return new SampleInstrumentVoice({
    audioContext: context as unknown as AudioContext,
    output: destination,
    autoConnect: false,
    bus: {} as AudioBus,
    system,
    volume: 1,
    note: 60,
    noteVelocity: 1,
    layers,
    startAt,
    late: undefined,
    finished: () => {},
  });
};

export const flatLayer = (buffer: AudioBuffer): InstrumentLayer => ({
  buffer,
  offset: 0,
  end: buffer.duration,
  loop: undefined,
  oneShot: false,
  rate: 1,
  gain: 1,
  pan: 0,
  envelope: new Envelope({ attack: seconds(0), decay: seconds(0), sustainLevel: 1, release: seconds(0) }),
});

export const constantSample = (context: OfflineAudioContext, value = 0.25, duration = 1): AudioBuffer => {
  const buffer = context.createBuffer(1, Math.ceil(context.sampleRate * duration), context.sampleRate);
  buffer.getChannelData(0).fill(value);

  return buffer;
};

export const recordInstrumentEvidence = async (name: string, value: unknown, pcm?: AudioBuffer): Promise<void> => {
  console.info(`instrument-evidence ${JSON.stringify({ name, value })}`);

  if (typeof server.commands.recordInstrumentEvidence === 'function') {
    await server.commands.recordInstrumentEvidence(
      name,
      { browser: navigator.userAgent, ...Object(value) },
      pcm?.sampleRate ?? 0,
      pcm ? Array.from({ length: pcm.numberOfChannels }, (_, index) => Array.from(pcm.getChannelData(index))) : [],
    );
  }
};

export const suspendInstrumentAt = (context: OfflineAudioContext, block: number): Promise<void> =>
  context.suspend((block * 128 + 0.25) / context.sampleRate);

export const finishInstrumentRendering = async (
  context: OfflineAudioContext,
  rendered: Promise<AudioBuffer>,
  checkpoints: ReadonlyArray<Promise<void>>,
): Promise<void> => {
  const resume = async (): Promise<void> => {
    if (context.state === 'suspended') {
      await context.resume();
    }
  };

  await resume();
  await Promise.all(
    checkpoints.map(async checkpoint => {
      await checkpoint;
      await resume();
    }),
  );
  await rendered;
};
