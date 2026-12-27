import {
  AudioInstrument,
  AudioSystem,
  decodeAudioData,
  getAudioContext,
  InstrumentPerformance,
  LowpassFilter,
  Sound,
} from '@codexo/exojs/audio';
import { AudioAnalyser, CompressorEffect, EqualizerEffect, LimiterEffect } from '@codexo/exojs/audio/dsp';
import { AudioTimeline, type AudioTimelinePlayback, MidiInstrumentInput } from '@codexo/exojs/audio/music';

import { defaultMixerFx, playbackLookAhead, type Project, type Region, score, type Track } from './project';

export const DECODED_SAMPLE_CAP = 256 * 1024 * 1024;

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

export type MemoryStats = {
  bytes: number;
  cap: number;
  cachedEntries: number;
  pinnedEntries: number;
  pendingCount: number;
  activeVoices: number;
  retiringCount: number;
  evictedCount: number;
  evictedBytes: number;
};

type CacheEntry = {
  sound: Sound;
  bytes: number;
  lastUsed: number;
};

type PendingLoad = {
  request: AbortController;
  promise: Promise<Sound>;
  waiters: number;
};

type AuditionVoice = {
  noteOff: (time?: number) => void;
  instrument: AudioInstrument;
  keys: string[];
  startedAt: number;
  note: number;
  maxRelease: number;
  released: boolean;
  timer?: ReturnType<typeof setTimeout>;
};

type RetiringEntry = {
  timer: ReturnType<typeof setTimeout>;
  keys: string[];
};

const matchingRegions = (t: Track, key: number, vel: number) => {
  const matched = t.regions.filter(
    r => key >= r.keyRange[0] && key <= r.keyRange[1] && vel >= r.velocityRange[0] && vel <= r.velocityRange[1],
  );

  return matched.length ? matched : [t.regions[0]];
};

export class Engine {
  audio = new AudioSystem();
  filter = new LowpassFilter({ frequency: 18000 });
  eq = new EqualizerEffect({ low: 0, mid: 0, high: 0, lowFrequency: 250, midFrequency: 1000, highFrequency: 4000 });
  compressor = new CompressorEffect({ threshold: -18, ratio: 3, attack: 0.01, release: 0.2, knee: 12 });
  limiter = new LimiterEffect({ threshold: -1, attack: 0.003, release: 0.08, ratio: 20, knee: 0 });
  meter = new AudioAnalyser({ source: this.audio.master, fftSize: 1024 });
  cache = new Map<string, CacheEntry>();
  pending = new Map<string, PendingLoad>();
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

  private clock = 0;
  private evictedCount = 0;
  private evictedBytes = 0;
  private playbackKeys = new Set<string>();
  private liveKeys = new Set<string>();
  private previewKeys = new Set<string>();
  private inFlight = new Map<symbol, Set<string>>();
  private preview?: AudioInstrument;
  private previewId = 0;
  private previewTimer?: ReturnType<typeof setTimeout>;
  private auditionToken = 0;
  private auditionVoice?: AuditionVoice;
  private auditionHeld?: { token: number; note: number; releaseRequested: boolean; minSeconds: number };
  private keyVoices = new Map<number, AuditionVoice>();
  private keyTokens = new Map<number, number>();
  private retiring = new Map<AudioInstrument, RetiringEntry>();
  private revision = 0;
  private liveRevision = 0;
  private liveAbort = new AbortController();
  private playAbort = new AbortController();
  private trackMeters: AudioAnalyser[] = [];
  private trackWave = new Float32Array(256);
  private stereoSplitter?: ChannelSplitterNode;
  private stereoSource?: AudioNode;
  private leftAnalyser?: AnalyserNode;
  private rightAnalyser?: AnalyserNode;
  private fxChainKey = '000';
  private compressorActive = false;
  private pendingBeat?: number;
  loopSuspended = false;
  explicitSeek = false;

  constructor() {
    this.audio.master.addEffect(this.filter);
  }

