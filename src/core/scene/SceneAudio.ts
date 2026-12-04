import type { AudioBus } from '#audio/AudioBus';
import { isAudioContextReady, onAudioContextReady } from '#audio/audioContext';
import type { AudioEffect } from '#audio/AudioEffect';
import { AudioEffectChain } from '#audio/AudioEffectChain';
import type { AudioGenerator } from '#audio/AudioGenerator';
import { AudioSend } from '#audio/AudioSend';
import type { MediaAudio } from '#audio/MediaAudio';
import type {
  DistanceModel,
  Loopable,
  Pausable,
  Playable,
  PlayOptions,
  RatePitched,
  Seekable,
  Spatializable,
  SpatialPoint,
  Voice,
  VoiceProfile,
} from '#audio/Playable';
import { snapshotPlayOptions } from '#audio/playbackEffects';
import type { Sound, SoundPlayOptions } from '#audio/Sound';
import type { Application } from '#core/Application';
import { logger } from '#core/Logger';
import { SceneAvailability, sceneAvailabilityAllows } from '#core/scene/SceneAvailability';
import { SceneState } from '#core/scene/SceneState';
import type { SceneNode } from '#core/SceneNode';
import { Signal } from '#core/Signal';
import type { Destroyable } from '#core/types';
import { type Seconds, seconds } from '#core/units';
import { Vector } from '#math/Vector';

const isPausable = (voice: Voice): voice is Voice & Pausable => 'pause' in voice && 'resume' in voice;

/** A voice an owner can silence without touching the caller's own pause - every engine voice that can pause. */
const isHoldable = (voice: Voice): voice is Voice & { _setHeld(held: boolean): void } => '_setHeld' in voice && isPausable(voice);

/** Options accepted by {@link SceneAudio.play}, extending the base {@link PlayOptions}. */
export interface SceneAudioPlayOptions extends PlayOptions {
  /**
   * Availability relative to {@link SceneDirector.pause}/{@link SceneDirector.resume}.
   * `'always'` (default) ignores scene pause. `'active'` is audible only while
   * the scene runs, `'paused'` only while it is paused. The policy holds from
   * the moment the voice starts, not only from the next pause or resume.
   *
   * The scene silences a voice without pausing it: `voice.paused` keeps
   * reporting the caller's own pause, and a voice the caller paused stays
   * paused when the scene lets it play again. A {@link Voice} that doesn't
   * support {@link Pausable} cannot be silenced and keeps playing; a
   * development build warns when such a voice is given a policy other than
   * `'always'`.
   */
  when?: SceneAvailability;
}

/** Options accepted by {@link SceneAudio.add}. */
export interface SceneAudioTrackOptions {
  /** See {@link SceneAudioPlayOptions.when}. */
  when?: SceneAvailability;
}

/**
 * The scalar {@link Spatializable} fields {@link PendingVoice} buffers before
 * flush. `position`/`velocity` are held separately - they own a {@link Vector}
 * that has to be released - and `follow` is a call, not a value.
 */
interface BufferedSpatialWrites {
  distanceModel?: DistanceModel;
  refDistance?: number;
  maxDistance?: number;
  rolloffFactor?: number;
  panningModel?: PanningModelType | null;
  orientation?: number;
  coneInnerAngle?: number;
  coneOuterAngle?: number;
  coneOuterGain?: number;
  elevation?: number;
  elevationVelocity?: number;
  occlusion?: number;
}

/**
 * Copy `value` into `target`, allocating or releasing the {@link Vector} as
 * needed. Mirrors how `BaseVoice` stores its own spatial points: the caller's
 * object is never retained.
 */
const copyPoint = (target: Vector | null, value: Vector | SpatialPoint | null): Vector | null => {
  if (value === null) {
    target?.destroy();

    return null;
  }

  if (target === null) {
    return new Vector(value.x, value.y);
  }

  target.set(value.x, value.y);

  return target;
};

/** The capability members a flushed real voice may or may not carry. */
type CapabilityVoice = Voice &
  Partial<Seekable & Pausable & Loopable & RatePitched> & {
    _cancelImmediately?(): void;
    readonly _effectsInstalled?: boolean;
  };

/** A retained readonly list follows the real voice when deferred ownership is handed over. */
const forwardingList = <T>(target: T[], read: () => readonly T[]): readonly T[] =>
  new Proxy(target, {
    get: (_target, key, receiver): unknown => Reflect.get(read(), key, receiver),
    has: (_target, key) => Reflect.has(read(), key),
    ownKeys: () => Reflect.ownKeys(read()),
    getOwnPropertyDescriptor: (_target, key) => {
      const descriptor = Reflect.getOwnPropertyDescriptor(read(), key);

      if (descriptor !== undefined) {
        // A custom voice may expose a frozen array. Its descriptors cannot
        // freeze properties on this independently owned forwarding view.
        if (key === 'length') {
          descriptor.writable = true;
        } else {
          descriptor.configurable = true;
        }
      }

      return descriptor;
    },
    set: () => false,
    deleteProperty: () => false,
    defineProperty: () => false,
    preventExtensions: () => false,
  });

/**
 * Stand-in {@link Voice} returned by {@link SceneAudio.play} while the owning
 * scope is dormant. Buffers `volume`/`bus`/effect, a pending
 * {@link PendingVoice.fade}, {@link Spatializable} writes and capability
 * writes, and replays them onto the real voice once {@link PendingVoice._flush}
 * runs at activation; `stop()` before flush cancels playback entirely - the
 * real voice is never created.
 *
 * The capability members (`Seekable`, `Pausable`, `Loopable`, `RatePitched`)
 * are installed at construction from the source's {@link VoiceProfile}, so a
 * `'seek' in voice` check answers the same before and after flush, and after
 * flush every member forwards to the real voice. A real voice that came back
 * without a capability (an ended placeholder) leaves the member inert.
 * @internal
 */
