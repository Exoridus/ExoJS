/** Musical assets and transport declarations must work from the packed public package alone. */
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { musicalAudioImports } from '../../packages/exojs-audio-fx/src/formats';
import { generateAssetModule } from '../../packages/exojs-build/src/assetImports/assetModule';
import { runNodeCheck, typecheckConsumer } from '../../scripts/release/external-consumers';
import { type InstalledConsumer, installHybridConsumer, runsAgainstBuild } from '../support/hybrid-runtime-package';

const consumerSource = `import { AudioInstrument, AudioInstrumentBank, type AudioSystem, type PreparedPlayback, type Sound } from '@codexo/exojs/audio'; import { type Loader } from '@codexo/exojs/assets';
import { AudioTimeline, type AudioTimelinePlayback, type BeatMap, type MidiFile, type MusicalClock, type MusicalSequence, OfflineBeatAnalyser } from '@codexo/exojs/audio/music';
import * as assets from './musical-assets.generated.js';

export async function play(audio: AudioSystem, loader: Loader, sample: Sound): Promise<void> {
  const piano: AudioInstrument = await loader.load(assets.piano);
  const bank: AudioInstrumentBank = await loader.load(assets.programs);
  const mapping: AudioInstrument = await loader.load(assets.mapping);
  const chart: MidiFile = await loader.load(assets.chart);
  const score: MusicalSequence = await loader.load(assets.phrase);
  const saved: AudioTimeline = await loader.load(assets.arrangement);
  const map: BeatMap = await loader.load(assets.song);
  const timeline = new AudioTimeline({ bpm: 120, loop: true, seed: 7 });
  timeline.addTrack(new AudioInstrument(sample)).note(0, 'C4', 1).chord(1, ['E4', 'G4'], 1);
  timeline.addTrack(sample).trigger(0).trigger(2);
  const ready: PreparedPlayback<AudioTimelinePlayback> = audio.prepare(timeline);
  const playback: AudioTimelinePlayback = ready.start();
  const clock: MusicalClock = playback;
  playback.seekBeat(1, 'retrigger');
  playback.setTrackMute(1, false, { division: 'bar', fadeBeats: 4 });
  playback.cue(piano, { note: 60, division: 'bar', duration: 1 });
  playback.onScheduleError.add(error => console.error(error.message));
  audio.play(chart.createTimeline(bank));
  audio.play(AudioTimeline.fromSequence(score, [mapping]));
  audio.play(saved);
  const metadata: BeatMap = await new OfflineBeatAnalyser().analyze({ sourceId: 'sha256:example', sampleRate: 48000, channels: [new Float32Array(48000)] });
  void [clock.read(), map.toJSON(), metadata];
  // @ts-expect-error Musical play position must use quarter-note numbers.
  audio.play(timeline, { beat: 'next bar' });
  // @ts-expect-error Instrument mappings remain instruments, not decoded Sound handles.
  const invalidSample: Sound = await loader.load(assets.piano);
  // @ts-expect-error Explicit source identity is required for reusable beat metadata.
  void new OfflineBeatAnalyser().analyze({ sampleRate: 48000, channels: [] });
  void invalidSample;
}
`;

describe.runIf(runsAgainstBuild(['dist/esm/audio-fx/formats.js']))('installed native musical audio', () => {
  let consumer: InstalledConsumer;

  beforeAll(() => {
    consumer = installHybridConsumer();
    const generated = generateAssetModule({
      files: [
        'piano.instrument.json',
        'programs.instrument-bank.json',
        'mapping.sfz',
        'chart.mid',
        'phrase.sequence.json',
        'arrangement.audio-timeline.json',
        'song.beat-map.json',
      ],
      formats: musicalAudioImports,
      fileSystem: { exists: () => true, read: () => '{}' },
      rootLabel: 'music',
    });
    expect(generated.problems).toEqual([]);
    writeFileSync(join(consumer.dir, 'musical-assets.generated.ts'), generated.code);
  }, 180000);

  afterAll(() => consumer?.dispose());

  it('imports data-only format descriptors without creating an audio graph or timer', () => {
    const check = runNodeCheck(
      consumer.dir,
      'musical formats',
      'musical-formats.mjs',
      `
const calls = [];
globalThis.AudioContext = class { constructor() { calls.push('context'); } };
globalThis.setInterval = () => { calls.push('timer'); return 0; };
const formats = await import('@codexo/exojs/audio/formats');
const fx = await import('@codexo/exojs/audio/music');
if (calls.length || formats.musicalAudioImports.length !== 7 || 'MusicalSequencePlayer' in fx) throw new Error(JSON.stringify(calls));
for (const format of formats.musicalAudioImports) if (!(format.runtime.name in fx)) throw new Error(format.runtime.name);
console.log('MUSICAL_FORMATS_OK');
`,
      'MUSICAL_FORMATS_OK',
    );
    expect(check).toMatchObject({ ok: true });
  });

  it.each(['bundler', 'nodenext'] as const)(
    'preserves direct playback and all seven generated asset types with %s resolution',
    resolution => {
      const check = typecheckConsumer(consumer.dir, `musical ${resolution}`, `musical-${resolution}`, consumerSource, resolution);
      expect(check.detail ?? 'ok').toBe('ok');
      expect(check).toMatchObject({ ok: true });
    },
    120000,
  );
});
