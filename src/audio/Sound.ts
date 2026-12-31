import type { BaseVoice } from './BaseVoice';
import { _stampMeta } from '#assets/assetMeta';
import type { UndeclaredName } from '#core/declaredNames';
import { LoadState, type LoadStateValue } from '#core/LoadState';
import { logger } from '#core/Logger';
import { clamp } from '#math/utils';

import type { AudioBus } from './AudioBus';
import { getAudioContext, isAudioContextReady } from './audioContext';
import type { AudioEffect } from './AudioEffect';
import type { AudioSystem } from './AudioSystem';
import { NoopVoice } from './NoopVoice';
import type { Playable, Preparable, PlayOptions, Seekable, Pausable, Loopable, RatePitched, Voice, VoiceProfile } from './Playable';
import { installVoiceEffects, snapshotPlayOptions } from './playbackEffects';
import { SoundVoice, type SoundVoiceWindow } from './SoundVoice';
import { seedVoiceFromPlayOptions, seedVoiceSends } from './spatialOptions';

/**
 * Eviction strategy used when the pool is full and a new play is requested.
 *
 * At the per-Sound level all pooled instances share the same priority, so
 * `LowestPriority` degenerates to `FirstInFirstOut`. The enum is
 * forward-compatible with a future global voice system that culls across
 * multiple Sound instances.
 */
export enum SoundPoolStrategy {
  /** Evict the oldest (first-started) source. Default. */
  FirstInFirstOut = 'fifo',
  /** Evict the source closest to its natural end (shortest remaining time). */
  LeastRecentlyUsed = 'lru',
  /**
   * Evict the source with the lowest priority.
   * Within a single Sound all instances share the same priority, so this
   * degenerates to FirstInFirstOut.
   */
  LowestPriority = 'priority',
}

interface NormalizedAudioSpriteClip {
  readonly start: number;
  readonly end: number;
  readonly loop: boolean;
}

/**
 * Named sub-region of an {@link AudioBuffer} used as an audio sprite sheet.
 * `start` / `end` are seconds into the buffer; `loop` makes the clip loop
 * indefinitely when played.
 */
export interface AudioSpriteClip {
  start: number;
  end: number;
  loop?: boolean;
}

/**
 * Construction options for {@link Sound}. `Sprites` is inferred from an inline
 * `sprites` table, so {@link Sound.sprite} rejects names the table does not
 * declare.
 */
export interface SoundOptions<Sprites extends string = string> {
  /** Original encoded PCM sample rate, before decoder resampling; null means unknown. A direct AudioBuffer defaults to its sample rate. */
  sourceSampleRate?: number | null;
  /** Reusable insert defaults. Values are captured once for each play request. */
  effects?: readonly AudioEffect[];
  poolSize?: number;
  poolStrategy?: SoundPoolStrategy;
  priority?: number;
  /**
   * Sprite map, validated against the sound's buffer. A path-backed sound
   * validates these clips when it loads. For a sound constructed without a
   * buffer or path, add clips through {@link Sound.setSprites} once it has a buffer.
   */
  sprites?: Readonly<Record<Sprites, AudioSpriteClip>>;
  /** Default volume for voices created from this sound. Range [0, 1]. Default: 1. */
  volume?: number;
  /** Default loop setting. Default: false. */
  loop?: boolean;
  /** Default playback rate. Default: 1. */
  playbackRate?: number;
  /** Default muted state. Default: false. */
  muted?: boolean;
}

/**
 * Construction options for a path-backed {@link Sound}. `sprites` may also be
 * the path of a sprite-sheet JSON file, loaded and validated together with the
 * audio. Its names are only known statically when they are supplied, for
 * example from generated asset types: `new Sound<UiSprites>('ui.ogg', { sprites: 'ui.json' })`.
 */
export interface PathSoundOptions<Sprites extends string = string> extends Omit<SoundOptions<Sprites>, 'sprites' | 'sourceSampleRate'> {
  sprites?: Readonly<Record<Sprites, AudioSpriteClip>> | string;
}

/** Per-call overrides for {@link AudioSystem.play}. */
export interface SoundPlayOptions extends PlayOptions {
  /**
   * Absolute AudioContext time (seconds) at which the decoded source starts.
   * Must be finite and nonnegative. Omit for immediate playback. The source
   * offset remains {@link PlayOptions.time}; waiting does not advance it.
   *
   * A created voice reserves a pool slot while waiting. Pausing or holding it
   * before onset freezes the remaining delay; resuming shifts the deadline.
   * Rate, detune and Doppler targets written while waiting begin smoothing
   * in the render quantum containing onset; the latest target wins.
   * Locked audio still skips the sound rather than queuing it for unlock.
   */
  startAt?: number;
  /**
   * Policy when {@link SoundPlayOptions.startAt} is already past when the voice
   * is created. `'start-now'` (default) starts at the requested source offset;
   * `'skip'` returns an ended voice without starting a source. Does nothing
   * when `startAt` is omitted.
   */
  late?: 'start-now' | 'skip';
  /**
   * When `true`, all currently-playing instances of this sound are stopped
   * before the new one starts (singleton-replace mode). Useful for
   * non-overlapping playback such as UI confirmation chimes. If an end
   * callback starts another voice of this sound, that later play supersedes
   * this request, which returns an ended voice.
   *
   * Default: `false` (multi-instance / pooled mode).
   */
  replace?: boolean;
}