class PendingVoice implements Voice {
  private static readonly _seekableMembers: PropertyDescriptorMap = {
    time: {
      get(this: PendingVoice): number {
        return this._getTime();
      },
      set(this: PendingVoice, value: number): void {
        this._seek(value);
      },
    },
    duration: {
      get(this: PendingVoice): number {
        return this._real === null ? (this._profile.duration ?? 0) : (this._real.duration ?? 0);
      },
    },
    seek: {
      value(this: PendingVoice, t: number): void {
        this._seek(t);
      },
    },
  };

  private static readonly _pausableMembers: PropertyDescriptorMap = {
    paused: {
      get(this: PendingVoice): boolean {
        return this._real === null ? this._paused : (this._real.paused ?? false);
      },
    },
    pause: {
      value(this: PendingVoice): void {
        this._setPaused(true);
      },
    },
    resume: {
      value(this: PendingVoice): void {
        this._setPaused(false);
      },
    },
  };

  private static readonly _loopableMembers: PropertyDescriptorMap = {
    loop: {
      get(this: PendingVoice): boolean {
        return this._real === null ? (this._loop ?? this._profile.loop ?? false) : (this._real.loop ?? false);
      },
      set(this: PendingVoice, value: boolean): void {
        const real = this._real;

        if (real === null) {
          this._loop = value;
        } else if ('loop' in real) {
          real.loop = value;
        }
      },
    },
  };

  private static readonly _ratePitchedMembers: PropertyDescriptorMap = {
    playbackRate: {
      get(this: PendingVoice): number {
        return this._real === null ? (this._playbackRate ?? this._profile.playbackRate ?? 1) : (this._real.playbackRate ?? 1);
      },
      set(this: PendingVoice, value: number): void {
        const real = this._real;

        if (real === null) {
          this._playbackRate = value;
        } else if ('playbackRate' in real) {
          real.playbackRate = value;
        }
      },
    },
    detune: {
      get(this: PendingVoice): number {
        return this._real === null ? (this._detune ?? this._profile.detune ?? 0) : (this._real.detune ?? 0);
      },
      set(this: PendingVoice, value: number): void {
        const real = this._real;

        if (real === null) {
          this._detune = value;
        } else if ('detune' in real) {
          real.detune = value;
        }
      },
    },
  };

  private _real: CapabilityVoice | null = null;
  private _cancelled = false;
  private _flushing = false;
  private _stopping = false;
  private _volume: number;
  private _bus: AudioBus | undefined;
  /** Requested start offset from a {@link Seekable} write before flush; handed to the real voice as `PlayOptions.time`. */
  private _startTime: number | undefined;
  /** Pause requested before flush: the real voice is paused in the same task it is created in, before any audio is rendered. */
  private _paused = false;
  private _loop: boolean | undefined;
  private _playbackRate: number | undefined;
  private _detune: number | undefined;
  private readonly _pendingEffects: AudioEffect[] = [];
  private _effectsFlushed = false;
  private _effectView: readonly AudioEffect[] | null = null;
  private _effectsReady: Promise<void> | null = null;
  private _effectsSettled = false;
  private _effectsFailure: Error | null = null;
  private _resolveEffects: (() => void) | null = null;
  private _rejectEffects: ((error: Error) => void) | null = null;
  public readonly onEffectError = new Signal<[effect: AudioEffect, error: Error]>();
  private readonly _onEffectError = (effect: AudioEffect, error: Error): void => {
    if (!this.ended) {
      this.onEffectError.dispatch(effect, error);
    }
  };
  /** Unbound sends owned here until the real voice adopts them. */
  private readonly _sendList: AudioSend[] = [];
  private _sendView: readonly AudioSend[] | null = null;
  /** Volume a buffered {@link PendingVoice.fade} ramps from, or `null` when no fade is pending. */
  private _fadeFrom: number | null = null;
  private _fadeDuration: Seconds = seconds(0);
  private readonly _spatial: BufferedSpatialWrites = {};
  private _followTarget: SceneNode | null | undefined;
  private _position: Vector | null = null;
  private _positionWritten = false;
  private _velocity: Vector | null = null;
  private _velocityWritten = false;
  public readonly onEnd = new Signal();
  /** The `when` policy this voice was created with - carried across to the real `Voice` at flush. */
  public readonly when: SceneAvailability;
  public readonly waitForUnlock: boolean;

  /**
   * @param _createReal - Starts the real voice from the given options.
   * @param _options - The options of the originating play call.
   * @param _profile - The source's {@link VoiceProfile} captured when requested,
   * fixing both its capability surface and the defaults reported before flush.
   */
  public constructor(
    private readonly _createReal: (options: PlayOptions) => Voice,
    private readonly _options: SceneAudioPlayOptions,
    private readonly _profile: VoiceProfile,
  ) {
    this._volume = _options.muted ? 0 : (_options.volume ?? 1);
    this._bus = _options.bus;
    this.when = _options.when ?? SceneAvailability.Always;
    const profile = _profile;
    this.waitForUnlock = profile.waitForUnlock ?? false;

    for (const send of _options.sends ?? []) {
      this.addSend(send.bus, send.level);
    }

    if (profile.duration !== null) {
      Object.defineProperties(this, PendingVoice._seekableMembers);
    }

    if (profile.pausable) {
      Object.defineProperties(this, PendingVoice._pausableMembers);
    }

    if (profile.loop !== null) {
      Object.defineProperties(this, PendingVoice._loopableMembers);
    }

    if (profile.playbackRate !== null) {
      Object.defineProperties(this, PendingVoice._ratePitchedMembers);
    }
  }

