import type { AudioBus } from '#audio/AudioBus';
import type { AudioSystem } from '#audio/AudioSystem';
import type { Voice } from '#audio/Playable';
import { SoundVoice } from '#audio/SoundVoice';

const SAMPLE_RATE = 48000;
const QUANTUM = 128;

class SpatialSoundVoice extends SoundVoice {
  public doppler(ratio: number): void {
    this._applyDopplerRate(ratio);
  }
}

/** Only registry ownership is a fixture; the voice, graph and samples are native. */
const createVoice = (context: OfflineAudioContext, buffer: AudioBuffer, output: GainNode, offset = 0, end = buffer.duration) => {
  const registered = new Set<Voice>();
  const system = {
    _registerVoice: (voice: Voice): void => {
      registered.add(voice);
    },
    _unregisterVoice: (voice: Voice): void => {
      registered.delete(voice);
    },
  } as unknown as AudioSystem;
  const voice = new SpatialSoundVoice({
    audioContext: context as unknown as AudioContext,
    output,
    bus: {} as AudioBus,
    system,
    volume: 1,
    autoConnect: false,
    buffer,
    offset,
    loop: false,
    playbackRate: 1,
    detune: 0,
    window: { base: 0, end, loopStart: 0, loopEnd: end },
  });

  return { voice, registered };
};

const rampBuffer = (context: OfflineAudioContext, seconds: number): AudioBuffer => {
  const buffer = context.createBuffer(1, seconds * context.sampleRate, context.sampleRate);
  const samples = buffer.getChannelData(0);

  for (let frame = 0; frame < samples.length; frame++) {
    // Encodes source position directly without a zero crossing ambiguity.
    samples[frame] = 0.125 + frame / context.sampleRate / 16;
  }

  return buffer;
};

const suspendAt = (context: OfflineAudioContext, block: number): Promise<void> =>
  // Chromium truncates to an integer sample before rounding up to a quantum.
  // The quarter-sample interior protects that integer from division noise.
  // Each test also checks the observed frame, so this is not a timing assumption.
  context.suspend((block * QUANTUM + 0.25) / context.sampleRate);

const finishRendering = async (
  context: OfflineAudioContext,
  rendered: Promise<AudioBuffer>,
  suspensions: Array<Promise<void>>,
): Promise<void> => {
  const resume = async (): Promise<void> => {
    if (context.state === 'suspended') {
      await context.resume();
    }
  };

  // A failed assertion or native call must not leave the offline graph parked
  // at one of the later checkpoints.
  await resume();
  await Promise.all(
    suspensions.map(async point => {
      await point;
      await resume();
    }),
  );
  await rendered;
};