/** Internal record tracking an active voice for pool management. */
interface PooledVoice {
  readonly voice: SoundVoice;
}

/**
 * Pre-decoded short audio clip backed by an `AudioBuffer`.
 *
 * Sound is a **data descriptor** - it holds the decoded audio buffer, sprite
 * definitions, and default playback parameters but does NOT start playback
 * itself, and holds no per-playback spatial state (that lives on the
 * {@link Voice} returned by playing it). Playback is driven by
 * `AudioSystem.play(sound, options)` which returns a {@link Voice} handle.
 *
 * Multiple concurrent plays of the same Sound are supported up to `poolSize`.
 * When the pool is full the configured {@link SoundPoolStrategy} decides which
 * active voice to evict.
 *
 * Use {@link AudioStream} for long-form streaming audio (single source, decoded
 * lazily) - `Sound` is best for short, frequently-triggered clips.
 *
 * `Sprites` names the sprites the sound was constructed with. Sprites added at
 * runtime with {@link addSprite} are not among them, and the declared sprites
 * stay present: {@link removeSprite} rejects a declared name and
 * {@link setSprites} must define every declared sprite. {@link sprite} still
 * validates when it is called.
 *
 * @example
 * ```ts
 * const ui = new Sound('ui.ogg', { sprites: { click: { start: 0, end: 0.15 }, error: { start: 0.8, end: 1.2 } } });
 *
 * await scene.assets.load(ui);
 * app.audio.play(ui.sprite('click'));
 * // ui.sprite('unknown'); // compile error
 * ```
 */
export class Sound<const Sprites extends string = string> implements Preparable<
  SoundPlayOptions,
  BaseVoice & Seekable & Pausable & Loopable & RatePitched