  public get ended(): boolean {
    return this._cancelled || (this._real?.ended ?? false);
  }

  public get output(): AudioNode {
    if (this._real === null) {
      throw new Error('A deferred voice has no output before real playback is created. Activate the scene and unlock audio first.');
    }

    return this._real.output;
  }

  public get processedOutput(): AudioNode {
    if (this._real === null) {
      throw new Error(
        'A deferred voice has no processed output before real playback is created. Activate the scene and unlock audio first.',
      );
    }

    return this._real.processedOutput;
  }

  public get effects(): readonly AudioEffect[] {
    this._effectView ??= forwardingList(this._pendingEffects, () => this._real?.effects ?? this._pendingEffects);

    return this._effectView;
  }

  /** @internal Recheck the materialized graph after awaiting {@link effectsReady}. */
  public get _effectsInstalled(): boolean {
    if (this._real === null || this._flushing || this.ended) {
      return false;
    }

    return this._real._effectsInstalled ?? this._real.effects.every(effect => effect._isInitialized);
  }

  public get effectsReady(): Promise<void> {
    if (this._real !== null && !this._flushing) {
      return this._real.effectsReady;
    }

    if (this._effectsReady === null) {
      this._effectsReady = new Promise<void>((resolve, reject) => {
        if (this._effectsSettled) {
          if (this._effectsFailure === null) {
            resolve();
          } else {
            reject(this._effectsFailure);
          }
        } else {
          this._resolveEffects = resolve;
          this._rejectEffects = reject;
        }
      });
      void this._effectsReady.catch(() => {});
    }

    return this._effectsReady;
  }

  private _settleEffects(error: Error | null = null): void {
    if (this._effectsSettled) {
      return;
    }

    this._effectsSettled = true;
    this._effectsFailure = error;

    if (error === null) {
      this._resolveEffects?.();
    } else {
      this._rejectEffects?.(error);
    }

    this._resolveEffects = null;
    this._rejectEffects = null;
  }

  public get volume(): number {
    return this._real?.volume ?? this._volume;
  }

  public set volume(value: number) {
    this._volume = value;
    this._fadeFrom = null;

    if (this._real) {
      this._real.volume = value;
    }
  }

  public get bus(): AudioBus {
    return this._real?.bus ?? this._bus ?? this._profile.bus;
  }

  public set bus(value: AudioBus) {
    this._bus = value;

    if (this._real) {
      this._real.bus = value;
    }
  }

  /**
   * Before flush there is nothing to ramp, so the request is buffered rather
   * than collapsed to its target: the real voice starts at the volume that was
   * in effect when this was called and runs the ramp itself. A later `volume`
   * write supersedes the buffered ramp; a later `fade` keeps the original
   * starting volume and replaces the target and duration.
   */
  public fade(to: number, duration: Seconds): void {
    if (this._real) {
      this._real.fade(to, duration);

      return;
    }

    this._fadeFrom ??= this._volume;
    this._fadeDuration = duration;
    this._volume = to;
  }

  public stop(fade?: Seconds): void {
    if (this._cancelled || this._stopping) {
      return;
    }

    if (this._real) {
      if (this._flushing) {
        this._stopping = true;

        try {
          this._abortReal();
        } finally {
          this._finish();
          this._stopping = false;
        }
      } else {
        this._real.stop(fade);
      }

      return;
    }

    this._finish();
  }

  private _abortReal(): void {
    const real = this._real;

    if (real?._cancelImmediately !== undefined) {
      real._cancelImmediately();

      return;
    }

    try {
      // An aborted flush must not leave a generator's envelope release or a
      // requested fade playing. Halting first makes its subsequent stop final.
      if (real !== null && isPausable(real)) {
        real.pause();
      }
    } finally {
      real?.stop();
    }
  }

  /** End an owner's playback without leaving a fade or envelope release alive. @internal */
  public _cancelImmediately(): void {
    if (this._cancelled || this._stopping) {
      return;
    }

    this._stopping = true;

    try {
      this._abortReal();
    } finally {
      try {
        this._finish();
      } finally {
        this._stopping = false;
      }
    }
  }

  private _finish(): void {
    if (this._cancelled) {
      return;
    }

    this._cancelled = true;

    for (const effect of this._pendingEffects) {
      AudioEffectChain.release(effect);
    }

    this._pendingEffects.length = 0;

    for (const send of this._sendList) {
      send.destroy();
    }

    this._sendList.length = 0;
    this._followTarget = null;
    this._releasePoints();
    this._settleEffects(new DOMException('The deferred voice ended before its effects were installed.', 'AbortError'));
    this._real?.onEffectError?.remove(this._onEffectError);
    this.onEffectError.destroy();

    try {
      this.onEnd.dispatch();
    } finally {
      this.onEnd.destroy();
    }
  }

  private _getTime(): number {
    if (this._real !== null) {
      return this._real.time ?? 0;
    }

    return Math.max(0, this._startTime ?? this._options.time ?? 0);
  }

  private _seek(t: number): void {
    const real = this._real;

    if (real !== null) {
      real.seek?.(t);
    } else if (!this._cancelled) {
      this._startTime = t;
    }
  }

