import type { AudioInstrument, AudioSystem } from '@codexo/exojs/audio';
import { vi } from 'vitest';

import type { AudioBus } from '#audio/AudioBus';
import { Envelope } from '#audio/Envelope';
import type { Voice } from '#audio/Playable';
import { SampleInstrumentVoice } from '#audio/SampleInstrumentVoice';
import { seconds } from '#core/units';

import { MusicalSequence } from '../../../packages/exojs-audio-fx/src/MusicalSequence';
import { MusicalSequencePlayer, type MusicalSequencePlayerOptions } from '../../../packages/exojs-audio-fx/src/MusicalSequencePlayer';
import { TempoMap } from '../../../packages/exojs-audio-fx/src/TempoMap';
import type { MusicalGainPoint } from '../../../packages/exojs-audio-fx/src/TimelineGainAutomation';
import { TimeSignatureMap } from '../../../packages/exojs-audio-fx/src/TimeSignatureMap';

const clock = vi.hoisted(() => ({ context: undefined as OfflineAudioContext | undefined }));

// Only the scheduler clock is adapted. Native sample voices and AudioParams render genuine PCM below.
vi.mock('@codexo/exojs/audio', async importOriginal => ({
  ...(await importOriginal<typeof import('@codexo/exojs/audio')>()),
  getAudioContext: () => ({
    get currentTime() {
      return clock.context!.currentTime;
    },
    state: 'running',
  }),
}));

interface Fixture {
  readonly context: OfflineAudioContext;
  readonly player: MusicalSequencePlayer;
  readonly voices: Set<Voice>;
  readonly startAt: number;
}

const fixture = (
  rate: number,
  duration: number,
  sequence: MusicalSequence,
  options: MusicalSequencePlayerOptions = {},
  release = 0,
): Fixture => {
  const context = new OfflineAudioContext(1, Math.ceil(rate * duration), rate);
  clock.context = context;
  const buffer = context.createBuffer(1, Math.ceil(rate * duration), rate);
  buffer.getChannelData(0).fill(0.125);
  const voices = new Set<Voice>();
  const gains = sequence.tracks.map(() => {
    const gain = context.createGain();
    gain.connect(context.destination);

    return gain;
  });
  const buses = gains.map((_, index) => ({ index }) as unknown as AudioBus);
  const system = {
    locked: false,
    _registerVoice: (voice: Voice) => voices.add(voice),
    _unregisterVoice: (voice: Voice) => voices.delete(voice),
    play: (
      _instrument: AudioInstrument,
      playback: { note: number; noteVelocity: number; startAt: number; volume: number; bus: AudioBus },
    ) => {
      const output = context.createGain();
      const index = buses.indexOf(playback.bus);
      output.connect(gains[index]!);
      const voice = new SampleInstrumentVoice({
        audioContext: context as unknown as AudioContext,
        output,
        autoConnect: false,
        bus: playback.bus,
        system: system as unknown as AudioSystem,
        volume: playback.volume,
        note: playback.note,
        noteVelocity: playback.noteVelocity,
        layers: [
          {
            buffer,
            offset: 0,
            end: buffer.duration,
            loop: undefined,
            oneShot: false,
            rate: 1,
            gain: playback.noteVelocity,
            pan: 0,
            envelope: new Envelope({ attack: seconds(0), decay: seconds(0), sustainLevel: 1, release: seconds(release) }),
          },
        ],
        startAt: playback.startAt,
        late: 'skip',
        finished: () => {},
      });
      voice.begin();

      return voice;
    },
  };

  const applyMix = (track: number, points: readonly MusicalGainPoint[]): void => {
    const gain = gains[track]!.gain;
    gain.cancelScheduledValues(points[0]!.time);

    for (const point of points) {
      if (point.linear) {
        gain.linearRampToValueAtTime(point.value, point.time);
      } else {
        gain.setValueAtTime(point.value, point.time);
      }
    }
  };

  const startAt = 128 / rate;
  const player = new MusicalSequencePlayer(
    system as unknown as AudioSystem,
    sequence,
    sequence.tracks.map((_, index) => ({ instrument: {} as AudioInstrument, bus: buses[index]! })),
    { startAt, lookAhead: Math.min(10, duration + 0.1), _applyMix: applyMix, ...options },
  );

  return { context, player, voices, startAt };
};

const edges = (samples: Float32Array, rising: boolean): number[] => {
  const result: number[] = [];
  let previous = false;

  for (let frame = 0; frame < samples.length; frame++) {
    const present = Math.abs(samples[frame]!) > 0.00001;

    if (present !== previous && present === rising) {
      result.push(frame);
    }

    previous = present;
  }

  return result;
};