> {
  private _audioBuffer: AudioBuffer | null;
  private _sourceSampleRate: number | null;
  /**
   * The sound this one is a sub-window of ({@link Sound.clip} /
   * {@link Sound.sprite}), or `null` for a root sound that owns its buffer.
   *
   * A sub-Sound holds no buffer of its own: it reads the root's at playback
   * time. That is not a detail - the asset layer heals a sound **in place**
   * (`_evictBuffer` / `_setBuffer`, identity preserved), so a sub-Sound that
   * snapshotted the buffer would pin the evicted one in memory and go on
   * playing stale audio after the reload.
   */
  private _parent: Sound | null = null;
  private _destroyed = false;
  /**
   * @internal - load lifecycle, driven by the Loader's seamless pipeline. Only
   * a root sound's is ever driven; a sub-Sound reports its root's state.
   */
  public readonly _loadState = new LoadState<Sound>();
  private readonly _sprites = new Map<string, NormalizedAudioSpriteClip>();
  /**
   * Memoized sub-{@link Sound}s handed out by {@link Sound.sprite}. One per
   * name, for the lifetime of that definition: a fresh sub-Sound per call would
   * give every call its own voice pool, which makes the pool policy - the whole
   * point of pooling a frequently-triggered sprite - silently unenforceable.
   */
  private readonly _spriteSounds = new Map<string, Sound>();

  // Requested playable window in ROOT-buffer seconds, clamped against the live
  // buffer on every read rather than stored pre-clamped - the root's buffer can
  // come and go underneath a sub-Sound. `Infinity` means "to the end of
  // whatever buffer is currently loaded", which is what a root sound wants.
  private _clipStart = 0;
  private _clipEnd = Infinity;

  /** Default volume applied to new voices. */
  public volume: number;
  /** Default loop flag applied to new voices. */
  public loop: boolean;
  /** Default playback rate applied to new voices. */
  public playbackRate: number;
  /** Default muted flag applied to new voices. */
  public muted: boolean;
  /** Reusable insert definitions, borrowed from the caller. Runtime voices own independent instances. */
  public effects: readonly AudioEffect[];

  private _poolSize: number;
  private _poolStrategy: SoundPoolStrategy;
  private _priority: number;

  // Active voice pool - tracks concurrent voices for eviction logic.
  private readonly _activeVoices: PooledVoice[] = [];

  /**
   * The underlying decoded audio data, or `null` for a deferred handle whose
   * payload hasn't finished loading yet. Useful for sharing a single decoded
   * buffer across multiple `Sound` instances. A {@link Sound.clip} /
   * {@link Sound.sprite} reports the buffer its root currently holds, so it
   * turns `null` while the root is evicted and picks the new one up on reload.
   */
  public get audioBuffer(): AudioBuffer | null {
    return this._rootBuffer;
  }

  /** Original recording rate for frame-based sample metadata; independent of a resampled AudioBuffer. Null while absent or unknown. */
  public get sourceSampleRate(): number | null {
    if (this.destroyed || this._rootBuffer === null) {
      return null;
    }

    return this._parent === null ? this._sourceSampleRate : this._parent.sourceSampleRate;
  }

  /**
   * Playable duration in seconds - the full buffer, or the clip span for a
   * {@link Sound.clip} / {@link Sound.sprite}. `0` while no buffer is loaded.
   */
  public get duration(): number {
    const buffer = this._rootBuffer;

    if (buffer === null) {
      return 0;
    }

    const start = clamp(this._clipStart, 0, buffer.duration);

    return clamp(this._clipEnd, start, buffer.duration) - start;
  }

  /**
   * Load lifecycle of this sound. Directly constructed sounds are `'ready'`;
   * deferred handles returned by `loader.get('theme.ogg')` / `loader.get({ type: 'sound', source: src })`
   * start `'loading'` and become `'ready'` once the payload fills in, or
   * `'failed'` when the load errors. A {@link Sound.clip} / {@link Sound.sprite}
   * reports its root's lifecycle - it has no payload of its own to load.
   */
  public get loadState(): LoadStateValue {
    return this._rootLoadState.value;
  }

  /** Load lifecycle: `'idle' | 'loading' | 'ready' | 'failed'`. */
  public get state(): LoadStateValue {
    return this._rootLoadState.value;
  }

  /** `true` exactly when {@link state} is `'ready'`. */
  public get ready(): boolean {
    return this._rootLoadState.value === 'ready';
  }

  /** The error the last load failed with, or `null` outside `'failed'`. */
  public get error(): Error | null {
    return this._rootLoadState.error;
  }

  /**
   * Promise that settles with this sound once its payload has loaded -
   * resolved immediately for `'ready'` sounds, rejected with the load error
   * for `'failed'` ones. Re-materialized when a failed load is retried, so
   * read it fresh from this getter rather than caching it across load cycles.
   */
  public get loaded(): Promise<this> {
    if (this._parent !== null) {
      return this._parent.loaded.then((): this => this);
    }

    return this._loadState.loaded(this) as Promise<this>;
  }

  /**
   * The buffer actually backing playback: this sound's own, or - for a
   * sub-Sound - whatever its root holds right now.
   */
  private get _rootBuffer(): AudioBuffer | null {
    return this._parent === null ? this._audioBuffer : this._parent._rootBuffer;
  }

  /**
   * `true` once {@link Sound.destroy} has run on this sound or on the sound it
   * was cut from. A destroyed sound is not reusable - playing it throws.
   */
  public get destroyed(): boolean {
    return this._destroyed || (this._parent?.destroyed ?? false);
  }

  /** The load lifecycle that governs this sound: its own, or its root's. */
  private get _rootLoadState(): LoadState<Sound> {
    return this._parent === null ? this._loadState : this._parent._rootLoadState;
  }

  public get poolSize(): number {
    return this._poolSize;
  }

  public set poolSize(poolSize: number) {
    this.setPoolSize(poolSize);
  }

  /**
   * The eviction strategy used when the pool is at capacity.
   * @default SoundPoolStrategy.FirstInFirstOut
   */
  public get poolStrategy(): SoundPoolStrategy {
    return this._poolStrategy;
  }

  public set poolStrategy(strategy: SoundPoolStrategy) {
    this._poolStrategy = strategy;
  }

  /**
   * Sound priority. Used by the `LowestPriority` pool strategy.
   * Higher values indicate higher priority (less likely to be evicted).
   * @default 0
   */
  public get priority(): number {
    return this._priority;
  }

  public set priority(value: number) {
    this._priority = value;
  }

  /** A path creates an idle handle. An owning loader fills it when the sound is needed. */
  public constructor(source: string, options?: PathSoundOptions<Sprites>);
  public constructor(source?: AudioBuffer | null, options?: SoundOptions<Sprites>);
  public constructor(
    source: AudioBuffer | string | null = null,
    options: Omit<SoundOptions<Sprites>, 'sprites'> & Pick<PathSoundOptions<Sprites>, 'sprites'> = {},
  ) {
    if (typeof source === 'string' && options.sourceSampleRate !== undefined) {
      throw new TypeError('Path-backed Sound sample rates are supplied by its loader.');
    }

    this._audioBuffer = typeof source === 'string' ? null : source;
    this._sourceSampleRate = options.sourceSampleRate === undefined ? (this._audioBuffer?.sampleRate ?? null) : options.sourceSampleRate;
    this._validateSourceSampleRate(this._sourceSampleRate);

    const { poolSize, poolStrategy, priority, sprites, volume, loop, playbackRate, muted } = options;

    this.volume = clamp(volume ?? 1, 0, 1);
    this.loop = loop ?? false;
    this.playbackRate = clamp(playbackRate ?? 1, 0.1, 20);
    this.muted = muted ?? false;
    this.effects = options.effects ?? [];

    this._poolSize = Math.max(1, Math.floor(poolSize ?? 8));
    this._poolStrategy = poolStrategy ?? SoundPoolStrategy.FirstInFirstOut;
    this._priority = priority ?? 0;

    if (typeof source === 'string') {
      this._loadState.markIdle();
      const playbackOptions = { volume, loop, playbackRate, muted };
      _stampMeta(this, { kind: 'sound', src: source, opts: { playbackOptions, poolSize, sprites } });
    } else if (typeof sprites === 'string') {
      throw new TypeError('A sprite-sheet path needs a path-backed Sound; pass a sprite table for a Sound built from an AudioBuffer.');
    } else if (sprites) {
      this.setSprites(sprites);
    }
  }

  /**
   * Shrinking the pool stops the voices over the new capacity, chosen by the
   * pool strategy. A voice started from an `onEnd` listener of a voice stopped
   * here is admitted by the normal play-time eviction, not trimmed again by this
   * call, so a listener that replays the sound cannot stall it.
   */
  public setPoolSize(poolSize: number): this {
    const normalizedPoolSize = Math.max(1, Math.floor(poolSize));

    if (this._poolSize === normalizedPoolSize) {
      return this;
    }

    this._poolSize = normalizedPoolSize;
    this._trimActiveVoices();

    return this;
  }

  /**
   * Replace the whole sprite table. Every sub-{@link Sound} previously handed
   * out by {@link Sound.sprite} stops its voices and is forgotten - the
   * definitions they were derived from are gone, so keeping them would keep
   * stale windows playing. The next lookup returns a fresh sub-Sound.
   *
   * On a sound typed with sprite names, the table must define every declared sprite.
   */
  public setSprites(sprites: Readonly<Record<Sprites, AudioSpriteClip>> & Readonly<Record<string, AudioSpriteClip>>): this {
    return this._replaceSprites(sprites);
  }

  private _replaceSprites(sprites: Readonly<Record<string, AudioSpriteClip>>): this {
    this._sprites.clear();
    this._releaseSpriteSounds();

    for (const [name, clip] of Object.entries(sprites)) {
      this.addSprite(name, clip);
    }

    return this;
  }

  /**
   * Define (or redefine) a named sub-region of the buffer. Redefining a name
   * discards the sub-{@link Sound} {@link Sound.sprite} memoized for it, so the
   * next lookup reflects the new window.
   *
   * @throws If the name is empty or trims to nothing, a time is not finite,
   * `start` is negative, `end` is not greater than `start`, or `end` exceeds
   * the sound's current duration. A bufferless (deferred) sound has duration
   * `0`, so it rejects every definition.
   */
  public addSprite(name: string, clip: AudioSpriteClip): this {
    if (name.trim().length === 0) {
      throw new Error('Sound sprite names must be non-empty strings.');
    }

    const start = clip.start;
    const end = clip.end;

    if (!Number.isFinite(start) || start < 0) {
      throw new Error(`Sound sprite "${name}" has an invalid start time (${start}).`);
    }

    if (!Number.isFinite(end) || end <= start) {
      throw new Error(`Sound sprite "${name}" has an invalid end time (${end}).`);
    }

    if (end > this.duration) {
      throw new Error(`Sound sprite "${name}" ends at ${end}s, which exceeds sound duration ${this.duration}s.`);
    }

    this._sprites.set(name, {
      start,
      end,
      loop: clip.loop ?? false,
    });
    this._dropSpriteSound(name);

    return this;
  }

  public hasSprite(name: string): boolean {
    return this._sprites.has(name);
  }

  /**
   * Remove a sprite definition and forget the sub-{@link Sound}
   * {@link Sound.sprite} memoized for it, stopping anything it still had
   * playing.
   *
   * On a sound typed with sprite names, a declared sprite cannot be removed; see {@link UndeclaredName}.
   */
  public removeSprite<const Name extends string>(name: UndeclaredName<Sprites, Name>): this {
    this._sprites.delete(name);
    this._dropSpriteSound(name);

    return this;
  }

  /**
   * The {@link Sound} for a named sprite - the playback side of
   * {@link Sound.addSprite}. Same concept as {@link Sound.clip}, addressed
   * by name instead of by offset: a sub-Sound over the same decoded buffer,
   * with the clip's own `loop` flag and its own voice pool.
   *
   * The result is memoized per name, so the pool is shared across every play of
   * that sprite and repeated lookups are free. It stays valid until the name is
   * redefined, removed, or this sound is destroyed.
   *
   * @throws If no sprite with that name is defined.
   *
   * @example
   * ```ts
   * sound.addSprite('impact', { start: 0.5, end: 0.8 });
   * app.audio.play(sound.sprite('impact'));
   * ```
   */
  public sprite(name: Sprites): Sound {
    const memoized = this._spriteSounds.get(name);

    if (memoized !== undefined) {
      return memoized;
    }

    const clip = this._sprites.get(name);

    if (clip === undefined) {
      throw new Error(`Sound sprite "${name}" is not defined.`);
    }

    // Sprite windows are validated against this sound's own span, so they are
    // relative to it - rebase them onto the root buffer.
    const sprite = this._subSound(this._clipStart + clip.start, this._clipStart + clip.end, clip.loop);

    this._spriteSounds.set(name, sprite);

    return sprite;
  }

  /**
   * Return a new {@link Sound} that plays only the `[offset, offset + duration]`
   * sub-range (seconds) of this sound - an audio atlas / sprite-sheet clip. The
   * clip does not copy anything: it reads the decoded {@link AudioBuffer} from
   * the sound it was cut from at playback time, so it follows that sound
   * through eviction and reload. It inherits this sound's playback defaults
   * (`volume`, `loop`, `playbackRate`, `muted`) and pool configuration, and
   * gets its own independent voice pool. Spatialization is not among them: a
   * `Sound` carries none - it is set per play via {@link PlayOptions} and lives
   * on the returned {@link Voice}.
   *
   * Available before the sound has loaded, and on a clip of a clip (the nested
   * window is capped by the outer one).
   */
  public clip(offset: number, duration: number): Sound {
    const start = this._clipStart + Math.max(0, offset);
    const end = Math.max(start, Math.min(this._clipEnd, start + Math.max(0, duration)));

    return this._subSound(start, end, this.loop);
  }

  /**
   * Build a sub-{@link Sound} over the `[start, end]` window - the shared body
   * of {@link Sound.clip} and {@link Sound.sprite}. Coordinates are in
   * root-buffer seconds; clamping against the live buffer happens on read, not
   * here, since there may be no buffer yet. Inherits this sound's playback
   * defaults, but takes `loop` from the caller so a sprite definition's own
   * loop flag wins over the parent's.
   */
  private _subSound(start: number, end: number, loop: boolean): Sound {
    const sub = new Sound(null, {
      volume: this.volume,
      effects: [...this.effects],
      loop,
      playbackRate: this.playbackRate,
      muted: this.muted,
      poolSize: this._poolSize,
      poolStrategy: this._poolStrategy,
      priority: this._priority,
    });

    sub._parent = this;
    sub._clipStart = start;
    sub._clipEnd = end;

    return sub;
  }

  /** Release and forget the sub-{@link Sound} memoized for `name`, if any. */
  private _dropSpriteSound(name: string): void {
    const sprite = this._spriteSounds.get(name);

    if (sprite !== undefined) {
      this._spriteSounds.delete(name);
      sprite._release();
    }
  }

  /**
   * Release and forget every memoized sprite sub-{@link Sound}. Released, not
   * destroyed: an asset reload redefines the sprites in place, and a handle the
   * caller still holds must stay playable across it.
   */
  private _releaseSpriteSounds(): void {
    // Detach the cache before stopping any sprite: onEnd listeners may reenter
    // sprite management, and a failed stop must not strand a cached handle.
    const sprites = [...this._spriteSounds.values()];
    this._spriteSounds.clear();

    let failure: { error: unknown } | null = null;

    for (const sprite of sprites) {
      try {
        sprite._release();
      } catch (error) {
        failure ??= { error };
      }
    }

    if (failure !== null) {
      throw failure.error;
    }
  }

  /** Stop every voice and drop the sprite state, leaving the sound playable. */
  private _release(): void {
    let failure: { error: unknown } | null = null;

    try {
      this._stopAllVoices();
    } catch (error) {
      failure = { error };
    } finally {
      // Listener errors must not skip the rest of the release, including
      // memoized sprites that have their own independent voice pools.
      this._sprites.clear();

      try {
        this._releaseSpriteSounds();
      } catch (error) {
        failure ??= { error };
      }
    }

    if (failure !== null) {
      throw failure.error;
    }
  }

  /**
   * Transplant a decoded buffer into this handle in place (seamless fill).
   * Resets the clip window to the full buffer.
   * @internal
   */
  public _setBuffer(buffer: AudioBuffer, sourceSampleRate: number | null = null): void {
    this._validateSourceSampleRate(sourceSampleRate);
    this._audioBuffer = buffer;
    this._sourceSampleRate = sourceSampleRate;
    this._clipStart = 0;
    this._clipEnd = Infinity;
  }

  /** Fill a deferred handle with decoded content, preserving its own playback settings. @internal */
  public _fillFrom(donor: Sound): void {
    const buffer = donor.audioBuffer;

    if (buffer === null) {
      throw new Error('Sound._fillFrom: donor has no decoded buffer.');
    }

    this._setBuffer(buffer, donor.sourceSampleRate);
    this._replaceSprites(Object.fromEntries(donor._sprites));
  }

  /**
   * Drop the decoded payload back to the placeholder state (refcount-0 eviction).
   * Identity is preserved; a later load heals in place.
   * @internal
   */
  public _evictBuffer(): void {
    this._audioBuffer = null;
    this._sourceSampleRate = null;
    this._clipStart = 0;
    this._clipEnd = Infinity;
  }

  private _validateSourceSampleRate(value: number | null): void {
    if (value !== null && (!Number.isFinite(value) || value <= 0)) {
      throw new RangeError('Sound sourceSampleRate must be a positive finite frequency or null.');
    }
  }

  /**
   * Implements {@link Playable}. Called by {@link AudioSystem.play}; do not
   * call directly - use `app.audio.play(sound, options)` instead.
   *
   * Creates one {@link SoundVoice} backed by a single `AudioBufferSourceNode`.
   * Pool limits are enforced: if the pool is full the configured eviction
   * strategy picks a victim to stop before the new voice starts.
   * If an `onEnd` callback destroys this sound or its parent while stopping a
   * previous voice, this call returns an already-ended voice. The same applies
   * if a callback fills the pool, or starts another voice during `replace`:
   * callback-created playback keeps its ownership rather than being evicted
   * repeatedly by this older request.
   */
  public createVoice(system: AudioSystem, options: SoundPlayOptions): Voice {
    return this._createVoice(system, options, false);
  }

  /** Build a new held voice for {@link AudioSystem.prepare} without invoking ordinary playback. */
  public createPreparedVoice(system: AudioSystem, options: SoundPlayOptions): BaseVoice & Seekable & Pausable & Loopable & RatePitched {
    const voice = this._createVoice(system, options, true);

    if (!(voice instanceof SoundVoice) || voice.ended) {
      throw new Error('The source could not create a prepared voice. Load it and check its playback window and pool first.');
    }

    return voice;
  }

  private _createVoice(system: AudioSystem, options: SoundPlayOptions, prepare: boolean): Voice {
    options = snapshotPlayOptions(this, options);

    if (this.destroyed) {
      throw new Error('Cannot play a destroyed Sound. Load the asset again to obtain a playable sound.');
    }

    const startAt = options.startAt;
    this._validateStartAt(startAt);

    const bus = options.bus ?? system.sound;

    // A suspended context's `currentTime` stands still. Immediate starts would
    // pile up at unlock, and a deadline does not authorize an unlock backlog
    // either: decoded sounds retain their skip policy, like AudioGenerator.
    if (!isAudioContextReady()) {
      system._warnPlaybackWhileLocked('sound');

      return new NoopVoice(bus);
    }

    const buffer = this._rootBuffer;
    const notLoaded = this._notLoadedVoice(bus, buffer);

    if (notLoaded !== null || buffer === null) {
      return notLoaded ?? new NoopVoice(bus);
    }

    // Resolved here, once, against the buffer that is loaded right now - a
    // sub-Sound's window is stored unclamped precisely because the buffer it
    // refers to can be swapped out from under it.
    const base = clamp(this._clipStart, 0, buffer.duration);
    const end = clamp(this._clipEnd, base, buffer.duration);
    const offset = base + Math.max(0, options.time ?? 0);

    if (offset >= end) {
      return new NoopVoice(bus);
    }

    return this._buildVoice(system, options, buffer, offset, { base, end, loopStart: base, loopEnd: end }, startAt, prepare);
  }

  /** @internal Capture playback defaults without allocating a voice. */
  public _snapshotOptions(options: SoundPlayOptions): SoundPlayOptions {
    return {
      ...options,
      volume: options.muted ? 0 : (options.volume ?? (this.muted ? 0 : this.volume)),
      muted: false,
      loop: options.loop ?? this.loop,
      playbackRate: options.playbackRate ?? this.playbackRate,
    };
  }

  /** Implements {@link Playable._profileVoice}. @internal */
  public _profileVoice(system: AudioSystem, options: SoundPlayOptions): VoiceProfile {
    // Dormant scene playback validates now without allocating an audio graph.
    this._validateStartAt(options.startAt);

    return {
      bus: options.bus ?? system.sound,
      pausable: true,
      duration: this.duration,
      loop: options.loop ?? this.loop,
      playbackRate: clamp(options.playbackRate ?? this.playbackRate, 0.1, 20),
      detune: options.detune ?? 0,
    };
  }

  /** @internal Borrow the current decoded buffer and its clip window without touching the Sound pool. */
  public _instrumentSample(): { readonly buffer: AudioBuffer; readonly base: number; readonly end: number } | null {
    const buffer = this.destroyed ? null : this._rootBuffer;

    if (!buffer) {
      return null;
    }

    const base = clamp(this._clipStart, 0, buffer.duration);
    const end = clamp(this._clipEnd, base, buffer.duration);

    return end > base ? { buffer, base, end } : null;
  }

  private _validateStartAt(startAt: number | undefined): void {
    if (startAt !== undefined && (!Number.isFinite(startAt) || startAt < 0)) {
      throw new RangeError('Sound startAt must be finite, nonnegative AudioContext seconds.');
    }
  }

  /**
   * If the sound is not playable-loaded, return a {@link NoopVoice} with a
   * differentiated warning; otherwise return `null` so the caller builds a
   * real voice. {@link Sound.createVoice} routes through this before reaching
   * {@link Sound._buildVoice}, which covers full sounds, {@link Sound.clip}s
   * and {@link Sound.sprite}s alike - they are all just Sounds - so
   * `_buildVoice` can never be handed a `null` buffer (a sprite defined while
   * loaded, then evicted and replayed before the reload settles).
   *
   * Reads the ROOT's buffer and load state: a sub-Sound has neither of its own.
   */
  private _notLoadedVoice(bus: AudioBus, buffer: AudioBuffer | null): Voice | null {
    const loadState = this._rootLoadState;

    if (loadState.value === 'failed') {
      logger.warn('AudioSystem.play() called on a sound that failed to load; playing silence.', { source: 'Sound' });

      return new NoopVoice(bus);
    }

    if (buffer === null || loadState.value === 'loading') {
      logger.warn(
        'AudioSystem.play() called on a sound that is not yet loaded; playing silence. Await sound.loaded or use loader.load().',
        {
          source: 'Sound',
        },
      );

      return new NoopVoice(bus);
    }

    return null;
  }

  /**
   * Shared voice construction for full-buffer and sprite playback. Enforces the
   * pool limit, builds the {@link SoundVoice}, seeds spatialization from the
   * play-time options, and tracks the voice for eviction.
   */
  private _buildVoice(
    system: AudioSystem,
    options: SoundPlayOptions,
    buffer: AudioBuffer,
    offset: number,
    window: SoundVoiceWindow,
    startAt: number | undefined,
    prepare: boolean,
  ): Voice {
    const loop = options.loop ?? this.loop;
    const playbackRate = clamp(options.playbackRate ?? this.playbackRate, 0.1, 20);
    const detune = options.detune ?? 0;
    const volume = clamp(options.muted ? 0 : (options.volume ?? (this.muted ? 0 : this.volume)), 0, 1);
    const bus = options.bus ?? system.sound;
    const audioContext = getAudioContext();
    const skipLate = options.late === 'skip';

    // An already missed cue must not evict another voice or apply replace.
    if (skipLate && startAt !== undefined && startAt < audioContext.currentTime) {
      return new NoopVoice(bus);
    }

    const admitted = this._preparePool(options.replace === true);

    // Stopping a victim dispatches onEnd after createVoice captured the buffer.
    // The callback may have made this sound or its parent terminal.
    if (!admitted || this.destroyed || (skipLate && startAt !== undefined && startAt < audioContext.currentTime)) {
      return new NoopVoice(bus);
    }

    const output = audioContext.createGain();

    const voice = new SoundVoice({
      audioContext,
      output,
      bus,
      system,
      volume,
      buffer,
      loop,
      playbackRate,
      detune,
      offset,
      window,
      startAt: startAt ?? 0,
      prepare,
      skipLate: skipLate && startAt !== undefined,
    });

    installVoiceEffects(voice, options);
    seedVoiceFromPlayOptions(voice, options);
    seedVoiceSends(voice, options);

    const pooledVoice: PooledVoice = { voice };

    voice.onEnd.add((): void => {
      const index = this._activeVoices.indexOf(pooledVoice);

      if (index !== -1) {
        this._activeVoices.splice(index, 1);
      }
    });

    this._activeVoices.push(pooledVoice);

    return voice;
  }

  private _preparePool(replace: boolean): boolean {
    if (replace) {
      // Singleton-replace mode stops the existing voices without selecting a
      // pool victim. A later play from an end callback retains its ownership.
      this._stopAllVoices();
    } else {
      this._pruneEndedVoices();

      if (this._activeVoices.length >= this._poolSize) {
        const victimIndex = this._pickEvictionVictim();
        const victim = this._activeVoices[victimIndex];

        if (victim) {
          this._activeVoices.splice(victimIndex, 1);
          victim.voice.stop();
        }
      }
    }

    // A victim's onEnd can refill or resize the pool. Preserve those later
    // plays; repeatedly evicting them could recurse through replay handlers.
    this._pruneEndedVoices();

    return this._activeVoices.length < this._poolSize && (!replace || this._activeVoices.length === 0);
  }

  /** @internal - stop all currently active voices (e.g. for replace mode). */
  public _stopAllVoices(): void {
    const voices = [...this._activeVoices];
    this._activeVoices.length = 0;

    // onEnd is user code. One failing listener must not leave later voices
    // playing after their pool entries have already been detached.
    let failure: { error: unknown } | null = null;

    for (const pv of voices) {
      try {
        pv.voice.stop();
      } catch (error) {
        failure ??= { error };
      }
    }

    if (failure !== null) {
      throw failure.error;
    }
  }

  /**
   * Stop the voices of this sound and of its {@link Sound.sprite} sounds, and
   * release the decoded buffer. Final and idempotent: playing this sound, or
   * a clip or sprite cut from it, throws afterwards. Create or load a new sound
   * to play the audio again.
   */
  public destroy(): void {
    if (this._destroyed) {
      return;
    }

    this._destroyed = true;

    try {
      this._release();
    } finally {
      // A terminal Sound must never retain its decoded payload, even when
      // one or several onEnd callbacks throw during the voice teardown.
      this._audioBuffer = null;
      this._sourceSampleRate = null;
    }
  }

  private _pruneEndedVoices(): void {
    for (let i = this._activeVoices.length - 1; i >= 0; i--) {
      if (this._activeVoices[i]?.voice.ended === true) {
        this._activeVoices.splice(i, 1);
      }
    }
  }

  /**
   * Index of the voice to stop when the pool is at capacity, or `-1` when the
   * pool is empty.
   *
   * Silent voices - paused by their caller or held by a paused or retained
   * scene - are considered only as a last resort. Such a voice is not a stale
   * one - it is frozen exactly where it stopped, waiting to play on - but
   * both strategies would otherwise single it out: FIFO sees the oldest entry,
   * LRU the one with the least time left. Evicting it stops it for good, so
   * the ambience never comes back.
   */
  private _pickEvictionVictim(): number {
    const unpaused = this._pickVictim(false);

    return unpaused !== -1 ? unpaused : this._pickVictim(true);
  }

  /** Apply the configured strategy over the candidates, optionally including paused voices. */
  private _pickVictim(includePaused: boolean): number {
    switch (this._poolStrategy) {
      case SoundPoolStrategy.LeastRecentlyUsed: {
        return this._pickClosestToEnd(includePaused);
      }

      case SoundPoolStrategy.LowestPriority:
      // All pooled instances of this Sound share the same priority,
      // so LowestPriority degenerates to FIFO within a single Sound.
      // falls through
      case SoundPoolStrategy.FirstInFirstOut:
      default:
        return this._pickOldest(includePaused);
    }
  }

  private _pickOldest(includePaused: boolean): number {
    for (let i = 0; i < this._activeVoices.length; i++) {
      const candidate = this._activeVoices[i];

      if (candidate !== undefined && (includePaused || !candidate.voice._isHalted)) {
        return i;
      }
    }

    return -1;
  }

  private _pickClosestToEnd(includePaused: boolean): number {
    let minRemaining = Infinity;
    let minIndex = -1;

    for (let i = 0; i < this._activeVoices.length; i++) {
      const src = this._activeVoices[i];

      if (src === undefined || (!includePaused && src.voice._isHalted)) {
        continue;
      }

      const remaining = src.voice._remainingTime;

      if (minIndex === -1 || remaining < minRemaining) {
        minRemaining = remaining;
        minIndex = i;
      }
    }

    return minIndex;
  }

  private _trimActiveVoices(): void {
    // Victims are chosen and removed before any is stopped: stopping fires
    // `onEnd`, and a listener that plays this sound again would otherwise refill
    // the pool inside the loop and keep it from ever reaching the target size.
    const victims: Voice[] = [];

    while (this._activeVoices.length > this._poolSize) {
      const victimIndex = this._pickEvictionVictim();
      const victim = this._activeVoices[victimIndex];

      if (!victim) {
        break;
      }

      this._activeVoices.splice(victimIndex, 1);
      victims.push(victim.voice);
    }

    // Every victim is already out of the pool, so each must be stopped even if
    // an earlier one's listener throws - a skipped one would play on untracked.
    let failure: { error: unknown } | null = null;

    for (const voice of victims) {
      try {
        voice.stop();
      } catch (error) {
        failure ??= { error };
      }
    }

    if (failure !== null) {
      throw failure.error;
    }
  }
}
