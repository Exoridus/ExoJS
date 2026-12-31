import { assert } from '#core/dev';
import type { SceneNode } from '#core/SceneNode';
import { Signal } from '#core/Signal';
import type { Seconds } from '#core/units';
import { clamp, degreesToRadians } from '#math/utils';
import { Vector } from '#math/Vector';

import type { AudioBus } from './AudioBus';
import type { AudioEffect, AudioEffectDefinition } from './AudioEffect';
import { AudioEffectChain } from './AudioEffectChain';
import { AudioSend } from './AudioSend';
import type { AudioSystem } from './AudioSystem';
import type { DistanceModel, PlayOptions, Spatializable, SpatialPoint, Voice } from './Playable';
import { installVoiceEffects } from './playbackEffects';
import { rampGain } from './rampGain';
import { seedVoiceFromPlayOptions, seedVoiceSends } from './spatialOptions';
import {
  createVelocitySample,
  deriveVelocity,
  POSITION_EPSILON,
  SmoothedAudioParam,
  type SpatialSmoothingSettings,
  type VelocitySample,
} from './spatialSmoothing';

/** Clamp range for the Doppler ratio applied to a voice's playback rate - a much
 * tighter range than the general [0.1, 20] `playbackRate` clamp, since a wide
 * Doppler swing alone would never sound like a desirable game-feel effect. */
const MIN_DOPPLER_RATIO = 0.1;
const MAX_DOPPLER_RATIO = 4;

/** Distance-attenuation configuration for a spatial voice. */
export interface VoiceSpatialConfig {
  distanceModel: DistanceModel;
  refDistance: number;
  maxDistance: number;
  rolloffFactor: number;
}

const defaultSpatialConfig: VoiceSpatialConfig = {
  distanceModel: 'linear',
  refDistance: 50,
  maxDistance: 1000,
  rolloffFactor: 1,
};

/** Construction parameters shared by every concrete voice. */
export interface BaseVoiceInit {
  audioContext: AudioContext;
  /** The voice's output gain - the stable tap point ahead of the occlusion stage and per-voice effects. */
  output: GainNode;
  bus: AudioBus;
  system: AudioSystem;
  /** Initial volume, range [0, 1]. */
  volume: number;
  /**
   * Connect the output to the bus on construction. Default `true`. Pass `false`
   * for analysis-only voices (e.g. a live {@link InputVoice}) that should not be
   * audible until explicitly routed.
   */
  autoConnect?: boolean;
  /** Hold the bus, sends and processed output until prepared start. Keep the source transport stopped while `_preparing`. */
  prepare?: boolean;
}

/** A voice the {@link AudioSystem} ticks each frame for spatial updates. */
export interface SpatialVoice extends Voice {
  /** @internal - called once per frame by {@link AudioSystem.update}. */
  _tickSpatial(): void;
}

/**
 * Shared base for the concrete voices ({@link SoundVoice},
 * {@link AudioStreamVoice}, {@link AudioGeneratorVoice}). Implements the common
 * {@link Voice} control surface - volume, fade, stop, lifecycle Signal, bus
 * routing - and the {@link Spatializable} capability via a lazily-inserted
 * `PannerNode`.
 *
 * The voice graph is `<source> -> [panner] -> output(gain) -> [occlusion] ->
 * [effects] -> bus.input`. The `output` gain is a stable tap point that
 * per-voice sends and effects start from; the panner is inserted between the
 * source and the gain only once the voice is actually spatialized. Concrete
 * voices provide the source-specific hooks
 * {@link BaseVoice._routeThroughPanner}, {@link BaseVoice._routeDirect} and
 * {@link BaseVoice._teardownSource}.
 */
export abstract class BaseVoice implements Voice {
  // Scope registration to the synchronous hook. A nested preparation has its
  // own graph, and a previously created voice never belongs to this request.
  private static _construction: BaseVoice[] | null = null;

  /** @internal Adopt only a newly constructed held voice and unwind failed constructions. */
  public static _prepareVoice(system: AudioSystem, build: () => BaseVoice): BaseVoice {
    const outer = BaseVoice._construction;
    const created: BaseVoice[] = [];
    BaseVoice._construction = created;
    let result: BaseVoice | undefined;
    let adopted: BaseVoice | undefined;

    try {
      result = build();

      if (!(result instanceof BaseVoice) || !created.includes(result) || result._system !== system || !result._preparing || result.ended) {
        throw new Error('createPreparedVoice must return a fresh, live BaseVoice constructed with prepare: true on this AudioSystem.');
      }

      adopted = result;

      return result;
    } finally {
      BaseVoice._construction = outer;

      for (const voice of created) {
        // Unrelated ordinary playback (e.g. pool onEnd listeners) keeps its lifetime.
        if (voice !== adopted && (voice === result || voice._preparing)) {
          try {
            voice._cancelImmediately();
          } catch {
            // Cleanup must not hide a factory failure or strand the remaining graphs.
          }
        }
      }
    }
  }

  /** Initialize an optional native source with the same routing order as built-in voices. */
  protected _initializeOptions(options: PlayOptions): void {
    try {
      installVoiceEffects(this, options);
      seedVoiceFromPlayOptions(this, options);
      seedVoiceSends(this, options);
    } catch (error) {
      this._cancelImmediately();

      throw error;
    }
  }