  private ensureStereoTap() {
    if (this.audio.locked) {
      return false;
    }

    const source = this.audio.master.getOutputNode();

    if (!source) {
      return false;
    }

    if (this.stereoSource === source && this.leftAnalyser && this.rightAnalyser) {
      return true;
    }

    this.clearStereoTap();
    const ctx = getAudioContext();
    const splitter = ctx.createChannelSplitter(2);
    const left = ctx.createAnalyser();
    const right = ctx.createAnalyser();
    left.fftSize = 1024;
    right.fftSize = 1024;
    left.smoothingTimeConstant = 0;
    right.smoothingTimeConstant = 0;
    source.connect(splitter);
    splitter.connect(left, 0);
    splitter.connect(right, 1);
    this.stereoSource = source;
    this.stereoSplitter = splitter;
    this.leftAnalyser = left;
    this.rightAnalyser = right;

    return true;
  }

  private clearStereoTap() {
    try {
      if (this.stereoSource && this.stereoSplitter) {
        this.stereoSource.disconnect(this.stereoSplitter);
      }

      this.stereoSplitter?.disconnect();
    } catch {
      // Node already disconnected or context closed.
    }

    this.stereoSource = undefined;
    this.stereoSplitter = undefined;
    this.leftAnalyser = undefined;
    this.rightAnalyser = undefined;
  }

  readStereoSamples(left: Float32Array<ArrayBuffer>, right: Float32Array<ArrayBuffer>): boolean {
    if (!this.ensureStereoTap() || !this.leftAnalyser || !this.rightAnalyser) {
      left.fill(0);
      right.fill(0);

      return false;
    }

    this.leftAnalyser.getFloatTimeDomainData(left);
    this.rightAnalyser.getFloatTimeDomainData(right);

    return true;
  }

  get beat(): number {
    return this.pendingBeat ?? this.playback?.beat ?? this.position;
  }

  private isPinned(key: string): boolean {
    if (this.playbackKeys.has(key) || this.liveKeys.has(key) || this.previewKeys.has(key)) {
      return true;
    }

    if (this.auditionVoice?.keys.includes(key)) {
      return true;
    }

    for (const voice of this.keyVoices.values()) {
      if (voice.keys.includes(key)) {
        return true;
      }
    }

    for (const entry of this.retiring.values()) {
      if (entry.keys.includes(key)) {
        return true;
      }
    }

    for (const set of this.inFlight.values()) {
      if (set.has(key)) {
        return true;
      }
    }

    return false;
  }

  stats(): MemoryStats {
    let pinnedEntries = 0;

    for (const key of this.cache.keys()) {
      if (this.isPinned(key)) {
        pinnedEntries++;
      }
    }

    return {
      bytes: this.bytes,
      cap: DECODED_SAMPLE_CAP,
      cachedEntries: this.cache.size,
      pinnedEntries,
      pendingCount: this.pending.size,
      activeVoices: (this.auditionVoice ? 1 : 0) + this.keyVoices.size + (this.preview ? 1 : 0),
      retiringCount: this.retiring.size,
      evictedCount: this.evictedCount,
      evictedBytes: this.evictedBytes,
    };
  }

  private beginPin() {
    const token = Symbol();
    const keys = new Set<string>();
    this.inFlight.set(token, keys);

    return {
      keys,
      pin: (key: string) => {
        keys.add(key);
        const entry = this.cache.get(key);

        if (entry) {
          entry.lastUsed = ++this.clock;
        }
      },
      end: () => {
        this.inFlight.delete(token);
      },
    };
  }

  async unlock() {
    const ctx = getAudioContext();
    await ctx.resume();

    if (this.audio.locked) {
      throw Error('Press Play to enable audio');
    }
  }

  private evictEntry(key: string, entry: CacheEntry) {
    this.bytes = Math.max(0, this.bytes - entry.bytes);
    this.cache.delete(key);
    this.evictedCount++;
    this.evictedBytes += entry.bytes;
    entry.sound.destroy();
  }

