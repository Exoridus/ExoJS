import { AudioInstrument, AudioRegion, AudioSystem, getAudioContext, Sound } from '@codexo/exojs/audio';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { AudioTimeline } from '../../../src/audio/music/AudioTimeline';
import { MusicalSequence } from '../../../src/audio/music/MusicalSequence';
import { TimelineResources } from '../../../src/audio/music/TimelineResources';

const context = (): AudioContext & { currentTime: number; state: AudioContextState } => getAudioContext();
const resources: Array<{ destroy(): void }> = [];
let audio: AudioSystem;
let sample: Sound;

beforeEach(() => {
  vi.useFakeTimers();
  context().currentTime = 0;
  context().state = 'running';
  audio = new AudioSystem();
  sample = new Sound({ duration: 10 } as AudioBuffer);
  resources.push(audio, sample);
});

afterEach(() => {
  for (const resource of resources.splice(0).reverse()) {
    resource.destroy();
  }

  vi.useRealTimers();
  vi.restoreAllMocks();
  context().currentTime = 0;
  context().state = 'running';
});

const timeline = (loop = false): AudioTimeline => {
  const result = new AudioTimeline({ bpm: 120, length: 4, loop });
  resources.push(result);

  return result;
};

describe('direct native audio timeline', () => {
  it('authors samples, names, chords and optional repeats without a public sequence player', () => {
    const arrangement = timeline(true);
    arrangement.addTrack(sample, { name: 'Lead', id: 'authored-lead' }).note(0, 'C4', 0.5).chord(1, ['E4', 'G4'], 0.5).repeat(2, 2);
    arrangement.addTrack(sample, { name: 'Pulse' }).trigger(0).trigger(1).trigger(2).trigger(3);
    const score = arrangement.toSequence();
    expect(score.tracks[0]!.notes.map(note => [note.beat, note.note])).toEqual([
      [0, 60],
      [1, 64],
      [1, 67],
      [2, 60],
      [3, 64],
      [3, 67],
    ]);
    expect(score.tracks[1]!.triggers).toHaveLength(4);
    const rebuilt = AudioTimeline.fromSequence(MusicalSequence.fromJSON(score.toJSON()), [sample, sample]);
    resources.push(rebuilt);
    expect(rebuilt.toSequence().toJSON()).toEqual(score.toJSON());
  });

  it('returns independent native voices and borrows shared samples throughout destruction', () => {
    const arrangement = timeline(true);
    arrangement.addTrack(sample).note(0, 'C4', 4);
    const first = audio.play(arrangement);
    const second = audio.play(arrangement);
    expect(first).not.toBe(second);
    expect(first.ended).toBe(false);
    first.pause();
    expect(first.paused).toBe(true);
    expect(second.paused).toBe(false);
    first.destroy();
    expect(second.ended).toBe(false);
    expect(sample.destroyed).toBe(false);
    arrangement.destroy();
    expect(second.ended).toBe(true);
    expect(sample.destroyed).toBe(false);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('does not queue locked attacks for a later unlock', () => {
    const arrangement = timeline(true);
    arrangement.addTrack(sample).note(0, 'C4', 1);
    context().state = 'suspended';
    const create = vi.spyOn(context(), 'createBufferSource');
    const voice = audio.play(arrangement);
    expect(voice.ended).toBe(true);
    expect(vi.getTimerCount()).toBe(0);
    context().state = 'running';
    vi.advanceTimersByTime(1000);
    voice.resume();
    expect(create).not.toHaveBeenCalled();
    expect(voice.ended).toBe(true);
  });

  it('prepares the aggregate graph without starting notes and cancellation leaves borrowed samples alive', async () => {
    const arrangement = timeline(true);
    arrangement.addTrack(sample).note(0, 60, 2);
    const create = vi.spyOn(context(), 'createBufferSource');
    const prepared = audio.prepare(arrangement);
    await prepared.ready;
    expect(create).not.toHaveBeenCalled();
    const voice = prepared.start();
    expect(create).toHaveBeenCalledOnce();
    expect(voice.state).toBe('playing');
    voice.stop();
    const cancelled = audio.prepare(arrangement);
    await cancelled.ready;
    cancelled.cancel();
    expect(cancelled.voice.ended).toBe(true);
    expect(sample.destroyed).toBe(false);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('allows track additions and removals without revoking an already sounding borrowed note', () => {
    const arrangement = timeline(true);
    const lead = arrangement.addTrack(sample).note(0, 60, 4);
    const create = vi.spyOn(context(), 'createBufferSource');
    const voice = audio.play(arrangement);
    const original = create.mock.results[0]!.value;
    const stop = vi.spyOn(original, 'stop');
    context().currentTime = 0.03;
    const beat = voice.beat;
    arrangement.addTrack(sample).note(0.1, 64, 1);
    voice.update(arrangement);
    expect(voice.beat).toBeCloseTo(beat);
    expect(stop).not.toHaveBeenCalled();
    arrangement.removeTrack(lead);
    voice.update(arrangement);
    expect(stop).not.toHaveBeenCalled();
    expect(() => lead.note(1, 60, 1)).toThrow('removed');
    voice.destroy();
    expect(stop).toHaveBeenCalledOnce();
  });

  it('rejects invalid authored triggers, regions and loops before leaving a timer or graph', () => {
    const instrument = new AudioInstrument({ regions: [new AudioRegion({ sound: sample })] });
    resources.push(instrument);
    const arrangement = timeline();
    arrangement.addTrack(instrument).trigger(0);
    expect(() => audio.play(arrangement)).toThrow('Sound track');
    arrangement.removeTrack(arrangement.tracks[0]!);
    arrangement.addTrack(sample).note(0, 60, 4);
    arrangement.loop = { start: 0, end: 5 };
    expect(() => audio.play(arrangement)).toThrow('within the authored score');
    expect(vi.getTimerCount()).toBe(0);
  });

  it('routes quantized stingers independently of muted arrangement tracks and tears them down with the owner', () => {
    const arrangement = timeline(true);
    arrangement.addTrack(sample, { muted: true }).note(0, 60, 4);
    const voice = audio.play(arrangement);
    const cue = voice.cue(sample, { division: 'beat' });
    expect(cue.ended).toBe(false);
    expect(cue.bus).not.toBe(voice.bus);
    voice.destroy();
    expect(cue.ended).toBe(true);
    expect(sample.destroyed).toBe(false);
  });

  it('releases notes, cues and native buses even when multiple application callbacks throw', () => {
    const arrangement = timeline(true);
    arrangement.addTrack(sample).chord(0, [60, 64], 4);
    const play = vi.spyOn(audio, 'play');
    const voice = audio.play(arrangement);
    const notes = play.mock.results.flatMap(result => (result.type === 'return' && result.value !== voice ? [result.value] : []));
    expect(notes).toHaveLength(2);
    const cues = [voice.cue(sample), voice.cue(sample)];
    const firstError = new Error('Application note-end callback failed.');
    notes[0]!.onEnd.add(() => {
      throw firstError;
    });
    cues[0]!.onEnd.add(() => {
      throw new Error('Application cue-end callback failed.');
    });
    expect(() => voice.destroy()).toThrow(firstError);
    expect([...notes, ...cues].every(note => note.ended && note.bus.destroyed)).toBe(true);
    expect(voice.state).toBe('destroyed');
    expect(vi.getTimerCount()).toBe(0);
    expect(sample.destroyed).toBe(false);
    expect(() => voice.destroy()).not.toThrow();
  });

  it('releases every retained sample descriptor after a retained instrument cleanup failure', () => {
    const other = new Sound({ duration: 2 } as AudioBuffer);
    const first = new AudioInstrument(sample);
    const second = new AudioInstrument(other);
    resources.push(other, first, second);
    const ownership = new TimelineResources();
    const retained = ownership.retain([
      { instrument: first, sound: sample },
      { instrument: second, sound: other },
    ]);
    const instrument = retained[0]!.instrument;
    const destroy = instrument.destroy.bind(instrument);
    const error = new Error('Retained instrument cleanup failed.');
    vi.spyOn(instrument, 'destroy').mockImplementation(() => {
      destroy();

      throw error;
    });
    expect(() => ownership.destroy()).toThrow(error);
    expect(retained.every(binding => binding.instrument.destroyed && binding.sound!.destroyed)).toBe(true);
    expect([sample, other, first, second].every(source => !source.destroyed)).toBe(true);
    expect(() => ownership.destroy()).not.toThrow();
  });

  it('retains shared PCM for future notes and clip triggers after source eviction', () => {
    const buffer = sample.audioBuffer;
    const clip = sample.clip(2, 4);
    resources.push(clip);
    const arrangement = timeline(true);
    arrangement.addTrack(clip).note(0, 60, 2).note(1, 64, 1);
    arrangement.addTrack(clip).trigger(1, 1, 0.25);
    const originalCreate = context().createBufferSource.bind(context());
    const create = vi.spyOn(context(), 'createBufferSource').mockImplementation(() => {
      const source = originalCreate();
      vi.spyOn(source, 'start');

      return source;
    });
    const voice = audio.play(arrangement);
    sample._evictBuffer();
    expect(sample.audioBuffer).toBeNull();
    context().currentTime = 0.47;
    vi.advanceTimersByTime(25);
    expect(create).toHaveBeenCalledTimes(3);

    for (const result of create.mock.results) {
      expect(result.value.buffer).toBe(buffer);
    }

    const sources = create.mock.results.map(result => result.value);
    expect(sources[1].start.mock.calls[0][1]).toBe(2);
    expect(sources[2].start.mock.calls[0][1]).toBe(2.25);
    expect(voice.ended).toBe(false);
    voice.destroy();
    expect(vi.getTimerCount()).toBe(0);
  });

  it('retains the independent instrument configuration when its authored resource is destroyed', () => {
    const instrument = new AudioInstrument(sample);
    resources.push(instrument);
    const arrangement = timeline();
    arrangement.addTrack(instrument).note(0, 60, 2).note(1, 64, 1);
    const create = vi.spyOn(context(), 'createBufferSource');
    const voice = audio.play(arrangement);
    instrument.destroy();
    sample.destroy();
    context().currentTime = 0.47;
    vi.advanceTimersByTime(25);
    expect(create).toHaveBeenCalledTimes(2);
    expect(voice.ended).toBe(false);
    voice.destroy();
  });

  it('rejects unloaded timeline samples before creating a scheduling timer', () => {
    const arrangement = timeline();
    arrangement.addTrack(sample).note(0, 60, 4);
    sample._evictBuffer();
    expect(() => audio.play(arrangement)).toThrow('Await timeline.prepare()');
    expect(vi.getTimerCount()).toBe(0);
  });

  it('retains authored track identities and avoids collisions with automatically assigned IDs', () => {
    const arrangement = timeline();
    arrangement.addTrack(sample, { id: 'track-0' });
    expect(arrangement.addTrack(sample).id).toBe('track-1');
    expect(() => arrangement.addTrack(sample, { id: 'track-0' })).toThrow('unique');
    const score = arrangement.toSequence();
    const imported = AudioTimeline.fromSequence(score, [sample, sample]);
    resources.push(imported);
    expect(imported.toSequence().toJSON()).toEqual(score.toJSON());
  });

  it('cancels its own sample preparation when destroyed without cancelling a borrowed instrument load', async () => {
    const pending = new Sound('pending-piano.wav');
    const instrument = new AudioInstrument(pending);
    resources.push(pending, instrument);
    const arrangement = timeline();
    arrangement.addTrack(instrument).note(0, 60, 1);
    const ready = arrangement.prepare();
    arrangement.destroy();
    await expect(ready).rejects.toThrow('destroyed while preparing');
    expect(instrument.destroyed).toBe(false);
    expect(pending.destroyed).toBe(false);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('keeps Sound trigger gain and mute defaults relative to the track mix', () => {
    sample.volume = 0.4;
    const arrangement = timeline();
    arrangement.addTrack(sample, { volume: 0.5 }).trigger(0, 0.5);
    const play = vi.spyOn(audio, 'play');
    const first = audio.play(arrangement);
    const trigger = play.mock.calls.find(([source]) => source instanceof Sound)!;
    expect(trigger[1]!.volume).toBeCloseTo(0.2);
    first.destroy();
    sample.muted = true;
    play.mockClear();
    const second = audio.play(arrangement);
    expect(play.mock.calls.find(([source]) => source instanceof Sound)![1]!.volume).toBe(0);
    second.destroy();
  });

  it('keeps existing playback running when a future edit adds an unloaded sample', () => {
    const arrangement = timeline(true);
    arrangement.addTrack(sample).note(0, 60, 4);
    const voice = audio.play(arrangement);
    context().currentTime = 0.03;
    const pending = new Sound('future-layer.wav');
    resources.push(pending);
    arrangement.addTrack(pending).note(1, 64, 1);
    expect(() => voice.update(arrangement)).toThrow('Await timeline.prepare()');
    expect(voice.ended).toBe(false);
    expect(voice.state).toBe('playing');
    expect(voice.beat).toBeCloseTo(0.02);
    expect(vi.getTimerCount()).toBe(1);
    voice.destroy();
  });

  it('exposes read-only native track buses while playback is active and clears them on end', () => {
    const arrangement = timeline();
    arrangement.addTrack(sample).note(0, 60, 2);
    arrangement.addTrack(sample).note(0, 64, 2);
    const voice = audio.play(arrangement);
    const bus0 = voice.getTrackBus(0);
    const bus1 = voice.getTrackBus(1);
    expect(bus0).toBeDefined();
    expect(bus1).toBeDefined();
    expect(bus0).not.toBe(bus1);
    expect(voice.getTrackBus(2)).toBeUndefined();
    voice.destroy();
    expect(voice.getTrackBus(0)).toBeUndefined();
  });
});