  protected readonly _audioContext: AudioContext;
  protected readonly _output: GainNode;
  protected readonly _system: AudioSystem;
  protected _bus: AudioBus;
  protected _volume: number;
  protected _ended = false;
  /** Owner-imposed silence - see {@link BaseVoice._setHeld}. */
  protected _held = false;
  /** Independent from caller pause and scene hold; only a prepared start releases it. */
  protected _preparing = false;
  /** The caller's own pause, kept apart from {@link BaseVoice._held}. */
  protected _pauseRequested = false;
  protected _stopTimer: ReturnType<typeof setTimeout> | null = null;

  public readonly onEnd = new Signal();
  public readonly onEffectError = new Signal<[effect: AudioEffect, error: Error]>();

  private readonly _spatialConfig: VoiceSpatialConfig;
  protected _panner: PannerNode | null = null;
  private _position: Vector | null = null;
  private _panningModel: PanningModelType | null = null;
  private _followNode: SceneNode | null = null;
  private _spatialRegistered = false;
  private _velocity: Vector | null = null;
  private _explicitVelocity = false;
  private _elevation = 0;
  private _elevationVelocity = 0;
  private _occlusion = 0;
  /** Lowpass + attenuation for {@link BaseVoice.occlusion}; both `null` until it leaves `0`. */
  private _occlusionFilter: BiquadFilterNode | null = null;
  private _occlusionGain: GainNode | null = null;
  private readonly _sends: AudioSend[] = [];
  private readonly _velocitySample: VelocitySample = createVelocitySample();
  private readonly _smoothX = new SmoothedAudioParam();
  private readonly _smoothY = new SmoothedAudioParam();
  private readonly _smoothZ = new SmoothedAudioParam();
  private _orientation = 0;
  private _coneInnerAngle = 360;
  private _coneOuterAngle = 360;
  private _coneOuterGain = 0;
  private _dopplerActive = false;
  private readonly _smoothOrientX = new SmoothedAudioParam();
  private readonly _smoothOrientY = new SmoothedAudioParam();
  private readonly _smoothOrientZ = new SmoothedAudioParam();
  /** Unsubscribe for a deferred bus-reconnect queued while the bus was locked (AU3). */
  private _pendingBusSetup: (() => void) | null = null;

  /** Per-voice effect chain, inserted between the output gain and the bus. */
  private readonly _effectChain = new AudioEffectChain(
    () => this._rebuildEffectChain(),
    (effect, error) => this.onEffectError.dispatch(effect, error),
  );
  private _processedOutput: GainNode | null = null;
  /** Only the serial graph edges owned by this voice; output taps stay connected during edits. */
  private readonly _effectConnections: Array<readonly [AudioNode, AudioNode]> = [];
  /** @internal Wake pending preparation when this voice changes its route. */
  public _wakePreparation: (() => void) | null = null;

  private _busTail: AudioNode | null = null;
  private _busTarget: AudioNode | null = null;

  protected constructor(init: BaseVoiceInit) {
    this._audioContext = init.audioContext;
    this._output = init.output;
    this._bus = init.bus;
    this._system = init.system;
    this._volume = clamp(init.volume, 0, 1);
    this._preparing = init.prepare ?? false;
    this._spatialConfig = { ...defaultSpatialConfig };

    // Set, not ramped: a fresh GainNode starts at unity, and the source has not
    // started yet, so there is nothing to click. A ramp from unity would let a
    // one-shot's first milliseconds - usually its loudest transient - through
    // at full level before the requested volume took hold.
    this._output.gain.setValueAtTime(this._volume, this._audioContext.currentTime);

    if (init.autoConnect !== false) {
      this._connectOutput();
    }

    // Registered here rather than in `AudioSystem.play` so that every voice is
    // covered regardless of how it was constructed - `open()`, sprite playback
    // and pooled replays all go through this constructor. `_finish` deregisters.
    this._system._registerVoice(this);
    BaseVoice._construction?.push(this);
  }

  // -------------------------------------------------------------------------
  // Hold
  // -------------------------------------------------------------------------

  /**
   * Silence (`true`) or release (`false`) the voice on behalf of an owner
   * such as a scene, independently of the caller's own pause: a held voice
   * renders nothing and advances no playhead, while `paused` keeps reporting
   * what the caller last asked for, and releasing it plays only if the caller
   * has not paused it. A voice that cannot pause ignores this. No-op once the
   * voice has ended.
   * @internal
   */
  public _setHeld(held: boolean): void {
    if (this._ended || this._held === held) {
      return;
    }

    this._held = held;
    this._applyHold();
  }

  /**
   * Reconcile the source transport when a scene hold or preparation changes.
   * Override to suspend the playhead while `_preparing`, `_held` or
   * `_pauseRequested` is true. Start or resume only once all three clear.
   * Apply the same rule during construction and on caller pause or resume.
   */
  protected _applyHold(): void {
    // A voice that cannot pause has nothing it could hold.
  }

  // -------------------------------------------------------------------------
  // Voice
  // -------------------------------------------------------------------------

