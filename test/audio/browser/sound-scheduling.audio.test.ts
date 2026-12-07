import type { AudioBus } from '#audio/AudioBus';
import type { AudioSystem } from '#audio/AudioSystem';
import type { Voice } from '#audio/Playable';
import { SoundVoice } from '#audio/SoundVoice';
import type { Application } from '#core/Application';
import { SceneAudio } from '#core/scene/SceneAudio';
import { SceneAvailability } from '#core/scene/SceneAvailability';
import { SceneState } from '#core/scene/SceneState';

const SAMPLE_RATE = 48000;
const QUANTUM = 128;

/** Registry ownership is a fixture; source scheduling, graph processing and samples are native. */
const createVoice = (context: OfflineAudioContext, buffer: AudioBuffer, output: GainNode, startAt: number, offset = 0) => {
  const registered = new Set<Voice>();
  const system = {
    _registerVoice: (voice: Voice): void => {
      registered.add(voice);
    },
    _unregisterVoice: (voice: Voice): void => {
      registered.delete(voice);
    },
  } as unknown as AudioSystem;
  const voice = new SoundVoice({
    audioContext: context as unknown as AudioContext,
    output,
    bus: {} as AudioBus,
    system,
    volume: 1,
    autoConnect: false,
    buffer,
    startAt,
    offset,
    loop: false,
    playbackRate: 1,
    detune: 0,
    window: { base: 0, end: buffer.duration, loopStart: 0, loopEnd: buffer.duration },
  });

  return { voice, registered, system };
};

const signalBuffer = (context: OfflineAudioContext, seconds = 1): AudioBuffer => {
  const buffer = context.createBuffer(1, seconds * context.sampleRate, context.sampleRate);
  const samples = buffer.getChannelData(0);

  for (let frame = 0; frame < samples.length; frame++) {
    // Nonzero, monotonic PCM makes silence/onset and source offset observable.
    samples[frame] = 0.125 + frame / context.sampleRate / 16;
  }

  return buffer;
};

const suspendAt = (context: OfflineAudioContext, block: number): Promise<void> =>
  context.suspend((block * QUANTUM + 0.25) / context.sampleRate);