  private _setPaused(paused: boolean): void {
    const real = this._real;

    if (real === null) {
      if (!this._cancelled) {
        this._paused = paused;
      }
    } else if (paused) {
      real.pause?.();
    } else {
      real.resume?.();
    }
  }

  public addEffect(effect: AudioEffect): this {
    if (this.ended) {
      return this;
    }

    if (this._real && this._effectsFlushed) {
      this._real.addEffect(effect);
    } else {
      AudioEffectChain.reserve(effect);
      this._pendingEffects.push(effect);
    }

    return this;
  }

  public removeEffect(effect: AudioEffect): this {
    const index = this._pendingEffects.indexOf(effect);

    if (index !== -1) {
      this._pendingEffects.splice(index, 1);
      AudioEffectChain.release(effect);
    }

    if (this._real) {
      this._real.removeEffect(effect);
    }

    return this;
  }

  // Spatializable - buffered like volume/bus above. Only what the caller
  // actually wrote is replayed at flush: the real voice is created from the
  // same PlayOptions, so blindly writing defaults would undo the spatial
  // values the play call already carried.

  public get position(): Vector | null {
    return this._real?.position ?? this._position;
  }

  public set position(value: Vector | SpatialPoint | null) {
    if (this._real) {
      this._real.position = value;
    } else if (!this._cancelled) {
      this._positionWritten = true;
      this._position = copyPoint(this._position, value);
    }
  }

  public follow(node: SceneNode | null): void {
    if (this.ended) {
      return;
    }

    this._followTarget = node;

    if (this._real) {
      this._real.follow(node);
    }
  }

  public get distanceModel(): DistanceModel {
    return this._real?.distanceModel ?? this._spatial.distanceModel ?? 'linear';
  }

  public set distanceModel(value: DistanceModel) {
    this._spatial.distanceModel = value;

    if (this._real) {
      this._real.distanceModel = value;
    }
  }

  public get refDistance(): number {
    return this._real?.refDistance ?? this._spatial.refDistance ?? 50;
  }

  public set refDistance(value: number) {
    this._spatial.refDistance = value;

    if (this._real) {
      this._real.refDistance = value;
    }
  }

  public get maxDistance(): number {
    return this._real?.maxDistance ?? this._spatial.maxDistance ?? 1000;
  }

  public set maxDistance(value: number) {
    this._spatial.maxDistance = value;

    if (this._real) {
      this._real.maxDistance = value;
    }
  }

  public get rolloffFactor(): number {
    return this._real?.rolloffFactor ?? this._spatial.rolloffFactor ?? 1;
  }

  public set rolloffFactor(value: number) {
    this._spatial.rolloffFactor = value;

    if (this._real) {
      this._real.rolloffFactor = value;
    }
  }

  public get panningModel(): PanningModelType | null {
    return this._real?.panningModel ?? this._spatial.panningModel ?? null;
  }

  public set panningModel(value: PanningModelType | null) {
    this._spatial.panningModel = value;

    if (this._real) {
      this._real.panningModel = value;
    }
  }

  public get orientation(): number {
    return this._real?.orientation ?? this._spatial.orientation ?? 0;
  }

  public set orientation(value: number) {
    this._spatial.orientation = value;

    if (this._real) {
      this._real.orientation = value;
    }
  }

  public get coneInnerAngle(): number {
    return this._real?.coneInnerAngle ?? this._spatial.coneInnerAngle ?? 360;
  }

  public set coneInnerAngle(value: number) {
    this._spatial.coneInnerAngle = value;

    if (this._real) {
      this._real.coneInnerAngle = value;
    }
  }

  public get coneOuterAngle(): number {
    return this._real?.coneOuterAngle ?? this._spatial.coneOuterAngle ?? 360;
  }

  public set coneOuterAngle(value: number) {
    this._spatial.coneOuterAngle = value;

    if (this._real) {
      this._real.coneOuterAngle = value;
    }
  }

  public get coneOuterGain(): number {
    return this._real?.coneOuterGain ?? this._spatial.coneOuterGain ?? 0;
  }

  public set coneOuterGain(value: number) {
    this._spatial.coneOuterGain = value;

    if (this._real) {
      this._real.coneOuterGain = value;
    }
  }

  public get elevation(): number {
    return this._real?.elevation ?? this._spatial.elevation ?? 0;
  }

  public set elevation(value: number) {
    this._spatial.elevation = value;

    if (this._real) {
      this._real.elevation = value;
    }
  }

  public get elevationVelocity(): number {
    return this._real?.elevationVelocity ?? this._spatial.elevationVelocity ?? 0;
  }

  public set elevationVelocity(value: number) {
    this._spatial.elevationVelocity = value;

    if (this._real) {
      this._real.elevationVelocity = value;
    }
  }

  public get occlusion(): number {
    return this._real?.occlusion ?? this._spatial.occlusion ?? 0;
  }

  public set occlusion(value: number) {
    this._spatial.occlusion = value;

    if (this._real) {
      this._real.occlusion = value;
    }
  }

  public get sends(): readonly AudioSend[] {
    // A caller may retain this view before activation. Forward reads instead
    // of replacing or copying the array: zones also change the real voice's
    // sends without going through this wrapper.
    this._sendView ??= forwardingList(this._sendList, () => this._currentSends());

    return this._sendView;
  }

  private _currentSends(): readonly AudioSend[] {
    return this._flushing ? this._sendList : (this._real?.sends ?? this._sendList);
  }

  public addSend(bus: AudioBus, level = 1): AudioSend {
    if (this._real && !this._flushing) {
      return this._real.addSend(bus, level);
    }

    if (this._cancelled) {
      throw new Error('Cannot open an audio send on a voice that has already ended.');
    }

    const send = new AudioSend(null, null, bus, level);

    this._sendList.push(send);

    return send;
  }