  public get ended(): boolean {
    return this._ended;
  }

  public get output(): AudioNode {
    return this._output;
  }

  public get volume(): number {
    return this._volume;
  }

  public set volume(value: number) {
    this._volume = clamp(value, 0, 1);

    if (!this._ended) {
      this._output.gain.setTargetAtTime(this._volume, this._audioContext.currentTime, 0.01);
    }
  }

  public get bus(): AudioBus {
    return this._bus;
  }

  public set bus(bus: AudioBus) {
    if (bus === this._bus) {
      return;
    }

    if (this._ended) {
      this._bus = bus;

      return;
    }

    this._bus = bus;
    this._connectOutput();
    this._wakePreparation?.();
  }

  /** Concrete runtime inserts, in order, including pending and failed slots. */
  public get effects(): readonly AudioEffect[] {
    return this._effectChain.effects;
  }

  /** Resolves after the current inserts have initialized and are installed on this voice. */
  public get effectsReady(): Promise<void> {
    this._effectChain.refresh();

    return this._effectChain.ready;
  }

  /** Stable post-volume, post-spatial, post-occlusion and post-insert tap, before the bus. */
  public get processedOutput(): AudioNode {
    if (this._ended) {
      throw new Error('An ended voice has no processed output.');
    }

    if (this._processedOutput === null) {
      this._processedOutput = this._audioContext.createGain();
      this._effectChain.refresh();
    }

    return this._processedOutput;
  }

  /** Append a caller-owned runtime. Pending effects bypass until ready, retaining their position. */
  public addEffect(effect: AudioEffect): this {
    if (this._ended) {
      return this;
    }

    if (this.effects.includes(effect)) {
      assert(false, 'Voice.addEffect: this effect is already attached to the voice.');

      return this;
    }

    this._effectChain.add(effect);

    return this;
  }

  /** Remove by runtime identity. Owned instances are destroyed; borrowed inserts remain caller-owned. */
  public removeEffect(effect: AudioEffect): this {
    this._effectChain.remove(effect);

    return this;
  }

  /** @internal Install only request-snapshotted definitions. */
  public _installEffects(definitions: readonly AudioEffectDefinition[]): void {
    this._effectChain.instantiate(definitions);
  }

  /** @internal End even an enveloped generator immediately during failed setup or cancellation. */
  public _cancelImmediately(): void {
    this._finish();
  }

  /** @internal A prepared start must still be fully installed after runtime edits. */
  public get _effectsInstalled(): boolean {
    return this._effectChain.installed;
  }

  /** @internal Release only the preparation hold, preserving scene and caller pause. */
  public _startPrepared(): void {
    if (this._ended || !this._preparing) {
      return;
    }

    if (!this._effectChain.installed) {
      throw new Error('Prepared playback effects are not ready.');
    }

    this._preparing = false;
    this._rebuildEffectChain();

    for (const send of this._sends) {
      send._retarget(this._output);
    }

    this._applyHold();
  }

  public fade(to: number, duration: Seconds): void {
    if (this._ended) {
      return;
    }

    const target = clamp(to, 0, 1);
    this._volume = target;

    const ctx = this._audioContext;
    const node = this._output;

    if (duration <= 0) {
      node.gain.setTargetAtTime(target, ctx.currentTime, 0.01);

      return;
    }

    rampGain(node.gain, target, ctx.currentTime, duration);
  }

  public stop(fade?: Seconds): void {
    if (this._ended) {
      return;
    }

    if (fade !== undefined && fade > 0) {
      const ctx = this._audioContext;
      const node = this._output;
      rampGain(node.gain, 0, ctx.currentTime, fade);

      this._clearStopTimer();
      this._stopTimer = setTimeout(() => {
        this._stopTimer = null;
        this._finish();
      }, fade * 1000);

      return;
    }

    this._finish();
  }

  // -------------------------------------------------------------------------
  // Spatializable
  // -------------------------------------------------------------------------

  public get position(): Vector | null {
    return this._position;
  }

  public set position(value: Vector | SpatialPoint | null) {
    if (this._ended) {
      return;
    }

    if (value === null) {
      if (this._position !== null) {
        this._position.destroy();
        this._position = null;
      }

      this._disableSpatializationIfUnused();

      return;
    }

    if (this._position === null) {
      this._position = new Vector(value.x, value.y);
    } else {
      this._position.set(value.x, value.y);
    }

    // Only a supplied `z` writes elevation. A point without one leaves the
    // current height alone rather than resetting it, so `follow()` and a plain
    // `{ x, y }` write cannot silently drop a source back to the plane.
    const z = (value as SpatialPoint).z;

    if (z !== undefined) {
      this._elevation = z;
    }

    this._ensurePanner();
    this._tickSpatial();
  }

  /**
   * Track `node`'s position each frame and pan this voice from it (or stop
   * tracking with `null`). Reads {@link SceneNode.getWorldTransform} - the
   * TRUE world position, composed through {@link RetainedContainer}
   * transform-group boundaries - so an emitter inside a camera-panned world
   * group sounds where it is drawn.
   */
  public follow(node: SceneNode | null): void {
    if (this._ended) {
      return;
    }

    this._followNode = node;

    if (node !== null) {
      this._ensurePanner();
      this._tickSpatial();
    } else {
      this._disableSpatializationIfUnused();
    }
  }

