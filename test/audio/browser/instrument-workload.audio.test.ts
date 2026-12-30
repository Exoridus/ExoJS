import { page } from 'vitest/browser';

import { getAudioContext } from '#audio/audioContext';
import { AudioInstrument, type InstrumentVoice } from '#audio/AudioInstrument';
import { AudioSystem } from '#audio/AudioSystem';
import { Sound } from '#audio/Sound';

import { recordInstrumentEvidence } from './_instrumentFixture';

const distribution = (values: readonly number[]) => {
  const sorted = [...values].sort((a, b) => a - b);

  return {
    median: sorted[Math.floor(sorted.length / 2)],
    p95: sorted[Math.ceil(sorted.length * 0.95) - 1],
    maximum: sorted.at(-1),
    samples: values,
  };
};

test.each([32, 64, 128])('records bounded native scheduling and ownership for %i simultaneous two-layer notes', async noteCount => {
  const context = getAudioContext();
  const audio = new AudioSystem();
  const unlock = document.createElement('button');
  unlock.textContent = 'Unlock instrument workload';
  unlock.addEventListener('click', () => void context.resume());
  document.body.append(unlock);
  const sample = context.createBuffer(1, context.sampleRate / 2, context.sampleRate);
  const sound = new Sound(sample);
  const instrument = new AudioInstrument({
    regions: [
      ...[0, 1, 2, 3].map(index => ({ sound, rootNote: 60, variation: 'body', tune: index - 1.5, loop: [0.01, 0.4] as const })),
      { sound, rootNote: 60, velocityRange: [0.6, 1], gain: 0.2, loop: [0.02, 0.4] },
    ],
    maxVoices: noteCount,
    selection: 'shuffle',
    seed: 20814,
  });
  const timings = {
    schedule: [] as number[],
    expression: [] as number[],
    release: [] as number[],
    pause: [] as number[],
    resume: [] as number[],
    stop: [] as number[],
  };
  let voices: InstrumentVoice[] = [];

  try {
    await page.getByRole('button', { name: 'Unlock instrument workload' }).click();
    await expect.poll(() => context.state).toBe('running');
    audio.sound.volume = 0;
    const preparedAt = performance.now();
    await instrument.prepare();
    const preparationMs = performance.now() - preparedAt;

    for (let repetition = 0; repetition < 12; repetition++) {
      const startAt = context.currentTime + 0.5;
      let began = performance.now();
      voices = Array.from({ length: noteCount }, (_, index) =>
        audio.play(instrument, { note: 48 + (index % 36), noteVelocity: 0.8, startAt }),
      );
      const schedule = performance.now() - began;
      began = performance.now();

      for (const voice of voices) {
        voice.setExpression({ pitchBend: 2, expression: 0.6, pan: 0.2 }, startAt + 0.1, 0.02);
      }

      const expression = performance.now() - began;
      began = performance.now();

      for (const voice of voices) {
        voice.noteOff(startAt + 0.3);
      }

      const release = performance.now() - began;
      began = performance.now();

      for (const voice of voices) {
        voice.pause();
      }

      const pause = performance.now() - began;
      began = performance.now();

      for (const voice of voices) {
        voice.resume();
      }

      const resume = performance.now() - began;
      expect(voices.filter(voice => !voice.ended)).toHaveLength(noteCount);
      began = performance.now();

      for (const voice of voices) {
        voice.stop();
      }

      const stop = performance.now() - began;
      expect(voices.every(voice => voice.ended)).toBe(true);

      if (repetition >= 3) {
        timings.schedule.push(schedule);
        timings.expression.push(expression);
        timings.release.push(release);
        timings.pause.push(pause);
        timings.resume.push(resume);
        timings.stop.push(stop);
      }
    }

    const gains = vi.spyOn(context, 'createGain');
    const sources = vi.spyOn(context, 'createBufferSource');
    const panners = vi.spyOn(context, 'createStereoPanner');
    const measured = audio.play(instrument, { note: 60, noteVelocity: 0.8 });
    measured.setExpression({ pan: 0.2 });
    const nodesPerNote = {
      gain: gains.mock.calls.length,
      sampleSource: sources.mock.calls.length,
      stereoPanner: panners.mock.calls.length,
    };
    measured.stop();
    gains.mockRestore();
    sources.mockRestore();
    panners.mockRestore();
    expect(nodesPerNote).toEqual({ gain: 6, sampleSource: 2, stereoPanner: 1 });
    expect(instrument.regions.every(region => region.sound.audioBuffer === sample)).toBe(true);
    await recordInstrumentEvidence(`instrument-workload-${noteCount}`, {
      contextSampleRate: context.sampleRate,
      noteCount,
      layerCount: noteCount * 2,
      regionCount: 5,
      effectCount: 0,
      nodesPerNote,
      peakVoiceGraphNodes: noteCount * 9,
      decodedPcmBytes: sample.length * Float32Array.BYTES_PER_ELEMENT,
      preparationMs,
      warmupBatches: 3,
      measuredBatches: 9,
      instrumentation:
        'Timing batches use unwrapped native constructors; node counts measured separately. Native GC and output latency are not measured.',
      milliseconds: Object.fromEntries(Object.entries(timings).map(([name, values]) => [name, distribution(values)])),
    });
  } finally {
    for (const voice of voices) {
      voice.stop();
    }

    unlock.remove();
    instrument.destroy();
    sound.destroy();
    audio.destroy();
    vi.restoreAllMocks();
  }
});