  /** @internal */
  public _adoptSend(send: AudioSend): void {
    if (this._cancelled) {
      send.destroy();

      return;
    }

    if (this._real && !this._flushing) {
      this._real._adoptSend(send);

      return;
    }

    if (send.destroyed || this._sendList.includes(send)) {
      return;
    }

    send._retarget(null);
    this._sendList.push(send);
  }

  public removeSend(send: AudioSend): this {
    const index = this._sendList.indexOf(send);

    if (index !== -1) {
      this._sendList.splice(index, 1);
      send.destroy();
    }

    this._real?.removeSend(send);

    return this;
  }

  public get velocity(): Vector | null {
    return this._real?.velocity ?? this._velocity;
  }

  public set velocity(value: Vector | SpatialPoint | null) {
    if (this._real) {
      this._real.velocity = value;
    } else if (!this._cancelled) {
      this._velocityWritten = true;
      this._velocity = copyPoint(this._velocity, value);
    }
  }

  /**
   * Start real playback. No-op if already flushed or cancelled via
   * {@link PendingVoice.stop}. Returns the newly created real {@link Voice}
   * so the caller (`SceneAudio._flushPending`) can swap its own tracking to
   * the capability-bearing voice; returns `null` when there was nothing to
   * flush.
   *
   * A buffered seek becomes the start offset rather than a seek after start, so
   * a buffer source is not started twice. A real voice that is already ended
   * when it comes back (the play call was skipped, e.g. audio still locked)
   * ends this voice too: the caller may have subscribed to `onEnd` while the
   * voice still looked live, and a born-ended voice never dispatches.
   */
  public _flush(): Voice | null {
    if (this._cancelled || this._real !== null || this._flushing) {
      return null;
    }

    this._flushing = true;
    const { sends: _sends, ...options } = this._options;

    if (this._startTime !== undefined) {
      options.time = this._startTime;
    }

    if (this.waitForUnlock) {
      options._startHeld = true;
    }

    try {
      const real: CapabilityVoice = this._createReal(options);

      // Creation can stop this wrapper or destroy its scene synchronously.
      // Take ownership before any further callback, then honor that cancellation.
      this._real = real;

      if (this._cancelled) {
        this._abortReal();

        return real;
      }

      if (real.ended) {
        this._finish();

        return real;
      }

      real.onEnd.add((): void => this._finish());
      real.onEffectError?.add(this._onEffectError);

      if (this._fadeFrom === null) {
        real.volume = this._volume;
      } else {
        real.volume = this._fadeFrom;
        real.fade(this._volume, this._fadeDuration);
        this._fadeFrom = null;
      }

      if (this._bus !== undefined) {
        real.bus = this._bus;
      }

      while (this._pendingEffects.length > 0 && !this.ended) {
        const effect = this._pendingEffects.shift()!;
        AudioEffectChain.release(effect);
        real.addEffect(effect);
      }

      // Later capability and send replay callbacks can add effects to the live chain.
      this._effectsFlushed = true;

      if (!this.ended) {
        this._replaySpatial(real);
        this._replayCapabilities(real);
      }

      // Keep the pending view intact until every handle is transferred. An
      // adoption callback may append, remove, or cancel sends in this list.
      let index = 0;

      while (index < this._sendList.length && !this.ended) {
        const send = this._sendList[index]!;

        try {
          real._adoptSend(send);
        } catch (error) {
          send.destroy();

          throw error;
        }

        if (this._sendList[index] === send) {
          index++;
        }
      }

      if (real.ended) {
        this._finish();
      } else {
        this._sendList.length = 0;

        if (this._effectsReady !== null) {
          void Promise.resolve(real.effectsReady).then(
            () => this._settleEffects(),
            (error: unknown) => this._settleEffects(error instanceof Error ? error : new Error(String(error))),
          );
        }
      }

      return real;
    } catch (error) {
      this._settleEffects(error instanceof Error ? error : new Error(String(error)));

      try {
        this._abortReal();
      } catch {
        // Preserve the creation/replay error; ending listeners can also throw.
      }

      try {
        this._finish();
      } catch {
        // The terminal cleanup precedes notification, whose error is secondary.
      }

      throw error;
    } finally {
      this._flushing = false;
    }
  }

  /**
   * Replay buffered capability writes. Pause goes last: the voice has to exist
   * in its final configuration before it is frozen, and pausing in the same
   * task it was started in means no audio is rendered in between.
   */
  private _replayCapabilities(real: CapabilityVoice): void {
    if (this._loop !== undefined && 'loop' in real) {
      real.loop = this._loop;
    }

    if (this._playbackRate !== undefined && 'playbackRate' in real) {
      real.playbackRate = this._playbackRate;
    }

    if (this._detune !== undefined && 'detune' in real) {
      real.detune = this._detune;
    }

    if (this._paused) {
      real.pause?.();
    }
  }