  public get distanceModel(): DistanceModel {
    return this._spatialConfig.distanceModel;
  }

  public set distanceModel(value: DistanceModel) {
    this._spatialConfig.distanceModel = value;

    if (this._panner !== null) {
      this._panner.distanceModel = value;
    }
  }

  public get refDistance(): number {
    return this._spatialConfig.refDistance;
  }

  public set refDistance(value: number) {
    // Clamped to strictly positive - refDistance = 0 divides by zero in the
    // 'exponential' distance model, (d / refDistance) ^ -rolloffFactor. Not
    // coupled to maxDistance: forcing the two to stay ordered would silently
    // create a maxDistance === refDistance state, which divides by zero in
    // the default 'linear' model instead. An out-of-order pair is left to
    // the caller - no worse than the pre-existing possibility of setting
    // both to the same value directly.
    const safe = Number.isFinite(value) ? value : this._spatialConfig.refDistance;
    const clamped = Math.max(Number.EPSILON, safe);
    this._spatialConfig.refDistance = clamped;

    if (this._panner !== null) {
      this._panner.refDistance = clamped;
    }
  }

  public get maxDistance(): number {
    return this._spatialConfig.maxDistance;
  }

  public set maxDistance(value: number) {
    // Clamped to strictly positive per the PannerNode spec (a non-positive
    // maxDistance throws RangeError in a real browser) - independent of
    // refDistance, see the note on that setter above.
    const safe = Number.isFinite(value) ? value : this._spatialConfig.maxDistance;
    const clamped = Math.max(Number.EPSILON, safe);
    this._spatialConfig.maxDistance = clamped;

    if (this._panner !== null) {
      this._panner.maxDistance = clamped;
    }
  }

  public get rolloffFactor(): number {
    return this._spatialConfig.rolloffFactor;
  }

  public set rolloffFactor(value: number) {
    const safe = Number.isFinite(value) ? value : this._spatialConfig.rolloffFactor;
    const clamped = Math.max(0, safe);
    this._spatialConfig.rolloffFactor = clamped;

    if (this._panner !== null) {
      this._panner.rolloffFactor = clamped;
    }
  }

  public get panningModel(): PanningModelType | null {
    return this._panningModel;
  }

  public set panningModel(value: PanningModelType | null) {
    this._panningModel = value;

    if (this._panner !== null) {
      this._panner.panningModel = value ?? this._system.spatial.panningModel;
    }
  }

  public get orientation(): number {
    return this._orientation;
  }

  public set orientation(value: number) {
    this._orientation = value;
    this._writeOrientation();
  }

  public get coneInnerAngle(): number {
    return this._coneInnerAngle;
  }

  public set coneInnerAngle(value: number) {
    const safe = Number.isFinite(value) ? value : this._coneInnerAngle;
    const clamped = clamp(safe, 0, 360);
    this._coneInnerAngle = clamped;

    if (this._panner !== null) {
      this._panner.coneInnerAngle = clamped;
    }
  }

  public get coneOuterAngle(): number {
    return this._coneOuterAngle;
  }

  public set coneOuterAngle(value: number) {
    const safe = Number.isFinite(value) ? value : this._coneOuterAngle;
    const clamped = clamp(safe, 0, 360);
    this._coneOuterAngle = clamped;

    if (this._panner !== null) {
      this._panner.coneOuterAngle = clamped;
    }
  }

  public get coneOuterGain(): number {
    return this._coneOuterGain;
  }

  public set coneOuterGain(value: number) {
    const safe = Number.isFinite(value) ? value : this._coneOuterGain;
    const clamped = clamp(safe, 0, 1);
    this._coneOuterGain = clamped;

    if (this._panner !== null) {
      this._panner.coneOuterGain = clamped;
    }
  }

  public get velocity(): Vector | null {
    return this._velocity;
  }

  public set velocity(value: Vector | SpatialPoint | null) {
    if (this._ended) {
      return;
    }

    if (value === null) {
      if (this._velocity !== null) {
        this._velocity.destroy();
        this._velocity = null;
      }

      this._explicitVelocity = false;

      return;
    }

    // Reject a non-finite component outright (no partial write) - an
    // explicit NaN/+/-Infinity velocity would otherwise feed straight into the
    // Doppler ratio calculation. Keep whatever velocity was in effect before.
    if (!Number.isFinite(value.x) || !Number.isFinite(value.y)) {
      return;
    }

    if (this._velocity === null) {
      this._velocity = new Vector(value.x, value.y);
    } else {
      this._velocity.set(value.x, value.y);
    }

    const z = (value as SpatialPoint).z;

    if (z !== undefined) {
      this._elevationVelocity = z;
    }

    this._explicitVelocity = true;
  }

  public get elevation(): number {
    return this._elevation;
  }

  public set elevation(value: number) {
    if (!Number.isFinite(value) || value === this._elevation) {
      return;
    }

    this._elevation = value;
    // A voice positioned only by elevation is still spatial - without this a
    // caller who sets height before position would get no panner at all.
    this._ensurePanner();
    this._tickSpatial();
  }