  private evictToFit(neededBytes: number, protect?: Set<string>): boolean {
    if (this.bytes + neededBytes <= DECODED_SAMPLE_CAP) {
      return true;
    }

    const candidates: Array<[string, CacheEntry]> = [];

    for (const [key, entry] of this.cache) {
      if (!this.isPinned(key) && !protect?.has(key)) {
        candidates.push([key, entry]);
      }
    }

    candidates.sort((a, b) => a[1].lastUsed - b[1].lastUsed);

    for (const [key, entry] of candidates) {
      this.evictEntry(key, entry);

      if (this.bytes + neededBytes <= DECODED_SAMPLE_CAP) {
        return true;
      }
    }

    return this.bytes + neededBytes <= DECODED_SAMPLE_CAP;
  }

  async sound(p: Project, key: string, callerSignal?: AbortSignal, pinSet?: Set<string>): Promise<Sound> {
    callerSignal?.throwIfAborted();
    const cached = this.cache.get(key);

    if (cached) {
      cached.lastUsed = ++this.clock;
      pinSet?.add(key);

      return cached.sound;
    }

    let load = this.pending.get(key);

    if (!load) {
      const request = new AbortController();
      const signal = AbortSignal.any([request.signal, this.controller.signal]);

      const run = async (): Promise<Sound> => {
        const data = await sampleBytes(p, key, signal);
        signal.throwIfAborted();
        const pcm = await decodeAudioData(data);
        signal.throwIfAborted();
        const size = pcm.length * pcm.numberOfChannels * 4;

        if (!this.evictToFit(size, pinSet)) {
          throw Error(
            `Decoded sample limit is 256 MiB (${Math.round(this.bytes / (1024 * 1024))} MiB pinned in active playback/audition). Switch tracks to Lite presets or reduce simultaneous instruments.`,
          );
        }

        const existing = this.cache.get(key);

        if (existing) {
          existing.lastUsed = ++this.clock;

          return existing.sound;
        }

        const sound = new Sound(pcm);
        this.bytes += size;
        this.cache.set(key, { sound, bytes: size, lastUsed: ++this.clock });

        return sound;
      };

      const promise = run().finally(() => {
        if (this.pending.get(key)?.request === request) {
          this.pending.delete(key);
        }
      });
      const entry: PendingLoad = { request, waiters: 0, promise };
      this.pending.set(key, entry);
      load = entry;
    }

    load.waiters++;
    pinSet?.add(key);

    const activeLoad = load;

    const onAbort = () => {
      activeLoad.waiters = Math.max(0, activeLoad.waiters - 1);

      if (activeLoad.waiters === 0 && this.pending.get(key) === activeLoad) {
        this.pending.delete(key);
        activeLoad.request.abort();
      }
    };

    callerSignal?.addEventListener('abort', onAbort, { once: true });

    try {
      const sound = await activeLoad.promise;
      callerSignal?.throwIfAborted();
      const cachedEntry = this.cache.get(key);

      if (cachedEntry) {
        cachedEntry.lastUsed = ++this.clock;
      }

      return sound;
    } finally {
      callerSignal?.removeEventListener('abort', onAbort);

      if (!callerSignal?.aborted) {
        activeLoad.waiters = Math.max(0, activeLoad.waiters - 1);
      }
    }
  }