  /**
   * Replay the buffered spatial writes onto the real voice. Only fields the
   * caller actually wrote are applied: `_createReal()` builds the voice from
   * the same `PlayOptions`, so writing the defaults here would overwrite the
   * spatial values the play call already carried.
   */
  private _replaySpatial(real: Voice): void {
    if (this._positionWritten) {
      real.position = this._position;
    }

    if (this._velocityWritten) {
      real.velocity = this._velocity;
    }

    if (this._followTarget !== undefined) {
      real.follow(this._followTarget);
    }

    const spatial = this._spatial;

    if (spatial.elevation !== undefined) {
      real.elevation = spatial.elevation;
    }

    if (spatial.elevationVelocity !== undefined) {
      real.elevationVelocity = spatial.elevationVelocity;
    }

    if (spatial.occlusion !== undefined) {
      real.occlusion = spatial.occlusion;
    }

    if (spatial.distanceModel !== undefined) {
      real.distanceModel = spatial.distanceModel;
    }

    if (spatial.refDistance !== undefined) {
      real.refDistance = spatial.refDistance;
    }

    if (spatial.maxDistance !== undefined) {
      real.maxDistance = spatial.maxDistance;
    }

    if (spatial.rolloffFactor !== undefined) {
      real.rolloffFactor = spatial.rolloffFactor;
    }

    if (spatial.panningModel !== undefined) {
      real.panningModel = spatial.panningModel;
    }

    if (spatial.orientation !== undefined) {
      real.orientation = spatial.orientation;
    }

    if (spatial.coneInnerAngle !== undefined) {
      real.coneInnerAngle = spatial.coneInnerAngle;
    }

    if (spatial.coneOuterAngle !== undefined) {
      real.coneOuterAngle = spatial.coneOuterAngle;
    }

    if (spatial.coneOuterGain !== undefined) {
      real.coneOuterGain = spatial.coneOuterGain;
    }

    this._releasePoints();
  }

  /** Hand the buffered {@link Vector}s back to the pool. */
  private _releasePoints(): void {
    this._position?.destroy();
    this._position = null;
    this._velocity?.destroy();
    this._velocity = null;
  }
}

/**
 * Scene-bound audio facade. Playback started or added here uses scene
 * lifetime: every tracked {@link Voice} is stopped when the owning scene ends
 * permanently. Access via {@link Scene.audio}.
 *
 * Delegates entirely to `app.audio` - no second audio graph, just tracking of
 * what this facade started, so it can stop it on teardown and steer it across
 * the scene's pause and retention transitions.
 *
 * ## Deferred playback
 *
 * {@link SceneAudio.play} only reaches `app.audio` while the scene is active.
 * Called before activation, or while the scene is retained, it returns a
 * stand-in voice immediately and starts real playback when the scene next
 * becomes active. The stand-in stays the caller's handle for the whole life of
 * the playback: before activation it buffers `volume`, `bus`, effects, sends,
 * `fade` and the {@link Spatializable} surface, all replayed in order onto the
 * real voice; afterwards it forwards everything to the real voice.
 * Registration and buffered operations create no audio nodes. `output`
 * throws until the real voice exists, even if audio has already unlocked;
 * afterwards it returns that voice's stable output. No placeholder node is
 * provided. A voice cancelled before materialization never gains an output.
 * Source identity, playback defaults, spatial option values and effect
 * definitions are captured when requested. Later changes affect subsequent
 * plays only. A followed node is read at activation and on each audio frame,
 * so a deferred emitter starts at the node's current world position.
 *
 * Before activation, `effects` exposes only caller-owned inserts buffered with
 * `addEffect`; requested definitions become independent runtime instances when
 * the voice is created. A pending `effectsReady` waits for that runtime chain
 * to be installed and rejects with `AbortError` if cancelled first. After
 * activation, readiness follows the real voice's current inserts. Errors are
 * forwarded through `onEffectError`; `processedOutput` throws until playback
 * exists, just like `output`.
 *
 * Sends, including those supplied in the play options, are immediately usable
 * handles whose levels and removal state survive activation. Their nodes are
 * created only when the real voice adopts them. A retained `sends` view stays
 * live across this handoff and later changes to the real voice's routing.
 *
 * `bus` reports the bus the voice will route into from the moment `play()`
 * returns. The stand-in carries the capability mixins of the voice its source
 * starts - {@link Sound} and {@link MediaAudio}: `Seekable`, `Pausable`,
 * `Loopable`, `RatePitched`; {@link AudioGenerator}: `Pausable`, `RatePitched`;
 * any other {@link Playable}: none - so a `'seek' in voice` check answers the
 * same before and after activation. Requests made before activation are
 * applied when playback starts:
 *
 * - `stop()` cancels playback outright; the real voice is never created.
 * - `pause()` starts the real voice paused; `resume()` before activation
 *   withdraws the request.
 * - `seek(t)` (or a `time` write) becomes the start offset.
 * - `loop`, `playbackRate` and `detune` writes are applied to the new voice.
 *
 * At activation, a {@link Sound} or {@link AudioGenerator} follows the
 * {@link AudioSystem.locked} skip rule and the stand-in ends, dispatching
 * `onEnd`. A deferred {@link MediaAudio} stays buffered until audio unlocks
 * and the scene is active. Suspension before unlock waits for restoration;
 * cancellation or destruction prevents the deferred start. A stream starts
 * held until its buffered configuration and the current scene policy have
 * been applied, so a paused or held stream makes no transient playback attempt.
 *
 * ## Pause and retention
 *
 * A tracked voice that supports pausing is audible only while the scene is
 * `Active` and its pause flag permits the voice's
 * {@link SceneAudioPlayOptions.when} policy - checked when the voice starts
 * and again at every pause, resume, suspension and restore. The scene holds
 * the voice rather than pausing it, so the caller's own pause and resume
 * stay the caller's: a voice the caller paused is never restarted by the
 * scene, and one the caller resumes while held starts once the hold lifts.
 * Anything that cannot pause keeps playing, and a generator note already in
 * its release when the scene holds it ends there, exactly as on `pause()`. A
 * retained scene's paused flag survives, so a scene retained while paused
 * comes back paused.
 *
 * Permanent teardown stops every tracked voice, deferred ones included, and
 * releases the tracking. A play call made during teardown is refused: a
 * development build throws, a production build returns an already-ended voice.
 */