  public get elevationVelocity(): number {
    return this._elevationVelocity;
  }

  public set elevationVelocity(value: number) {
    if (!Number.isFinite(value)) {
      return;
    }

    this._elevationVelocity = value;
    this._explicitVelocity = true;
  }

  public get occlusion(): number {
    return this._occlusion;
  }

  public set occlusion(value: number) {
    const clamped = clamp(Number.isFinite(value) ? value : 0, 0, 1);

    if (clamped === this._occlusion) {
      return;
    }

    const wasClear = this._occlusion === 0;

    this._occlusion = clamped;

    if (this._ended) {
      return;
    }

    // Nothing is built for a voice that stays clear, and nothing is torn down
    // when it returns to clear: the two nodes are cheap to leave in place and
    // rebuilding the chain on every threshold crossing would be audible.
    if (wasClear && this._occlusionFilter === null) {
      this._buildOcclusionStage();
    }

    this._writeOcclusion();
  }

  public get sends(): readonly AudioSend[] {
    return this._sends;
  }

  public addSend(bus: AudioBus, level = 1): AudioSend {
    if (this._ended) {
      throw new Error('Cannot open an audio send on a voice that has already ended.');
    }

    const send = new AudioSend(this._audioContext, this._preparing ? null : this._output, bus, level);

    this._sends.push(send);

    return send;
  }

  /**
   * Take ownership of a send opened elsewhere against this voice's output, so it
   * is torn down with this voice like any other.
   *
   * Used by the deferred voice a scene hands out: the send exists before the real
   * voice does, and re-creating it at flush would invalidate the handle the
   * caller already holds.
   * @internal
   */
  public _adoptSend(send: AudioSend): void {
    if (this._sends.includes(send) || send.destroyed) {
      return;
    }

    if (this._ended) {
      send.destroy();

      return;
    }

    send._retarget(this._preparing ? null : this._output);
    this._sends.push(send);
  }

  public removeSend(send: AudioSend): this {
    const index = this._sends.indexOf(send);

    if (index !== -1) {
      this._sends.splice(index, 1);
      send.destroy();
    }

    return this;
  }

  /** @internal Called once per frame by {@link AudioSystem.update} for spatial voices. */
  public _tickSpatial(): void {
    if (this._panner === null || this._ended) {
      return;
    }

    let x: number;
    let y: number;

    if (this._followNode !== null) {
      // World transform, NOT the global one: getGlobalTransform is
      // group-RELATIVE under a RetainedContainer boundary, which would pan
      // the sound with the group's local origin instead of its on-screen
      // world position (AU1).
      const transform = this._followNode.getWorldTransform();
      x = transform.x;
      y = transform.y;
    } else if (this._position !== null) {
      x = this._position.x;
      y = this._position.y;
    } else {
      x = 0;
      y = 0;
    }

    const panner = this._panner as unknown as Partial<{
      positionX: AudioParam;
      positionY: AudioParam;
      positionZ: AudioParam;
      setPosition: (x: number, y: number, z: number) => void;
    }>;
    const t = this._audioContext.currentTime;
    const settings = this._system.spatial;

    // Written RELATIVE to this system's own listener, which is virtual - the
    // real `AudioContext.listener` is process-wide and stays pinned at the
    // origin, so two Applications cannot fight over it (see
    // {@link AudioListener}). With the listener at the origin the offset vector
    // is all a panner needs: distance, attenuation and the distance model come
    // out mathematically identical to writing absolute positions.
    const listener = this._system.listener;
    const listenerPosition = listener.position;
    const relativeX = x - listenerPosition.x;
    const relativeDepth = y - listenerPosition.y;
    const relativeHeight = this._elevation - listener.elevation;

    // The world plane is the panner's horizontal X/Z plane and elevation is
    // its Y: the listener's up axis is +Y (see AudioListener), and Web Audio
    // derives azimuth only after projecting that axis away. Writing world y to
    // panner Y would leave every planar source at zero depth, so equalpower
    // would hard-pan it left or right and flip sides as x crosses zero.
    if (panner.positionX) {
      // Route through the smoothing layer (setTargetAtTime + epsilon-skip +
      // teleport-snap) to eliminate per-frame zipper noise on moving sources (AU4).
      // This now also carries listener motion, which used to be smoothed once
      // centrally on the listener's own params.
      this._smoothX.write(panner.positionX, relativeX, t, settings);
      this._smoothY.write(panner.positionY!, relativeHeight, t, settings);
      this._smoothZ.write(panner.positionZ!, relativeDepth, t, settings);
    } else if (panner.setPosition) {
      // Legacy AudioParam-less API: snap only (no smoothing available).
      panner.setPosition(relativeX, relativeHeight, relativeDepth);
    }

    this._writeOrientation();
    // Doppler stays in ABSOLUTE world coordinates: it projects both velocities
    // onto the true line of sight and never touches a panner position param.
    this._tickDoppler(x, y, this._elevation, t, settings);
  }

