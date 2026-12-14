import { AudioInstrument, AudioRegion, AudioSystem, getAudioContext, Sound } from '@codexo/exojs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { AudioTimeline } from '../src/AudioTimeline';
import { MusicalSequence } from '../src/MusicalSequence';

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
    arrangement.addTrack(sample, { name: 'Lead' }).note(0, 'C4', 0.5).chord(1, ['E4', 'G4'], 0.5).repeat(2, 2);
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
});
