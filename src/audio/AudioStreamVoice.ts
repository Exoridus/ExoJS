import { logger } from '#core/Logger';
import { clamp } from '#math/utils';

import { isAudioContextReady, onAudioContextReady } from './audioContext';
import { BaseVoice, type BaseVoiceInit } from './BaseVoice';
import type { Loopable, Pausable, RatePitched, Seekable } from './Playable';

/** Construction parameters for {@link AudioStreamVoice}. */
export interface AudioStreamVoiceInit extends BaseVoiceInit {
  element: HTMLMediaElement;
  /** The element's `MediaElementAudioSourceNode` (owned by the {@link MediaAudio}). */
  sourceNode: MediaElementAudioSourceNode;
  loop: boolean;
  playbackRate: number;
  /** Whether the source currently allows moving the playhead. */
  canSeek?: () => boolean;
  /** Decide whether an ended media element is terminal or a recoverable live EOF. */
  endOnEnded?: () => boolean;
  /** Seek offset (seconds) to start at. */
  startTime?: number;
  /** @internal Start silently until the scene finishes configuring and holding the voice. */
  startHeld?: boolean;
}

/**
 * Active playback handle for one {@link MediaAudio} play call, backed by its
 * `HTMLMediaElement` + `MediaElementAudioSourceNode`. Because the
 * element owns a single playhead, a stream has one active voice at a time -
 * starting a new voice stops the previous one.
 *
 * The element outlives every individual voice and is handed on to the next
 * one, so **every member that writes to it is a no-op once this voice has
 * ended**: {@link AudioStreamVoice.seek}/`time`, {@link AudioStreamVoice.pause},
 * {@link AudioStreamVoice.resume}, `loop` and `playbackRate`. Without that
 * guard a stale handle could retarget playback it no longer owns. `detune` is
 * voice-local state and therefore unguarded.
 *
 * Mixes in {@link Seekable}, {@link Pausable}, {@link Loopable},
 * {@link RatePitched} (playback rate; `detune` is stored but inert - an
 * `HTMLMediaElement` has no detune control), and (via {@link BaseVoice})
 * {@link Spatializable}.
 *
 * @internal
 */
export class AudioStreamVoice extends BaseVoice implements Seekable, Pausable, Loopable, RatePitched {
  private readonly _element: HTMLMediaElement;
  private readonly _sourceNode: MediaElementAudioSourceNode;
  private readonly _canSeek: () => boolean;
  private readonly _endOnEnded: () => boolean;
  private _detune = 0;
  /**
   * User-facing base playback rate, cached independently of what's actually
   * written to `_element.playbackRate` - {@link AudioStreamVoice._applyDopplerRate}
   * multiplies from this cached base every tick, never from the live element
   * value, so consecutive Doppler ticks never compound onto each other's
   * already-modulated rate (mirrors {@link SoundVoice}'s `_playbackRate` cache).
   */
  private _basePlaybackRate: number;
  private readonly _onEnded = (): void => {
    if (this._endOnEnded()) {
      this._finish();
    }
  };
  private _unlockHandler: ((audioContext: AudioContext) => void) | null = null;

  public constructor(init: AudioStreamVoiceInit) {
    super(init);

    this._element = init.element;
    this._sourceNode = init.sourceNode;
    this._canSeek = init.canSeek ?? ((): boolean => true);
    this._endOnEnded = init.endOnEnded ?? ((): boolean => true);

    // A caller may provide an element that is already playing. Establish
    // silence before connecting the prepared or scene-held source graph.
    if (this._preparing || init.startHeld) {
      this._element.pause();
    }

    this._sourceNode.connect(this._output);

    this._element.loop = init.loop;
    this._basePlaybackRate = init.playbackRate;
    this._element.playbackRate = init.playbackRate;

    if (init.startTime !== undefined && this._canSeek()) {
      this._element.currentTime = Math.max(0, init.startTime);
    }

    this._element.addEventListener('ended', this._onEnded);
    this._held = init.startHeld ?? false;

    if (!this._held && !this._preparing) {
      this._startPlayback();
    }
  }

  // -------------------------------------------------------------------------
  // Seekable
  // -------------------------------------------------------------------------

  public get duration(): number {
    return this._element.duration;
  }

  public get time(): number {
    return this._element.currentTime;
  }

  public set time(value: number) {
    this.seek(value);
  }

  /** Ignored after the voice ended, and while the source has no seekable range (a live stream). */
  public seek(t: number): void {
    if (this._ended || !this._canSeek()) {
      return;
    }

    this._element.currentTime = Math.max(0, t);
  }