const finishRendering = async (
  context: OfflineAudioContext,
  rendered: Promise<AudioBuffer>,
  checkpoints: Array<Promise<void>>,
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

describe('scheduled SoundVoice native rendered onset', () => {
  test('renders silence until a non-quantum-aligned absolute deadline and preserves the source offset', async () => {
    const context = new OfflineAudioContext(1, SAMPLE_RATE / 2, SAMPLE_RATE);
    const output = context.createGain();
    output.connect(context.destination);
    const { voice } = createVoice(context, signalBuffer(context), output, 0.125, 0.25);

    try {
      const result = (await context.startRendering()).getChannelData(0);
      // 0.125 is exactly representable and means frame6000, not a128-frame boundary.
      expect(result.subarray(0, 6000).every(sample => sample === 0)).toBe(true);
      expect(result[6000]).toBeGreaterThan(0);
      expect(Math.abs((result[6000]! - 0.125) * 16 - 0.25)).toBeLessThan(2 / SAMPLE_RATE);
      expect(Math.abs((result[12000]! - 0.125) * 16 - 0.375)).toBeLessThan(2 / SAMPLE_RATE);
    } finally {
      voice.stop();
      output.disconnect();
    }
  });

  test('pre-onset seek and loop replacement keep their original rendered deadline', async () => {
    const context = new OfflineAudioContext(1, 100 * QUANTUM, SAMPLE_RATE);
    const output = context.createGain();
    output.connect(context.destination);
    const { voice } = createVoice(context, signalBuffer(context), output, (32 * QUANTUM) / SAMPLE_RATE);
    const mutate = suspendAt(context, 8);
    const observe = suspendAt(context, 24);
    const rendered = context.startRendering();

    try {
      await mutate;
      voice.seek(0.25);
      voice.loop = true;
      await context.resume();
      await observe;
      const before = voice.time;
      await context.resume();
      const samples = (await rendered).getChannelData(0);
      expect(before).toBe(0.25);
      expect(samples.subarray(0, 32 * QUANTUM).every(sample => sample === 0)).toBe(true);
      expect(samples[32 * QUANTUM]).toBeGreaterThan(0);
      expect(Math.abs((samples[32 * QUANTUM]! - 0.125) * 16 - 0.25)).toBeLessThan(2 / SAMPLE_RATE);
      expect(voice.ended).toBe(false);
    } finally {
      voice.stop();
      output.disconnect();
      await finishRendering(context, rendered, [mutate, observe]);
    }
  });

  test.each(['pause', 'scene hold'] as const)('freezes remaining context delay through %s and held mutations', async operation => {
    const context = new OfflineAudioContext(1, 100 * QUANTUM, SAMPLE_RATE);
    const output = context.createGain();
    output.connect(context.destination);
    const { voice, registered, system } = createVoice(context, signalBuffer(context), output, (32 * QUANTUM) / SAMPLE_RATE);
    let paused = false;
    const sceneAudio = new SceneAudio(
      { audio: system } as unknown as Application,
      () => SceneState.Active,
      () => paused,
    );
    sceneAudio.add(voice, { when: SceneAvailability.Active });
    const halt = suspendAt(context, 8);
    const resume = suspendAt(context, 48);
    const rendered = context.startRendering();

    try {
      await halt;
      const haltFrame = Math.round(context.currentTime * SAMPLE_RATE);

      if (operation === 'pause') {
        voice.pause();
      } else {
        paused = true;
        sceneAudio._sync();
      }

      voice.seek(0.25);
      voice.loop = true;
      const heldTime = voice.time;
      const callerPaused = voice.paused;
      await context.resume();
      await resume;
      const resumeFrame = Math.round(context.currentTime * SAMPLE_RATE);
      expect(voice.time).toBe(heldTime);

      if (operation === 'pause') {
        voice.resume();
      } else {
        paused = false;
        sceneAudio._sync();
      }

      await context.resume();
      const samples = (await rendered).getChannelData(0);
      expect(haltFrame).toBe(8 * QUANTUM);
      expect(resumeFrame).toBe(48 * QUANTUM);
      expect(heldTime).toBe(0.25);
      expect(callerPaused).toBe(operation === 'pause');
      expect(samples.subarray(0, 72 * QUANTUM).every(sample => sample === 0)).toBe(true);
      expect(samples[72 * QUANTUM]).toBeGreaterThan(0);
      expect(Math.abs((samples[72 * QUANTUM]! - 0.125) * 16 - 0.25)).toBeLessThan(2 / SAMPLE_RATE);
      expect(registered.has(voice)).toBe(true);
    } finally {
      sceneAudio.destroy();
      output.disconnect();
      await finishRendering(context, rendered, [halt, resume]);
    }
  });

  test('stop before onset renders no audio and releases native voice ownership', async () => {
    const context = new OfflineAudioContext(1, 64 * QUANTUM, SAMPLE_RATE);
    const output = context.createGain();
    output.connect(context.destination);
    const { voice, registered } = createVoice(context, signalBuffer(context), output, (32 * QUANTUM) / SAMPLE_RATE);
    const stop = suspendAt(context, 8);
    const rendered = context.startRendering();

    try {
      await stop;
      voice.stop();
      voice.resume();
      await context.resume();
      expect((await rendered).getChannelData(0).every(sample => sample === 0)).toBe(true);
      expect(voice.ended).toBe(true);
      expect(registered.size).toBe(0);
    } finally {
      voice.stop();
      output.disconnect();
      await finishRendering(context, rendered, [stop]);
    }
  });

  test('retains native pre-onset rate automation while accounting only for rendered source progress', async () => {
    const context = new OfflineAudioContext(2, 100 * QUANTUM, SAMPLE_RATE);
    const buffer = signalBuffer(context, 4);
    const output = context.createGain();
    const merger = context.createChannelMerger(2);
    output.connect(merger, 0, 0);
    merger.connect(context.destination);
    const startAt = (32 * QUANTUM) / SAMPLE_RATE;
    const { voice } = createVoice(context, buffer, output, startAt, 0.25);
    const reference = context.createBufferSource();
    reference.buffer = buffer;
    reference.connect(merger, 0, 1);
    reference.start(startAt, 0.25, buffer.duration - 0.25);
    const change = suspendAt(context, 8);
    const before = suspendAt(context, 24);
    const observe = suspendAt(context, 40);
    const rendered = context.startRendering();

    try {
      await change;
      const now = context.currentTime;
      voice.playbackRate = 4;
      voice.detune = 1200;
      reference.playbackRate.setTargetAtTime(4, now, 0.01);
      reference.detune.setTargetAtTime(1200, now, 0.01);
      await context.resume();
      await before;
      const beforeTime = voice.time;
      await context.resume();
      await observe;
      const observedTime = voice.time;
      const frame = Math.round(context.currentTime * SAMPLE_RATE);
      await context.resume();
      const result = await rendered;
      const actual = result.getChannelData(0);
      const expected = result.getChannelData(1);
      let largestDifference = 0;

      for (let index = 0; index < actual.length; index++) {
        largestDifference = Math.max(largestDifference, Math.abs(actual[index]! - expected[index]!));
      }

      expect(beforeTime).toBe(0.25);
      expect(frame).toBe(40 * QUANTUM);
      expect(actual.subarray(0, 32 * QUANTUM).every(sample => sample === 0)).toBe(true);
      expect(largestDifference).toBeLessThan(1e-6);
      expect(Math.abs(observedTime - (actual[frame]! - 0.125) * 16)).toBeLessThan(2 / SAMPLE_RATE);
    } finally {
      voice.stop();
      reference.disconnect();
      output.disconnect();
      merger.disconnect();
      await finishRendering(context, rendered, [change, before, observe]);
    }
  });

  test.each([
    { sampleRate: 44100, startFrame: 4096 },
    { sampleRate: 48000, startFrame: 4096 },
    { sampleRate: 44100, startFrame: 6000 },
    { sampleRate: 48000, startFrame: 6000 },
  ])('tracks pre-onset retargeting at frame $startFrame with $sampleRate Hz rendering', async ({ sampleRate, startFrame }) => {
    const context = new OfflineAudioContext(2, 100 * QUANTUM, sampleRate);
    const buffer = signalBuffer(context, 4);
    const output = context.createGain();
    const merger = context.createChannelMerger(2);
    output.connect(merger, 0, 0);
    merger.connect(context.destination);
    const { voice } = createVoice(context, buffer, output, startFrame / sampleRate, 0.25);
    const reference = context.createBufferSource();
    reference.buffer = buffer;
    reference.connect(merger, 0, 1);
    reference.start(startFrame / sampleRate, 0.25, buffer.duration - 0.25);
    const firstRenderTime = (Math.floor(startFrame / QUANTUM) * QUANTUM) / sampleRate;
    const change = suspendAt(context, 8);
    const retarget = suspendAt(context, 16);
    const before = suspendAt(context, 24);
    const observe = suspendAt(context, 64);
    const rendered = context.startRendering();

    try {
      await change;
      voice.playbackRate = 4;
      voice.detune = 1200;
      reference.playbackRate.setTargetAtTime(4, firstRenderTime, 0.01);
      reference.detune.setTargetAtTime(1200, firstRenderTime, 0.01);
      await context.resume();
      await retarget;
      voice.playbackRate = 2;
      voice.detune = -1200;
      reference.playbackRate.setTargetAtTime(2, firstRenderTime, 0.01);
      reference.detune.setTargetAtTime(-1200, firstRenderTime, 0.01);
      await context.resume();
      await before;
      const beforeTime = voice.time;
      await context.resume();
      await observe;
      const observedTime = voice.time;
      const frame = Math.round(context.currentTime * sampleRate);
      await context.resume();
      const result = await rendered;
      const actual = result.getChannelData(0);
      const expected = result.getChannelData(1);
      let largestDifference = 0;

      for (let index = 0; index < actual.length; index++) {
        largestDifference = Math.max(largestDifference, Math.abs(actual[index]! - expected[index]!));
      }

      expect(beforeTime).toBe(0.25);
      expect(frame).toBe(64 * QUANTUM);
      expect(actual.subarray(0, startFrame).every(sample => sample === 0)).toBe(true);
      expect(largestDifference).toBeLessThan(1e-6);
      expect(Math.abs(observedTime - (actual[frame]! - 0.125) * 16)).toBeLessThan(2 / sampleRate);
    } finally {
      voice.stop();
      reference.disconnect();
      output.disconnect();
      merger.disconnect();
      await finishRendering(context, rendered, [change, retarget, before, observe]);
    }
  });

  test.each([10, 10.125])('predicts a far-future rate-ramped source end from startAt=%s', async startAt => {
    const context = new OfflineAudioContext(1, 11 * SAMPLE_RATE, SAMPLE_RATE);
    const output = context.createGain();
    output.connect(context.destination);
    const { voice } = createVoice(context, signalBuffer(context), output, startAt);
    voice.playbackRate = 20;
    const predictedEnd = voice._remainingTime;

    try {
      const samples = (await context.startRendering()).getChannelData(0);
      const startFrame = Math.round(startAt * SAMPLE_RATE);
      const silentFrame = samples.findIndex((sample, index) => index >= startFrame && sample === 0);

      expect(silentFrame).toBeGreaterThan(startFrame);
      expect(Math.abs(predictedEnd - silentFrame / SAMPLE_RATE)).toBeLessThan(2 / SAMPLE_RATE);
    } finally {
      voice.stop();
      output.disconnect();
    }
  });
});