  /**
   * Resolve this tick's effective velocity (explicit {@link BaseVoice.velocity},
   * else auto-derived from the position delta since the last tick), then
   * compute and apply the Doppler ratio against the listener. No-op entirely
   * when `dopplerFactor` is `0` (the default) - genuinely zero cost when the
   * feature is unused.
   *
   * Ratio formula: classic Doppler is
   * `f' = f * (c + v_listener_toward_source) / (c + v_source_away_from_listener)`.
   * For game-scale velocities (which are typically small relative to the
   * tunable {@link SpatialSmoothingSettings.speedOfSound} reference) this is
   * linearized to
   * `ratio = 1 + dopplerFactor * (listenerApproachSpeed - sourceRecedeSpeed) / speedOfSound`
   * - a first-order Taylor approximation of the physical ratio around 1 that
   * stays numerically well-behaved (no risk of a negative or exploding
   * denominator) and lets `dopplerFactor` scale linearly as an exaggeration
   * knob, then the result is clamped to a sane, tight positive range (see
   * {@link MIN_DOPPLER_RATIO}/{@link MAX_DOPPLER_RATIO}) - a source or
   * listener closing at or above `speedOfSound` pushes the *linearized* ratio
   * arbitrarily high/low, so the clamp is what actually keeps that case sane,
   * not the formula itself.
   */
  private _tickDoppler(x: number, y: number, z: number, now: number, settings: SpatialSmoothingSettings): void {
    if (settings.dopplerFactor <= 0) {
      this._setDopplerRatio(1);

      return;
    }

    let vx: number;
    let vy: number;
    // Only ever explicit: a derived velocity comes from the tracked position,
    // and nothing tracks elevation - `follow()` reads a 2D scene node.
    const vz = this._elevationVelocity;

    if (this._explicitVelocity && this._velocity !== null) {
      vx = this._velocity.x;
      vy = this._velocity.y;
    } else {
      deriveVelocity(this._velocitySample, x, y, now);
      vx = this._velocitySample.x;
      vy = this._velocitySample.y;
    }

    const listener = this._system.listener;
    const dx = x - listener.position.x;
    const dy = y - listener.position.y;
    const dz = z - listener.elevation;
    const distance = Math.hypot(dx, dy, dz);

    // Coincident with the listener - no defined line of sight to project onto.
    if (distance < POSITION_EPSILON) {
      this._setDopplerRatio(1);

      return;
    }

    const ux = dx / distance;
    const uy = dy / distance;
    const uz = dz / distance;

    // Positive = source moving away from the listener along the line of sight.
    const sourceRecedeSpeed = vx * ux + vy * uy + vz * uz;
    const listenerVelocity = listener.velocity;
    // Positive = listener moving toward the source along the same line.
    const listenerApproachSpeed = listenerVelocity.x * ux + listenerVelocity.y * uy + listener.elevationVelocity * uz;

    const speedOfSound = Math.max(POSITION_EPSILON, settings.speedOfSound);
    const rawRatio = 1 + settings.dopplerFactor * ((listenerApproachSpeed - sourceRecedeSpeed) / speedOfSound);
    this._setDopplerRatio(clamp(rawRatio, MIN_DOPPLER_RATIO, MAX_DOPPLER_RATIO));
  }

  private _setDopplerRatio(ratio: number): void {
    // A single backstop against every possible NaN source feeding the ratio
    // calculation (explicit or derived velocity, a NaN/zero `speedOfSound` on
    // the shared settings object, ...) - falls back to the neutral ratio
    // rather than ever writing a non-finite value to a live AudioParam.
    const safeRatio = Number.isFinite(ratio) ? ratio : 1;

    if (safeRatio === 1 && !this._dopplerActive) {
      return;
    }

    this._dopplerActive = safeRatio !== 1;
    this._applyDopplerRate(safeRatio);
  }

  /**
   * Convert `_orientation` (degrees, `SceneNode.rotation` convention) to the
   * world direction a node's local +X points at, mapped onto the panner's X/Z
   * plane like a position, and write it through the same smoothing layer, so a
   * fast-rotating emitter's cone direction never zippers.
   *
   * Panner Y stays 0 even for an elevated source: `orientation` is a single
   * in-plane angle, so a cone always points along the world plane. Tilting one
   * would need a second angle, which no caller can supply today.
   */
  private _writeOrientation(): void {
    if (this._panner === null || this._ended) {
      return;
    }

    // SceneNode rotation is counter-clockwise on the Y-down screen: local +X
    // lands on (cos, -sin) in world space, not (cos, sin).
    const radians = degreesToRadians(this._orientation);
    const x = Math.cos(radians);
    const depth = -Math.sin(radians);

    const panner = this._panner as unknown as Partial<{
      orientationX: AudioParam;
      orientationY: AudioParam;
      orientationZ: AudioParam;
      setOrientation: (x: number, y: number, z: number) => void;
    }>;
    const t = this._audioContext.currentTime;
    const settings = this._system.spatial;

    if (panner.orientationX) {
      this._smoothOrientX.write(panner.orientationX, x, t, settings);
      this._smoothOrientY.write(panner.orientationY!, 0, t, settings);
      this._smoothOrientZ.write(panner.orientationZ!, depth, t, settings);
    } else if (panner.setOrientation) {
      panner.setOrientation(x, 0, depth);
    }
  }