  // -------------------------------------------------------------------------
  // Pausable
  // -------------------------------------------------------------------------

  /** While playback is still waiting for the autoplay unlock, also cancels that deferred start. */
  public pause(): void {
    if (this._ended) {
      return;
    }

    this._pauseRequested = true;
    this._clearUnlockHandler();
    this._element.pause();
  }

  /**
   * While audio is still locked, defers the start to the unlock gesture again.
   * While the voice's owner holds it (a paused scene), playback starts once
   * the hold is released.
   */
  public resume(): void {
    if (this._ended) {
      return;
    }

    this._pauseRequested = false;

    if (this._held || this._preparing || this._unlockHandler !== null) {
      return;
    }

    this._startPlayback();
  }

  /** Whether the caller still wants this voice to play once media reconnects. @internal */
  public get _canAutoResume(): boolean {
    return !this._ended && !this._held && !this._preparing && !this._pauseRequested;
  }

  /** While held, the caller's own pause; otherwise whether the element is paused, which includes a start still waiting for the autoplay unlock. */
  public get paused(): boolean {
    return this._held ? this._pauseRequested : this._element.paused;
  }

  protected override _applyHold(): void {
    if (this._held || this._preparing) {
      this._clearUnlockHandler();
      this._element.pause();
    } else if (!this._pauseRequested) {
      this._startPlayback();
    }
  }

  // -------------------------------------------------------------------------
  // Loopable
  // -------------------------------------------------------------------------

  public get loop(): boolean {
    return this._element.loop;
  }

  public set loop(value: boolean) {
    if (this._ended) {
      return;
    }

    this._element.loop = value;
  }

  // -------------------------------------------------------------------------
  // RatePitched
  // -------------------------------------------------------------------------

  public get playbackRate(): number {
    return this._basePlaybackRate;
  }

  public set playbackRate(value: number) {
    if (this._ended) {
      return;
    }

    this._basePlaybackRate = clamp(value, 0.1, 20);
    this._element.playbackRate = this._basePlaybackRate;
  }

  /**
   * Pitch detune in cents. An `HTMLMediaElement` exposes no detune control, so
   * this value is stored but does not affect a stream - use {@link Sound} or
   * {@link AudioGenerator} when you need real detune.
   */
  public get detune(): number {
    return this._detune;
  }

  public set detune(value: number) {
    this._detune = value;
  }

  // -------------------------------------------------------------------------
  // BaseVoice hooks
  // -------------------------------------------------------------------------

  protected override _applyDopplerRate(ratio: number): void {
    if (this._ended) {
      return;
    }

    this._element.playbackRate = clamp(this._basePlaybackRate * ratio, 0.1, 20);
  }

  protected override _routeThroughPanner(panner: PannerNode): void {
    this._sourceNode.disconnect();
    this._sourceNode.connect(panner);
    panner.connect(this._output);
  }

  protected override _routeDirect(): void {
    this._sourceNode.disconnect();
    this._sourceNode.connect(this._output);
  }

  protected override _teardownSource(): void {
    this._element.removeEventListener('ended', this._onEnded);
    this._clearUnlockHandler();
    this._element.pause();
    this._sourceNode.disconnect();
  }

  /**
   * Start element playback. If the `AudioContext` is still locked by the
   * browser's autoplay policy, defer the start until the first user gesture
   * unlocks it.
   */
  private _startPlayback(): void {
    if (isAudioContextReady()) {
      this._play();

      return;
    }

    this._unlockHandler = (): void => {
      this._clearUnlockHandler();

      if (!this._ended) {
        this._play();
      }
    };

    onAudioContextReady.add(this._unlockHandler);
  }

  /**
   * A `pause()` issued before the element's `play()` promise settles rejects
   * that promise with an `AbortError` - the expected outcome of starting a voice
   * paused, not a failure. Anything else still surfaces.
   */
  private _play(): void {
    // Wrapped: a test double or legacy element may return nothing from play().
    Promise.resolve(this._element.play()).catch((error: unknown) => {
      // A pause() or seek that interrupts the request aborts it; that is not a failure.
      if (error instanceof DOMException && error.name === 'AbortError') {
        return;
      }

      logger.warn('Audio stream playback was rejected; the voice was ended.', {
        source: 'AudioStream',
        ...(error instanceof Error && { error }),
      });
      this._finish();
    });
  }

  private _clearUnlockHandler(): void {
    if (this._unlockHandler !== null) {
      onAudioContextReady.remove(this._unlockHandler);
      this._unlockHandler = null;
    }
  }
}
