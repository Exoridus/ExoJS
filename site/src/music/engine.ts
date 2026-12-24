import { AudioInstrument, AudioSystem, decodeAudioData, getAudioContext, InstrumentPerformance, LowpassFilter, Sound } from '@codexo/exojs';
import { AudioAnalyser, AudioTimeline, type AudioTimelinePlayback, MidiInstrumentInput } from '@codexo/exojs/audio-fx';

import { type Project, score, type Track } from './project';

export const sampleBytes = async (p: Project, key: string, signal?: AbortSignal) => {
  if (Object.hasOwn(p.samples, key)) {
    return Uint8Array.from(atob(p.samples[key]), c => c.charCodeAt(0)).buffer;
  }

  const response = await fetch(`${import.meta.env.BASE_URL}music/${key}`, { signal });

  if (!response.ok) {
    throw Error(`Missing sample ${key}`);
  }

  return response.arrayBuffer();
};

export class Engine {
  audio = new AudioSystem();
  filter = new LowpassFilter({ frequency: 18000 });
  meter = new AudioAnalyser({ source: this.audio.master, fftSize: 1024 });
  cache = new Map<string, Sound>();
  pending = new Map<string, Promise<Sound>>();
  bytes = 0;
  controller = new AbortController();
  playback?: AudioTimelinePlayback;
  timeline?: AudioTimeline;
  position = 0;
  click = false;
  live?: InstrumentPerformance;
  liveKey = '';
  midi?: MidiInstrumentInput;
  input?: MIDIInput;
  keys = new Set<number>();
  private revision = 0;
  private liveRevision = 0;

  constructor() {
    this.audio.master.addEffect(this.filter);
  }

  get beat() {
    return this.playback?.beat ?? this.position;
  }

  async unlock() {
    const ctx = getAudioContext();
    await ctx.resume();

    if (this.audio.locked) {
      throw Error('Press Play to enable audio');
    }
  }

  async sound(p: Project, key: string) {
    const cached = this.cache.get(key);

    if (cached) {
      return cached;
    }

    const loading = this.pending.get(key);

    if (loading) {
      return loading;
    }

    const { signal } = this.controller;

    const load = async () => {
      const data = await sampleBytes(p, key, signal);
      signal.throwIfAborted();
      const pcm = await decodeAudioData(data);
      signal.throwIfAborted();
      const size = pcm.length * pcm.numberOfChannels * 4;

      if (this.bytes + size > 64 * 1024 * 1024) {
        throw Error('Decoded sample limit is 64 MiB. Reopen to clear unused sounds.');
      }

      const sound = new Sound(pcm);
      this.bytes += size;
      this.cache.set(key, sound);

      return sound;
    };

    const promise = load().finally(() => {
      if (!signal.aborted) {
        this.pending.delete(key);
      }
    });
    this.pending.set(key, promise);

    return promise;
  }

  async instrument(p: Project, t: Track) {
    const regions = [];
    const { signal } = this.controller;

    for (const r of t.regions) {
      signal.throwIfAborted();
      regions.push({ ...r, pan: Math.max(-1, Math.min(1, r.pan + t.pan)), sound: await this.sound(p, r.sample) });
    }

    const instrument = new AudioInstrument({ maxVoices: t.maxVoices, regions, velocityGain: 'squared' });

    try {
      await instrument.prepare({ signal });

      return instrument;
    } catch (e) {
      instrument.destroy();

      throw e;
    }
  }

  mix(p: Project) {
    this.audio.master.volume = p.master;
    this.audio.master.pan = p.pan;
    this.filter.frequency = p.cutoff;
  }

  async play(p: Project, report: (error: Error) => void) {
    const revision = this.revision;
    await this.unlock();

    if (this.revision !== revision) {
      return;
    }

    if (this.playback?.paused) {
      this.playback.resume();

      return;
    }

    if (this.playback?.state === 'playing') {
      this.playback.pause();

      return;
    }

    this.stop(false);
    const rev = this.revision;
    const instruments: AudioInstrument[] = [];

    try {
      this.mix(p);

      for (const t of p.tracks) {
        instruments.push(await this.instrument(p, t));

        if (rev !== this.revision) {
          return;
        }
      }

      const timeline = AudioTimeline.fromSequence(
        score(p),
        p.tracks.map((t, i) => ({ source: instruments[i], volume: t.volume, muted: t.muted, solo: t.solo })),
        { loop: p.loop && { start: p.start, end: p.end } },
      );
      this.timeline = timeline;

      if (this.click) {
        const sound = await this.sound(p, 'Percussion2.wav');

        if (rev !== this.revision) {
          return;
        }

        const click = timeline.addTrack(sound, { volume: 0.55 });
        p.meter.forEach((meter, i) => {
          const end = Math.min(p.meter[i + 1]?.beat ?? Infinity, timeline.length ?? p.end);

          for (let b = meter.beat; b < end; b += 4 / meter.denominator) {
            click.trigger(b);
          }
        });
      }

      const player = this.audio.play(timeline, {
        beat: this.position >= (timeline.length ?? p.end) ? 0 : this.position,
        seekPolicy: 'retrigger',
      });
      player.onScheduleError.add(report);
      this.playback = player;
    } finally {
      for (const instrument of instruments) {
        instrument.destroy();
      }
    }
  }

  stop(reset = true) {
    this.revision++;
    this.position = reset ? 0 : this.beat;
    this.playback?.destroy();
    this.playback = undefined;
    this.timeline?.destroy();
    this.timeline = undefined;
    this.keys.clear();
    this.live?.allSoundOff();

    for (let channel = 0; channel < 16; channel++) {
      const performer = this.midi?.getPerformance(channel);
      performer?.allSoundOff();

      if (performer) {
        performer.sustain = false;
      }
    }
  }

  seek(beat: number) {
    this.playback?.seekBeat(beat, 'retrigger');
    this.position = beat;
  }

  async listen(p: Project, t: Track) {
    const revision = this.liveRevision;
    await this.unlock();

    if (this.liveRevision !== revision) {
      return;
    }

    this.mix(p);
    const key = JSON.stringify([t.regions, t.maxVoices, t.pan]);

    if (key !== this.liveKey || !this.live) {
      const rev = this.liveRevision;
      const ins = await this.instrument(p, t);

      if (rev !== this.liveRevision) {
        ins.destroy();

        return this.liveKey === key ? this.live : undefined;
      }

      this.detach();
      this.live = new InstrumentPerformance(this.audio, ins);
      this.liveKey = key;
    }

    if (this.input && !this.midi) {
      this.midi = new MidiInstrumentInput(this.input, this.audio, this.live.instrument);
    }

    return this.live;
  }

  detach() {
    this.liveRevision++;
    this.midi?.destroy();
    this.midi = undefined;
    this.live?.destroy();
    this.live?.instrument.destroy();
    this.live = undefined;
  }

  async down(p: Project, t: Track, key: number) {
    if (this.keys.has(key)) {
      return;
    }

    this.keys.add(key);
    const live = await this.listen(p, t);

    if (this.keys.has(key)) {
      live?.noteOn(key, { volume: t.volume });
    }
  }

  up(key: number) {
    this.keys.delete(key);
    this.live?.noteOff(key);
  }

  reset() {
    this.stop();
    this.detach();
    this.controller.abort();
    this.controller = new AbortController();
    this.pending.clear();

    for (const sound of this.cache.values()) {
      sound.destroy();
    }

    this.cache.clear();
    this.bytes = 0;
  }

  destroy() {
    this.reset();
    this.meter.destroy();
    this.audio.destroy();
  }
}
