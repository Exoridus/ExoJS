import { type AssetType } from '@codexo/exojs/assets';
import { AudioInstrument, type AudioSystem, type PreparedPlayback, type Sound } from '@codexo/exojs/audio';
import {
  AudioTimeline,
  type AudioTimelinePlayback,
  audioTimelineType,
  type BeatMap,
  MidiFile,
  type MusicalClock,
  type MusicalSequence,
  musicalSequenceType,
  OfflineBeatAnalyser,
} from '@codexo/exojs/audio/music';

declare const audio: AudioSystem;
declare const sample: Sound;
const storedTimeline: AssetType<unknown, AudioTimeline, undefined, string> = audioTimelineType;
const storedSequence: AssetType<unknown, MusicalSequence, undefined, string> = musicalSequenceType;
void [storedTimeline, storedSequence];
const instrument = new AudioInstrument(sample);
const timeline = new AudioTimeline({ bpm: 120, loop: true });
timeline.addTrack(instrument).note(0, 'C4', 1).chord(1, ['E4', 'G4'], 1);
timeline.addTrack(sample).trigger(0).trigger(1);
const playback: AudioTimelinePlayback = audio.play(timeline, { startAt: 1, beat: 0 });
const clock: MusicalClock = playback;
playback.seekBeat(1, 'retrigger');
playback.setTrackMute(1, false, { division: 'bar', fadeBeats: 4 });
const ready: PreparedPlayback<AudioTimelinePlayback> = audio.prepare(timeline);
ready.start().seekBeat(2);
void clock.read();
void new OfflineBeatAnalyser()
  .analyze({ sourceId: 'sha256:example', sampleRate: 48000, channels: [new Float32Array(48000)] })
  .then((map: BeatMap) => map.toJSON());
void MidiFile.parse(new Uint8Array()).sequence;

// @ts-expect-error Beat-map analysis requires explicit source identity.
void new OfflineBeatAnalyser().analyze({ sampleRate: 48000, channels: [] });
// @ts-expect-error Natural-duration sample triggers accept a numeric velocity.
timeline.addTrack(sample).trigger(0, 'loud');
// @ts-expect-error A timeline play position is measured in quarter notes, not a string.
audio.play(timeline, { beat: 'next bar' });