describe('SoundVoice source progress with native offline rendering', () => {
  test.each([
    { name: 'playback rate', rate: 20, detune: 0, doppler: 1 },
    { name: 'detune', rate: 1, detune: 1200, doppler: 1 },
    { name: 'combined targets', rate: 4, detune: 1200, doppler: 1 },
    { name: 'opposing targets', rate: 0.1, detune: 2400, doppler: 1 },
    { name: 'Doppler', rate: 1, detune: 0, doppler: 2 },
  ])('tracks rendered $name progress and preserves the existing audible automation', async ({ rate, detune, doppler }) => {
    const context = new OfflineAudioContext(2, 144 * QUANTUM, SAMPLE_RATE);
    const buffer = rampBuffer(context, 8);
    const merger = context.createChannelMerger(2);
    const output = context.createGain();

    output.connect(merger, 0, 0);
    merger.connect(context.destination);

    const { voice } = createVoice(context, buffer, output);
    const reference = context.createBufferSource();

    reference.buffer = buffer;
    reference.connect(merger, 0, 1);
    reference.start(0, 0, buffer.duration);

    const change = suspendAt(context, 8);
    const observe = suspendAt(context, 40);
    const observeSettled = suspendAt(context, 128);
    const rendered = context.startRendering();

    try {
      await change;

      const now = context.currentTime;
      const changeFrame = Math.round(now * SAMPLE_RATE);

      voice.playbackRate = rate;
      voice.detune = detune;
      reference.playbackRate.setTargetAtTime(rate, now, 0.01);
      reference.detune.setTargetAtTime(detune, now, 0.01);

      if (doppler !== 1) {
        voice.doppler(doppler);
        reference.playbackRate.setTargetAtTime(rate * doppler, now, 0.01);
      }

      await context.resume();
      await observe;

      const position = voice.time;
      const frame = Math.round(context.currentTime * SAMPLE_RATE);

      await context.resume();
      await observeSettled;

      const settledPosition = voice.time;
      const settledFrame = Math.round(context.currentTime * SAMPLE_RATE);

      await context.resume();

      const result = await rendered;
      const actual = result.getChannelData(0);
      const originalAutomation = result.getChannelData(1);
      const renderedPosition = (actual[frame]! - 0.125) * 16;
      let largestDifference = 0;

      for (let i = 0; i < actual.length; i++) {
        largestDifference = Math.max(largestDifference, Math.abs(actual[i]! - originalAutomation[i]!));
      }

      expect(largestDifference).toBeLessThan(1e-6);
      expect(changeFrame).toBe(8 * QUANTUM);
      expect(frame).toBe(40 * QUANTUM);
      expect(settledFrame).toBe(128 * QUANTUM);
      // Two source samples cover f32 signal encoding and native resampling;
      // a whole-quantum time tolerance would hide the original phase defect.
      expect(Math.abs(position - renderedPosition)).toBeLessThan(2 / SAMPLE_RATE);
      // Native engines may snap an asymptotic target to its endpoint early.
      // Verify the accumulated phase after that convergence as well.
      expect(Math.abs(settledPosition - (actual[settledFrame]! - 0.125) * 16)).toBeLessThan(2 / SAMPLE_RATE);
    } finally {
      voice.stop();
      reference.disconnect();
      output.disconnect();
      merger.disconnect();
      await finishRendering(context, rendered, [change, observe, observeSettled]);
    }
  });

  test.each(['pause', 'hold'] as const)('does not retire the last native source samples on %s', async operation => {
    const context = new OfflineAudioContext(1, 374 * QUANTUM, SAMPLE_RATE);
    const buffer = rampBuffer(context, 1);
    const output = context.createGain();

    output.connect(context.destination);

    const { voice, registered } = createVoice(context, buffer, output);
    const ended = new Promise<void>(resolve => voice.onEnd.add(resolve));
    const change = suspendAt(context, 368);
    const halt = suspendAt(context, 370);
    const resume = suspendAt(context, 372);
    const rendered = context.startRendering();

    try {
      await change;
      const changeFrame = Math.round(context.currentTime * SAMPLE_RATE);

      voice.playbackRate = 20;
      await context.resume();
      await halt;

      const haltedFrame = Math.round(context.currentTime * SAMPLE_RATE);

      if (operation === 'pause') {
        voice.pause();
      } else {
        voice._setHeld(true);
      }

      const position = voice.time;
      const endedWhileHalted = voice.ended;
      const registeredWhileHalted = registered.has(voice);

      await context.resume();
      await resume;
      const heldPosition = voice.time;

      const resumedFrame = Math.round(context.currentTime * SAMPLE_RATE);

      if (operation === 'pause') {
        voice.resume();
      } else {
        voice._setHeld(false);
      }

      await context.resume();

      const result = (await rendered).getChannelData(0);

      await ended;
      expect(changeFrame).toBe(368 * QUANTUM);
      expect(haltedFrame).toBe(370 * QUANTUM);
      expect(resumedFrame).toBe(372 * QUANTUM);
      expect(endedWhileHalted).toBe(false);
      expect(registeredWhileHalted).toBe(true);
      expect(position).toBeGreaterThan(0.998);
      expect(position).toBeLessThan(0.999);
      expect(heldPosition).toBe(position);
      expect(result.subarray(haltedFrame, resumedFrame).every(sample => sample === 0)).toBe(true);
      expect(Math.abs((result[resumedFrame]! - 0.125) * 16 - position)).toBeLessThan(2 / SAMPLE_RATE);
      expect(result[resumedFrame]! > 0).toBe(true);
      expect(result.at(-1)).toBe(0);
      expect(voice.ended).toBe(true);
      expect(registered.size).toBe(0);
    } finally {
      voice.stop();
      output.disconnect();
      await finishRendering(context, rendered, [change, halt, resume]);
    }
  });
});
