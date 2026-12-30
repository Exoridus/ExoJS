import { page } from 'vitest/browser';

import type { AudioBus } from '#audio/AudioBus';
import { getAudioContext } from '#audio/audioContext';
import { AudioInstrument } from '#audio/AudioInstrument';
import { AudioRegion } from '#audio/AudioRegion';
import { AudioSystem } from '#audio/AudioSystem';
import { Envelope } from '#audio/Envelope';
import type { Voice } from '#audio/Playable';
import { type InstrumentLayer, SampleInstrumentVoice } from '#audio/SampleInstrumentVoice';
import { Sound } from '#audio/Sound';
import { seconds } from '#core/units';

const rate = 48000;

const voiceFor = (context: OfflineAudioContext, layers: readonly InstrumentLayer[], startAt: number) => {
  const active = new Set<Voice>();
  const system = {
    _registerVoice(voice: Voice) {
      active.add(voice);
    },
    _unregisterVoice(voice: Voice) {
      active.delete(voice);
    },
  } as unknown as AudioSystem;
  const output = context.createGain();
  output.connect(context.destination);

  return new SampleInstrumentVoice({
    audioContext: context as unknown as AudioContext,
    output,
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

const layer = (buffer: AudioBuffer, gain = 1): InstrumentLayer => ({
  buffer,
  offset: 0,
  end: buffer.duration,
  loop: undefined,
  oneShot: false,
  rate: 1,
  gain,
  pan: 0,
  envelope: new Envelope({ attack: seconds(0), decay: seconds(0), sustainLevel: 1, release: seconds(0.04) }),
});

test('renders shared PCM layers on the exact native deadline and ends after the note release', async () => {
  const context = new OfflineAudioContext(1, rate / 2, rate);
  const buffer = context.createBuffer(1, rate, rate);
  buffer.getChannelData(0).fill(0.25);
  const voice = voiceFor(context, [layer(buffer, 0.6), layer(buffer, 0.4)], 0.125);
  voice.begin();
  voice.noteOff(0.25);

  try {
    const pcm = (await context.startRendering()).getChannelData(0);
    expect(pcm.subarray(0, 6000).every(sample => sample === 0)).toBe(true);
    expect(pcm[6000]).toBeCloseTo(0.25);
    expect(pcm[12000]).toBeCloseTo(0.25);
    expect(pcm[12960]).toBeCloseTo(0.25 * Math.exp(-1.5), 3);
    expect(pcm.subarray(13920).every(sample => sample === 0)).toBe(true);
  } finally {
    voice.stop();
  }
});

test('a scheduled sample stays silent until its attack ramp starts', async () => {
  const context = new OfflineAudioContext(1, rate / 2, rate);
  const buffer = context.createBuffer(1, rate, rate);
  buffer.getChannelData(0).fill(0.25);
  const envelope = new Envelope({ attack: seconds(0.01), sustainLevel: 1 });
  // At 48 kHz, 0.334 * rate rounds just above frame 16032.
  const voice = voiceFor(context, [{ ...layer(buffer), offset: 0.24, envelope }], 0.334);
  voice.begin();

  try {
    const pcm = (await context.startRendering()).getChannelData(0);
    expect(pcm[16032]).toBeCloseTo(0, 4);
    expect(pcm[16272]).toBeCloseTo(0.125, 3);
  } finally {
    voice.stop();
  }
});

test('one-shot and gated layers respond independently to note-off', async () => {
  const context = new OfflineAudioContext(1, rate / 2, rate);
  const buffer = context.createBuffer(1, rate / 4, rate);
  buffer.getChannelData(0).fill(0.4);
  const voice = voiceFor(context, [layer(buffer, 0.5), { ...layer(buffer, 0.5), oneShot: true }], 0);
  voice.begin();
  voice.noteOff(0.1);

  try {
    const pcm = (await context.startRendering()).getChannelData(0);
    expect(pcm[2400]).toBeCloseTo(0.4);
    expect(pcm[8000]).toBeCloseTo(0.2);
    expect(pcm.subarray(12000).every(sample => sample === 0)).toBe(true);
  } finally {
    voice.stop();
  }
});

test('a scheduled zero-length release preserves the portion of the attack before note-off', async () => {
  const context = new OfflineAudioContext(1, rate / 2, rate);
  const buffer = context.createBuffer(1, rate / 2, rate);
  buffer.getChannelData(0).fill(0.5);
  const ramp = new Envelope({ attack: seconds(0.2), decay: seconds(0), sustainLevel: 1, release: seconds(0) });
  const voice = voiceFor(context, [{ ...layer(buffer), envelope: ramp }], 0);
  voice.begin();
  voice.noteOff(0.1);

  try {
    const pcm = (await context.startRendering()).getChannelData(0);
    expect(pcm[2400]).toBeCloseTo(0.125, 3);
    expect(pcm[4700]).toBeCloseTo(0.245, 3);
    expect(pcm.subarray(4800).every(sample => sample === 0)).toBe(true);
  } finally {
    voice.stop();
  }
});

test('measures warm scheduling and decoded sample sharing with real polyphonic voices', async () => {
  const context = getAudioContext();
  const audio = new AudioSystem();
  const unlock = document.createElement('button');
  unlock.textContent = 'Unlock instrument audio';
  unlock.addEventListener('click', () => {
    void context.resume();
  });
  document.body.append(unlock);
  const buffer = context.createBuffer(1, rate, rate);
  const sound = new Sound(buffer);
  const instrument = new AudioInstrument({
    regions: [
      new AudioRegion({ sound, loop: [0.05, 0.6] }),
      new AudioRegion({ sound, loop: [0.05, 0.6], velocityRange: [0.6, 1], gain: 0.25 }),
    ],
    maxVoices: 32,
  });

  try {
    await page.getByRole('button', { name: 'Unlock instrument audio' }).click();
    await expect.poll(() => context.state).toBe('running');
    audio.sound.volume = 0;
    const began = performance.now();
    await instrument.prepare();
    const preparationMs = performance.now() - began;
    const voices = [];
    const timings = [];

    for (let index = 0; index < 128; index++) {
      const now = performance.now();
      voices.push(audio.play(instrument, { note: 50 + (index % 20), noteVelocity: 0.9 }));
      timings.push(performance.now() - now);
    }

    expect(voices.filter(voice => !voice.ended)).toHaveLength(32);
    expect(instrument.regions.every(region => region.sound.audioBuffer === buffer)).toBe(true);

    const pausedAt = performance.now();

    for (const voice of voices) {
      voice.pause();
    }

    const pauseMs = performance.now() - pausedAt;
    const resumedAt = performance.now();

    for (const voice of voices) {
      voice.resume();
    }

    const resumeMs = performance.now() - resumedAt;
    timings.sort((a, b) => a - b);
    console.info(
      `instrument-performance ${JSON.stringify({
        preparationMs,
        p50NoteOnMs: timings[64],
        p95NoteOnMs: timings[121],
        maxNoteOnMs: timings[127],
        activeNotes: 32,
        activeLayers: 64,
        borrowedPcmBytes: buffer.length * Float32Array.BYTES_PER_ELEMENT,
        pauseMs,
        resumeMs,
        contextSampleRate: context.sampleRate,
      })}`,
    );
    instrument.destroy();
    expect(voices.every(voice => voice.ended)).toBe(true);
  } finally {
    unlock.remove();
    instrument.destroy();
    audio.destroy();
    sound.destroy();
  }
});