  // -------------------------------------------------------------------------
  // Internals
  // -------------------------------------------------------------------------

  /** The last node in the voice chain before the bus - the output gain, the occlusion stage, or the last effect. */
  protected _tail(): AudioNode {
    if (this._processedOutput !== null) {
      return this._processedOutput;
    }

    for (let index = this.effects.length - 1; index >= 0; index--) {
      const effect = this.effects[index]!;

      if (this._effectChain.isActive(effect)) {
        return effect.outputNode;
      }
    }

    return this._occlusionGain ?? this._output;
  }

  /**
   * Create the occlusion lowpass and attenuation and splice them in as
   * `output -> lowpass -> gain -> [effects] -> bus`.
   *
   * Before the caller's own effect chain on purpose: occlusion describes the path
   * from the source to the listener, so it belongs with the source, and an insert
   * the caller added is meant to hear what the listener would.
   */
  private _buildOcclusionStage(): void {
    const filter = this._audioContext.createBiquadFilter();

    filter.type = 'lowpass';
    filter.frequency.value = this._openCutoff();
    filter.Q.value = 0.7071;

    const gain = this._audioContext.createGain();

    gain.gain.value = 1;

    this._occlusionFilter = filter;
    this._occlusionGain = gain;
    this._effectChain.refresh();
  }

  /** Highest cutoff the context can express - a lowpass above Nyquist is a no-op, not an error. */
  private _openCutoff(): number {
    return this._audioContext.sampleRate / 2;
  }

  /**
   * Write the current occlusion amount onto the lowpass and the attenuation.
   *
   * The cutoff sweeps LOGARITHMICALLY between the open value and
   * `spatial.occlusionCutoff`. A linear sweep spends most of its range in the
   * inaudible top octaves, so half the parameter would do almost nothing.
   */
  private _writeOcclusion(): void {
    const filter = this._occlusionFilter;
    const gain = this._occlusionGain;

    if (filter === null || gain === null) {
      return;
    }

    const settings = this._system.spatial;
    const now = this._audioContext.currentTime;
    const open = this._openCutoff();
    const closed = clamp(settings.occlusionCutoff, 20, open);
    const cutoff = open * (closed / open) ** this._occlusion;
    const attenuated = clamp(settings.occlusionAttenuation, 0, 1);
    const timeConstant = Math.max(settings.smoothing, POSITION_EPSILON);

    filter.frequency.setTargetAtTime(cutoff, now, timeConstant);
    gain.gain.setTargetAtTime(1 + (attenuated - 1) * this._occlusion, now, timeConstant);
  }

  protected _connectOutput(): void {
    this._connectTail(this._tail());
  }

  /** Connect `tail` to the bus input, or to the destination with a deferred reroute while the bus is still locked. */
  protected _connectTail(tail: AudioNode): void {
    this._disconnectBusRoute();

    // Disconnect at the final route, independently of volume automation and
    // of inserts that can generate audio even with no incoming signal.
    if (this._preparing) {
      return;
    }

    const input = this._bus.getInputNode();

    if (input !== null) {
      tail.connect(input);
      this._busTail = tail;
      this._busTarget = input;

      return;
    }

    if (this._bus.destroyed) {
      return;
    }

    // Bus not set up yet (AudioContext still locked) - route to the destination
    // for now and reconnect to the bus once it comes online. Keep the disposer
    // and drop any previous pending reconnect so a voice deferring repeatedly
    // (or ending) before the first gesture never leaves stale callbacks queued
    // on the bus (AU3).
    tail.connect(this._audioContext.destination);
    this._busTail = tail;
    this._busTarget = this._audioContext.destination;
    this._pendingBusSetup = this._bus.onceSetup((): void => {
      this._pendingBusSetup = null;

      if (this._ended) {
        return;
      }

      const node = this._bus.getInputNode();

      if (node !== null) {
        this._connectOutput();
      }
    });
  }

  private _disconnectBusRoute(): void {
    this._pendingBusSetup?.();
    this._pendingBusSetup = null;

    if (this._busTail !== null && this._busTarget !== null) {
      this._disconnectEdge(this._busTail, this._busTarget);
    }

    this._busTail = null;
    this._busTarget = null;
  }

  private _disconnectEdge(source: AudioNode, target: AudioNode): void {
    try {
      source.disconnect(target);
    } catch {
      // An externally destroyed effect may already have removed this edge.
    }
  }

  private _connectEffectEdge(source: AudioNode, target: AudioNode): void {
    source.connect(target);
    this._effectConnections.push([source, target]);
  }

  private _disconnectEffectEdges(): void {
    for (const [source, target] of this._effectConnections) {
      this._disconnectEdge(source, target);
    }

    this._effectConnections.length = 0;
  }

  /** Rewire `output -> [effects...] -> bus` after the per-voice effect chain changes. */
  private _rebuildEffectChain(): boolean {
    if (this._ended) {
      return false;
    }

    this._disconnectEffectEdges();

    let prev: AudioNode = this._output;

    if (this._occlusionFilter !== null && this._occlusionGain !== null) {
      this._connectEffectEdge(prev, this._occlusionFilter);
      this._connectEffectEdge(this._occlusionFilter, this._occlusionGain);
      prev = this._occlusionGain;
    }

    for (const effect of this.effects) {
      if (this._effectChain.isActive(effect)) {
        this._connectEffectEdge(prev, effect.inputNode);
        prev = effect.outputNode;
      }
    }

    if (this._processedOutput !== null && !this._preparing) {
      this._connectEffectEdge(prev, this._processedOutput);
      prev = this._processedOutput;
    }

    this._connectTail(prev);

    return true;
  }