const expectEdges = (
  fixture: string,
  samples: Float32Array,
  rate: number,
  attacks: readonly number[],
  releases: readonly number[],
): void => {
  const measuredAttacks = edges(samples, true);
  const measuredReleases = edges(samples, false);
  expect(measuredAttacks).toHaveLength(attacks.length);
  expect(measuredReleases).toHaveLength(releases.length);
  const onsetErrors = measuredAttacks.map((frame, index) => frame - Math.round(attacks[index]! * rate));
  const releaseErrors = measuredReleases.map((frame, index) => frame - Math.round(releases[index]! * rate));
  expect(onsetErrors.every(error => Math.abs(error) <= 1)).toBe(true);
  expect(releaseErrors.every(error => Math.abs(error) <= 1)).toBe(true);
  console.info(
    `timeline-pcm ${JSON.stringify({ fixture, sampleRate: rate, measuredAttacks, measuredReleases, onsetErrors, releaseErrors })}`,
  );
};

describe('musical timelines rendered by native Web Audio', () => {
  it.each([44100, 48000])('renders attacks, tempo-crossing releases and chords at %s Hz', async rate => {
    const sequence = new MusicalSequence({
      tempo: new TempoMap([
        { beat: 0, bpm: 120 },
        { beat: 2, bpm: 60 },
      ]),
      length: 4,
      tracks: [
        {
          notes: [
            { beat: 0, duration: 0.5, note: 60 },
            { beat: 1.5, duration: 1, note: 64 },
            { beat: 3, duration: 0.5, note: 60 },
            { beat: 3, duration: 0.5, note: 67 },
          ],
        },
      ],
    });
    const { context, player, startAt } = fixture(rate, 3.2, sequence);

    try {
      player.play();
      const samples = (await context.startRendering()).getChannelData(0);
      expectEdges(
        'tempo-crossing-chords',
        samples,
        rate,
        [startAt, startAt + 0.75, startAt + 2],
        [startAt + 0.25, startAt + 1.5, startAt + 2.5],
      );
      expect(samples[Math.round((startAt + 2.25) * rate)]).toBeCloseTo(0.25, 6);
    } finally {
      player.destroy();
    }
  });

  it.each([44100, 48000])('renders an intro and a tempo-changing loop with exact wrap gates at %s Hz', async rate => {
    const sequence = new MusicalSequence({
      tempo: new TempoMap([
        { beat: 0, bpm: 120 },
        { beat: 2, bpm: 60 },
      ]),
      length: 4,
      tracks: [
        {
          notes: [
            { beat: 0, duration: 0.5, note: 60 },
            { beat: 1, duration: 0.5, note: 64 },
            { beat: 2.5, duration: 1, note: 67 },
          ],
        },
      ],
    });
    const { context, player, startAt } = fixture(rate, 4.1, sequence, { loop: { start: 1, end: 3 } });

    try {
      player.play();
      const samples = (await context.startRendering()).getChannelData(0);
      // Held notes reach the wrap exactly; the next cycle's first note is contiguous with their final sample.
      expectEdges(
        'intro-tempo-loop',
        samples,
        rate,
        [startAt, startAt + 0.5, startAt + 1.5, startAt + 3],
        [startAt + 0.25, startAt + 0.75, startAt + 2.25, startAt + 3.75],
      );
      expect(samples[Math.round((startAt + 2.125) * rate)]).toBeCloseTo(0.125, 6);
    } finally {
      player.destroy();
    }
  });

  it.each([44100, 48000])('renders a 6/8 bar-quantized adaptive fade through native AudioParam automation at %s Hz', async rate => {
    const sequence = new MusicalSequence({
      tempo: new TempoMap([{ beat: 0, bpm: 240 }]),
      timeSignatures: new TimeSignatureMap([{ beat: 0, numerator: 6, denominator: 8 }]),
      length: 8,
      tracks: [{ notes: [{ beat: 0, duration: 8, note: 60 }] }],
    });
    const { context, player, startAt } = fixture(rate, 2.1, sequence);

    try {
      player.play();
      const boundary = player.setTrackVolume(0, 0, { division: 'bar', after: startAt + 0.1, lead: 0, fadeBeats: 3 });
      expect(boundary!.beat).toBe(3);
      const samples = (await context.startRendering()).getChannelData(0);
      expect(samples[Math.round((startAt + 0.5) * rate)]).toBeCloseTo(0.125, 5);
      expect(samples[Math.round((startAt + 1.125) * rate)]).toBeCloseTo(0.0625, 4);
      expect(samples[Math.round((startAt + 1.6) * rate)]).toBe(0);
      console.info(
        `timeline-pcm ${JSON.stringify({ fixture: 'compound-meter-adaptive-fade', sampleRate: rate, beat: boundary!.beat, measurements: [0.5, 1.125, 1.6].map((time, index) => ({ frame: Math.round((startAt + time) * rate), measured: samples[Math.round((startAt + time) * rate)], expected: [0.125, 0.0625, 0][index] })) })}`,
      );
    } finally {
      player.destroy();
    }
  });

  it.each([44100, 48000])('preserves actual sample playback during pause and resume at %s Hz', async rate => {
    const sequence = new MusicalSequence({
      tempo: new TempoMap([{ beat: 0, bpm: 120 }]),
      length: 4,
      tracks: [{ notes: [{ beat: 0, duration: 3, note: 60 }] }],
    });
    const { context, player, startAt } = fixture(rate, 2.6, sequence);
    const first = context.suspend(0.5);
    const second = context.suspend(1);

    try {
      player.play();
      const rendered = context.startRendering();
      await first;
      const paused = context.currentTime;
      player.pause();
      await context.resume();
      await second;
      const resumed = context.currentTime;
      player.resume();
      await context.resume();
      const samples = (await rendered).getChannelData(0);
      expectEdges('paused-resumed-PCM', samples, rate, [startAt, resumed], [paused, startAt + 1.5 + resumed - paused]);
    } finally {
      player.destroy();

      if (context.state === 'suspended') {
        await context.resume();
      }
    }
  });

  it.each([44100, 48000])('renders a note entering an existing expression ramp across a tempo change at %s Hz', async rate => {
    const sequence = new MusicalSequence({
      tempo: new TempoMap([
        { beat: 0, bpm: 120 },
        { beat: 2, bpm: 60 },
      ]),
      length: 4,
      tracks: [{ notes: [{ beat: 1, duration: 2, note: 60 }], controls: [{ beat: 0, expression: 0, transition: 4 }] }],
    });
    const { context, player, startAt } = fixture(rate, 3.2, sequence);

    try {
      player.play();
      const samples = (await context.startRendering()).getChannelData(0);
      expect(samples[Math.round((startAt + 0.75) * rate)]).toBeCloseTo(0.125 * 0.75, 4);
      expect(samples[Math.round((startAt + 1.5) * rate)]).toBeCloseTo(0.125 * 0.5, 4);
      expectEdges('existing-expression-ramp', samples, rate, [startAt + 0.5], [startAt + 2]);
    } finally {
      player.destroy();
    }
  });

  it.each([44100, 48000])('pauses and resumes native release-tail PCM without replaying the score at %s Hz', async rate => {
    const sequence = new MusicalSequence({
      tempo: new TempoMap([{ beat: 0, bpm: 120 }]),
      length: 0.4,
      tracks: [{ notes: [{ beat: 0, duration: 0.4, note: 60 }] }],
    });
    const { context, player, startAt } = fixture(rate, 1.2, sequence, {}, 0.5);
    const first = context.suspend(0.3);
    const second = context.suspend(0.6);

    try {
      player.play();
      const rendered = context.startRendering();
      await first;
      await new Promise(resolve => setTimeout(resolve, 30));
      expect(player.state).toBe('ended');
      const paused = context.currentTime;
      player.pause();
      await context.resume();
      await second;
      const resumed = context.currentTime;
      player.resume();
      expect(player.state).toBe('ended');
      await context.resume();
      const samples = (await rendered).getChannelData(0);
      expectEdges('paused-resumed-release-tail', samples, rate, [startAt, resumed], [paused, startAt + 0.7 + resumed - paused]);
      const expected = 0.125 * Math.exp((-3 * (paused - startAt - 0.2)) / 0.5);
      expect(samples[Math.round(resumed * rate)]).toBeCloseTo(expected, 5);
    } finally {
      player.destroy();

      if (context.state === 'suspended') {
        await context.resume();
      }
    }
  });

  it.each([44100, 48000])('retimes an already audible native gate and controller ramp after a tempo edit at %s Hz', async rate => {
    const sequence = new MusicalSequence({
      tempo: new TempoMap([{ beat: 0, bpm: 120 }]),
      length: 4,
      tracks: [{ notes: [{ beat: 0, duration: 3, note: 60 }], controls: [{ beat: 0, expression: 0, transition: 4 }] }],
    });
    const { context, player, startAt } = fixture(rate, 3.2, sequence);
    const suspended = context.suspend(0.5);

    try {
      player.play();
      const rendered = context.startRendering();
      await suspended;
      const edited = context.currentTime;
      const beat = (edited - startAt) * 2;
      expect(player.beat).toBeCloseTo(beat, 10);
      player.setTempo(new TempoMap([{ beat: 0, bpm: 60 }]));
      await context.resume();
      const samples = (await rendered).getChannelData(0);
      const release = edited + (3 - beat);
      expectEdges('tempo-edited-gate-control', samples, rate, [startAt], [release]);
      const expected = 0.125 * (1 - (beat + 0.5) / 4);
      expect(samples[Math.round((edited + 0.5) * rate)]).toBeCloseTo(expected, 4);
    } finally {
      player.destroy();

      if (context.state === 'suspended') {
        await context.resume();
      }
    }
  });

  it.each([44100, 48000])('keeps actual adaptive and expression fades continuous through a future tempo change at %s Hz', async rate => {
    const sequence = new MusicalSequence({
      tempo: new TempoMap([{ beat: 0, bpm: 120 }]),
      length: 4,
      tracks: [
        { notes: [{ beat: 0, duration: 4, note: 60 }] },
        { notes: [{ beat: 0, duration: 4, note: 60 }], controls: [{ beat: 0, expression: 0, transition: 4 }] },
      ],
    });
    const { context, player, startAt } = fixture(rate, 4.1, sequence);
    const suspended = context.suspend(0.5);

    try {
      player.play();
      player.setTrackVolume(0, 0, { fadeBeats: 4 });
      const rendered = context.startRendering();
      await suspended;
      const edited = context.currentTime;
      const beat = (edited - startAt) * 2;
      expect(player.beat).toBeCloseTo(beat, 10);
      player.setTempo(
        new TempoMap([
          { beat: 0, bpm: 120 },
          { beat, bpm: 60 },
        ]),
      );
      await context.resume();
      const samples = (await rendered).getChannelData(0);
      const frame = Math.round(edited * rate);
      const before = samples[frame - 1]!;
      const after = samples[frame]!;
      const current = 0.25 * (1 - (edited - startAt) / 2);
      const expected = current * (1 - 0.5 / (4 - beat));
      const measured = samples[Math.round((edited + 0.5) * rate)]!;
      expect(Math.abs(after - before)).toBeLessThan(0.25 / rate);
      expect(after).toBeCloseTo(current, 5);
      expect(measured).toBeCloseTo(expected, 5);
      console.info(
        `timeline-pcm ${JSON.stringify({ fixture: 'future-tempo-fade-continuity', sampleRate: rate, editFrame: frame, before, after, discontinuity: after - before, expectedAfter: current, expectedHalfSecondLater: expected, measuredHalfSecondLater: measured })}`,
      );
    } finally {
      player.destroy();

      if (context.state === 'suspended') {
        await context.resume();
      }
    }
  });

  it.each([44100, 48000])('renders a new note with the same anchored channel fade as a held note at %s Hz', async rate => {
    const sequence = new MusicalSequence({
      tempo: new TempoMap([
        { beat: 0, bpm: 120 },
        { beat: 2, bpm: 60 },
      ]),
      length: 4,
      tracks: [
        {
          notes: [
            { beat: 0, duration: 4, note: 60 },
            { beat: 2, duration: 1, note: 60 },
          ],
          controls: [{ beat: 0, expression: 0, transition: 4 }],
        },
      ],
    });
    const { context, player, startAt } = fixture(rate, 4.1, sequence);
    const suspended = context.suspend(0.5);

    try {
      player.play();
      const rendered = context.startRendering();
      await suspended;
      const edited = context.currentTime;
      const beat = (edited - startAt) * 2;
      expect(player.beat).toBeCloseTo(beat, 10);
      player.setTempo(
        new TempoMap([
          { beat: 0, bpm: 120 },
          { beat, bpm: 60 },
        ]),
      );
      await context.resume();
      const samples = (await rendered).getChannelData(0);
      const secondAt = edited + (2 - beat);
      const frame = Math.round((secondAt + 0.25) * rate);
      const expected = 0.25 * (1 - (edited - startAt) / 3) * (1 - (2.25 - beat) / (4 - beat));
      expect(samples[frame]).toBeCloseTo(expected, 5);
      console.info(
        `timeline-pcm ${JSON.stringify({ fixture: 'channel-fade-new-note-continuity', sampleRate: rate, frame, expected, measured: samples[frame] })}`,
      );
    } finally {
      player.destroy();

      if (context.state === 'suspended') {
        await context.resume();
      }
    }
  });
});