  releaseUnused(p: Project) {
    const used = new Set(p.tracks.flatMap(t => t.regions.map(r => r.sample)));

    if (this.click) {
      used.add('Percussion2.wav');
    }

    for (const [key, load] of this.pending) {
      if (!used.has(key) && !this.isPinned(key)) {
        this.pending.delete(key);
        load.request.abort();
      }
    }

    for (const [key, entry] of this.cache) {
      if (!used.has(key) && !this.isPinned(key)) {
        this.evictEntry(key, entry);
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
      clearTimeout(pending.timer);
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
    this.retiring.set(voice.instrument, { timer, keys: voice.keys });
  }

  cancelPreview() {
    this.previewId++;

    if (this.previewTimer) {
      clearTimeout(this.previewTimer);
      this.previewTimer = undefined;
    }

    this.preview?.destroy();
    this.preview = undefined;
    this.previewKeys.clear();
    this.auditionToken++;
    this.auditionHeld = undefined;

    if (this.auditionVoice) {
      this.disposeAuditionVoice(this.auditionVoice);
      this.auditionVoice = undefined;
    }

    for (const voice of this.keyVoices.values()) {
      this.disposeAuditionVoice(voice);
    }

    this.keyVoices.clear();
    this.keyTokens.clear();

    for (const [ins, entry] of this.retiring) {
      clearTimeout(entry.timer);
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
    const pin = this.beginPin();

    try {
      await this.unlock();

      if (token !== this.auditionToken) {
        return;
      }

      const selected = matchingRegions(t, key, vel);
      const keys = selected.map(r => r.sample);
      const regions = await Promise.all(
        selected.map(async r => ({
          ...r,
          pan: Math.max(-1, Math.min(1, r.pan + t.pan)),
          sound: await this.sound(p, r.sample, undefined, pin.keys),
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
          keys,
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
    } finally {
      pin.end();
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
    const pin = this.beginPin();

    try {
      await this.unlock();

      if (id !== this.previewId) {
        return;
      }

      this.releaseUnused(p);
      const sound = await this.sound(p, r.sample, undefined, pin.keys);

      if (id !== this.previewId) {
        return;
      }

      this.mix(p);
      const ins = new AudioInstrument({ regions: [{ ...r, sound }] });
      this.preview = ins;
      this.previewKeys.clear();
      this.previewKeys.add(r.sample);
      const voice = this.audio.play(ins, { note: r.rootNote, noteVelocity: r.velocityRange[1], volume: 0.65 });
      voice.noteOff(getAudioContext().currentTime + 1.3);
      const cleanupMs = Math.min(4500, Math.ceil((1.3 + r.envelope.release + 0.2) * 1000));
      this.previewTimer = setTimeout(() => {
        if (this.preview === ins) {
          this.preview = undefined;
          this.previewKeys.clear();
          this.previewTimer = undefined;
          ins.destroy();
        }
      }, cleanupMs);
    } finally {
      pin.end();
    }
  }

  async instrument(p: Project, t: Track, sequenced = false, pinSet?: Set<string>) {
    const { signal } = this.controller;
    const current = () => (sequenced ? this.revision : this.liveRevision);
    const revision = current();
    const scopeAbort = sequenced ? this.playAbort : this.liveAbort;
    const combined = AbortSignal.any([signal, scopeAbort.signal]);

    const check = () => {
      combined.throwIfAborted();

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
    const loadedKeys = new Set<string>();

    for (let i = 0; i < required.length; i += 4) {
      check();

      regions.push(
        ...(await Promise.all(
          required.slice(i, i + 4).map(async r => {
            loadedKeys.add(r.sample);

            return {
              ...r,
              pan: Math.max(-1, Math.min(1, r.pan + t.pan)),
              sound: await this.sound(p, r.sample, combined, pinSet),
            };
          }),
        )),
      );
    }

    check();
    const instrument = new AudioInstrument({ maxVoices: t.maxVoices, regions, velocityGain: 'squared' });

    try {
      await instrument.prepare({ signal: combined });
      check();

      return { instrument, keys: loadedKeys };
    } catch (e) {
      instrument.destroy();

      throw e;
    }
  }

  mix(p: Project) {
    this.audio.master.volume = p.master;
    this.audio.master.pan = p.pan;
    this.filter.frequency = p.cutoff;
    const fx = p.fx ?? defaultMixerFx();
    this.eq.low = fx.eq.low;
    this.eq.mid = fx.eq.mid;
    this.eq.high = fx.eq.high;
    this.compressor.threshold = fx.compressor.threshold;
    this.compressor.ratio = fx.compressor.ratio;
    this.compressor.attack = fx.compressor.attack;
    this.compressor.release = fx.compressor.release;
    this.limiter.threshold = fx.limiter.threshold;
    this.limiter.release = fx.limiter.release;
    this.compressorActive = fx.compressor.enabled;

    const nextKey = `${Number(fx.eq.enabled)}${Number(fx.compressor.enabled)}${Number(fx.limiter.enabled)}`;

    if (nextKey !== this.fxChainKey) {
      this.fxChainKey = nextKey;
      this.audio.master.removeEffect(this.eq);
      this.audio.master.removeEffect(this.compressor);
      this.audio.master.removeEffect(this.limiter);

      if (fx.eq.enabled) {
        this.audio.master.addEffect(this.eq);
      }

      if (fx.compressor.enabled) {
        this.audio.master.addEffect(this.compressor);
      }

      if (fx.limiter.enabled) {
        this.audio.master.addEffect(this.limiter);
      }
    }
  }

  get compressorReduction(): number {
    return this.compressorActive ? Number(this.compressor.reduction) : 0;
  }

  private async buildTimeline(p: Project, rev: number, pinSet: Set<string>) {
    const instruments: AudioInstrument[] = [];
    const keys = new Set<string>();

    try {
      this.mix(p);

      for (const t of p.tracks) {
        const built = await this.instrument(p, t, true, pinSet);
        instruments.push(built.instrument);

        for (const k of built.keys) {
          keys.add(k);
        }

        if (rev !== this.revision) {
          for (const ins of instruments) {
            ins.destroy();
          }

          return;
        }
      }

      const effectiveLoop = p.loop && !this.loopSuspended ? { start: p.start, end: p.end } : false;
      const sequence = score(p);
      const timeline = AudioTimeline.fromSequence(
        sequence,
        p.tracks.map((t, i) => ({ source: instruments[i], volume: t.volume, muted: t.muted, solo: t.solo })),
        { loop: effectiveLoop },
      );

      if (this.click) {
        const clickSignal = AbortSignal.any([this.controller.signal, this.playAbort.signal]);
        const sound = await this.sound(p, 'Percussion2.wav', clickSignal, pinSet);
        keys.add('Percussion2.wav');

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

      return { timeline, sequence, instruments, keys };
    } catch (e) {
      for (const ins of instruments) {
        ins.destroy();
      }

      throw e;
    }
  }

  private attachTrackMeters(player: AudioTimelinePlayback, count: number) {
    this.clearTrackMeters();

    for (let i = 0; i < count; i++) {
      const bus = player.getTrackBus(i);

      if (bus) {
        this.trackMeters.push(new AudioAnalyser({ source: bus, fftSize: 256 }));
      }
    }
  }

  private clearTrackMeters() {
    for (const m of this.trackMeters) {
      m.destroy();
    }

    this.trackMeters = [];
  }

  readTrackPeaks(count: number): number[] {
    const peaks = Array.from({ length: count }, () => 0);

    if (this.audio.locked) {
      return peaks;
    }

    for (let i = 0; i < Math.min(count, this.trackMeters.length); i++) {
      this.trackMeters[i].getWaveformFloat(this.trackWave);
      let peak = 0;

      for (const sample of this.trackWave) {
        peak = Math.max(peak, Math.abs(sample));
      }

      peaks[i] = peak;
    }

    return peaks;
  }

  async play(p: Project, report: (error: Error) => void, from?: number, schedule?: () => number) {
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
    const pin = this.beginPin();

    try {
      let builtSuspended = this.loopSuspended;
      let built = await this.buildTimeline(p, rev, pin.keys);

      if (!built) {
        return;
      }

      if (this.loopSuspended !== builtSuspended && rev === this.revision) {
        built.timeline.destroy();

        for (const ins of built.instruments) {
          ins.destroy();
        }

        builtSuspended = this.loopSuspended;
        built = await this.buildTimeline(p, rev, pin.keys);

        if (!built) {
          return;
        }
      }

      const { timeline, sequence, instruments, keys } = built;

      try {
        if (rev !== this.revision) {
          timeline.destroy();

          return;
        }

        this.timeline = timeline;
        const activeLoop = p.loop && !this.loopSuspended;
        const limit = activeLoop ? p.end : (timeline.length ?? p.end);
        const defaultStart = activeLoop ? p.start : 0;
        let startBeat = this.position;

        if (from !== undefined) {
          startBeat = from;
        } else if (activeLoop && !this.explicitSeek && this.position < p.start) {
          startBeat = p.start;
        } else if (this.position >= limit) {
          startBeat = defaultStart;
        }

        const player = this.audio.play(timeline, {
          startAt: schedule?.(),
          beat: startBeat,
          seekPolicy: 'retrigger',
          lookAhead: playbackLookAhead(p, sequence),
        });
        player.onScheduleError.add(report);
        this.playback = player;
        this.playbackKeys = keys;
        this.attachTrackMeters(player, p.tracks.length);
      } finally {
        for (const instrument of instruments) {
          instrument.destroy();
        }
      }
    } finally {
      pin.end();
      this.releaseUnused(p);
    }
  }

  async resync(p: Project, report: (error: Error) => void, beatOverride?: number) {
    const rev = ++this.revision;

    if (beatOverride !== undefined) {
      this.position = beatOverride;
      this.pendingBeat = beatOverride;
    }

    this.playAbort.abort();
    this.playAbort = new AbortController();
    const pin = this.beginPin();

    try {
      let builtSuspended = this.loopSuspended;
      let built = await this.buildTimeline(p, rev, pin.keys);

      if (!built) {
        return;
      }

      if (this.loopSuspended !== builtSuspended && rev === this.revision) {
        built.timeline.destroy();

        for (const ins of built.instruments) {
          ins.destroy();
        }

        builtSuspended = this.loopSuspended;
        built = await this.buildTimeline(p, rev, pin.keys);

        if (!built) {
          return;
        }
      }

      const { timeline, sequence, instruments, keys } = built;

      try {
        if (rev !== this.revision || this.playback?.state !== 'playing') {
          timeline.destroy();

          if (rev === this.revision && this.playback?.paused) {
            this.stopPlayback(false, false);
          }

          return;
        }

        const beat = this.pendingBeat ?? beatOverride ?? this.beat;
        const activeLoop = p.loop && !this.loopSuspended;
        const limit = activeLoop ? p.end : (timeline.length ?? p.end);
        const restart = activeLoop ? p.start : 0;
        this.playback?.destroy();
        this.timeline?.destroy();
        this.clearTrackMeters();
        this.playbackKeys = keys;
        this.timeline = timeline;
        const player = this.audio.play(timeline, {
          beat: beat >= limit ? restart : beat,
          seekPolicy: 'retrigger',
          lookAhead: playbackLookAhead(p, sequence),
        });
        player.onScheduleError.add(report);
        this.pendingBeat = undefined;
        this.playback = player;
        this.attachTrackMeters(player, p.tracks.length);
      } finally {
        for (const instrument of instruments) {
          instrument.destroy();
        }
      }
    } finally {
      if (rev === this.revision) {
        this.pendingBeat = undefined;
      }

      pin.end();
      this.releaseUnused(p);
    }
  }

  stopPlayback(reset = true, bumpRevision = true, resetBeat = 0) {
    if (bumpRevision) {
      this.revision++;
      this.playAbort.abort();
      this.playAbort = new AbortController();
    }

    const currentBeat = this.beat;
    this.pendingBeat = undefined;

    if (reset) {
      this.loopSuspended = false;
      this.explicitSeek = false;
    }

    this.position = reset ? resetBeat : currentBeat;
    this.clearTrackMeters();
    this.playback?.destroy();
    this.playback = undefined;
    this.timeline?.destroy();
    this.timeline = undefined;
    this.playbackKeys.clear();
  }

  stop(reset = true, resetBeat = 0) {
    this.cancelPreview();
    this.stopPlayback(reset, true, resetBeat);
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

  seek(beat: number, p?: Project, report?: (error: Error) => void) {
    const prevSuspended = this.loopSuspended;
    const nextSuspended = !!(p?.loop && beat >= p.end);
    this.explicitSeek = true;
    this.loopSuspended = nextSuspended;
    this.position = beat;

    if (!this.playback) {
      return;
    }

    if (this.playback.ended) {
      this.stopPlayback(false, true);
      this.position = beat;
      this.explicitSeek = true;
      this.loopSuspended = nextSuspended;

      return;
    }

    if (prevSuspended !== nextSuspended && p && report) {
      if (this.playback.state === 'playing') {
        this.pendingBeat = beat;
        void this.resync(p, report).catch(report);
      } else {
        this.stopPlayback(false, true);
        this.position = beat;
        this.explicitSeek = true;
        this.loopSuspended = nextSuspended;
      }

      return;
    }

    if (this.pendingBeat !== undefined && this.playback.state === 'playing') {
      this.pendingBeat = beat;

      return;
    }

    this.pendingBeat = undefined;
    this.playback.seekBeat(beat, 'retrigger');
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
      const pin = this.beginPin();

      try {
        // Release prior track's live pins before loading a replacement bank so repeated switching stays within 256 MiB.
        if (this.live) {
          this.liveKey = '';
          this.midi?.destroy();
          this.midi = undefined;
          this.live.destroy();
          this.live.instrument.destroy();
          this.live = undefined;
          this.liveKeys.clear();
        }

        const built = await this.instrument(p, t, false, pin.keys).catch((error: unknown) => {
          if (rev !== this.liveRevision && error instanceof DOMException && error.name === 'AbortError') {
            return;
          }

          throw error;
        });

        if (!built || rev !== this.liveRevision) {
          built?.instrument.destroy();

          return this.liveKey === key ? this.live : undefined;
        }

        this.live = new InstrumentPerformance(this.audio, built.instrument);
        this.liveKey = key;
        this.liveKeys = built.keys;
      } finally {
        pin.end();
      }
    }

    if (this.input && !this.midi) {
      this.midi = new MidiInstrumentInput(this.input, this.audio, this.live.instrument);
    }

    return this.live;
  }

  detach() {
    this.liveRevision++;
    this.liveAbort.abort();
    this.liveAbort = new AbortController();
    this.liveKey = '';
    this.midi?.destroy();
    this.midi = undefined;
    this.live?.destroy();
    this.live?.instrument.destroy();
    this.live = undefined;
    this.liveKeys.clear();

    for (const voice of this.keyVoices.values()) {
      this.releaseAuditionVoice(voice, 0);
    }

    this.keyVoices.clear();
    this.keyTokens.clear();
    this.keys.clear();
  }

  async down(p: Project, t: Track, key: number, velocity = 1) {
    if (this.keys.has(key)) {
      return;
    }

    this.keys.add(key);

    // If external MIDI is connected and a full live performance is active, reuse it directly.
    if (this.input && this.live && this.liveKey === trackLiveKey(t)) {
      this.live.noteOn(key, { volume: t.volume, noteVelocity: velocity });

      return;
    }

    // Otherwise decode only the sample region(s) matching this key+velocity so keyboard/waveform
    // audition never pins an entire 32-zone multisample bank into the 256 MiB cache.
    const token = ++this.auditionToken;
    this.keyTokens.set(key, token);
    const pin = this.beginPin();

    try {
      await this.unlock();

      if (!this.keys.has(key) || this.keyTokens.get(key) !== token) {
        return;
      }

      const selected = matchingRegions(t, key, velocity);
      const keys = selected.map(r => r.sample);
      const regions = await Promise.all(
        selected.map(async r => ({
          ...r,
          pan: Math.max(-1, Math.min(1, r.pan + t.pan)),
          sound: await this.sound(p, r.sample, undefined, pin.keys),
        })),
      );

      if (!this.keys.has(key) || this.keyTokens.get(key) !== token) {
        return;
      }

      this.mix(p);
      const ins = new AudioInstrument({ maxVoices: Math.max(2, regions.length), regions, velocityGain: 'squared' });

      try {
        await ins.prepare({ signal: this.controller.signal });

        if (!this.keys.has(key) || this.keyTokens.get(key) !== token) {
          ins.destroy();

          return;
        }

        const prev = this.keyVoices.get(key);

        if (prev) {
          this.releaseAuditionVoice(prev, 0);
        }

        const startedAt = getAudioContext().currentTime;
        const handle = this.audio.play(ins, { note: key, noteVelocity: velocity, volume: t.volume });
        const maxRelease = Math.max(0.05, ...selected.map(r => r.envelope.release));
        this.keyVoices.set(key, {
          noteOff: time => handle.noteOff(time),
          instrument: ins,
          keys,
          startedAt,
          note: key,
          maxRelease,
          released: false,
        });
      } catch (e) {
        ins.destroy();

        throw e;
      }
    } catch (e) {
      if (this.keyTokens.get(key) === token) {
        this.keys.delete(key);
        this.keyTokens.delete(key);
      }

      throw e;
    } finally {
      pin.end();
    }
  }

  up(key: number) {
    this.keys.delete(key);
    this.keyTokens.delete(key);
    this.live?.noteOff(key);
    const voice = this.keyVoices.get(key);

    if (voice) {
      this.keyVoices.delete(key);
      this.releaseAuditionVoice(voice, 0);
    }
  }

  allNotesOff() {
    this.keys.clear();
    this.keyTokens.clear();
    this.live?.allSoundOff();
    this.stopNoteAudition(0);

    for (const voice of this.keyVoices.values()) {
      this.releaseAuditionVoice(voice, 0);
    }

    this.keyVoices.clear();
  }

  getSampleDuration(sample: string): number | undefined {
    return this.cache.get(sample)?.sound.audioBuffer?.duration;
  }

  /** Returns live audio-clock audition progress for the given sample/region, or null when idle. */
  getSampleAuditionState(
    sample: string,
    region: Region,
  ): { positionSec: number; durationSec: number; ratio: number; active: boolean } | null {
    const durationSec = this.cache.get(sample)?.sound.audioBuffer?.duration;

    if (!durationSec || !Number.isFinite(durationSec) || durationSec <= 0) {
      return null;
    }

    let voice: AuditionVoice | undefined;

    for (const v of this.keyVoices.values()) {
      if (!v.released && v.keys.includes(sample)) {
        voice = v;
      }
    }

    if (!voice && this.auditionVoice && !this.auditionVoice.released && this.auditionVoice.keys.includes(sample)) {
      voice = this.auditionVoice;
    }

    if (!voice) {
      return null;
    }

    const now = getAudioContext().currentTime;
    const rate = region.fixedPitch ? 1 : 2 ** ((voice.note - region.rootNote + region.transpose + region.tune / 100) / 12);
    let pos = (region.start ?? 0) + Math.max(0, (now - voice.startedAt) * rate);

    if (region.loop && region.loop[1] > region.loop[0]) {
      const [loopStart, loopEnd] = region.loop;

      if (pos >= loopStart) {
        pos = loopStart + ((pos - loopStart) % (loopEnd - loopStart));
      }
    } else if (pos > durationSec) {
      return null;
    }

    const clamped = Math.max(0, Math.min(durationSec, pos));

    return { positionSec: clamped, durationSec, ratio: clamped / durationSec, active: true };
  }

  reset(keepCatalog = false) {
    this.stop();
    this.detach();
    this.controller.abort();
    this.controller = new AbortController();

    for (const load of this.pending.values()) {
      load.request.abort();
    }

    this.pending.clear();
    this.inFlight.clear();

    // Catalog URLs are immutable across history. Imported keys can resolve to different audio.
    for (const [key, entry] of this.cache) {
      if (keepCatalog && !key.startsWith('user-')) {
        continue;
      }

      this.bytes = Math.max(0, this.bytes - entry.bytes);
      this.cache.delete(key);
      entry.sound.destroy();
    }
  }

  destroy() {
    this.reset();
    this.clearStereoTap();
    this.meter.destroy();
    this.audio.master.removeEffect(this.filter);
    this.audio.master.removeEffect(this.eq);
    this.audio.master.removeEffect(this.compressor);
    this.audio.master.removeEffect(this.limiter);
    this.filter.destroy();
    this.eq.destroy();
    this.compressor.destroy();
    this.limiter.destroy();
    this.audio.destroy();
  }
}
