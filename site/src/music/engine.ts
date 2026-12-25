import { AudioInstrument, AudioSystem, decodeAudioData, getAudioContext, InstrumentPerformance, LowpassFilter, Sound } from '@codexo/exojs';
import { AudioAnalyser, AudioTimeline, type AudioTimelinePlayback, MidiInstrumentInput } from '@codexo/exojs/audio-fx';

import { playbackLookAhead, type Project, type Region, score, type Track } from './project';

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

export const trackLiveKey = (t: Track) => JSON.stringify([t.regions, t.maxVoices, t.pan]);

type AuditionVoice = {
  noteOff: (time?: number) => void;
  instrument: AudioInstrument;
  startedAt: number;
  note: number;
  maxRelease: number;
  released: boolean;
  timer?: ReturnType<typeof setTimeout>;
};

export class Engine {
  audio = new AudioSystem();
  filter = new LowpassFilter({ frequency: 18000 });
  meter = new AudioAnalyser({ source: this.audio.master, fftSize: 1024 });
  cache = new Map<string, Sound>();
  pending = new Map<string, { request: AbortController; promise: Promise<Sound> }>();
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
  private preview?: AudioInstrument;
  private previewId = 0;
  private auditionToken = 0;
  private auditionVoice?: AuditionVoice;
  private auditionHeld?: { token: number; note: number; releaseRequested: boolean; minSeconds: number };
  private retiring = new Map<AudioInstrument, ReturnType<typeof setTimeout>>();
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
      return loading.promise;
    }

    const request = new AbortController();
    const signal = AbortSignal.any([request.signal, this.controller.signal]);

    const load = async () => {
      const data = await sampleBytes(p, key, signal);
      signal.throwIfAborted();
      const pcm = await decodeAudioData(data);
      signal.throwIfAborted();
      const size = pcm.length * pcm.numberOfChannels * 4;

      if (this.bytes + size > 256 * 1024 * 1024) {
        throw Error('Decoded sample limit is 256 MiB. Use Lite presets or reduce sample count.');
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
    this.pending.set(key, { promise, request });

    return promise;
  }

  private release(key: string, sound: Sound) {
    const pcm = sound.audioBuffer!;
    this.bytes -= pcm.length * pcm.numberOfChannels * 4;
    this.cache.delete(key);
    sound.destroy();
  }

  releaseUnused(p: Project) {
    const used = new Set(p.tracks.flatMap(t => t.regions.map(r => r.sample)));

    if (this.click) {
      used.add('Percussion2.wav');
    }

    for (const [key, load] of this.pending) {
      if (!used.has(key)) {
        this.pending.delete(key);
        load.request.abort();
      }
    }

    for (const [key, sound] of this.cache) {
      if (!used.has(key)) {
        this.release(key, sound);
      }
    }
  }

  private disposeAuditionVoice(voice: AuditionVoice) {
    if (voice.timer) {
      clearTimeout(voice.timer);
      voice.timer = undefined;
    }

    const pending = this.retiring.get(voice.instrument);

    if (pending) {
      clearTimeout(pending);
      this.retiring.delete(voice.instrument);
    }

    voice.instrument.destroy();
  }

  private releaseAuditionVoice(voice: AuditionVoice, minSeconds = 0) {
    if (voice.released) {
      return;
    }

    voice.released = true;
    const now = getAudioContext().currentTime;
    const offAt = minSeconds > 0 ? Math.max(now, voice.startedAt + minSeconds) : now;
    voice.noteOff(offAt);
    const delayMs = Math.max(0, Math.ceil((offAt - now) * 1000));
    const totalMs = Math.min(4000, delayMs + Math.ceil((voice.maxRelease + 0.15) * 1000));
    const timer = setTimeout(() => {
      voice.timer = undefined;
      this.retiring.delete(voice.instrument);
      voice.instrument.destroy();
    }, totalMs);
    voice.timer = timer;
    this.retiring.set(voice.instrument, timer);
  }

  cancelPreview() {
    this.previewId++;
    this.preview?.destroy();
    this.preview = undefined;
    this.auditionToken++;
    this.auditionHeld = undefined;

    if (this.auditionVoice) {
      this.disposeAuditionVoice(this.auditionVoice);
      this.auditionVoice = undefined;
    }

    for (const [ins, timer] of this.retiring) {
      clearTimeout(timer);
      ins.destroy();
    }

    this.retiring.clear();
  }

  async startNoteAudition(p: Project, t: Track, note: number, velocity = 0.8) {
    const key = Math.max(0, Math.min(127, Math.round(note)));
    const vel = Math.max(0.000001, Math.min(1, velocity));

    if (this.auditionHeld && !this.auditionHeld.releaseRequested && this.auditionHeld.note === key) {
      return;
    }

    if (this.auditionVoice) {
      this.releaseAuditionVoice(this.auditionVoice, 0);
      this.auditionVoice = undefined;
    }

    const token = ++this.auditionToken;
    this.auditionHeld = { token, note: key, releaseRequested: false, minSeconds: 0.22 };

    try {
      await this.unlock();

      if (token !== this.auditionToken) {
        return;
      }

      const matched = t.regions.filter(
        r => key >= r.keyRange[0] && key <= r.keyRange[1] && vel >= r.velocityRange[0] && vel <= r.velocityRange[1],
      );
      const selected = matched.length ? matched : [t.regions[0]];
      const regions = await Promise.all(
        selected.map(async r => ({
          ...r,
          pan: Math.max(-1, Math.min(1, r.pan + t.pan)),
          sound: await this.sound(p, r.sample),
        })),
      );

      if (token !== this.auditionToken) {
        return;
      }

      this.mix(p);
      const ins = new AudioInstrument({ maxVoices: Math.max(2, regions.length), regions, velocityGain: 'squared' });

      try {
        await ins.prepare({ signal: this.controller.signal });

        if (token !== this.auditionToken) {
          ins.destroy();

          return;
        }

        const startedAt = getAudioContext().currentTime;
        const handle = this.audio.play(ins, { note: key, noteVelocity: vel, volume: t.volume });
        const maxRelease = Math.max(0.05, ...selected.map(r => r.envelope.release));
        const voice: AuditionVoice = {
          noteOff: time => handle.noteOff(time),
          instrument: ins,
          startedAt,
          note: key,
          maxRelease,
          released: false,
        };
        this.auditionVoice = voice;

        if (this.auditionHeld?.token === token && this.auditionHeld.releaseRequested) {
          const min = this.auditionHeld.minSeconds;
          this.auditionHeld = undefined;
          this.auditionVoice = undefined;
          this.releaseAuditionVoice(voice, min);
        }
      } catch (e) {
        ins.destroy();

        throw e;
      }
    } catch (e) {
      if (this.auditionHeld?.token === token) {
        this.auditionHeld = undefined;
      }

      throw e;
    }
  }

  stopNoteAudition(minSeconds = 0.22) {
    if (this.auditionHeld) {
      this.auditionHeld.releaseRequested = true;
      this.auditionHeld.minSeconds = minSeconds;
    }

    if (this.auditionVoice) {
      const voice = this.auditionVoice;
      this.auditionVoice = undefined;
      this.auditionHeld = undefined;
      this.releaseAuditionVoice(voice, minSeconds);
    }
  }

  async pulseNoteAudition(p: Project, t: Track, note: number, velocity = 0.8, duration = 0.26) {
    this.auditionHeld = undefined;
    const promise = this.startNoteAudition(p, t, note, velocity);
    this.stopNoteAudition(duration);
    await promise;
  }

  async audition(p: Project, r: Region) {
    this.cancelPreview();
    const id = this.previewId;
    await this.unlock();

    if (id !== this.previewId) {
      return;
    }

    this.releaseUnused(p);
    const sound = await this.sound(p, r.sample);

    if (id !== this.previewId) {
      return;
    }

    this.mix(p);
    const ins = new AudioInstrument({ regions: [{ ...r, sound }] });
    this.preview = ins;
    const voice = this.audio.play(ins, { note: r.rootNote, noteVelocity: r.velocityRange[1], volume: 0.65 });
    voice.noteOff(getAudioContext().currentTime + 1.3);
  }

  async instrument(p: Project, t: Track, sequenced = false) {
    const { signal } = this.controller;
    const current = () => (sequenced ? this.revision : this.liveRevision);
    const revision = current();

    const check = () => {
      signal.throwIfAborted();

      if (revision !== current()) {
        throw new DOMException('Instrument preparation cancelled', 'AbortError');
      }
    };

    const required = sequenced
      ? t.regions.filter(r =>
          t.clips.some(c =>
            c.notes.some(
              n =>
                n.beat < c.length &&
                n.note >= r.keyRange[0] &&
                n.note <= r.keyRange[1] &&
                n.velocity >= r.velocityRange[0] &&
                n.velocity <= r.velocityRange[1],
            ),
          ),
        )
      : t.regions;

    // The native timeline still needs an instrument binding for silent tracks.
    if (!required.length) {
      required.push(t.regions[0]);
    }

    const regions = [];

    for (let i = 0; i < required.length; i += 4) {
      check();

      regions.push(
        ...(await Promise.all(
          required.slice(i, i + 4).map(async r => ({
            ...r,
            pan: Math.max(-1, Math.min(1, r.pan + t.pan)),
            sound: await this.sound(p, r.sample),
          })),
        )),
      );
    }

    check();
    const instrument = new AudioInstrument({ maxVoices: t.maxVoices, regions, velocityGain: 'squared' });

    try {
      await instrument.prepare({ signal });
      check();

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

  private async buildTimeline(p: Project, rev: number) {
    const instruments: AudioInstrument[] = [];

    try {
      this.mix(p);

      for (const t of p.tracks) {
        instruments.push(await this.instrument(p, t, true));

        if (rev !== this.revision) {
          for (const ins of instruments) {
            ins.destroy();
          }

          return;
        }
      }

      const sequence = score(p);
      const timeline = AudioTimeline.fromSequence(
        sequence,
        p.tracks.map((t, i) => ({ source: instruments[i], volume: t.volume, muted: t.muted, solo: t.solo })),
        { loop: p.loop && { start: p.start, end: p.end } },
      );

      if (this.click) {
        const sound = await this.sound(p, 'Percussion2.wav');

        if (rev !== this.revision) {
          timeline.destroy();

          for (const ins of instruments) {
            ins.destroy();
          }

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

      return { timeline, sequence, instruments };
    } catch (e) {
      for (const ins of instruments) {
        ins.destroy();
      }

      throw e;
    }
  }

  async play(p: Project, report: (error: Error) => void, from?: number) {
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
    const built = await this.buildTimeline(p, rev);

    if (!built) {
      return;
    }

    const { timeline, sequence, instruments } = built;

    try {
      if (rev !== this.revision || this.playback?.state !== 'playing') {
        timeline.destroy();

        if (rev === this.revision && this.playback?.paused) {
          this.stopPlayback(false);
        }

        return;
      }

      this.timeline = timeline;
      const player = this.audio.play(timeline, {
        beat: from ?? (this.position >= (p.loop ? p.end : (timeline.length ?? p.end)) ? 0 : this.position),
        seekPolicy: 'retrigger',
        lookAhead: playbackLookAhead(p, sequence),
      });
      player.onScheduleError.add(report);
      this.playback = player;
    } finally {
      for (const instrument of instruments) {
        instrument.destroy();
      }
    }
  }

  async resync(p: Project, report: (error: Error) => void) {
    const rev = ++this.revision;
    const built = await this.buildTimeline(p, rev);

    if (!built) {
      return;
    }

    const { timeline, sequence, instruments } = built;

    try {
      if (rev !== this.revision || this.playback?.state !== 'playing') {
        timeline.destroy();

        if (rev === this.revision && this.playback?.paused) {
          this.stopPlayback(false);
        }

        return;
      }

      const beat = this.beat;
      const limit = p.loop ? p.end : (timeline.length ?? p.end);
      const restart = p.loop ? p.start : 0;
      this.playback?.destroy();
      this.timeline?.destroy();
      this.timeline = timeline;
      const player = this.audio.play(timeline, {
        beat: beat >= limit ? restart : beat,
        seekPolicy: 'retrigger',
        lookAhead: playbackLookAhead(p, sequence),
      });
      player.onScheduleError.add(report);
      this.playback = player;
    } finally {
      for (const instrument of instruments) {
        instrument.destroy();
      }
    }
  }

  stopPlayback(reset = true) {
    this.revision++;
    this.position = reset ? 0 : this.beat;
    this.playback?.destroy();
    this.playback = undefined;
    this.timeline?.destroy();
    this.timeline = undefined;
  }

  stop(reset = true) {
    this.cancelPreview();
    this.stopPlayback(reset);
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
    const key = trackLiveKey(t);

    if (key !== this.liveKey || !this.live) {
      const rev = this.liveRevision;
      const ins = await this.instrument(p, t).catch((error: unknown) => {
        if (rev !== this.liveRevision && error instanceof DOMException && error.name === 'AbortError') {
          return;
        }

        throw error;
      });

      if (!ins || rev !== this.liveRevision) {
        ins?.destroy();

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
    this.liveKey = '';
    this.midi?.destroy();
    this.midi = undefined;
    this.live?.destroy();
    this.live?.instrument.destroy();
    this.live = undefined;
  }

  async down(p: Project, t: Track, key: number, velocity = 1) {
    if (this.keys.has(key)) {
      return;
    }

    this.keys.add(key);
    const live = await this.listen(p, t);

    if (this.keys.has(key)) {
      live?.noteOn(key, { volume: t.volume, noteVelocity: velocity });
    }
  }

  up(key: number) {
    this.keys.delete(key);
    this.live?.noteOff(key);
  }

  reset(keepCatalog = false) {
    this.stop();
    this.detach();
    this.controller.abort();
    this.controller = new AbortController();
    this.pending.clear();

    // Catalog URLs are immutable across history. Imported keys can resolve to different audio.
    for (const [key, sound] of this.cache) {
      if (keepCatalog && !key.startsWith('user-')) {
        continue;
      }

      this.release(key, sound);
    }
  }

  destroy() {
    this.reset();
    this.meter.destroy();
    this.audio.destroy();
  }
}