  protected _clearStopTimer(): void {
    if (this._stopTimer !== null) {
      clearTimeout(this._stopTimer);
      this._stopTimer = null;
    }
  }

  private _ensurePanner(): void {
    if (this._panner !== null || this._ended) {
      return;
    }

    const panner = this._audioContext.createPanner();
    panner.panningModel = this._panningModel ?? this._system.spatial.panningModel;
    panner.distanceModel = this._spatialConfig.distanceModel;
    panner.refDistance = this._spatialConfig.refDistance;
    panner.maxDistance = this._spatialConfig.maxDistance;
    panner.rolloffFactor = this._spatialConfig.rolloffFactor;
    panner.coneInnerAngle = this._coneInnerAngle;
    panner.coneOuterAngle = this._coneOuterAngle;
    panner.coneOuterGain = this._coneOuterGain;

    this._routeThroughPanner(panner);
    this._panner = panner;
    this._writeOrientation();

    if (!this._spatialRegistered) {
      this._spatialRegistered = true;
      this._system._registerSpatial(this);
    }
  }

  private _disableSpatializationIfUnused(): void {
    if (this._position !== null || this._followNode !== null || this._panner === null) {
      return;
    }

    const panner = this._panner;
    this._routeDirect();
    panner.disconnect();
    this._panner = null;
    this._setDopplerRatio(1);
    this._velocitySample.lastPosition = null;
    this._velocitySample.lastTime = 0;
    this._velocitySample.x = 0;
    this._velocitySample.y = 0;
    this._smoothX.reset();
    this._smoothY.reset();
    this._smoothZ.reset();
    // Also forget the last-written orientation so a future panner (a distinct
    // AudioParam instance) gets a fresh snap instead of a skipped write that
    // happens to match this smoother's stale `_last` from the old panner.
    this._smoothOrientX.reset();
    this._smoothOrientY.reset();
    this._smoothOrientZ.reset();

    if (this._spatialRegistered) {
      this._spatialRegistered = false;
      this._system._unregisterSpatial(this);
    }
  }

  /**
   * Called once on natural end or explicit {@link BaseVoice.stop}. Idempotent -
   * subsequent calls are no-ops once `_ended` is set.
   */
  protected _finish(): void {
    if (this._ended) {
      return;
    }

    this._ended = true;
    let failure: { error: unknown } | null = null;

    const release = (dispose: () => void): void => {
      try {
        dispose();
      } catch (error) {
        failure ??= { error };
      }
    };

    this._clearStopTimer();
    release(() => this._pendingBusSetup?.());
    this._pendingBusSetup = null;
    release(() => this._teardownSource());
    release(() => this._disconnectBusRoute());
    release(() => this._disconnectEffectEdges());
    release(() => this._panner?.disconnect());

    for (const send of this._sends) {
      release(() => send.destroy());
    }

    this._sends.length = 0;
    release(() => this._output.disconnect());
    release(() => this._occlusionFilter?.disconnect());
    release(() => this._occlusionGain?.disconnect());
    this._occlusionFilter = null;
    this._occlusionGain = null;
    release(() => this._processedOutput?.disconnect());
    this._processedOutput = null;
    release(() => this._effectChain.destroy());
    this.onEffectError.destroy();
    release(() => this._position?.destroy());
    this._position = null;
    release(() => this._velocity?.destroy());
    this._velocity = null;
    this._followNode = null;

    if (this._spatialRegistered) {
      this._spatialRegistered = false;
      release(() => this._system._unregisterSpatial(this));
    }

    release(() => this._system._unregisterVoice(this));
    release(() => this.onEnd.dispatch());
    this.onEnd.destroy();

    if (failure !== null) {
      throw (failure as { error: unknown }).error;
    }
  }

  /**
   * Insert `panner` between the voice's source and its output gain. The source
   * is currently connected directly to {@link BaseVoice._output}; rewire it as
   * `source -> panner -> output`.
   */
  protected abstract _routeThroughPanner(panner: PannerNode): void;

  /** Restore the direct source-to-output route. */
  protected abstract _routeDirect(): void;

  /** Stop and disconnect the voice's source node(s). Called once from `_finish`. */
  protected abstract _teardownSource(): void;

  /**
   * Apply a Doppler pitch-shift multiplier on top of whatever playback rate
   * the voice already has (never overwrite the user's own explicit rate -
   * multiply it). Default no-op: voice types with no meaningful, live
   * rate parameter (`AudioGeneratorVoice`'s rate is documented as inert;
   * `InputVoice`/`NoopVoice` have no source to modulate) simply don't
   * override this. Overridden by {@link SoundVoice} and
   * {@link AudioStreamVoice}.
   */
  protected _applyDopplerRate(_ratio: number): void {
    // no-op default
  }
}