export class SceneAudio implements Destroyable {
  private readonly _tracked = new Map<Voice, SceneAvailability>();
  private readonly _pending = new Set<PendingVoice>();
  private _flushingPending = false;
  private _waitingForUnlock = false;
  private readonly _onAudioContextReady = (): void => {
    // Signal removals during a dispatch take effect afterwards, so a stale
    // callback must check its own subscription and the current scene state.
    if (!this._waitingForUnlock) {
      return;
    }

    this._waitingForUnlock = false;
    onAudioContextReady.remove(this._onAudioContextReady);

    if (this._getState() !== SceneState.Active) {
      return;
    }

    try {
      this._flushPending();
    } catch (error) {
      // One scene's failed deferred play must not interrupt the global unlock
      // dispatch and strand the other systems and buses waiting on it.
      logger.error('SceneAudio: deferred playback failed during audio unlock.', {
        source: 'SceneAudio',
        ...(error instanceof Error && { error }),
      });
    }
  };

  public constructor(
    private readonly _app: Application,
    private readonly _getState: () => SceneState,
    private readonly _getPaused: () => boolean = () => false,
  ) {}

  /**
   * Play `source` through the application audio system and track the
   * resulting {@link Voice} for scene-lifetime cleanup. While the scope is
   * `Preparing`, `Ready`, or `Suspended`, returns a stand-in voice
   * immediately and defers the real `app.audio.play(...)` call until
   * (re)activation - including a call made while already `Suspended` (a new
   * registration while dormant must buffer, not play for real, regardless of
   * how the scope became dormant). See "Deferred playback" above for what the
   * stand-in reports and how requests made before activation are applied.
   * While `Destroying`/`Destroyed`, rejects instead: a dev build throws a
   * clear lifecycle error (playback requested during permanent teardown can
   * never be scheduled); a production build returns an inert, already-
   * `ended` stand-in rather than crashing a teardown path.
   *
   * The return type follows {@link AudioSystem.play}: an {@link MediaAudio}
   * voice always carries its capabilities, a {@link Sound} or
   * {@link AudioGenerator} voice is narrowed with a capability check because
   * the play call may yield an already-ended voice without them.
   */
  public play(
    source: Sound,
    options?: SceneAudioPlayOptions & SoundPlayOptions,
  ): Voice | (Voice & Seekable & Pausable & Loopable & RatePitched);
  public play(source: MediaAudio, options?: SceneAudioPlayOptions): Voice & Seekable & Pausable & Loopable & RatePitched;
  public play(source: AudioGenerator, options?: SceneAudioPlayOptions): Voice | (Voice & Pausable & RatePitched);
  public play(source: Playable, options?: SceneAudioPlayOptions): Voice;
  public play(source: Playable, options: SceneAudioPlayOptions = {}): Voice {
    const state = this._getState();

    if (state === SceneState.Destroying || state === SceneState.Destroyed) {
      if (__DEV__) {
        throw new Error(
          'SceneAudio.play() was called while the owning scene is being destroyed (state is "destroying"/"destroyed") — playback requested during permanent teardown can never be scheduled.',
        );
      }

      return this._createDeadVoice(source, options);
    }

    if (state !== SceneState.Active) {
      const captured = snapshotPlayOptions(source, options);
      const pending = new PendingVoice(startOptions => this._app.audio.play(source, startOptions), captured, {
        ...this._profile(source, captured),
      });

      this._pending.add(pending);
      this._tracked.set(pending, pending.when);
      pending.onEnd.add((): void => {
        this._pending.delete(pending);
        this._tracked.delete(pending);
        this._syncUnlockListener();
      });
      this._warnIfUnholdable(pending, pending.when);

      return pending;
    }

    return this.add(this._app.audio.play(source, options), options);
  }

  /**
   * The source's own {@link VoiceProfile}, or the base surface on the sound bus
   * for a {@link Playable} that does not describe its voice.
   */
  private _profile(source: Playable, options: SceneAudioPlayOptions): VoiceProfile {
    const system = this._app.audio;

    return (
      source._profileVoice?.(system, options) ?? {
        bus: options.bus ?? system.sound,
        pausable: false,
        duration: null,
        loop: null,
        playbackRate: null,
        detune: null,
      }
    );
  }

  /**
   * Production-build fallback for {@link SceneAudio.play} called during
   * `Destroying`/`Destroyed`: an already-cancelled {@link PendingVoice}
   * whose `_createReal` callback is never invoked (a cancelled voice is
   * never flushed) - inert, but shaped like the voice the source would have
   * started, so calling code that doesn't dev-guard its `play()` calls doesn't
   * crash mid-teardown.
   * @internal Also used by a disabled emitter to return a native ended handle.
   */
  public _createDeadVoice(source: Playable, options: SceneAudioPlayOptions): Voice {
    const dead = new PendingVoice(
      () => {
        throw new Error('SceneAudio: a dead voice (created during Destroying/Destroyed) must never be flushed.');
      },
      options,
      { ...this._profile(source, options) },
    );

    dead.stop();

    return dead;
  }

  /** Track an already-created {@link Voice} (e.g. from `app.audio.play(...)`) for scene-lifetime cleanup. Returns it unchanged. */
  public add(voice: Voice, options?: SceneAudioTrackOptions): Voice {
    const when = options?.when ?? SceneAvailability.Always;

    // Pruned here as well as on every sync: a scene that fires one-shots while
    // it runs would otherwise keep every ended voice until its next pause.
    for (const tracked of this._tracked.keys()) {
      if (tracked.ended) {
        this._tracked.delete(tracked);
      }
    }

    this._tracked.set(voice, when);
    this._warnIfUnholdable(voice, when);
    this._hold(voice, when);

    return voice;
  }

  /**
   * Start voices queued while the scope was dormant. Called on activation,
   * restoration and the audio unlock for an active scene. Locked streams stay
   * pending until both activation and unlock permit creation. Swaps each
   * flushed {@link PendingVoice} wrapper in `_tracked` for the real `Voice`
   * it created - carrying its `when` policy across - so {@link SceneAudio._sync}
   * and {@link SceneAudio.destroy} see the capability-bearing voice. The caller's own reference stays the wrapper,
   * which forwards to the real voice transparently.
   * @internal
   */
  public _flushPending(): void {
    if (this._flushingPending) {
      return;
    }

    this._flushingPending = true;
    const active = this._getState() === SceneState.Active;
    let failed = false;
    let failure: unknown;

    try {
      // Creation can synchronously suspend, register more playback and restore.
      // Re-read the eligible queue after each handoff so a nested flush request
      // cannot strand new voices or streams whose context just became ready.
      for (let pending = this._nextFlushablePending(); pending !== null; pending = this._nextFlushablePending()) {
        if (active && this._getState() !== SceneState.Active) {
          break;
        }

        // Remove before calling out: a nested flush must not start it twice,
        // and a failed creation is terminal rather than an implicit retry.
        this._pending.delete(pending);

        try {
          const real = pending._flush();

          if (real !== null && this._tracked.delete(pending) && !real.ended) {
            this._tracked.set(real, pending.when);
            this._hold(real, pending.when);
          }
        } catch (error) {
          this._tracked.delete(pending);

          if (!failed) {
            failed = true;
            failure = error;
          }
        }
      }
    } finally {
      this._flushingPending = false;
      this._syncUnlockListener();
    }

    if (failed) {
      throw failure;
    }
  }

  private _nextFlushablePending(): PendingVoice | null {
    const ready = isAudioContextReady();

    for (const pending of this._pending) {
      if (!pending.waitForUnlock || ready || pending.ended) {
        return pending;
      }
    }

    return null;
  }

  private _syncUnlockListener(): void {
    let needed = false;

    if (this._getState() === SceneState.Active && !isAudioContextReady()) {
      for (const pending of this._pending) {
        if (pending.waitForUnlock && !pending.ended) {
          needed = true;
          break;
        }
      }
    }

    if (needed === this._waitingForUnlock) {
      return;
    }

    this._waitingForUnlock = needed;

    if (needed) {
      onAudioContextReady.add(this._onAudioContextReady);
    } else {
      onAudioContextReady.remove(this._onAudioContextReady);
    }
  }

  /**
   * Bring every tracked voice's hold in line with the scope's current state
   * and pause flag. Called on every scope transition that can change what a
   * policy allows, and dropping voices that have ended on the way.
   * @internal
   */
  public _sync(): void {
    this._syncUnlockListener();

    for (const [voice, when] of this._tracked) {
      if (voice.ended) {
        this._tracked.delete(voice);
        continue;
      }

      this._hold(voice, when);
    }
  }

  private _hold(voice: Voice, when: SceneAvailability): void {
    if (isHoldable(voice)) {
      voice._setHeld(!sceneAvailabilityAllows(when, this._getState(), this._getPaused()));
    }
  }

  private _warnIfUnholdable(voice: Voice, when: SceneAvailability): void {
    // A stand-in is held through the real voice it starts once flushed.
    const followsPolicy = voice instanceof PendingVoice ? isPausable(voice) : isHoldable(voice);

    if (__DEV__ && when !== SceneAvailability.Always && !voice.ended && !followsPolicy) {
      logger.warn(
        `SceneAudio: a voice the scene cannot pause was given the '${when}' policy. It keeps playing whatever the scene's pause state - only the engine's own pausable voices can follow a scene policy.`,
        { source: 'SceneAudio' },
      );
    }
  }

  /**
   * Stops every tracked voice, deferred ones included, and releases the
   * tracking. A voice whose `stop()` throws - its own implementation, or a
   * caller's `onEnd` listener it dispatches - is logged and released rather
   * than retried, and the remaining voices are still stopped. Calling it again
   * is a no-op.
   */
  public destroy(): void {
    this._destroy(error => {
      logger.error('SceneAudio.destroy(): a voice threw while being stopped.', {
        source: 'SceneAudio',
        ...(error instanceof Error && { error }),
      });
    });
  }

  /**
   * @internal {@link SceneAudio.destroy}, handing each voice's failure to
   * `onFailure` instead of logging it - for an owner that reports teardown
   * failures through its own error pipeline.
   */
  public _destroy(onFailure: (error: unknown) => void): void {
    const failures: unknown[] = [];
    this._waitingForUnlock = false;
    onAudioContextReady.remove(this._onAudioContextReady);

    // Drained rather than iterated over a snapshot: an `onEnd` handler may
    // track another voice, which a Map iterator still visits, and removing each
    // entry before stopping it releases a voice whose stop throws exactly once.
    for (const voice of this._tracked.keys()) {
      this._tracked.delete(voice);

      try {
        voice.stop();
      } catch (error) {
        failures.push(error);
      }
    }

    this._pending.clear();

    for (const error of failures) {
      onFailure(error);
    }
  }
}
