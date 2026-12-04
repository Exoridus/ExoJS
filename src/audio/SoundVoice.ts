import { invariant } from '#core/dev';
import { clamp } from '#math/utils';

import { BaseVoice, type BaseVoiceInit } from './BaseVoice';
import type { Loopable, Pausable, RatePitched, Seekable } from './Playable';

const RATE_TIME_CONSTANT = 0.01;
// Every finite float32 target curve has rounded to its target by this point,
// including zero/subnormal targets. Native engines may converge earlier;
// this bounds bookkeeping without retaining an automation event history.
const RATE_SETTLE_SECONDS = 2;

/** Integrates the k-rate samples consumed by one native buffer source. */
class SoundPlaybackClock {
  private readonly _quantum: number;
  private _at = 0;
  private _startsAt = 0;
  private _position = 0;
  private _rate = 1;
  private _rateTarget = 1;
  private _detune = 0;
  private _detuneTarget = 0;
  private _sampledSpeed = 1;

  public constructor(context: AudioContext) {
    // ExoJS creates default contexts (128 frames). Newer implementations also
    // expose the actual quantum size; account for it when available.
    const exposed = (context as AudioContext & { readonly renderQuantumSize?: number }).renderQuantumSize;
    const frames = exposed !== undefined && Number.isFinite(exposed) && exposed > 0 ? exposed : 128;

    this._quantum = frames / context.sampleRate;

    invariant(Number.isFinite(this._quantum) && this._quantum > 0, 'SoundVoice requires a finite, positive audio render quantum.');
  }

  public reset(now: number, position: number, rate: number, detune: number, startsAt: number): void {
    this._at = now;
    this._startsAt = startsAt;
    this._position = position;
    this._rate = this._rateTarget = Math.fround(rate);
    this._detune = this._detuneTarget = Math.fround(detune);
    this._sampledSpeed = this._targetSpeed;
  }

  public automationTime(now: number): number {
    // A scheduled source first consumes k-rate parameters in its onset block.
    // Stamp both native targets and bookkeeping there instead of depending on
    // the browser's handling of automation submitted before first processing.
    return Math.max(now, this._blockAt(this._startsAt));
  }

  public setRate(now: number, target: number): void {
    this.read(now);
    this._rateTarget = Math.fround(target);
  }

  public setDetune(now: number, target: number): void {
    this.read(now);
    this._detuneTarget = Math.fround(target);
  }

  public read(now: number): number {
    if (now <= this._at) {
      return this._position;
    }

    const next = this._blockAt(this._at) + this._quantum;

    // A write inside a synthetic/rounded partial block cannot change the
    // value the native source already sampled at that block's beginning.
    // Parameter sampling begins in the onset block, but source position only
    // advances from the exact deadline, which can fall inside that block.
    this._position += Math.max(0, Math.min(now, next) - Math.max(this._at, this._startsAt)) * this._sampledSpeed;

    let cursor = next;
    const limit = Math.min(now, this._at + RATE_SETTLE_SECONDS);

    if (!this._steady) {
      for (let i = 0, count = Math.ceil(RATE_SETTLE_SECONDS / this._quantum) + 1; cursor < limit && i < count; i++) {
        const end = Math.min(now, cursor + this._quantum);

        this._position += Math.max(0, end - Math.max(cursor, this._startsAt)) * this._speedAt(cursor);
        cursor = end;
      }
    }

    if (cursor < now) {
      this._position += Math.max(0, now - Math.max(cursor, this._startsAt)) * this._targetSpeed;
    }

    const last = this._blockAt(now);

    if (last >= this._at) {
      this._sampledSpeed = this._speedAt(last);
    }

    const decay = Math.exp(-(now - this._at) / RATE_TIME_CONSTANT);

    this._rate = this._rateTarget + (this._rate - this._rateTarget) * decay;
    this._detune = this._detuneTarget + (this._detune - this._detuneTarget) * decay;
    this._at = now;

    return this._position;
  }

  public remaining(now: number, end: number): number {
    let left = Math.max(0, end - this.read(now));
    const start = Math.max(now, this._startsAt);
    const delay = start - now;

    if (left === 0) {
      return delay;
    }

    const block = this._blockAt(start);
    let cursor = block + this._quantum;
    const first = cursor - start;
    const firstSpeed = block <= this._at ? this._sampledSpeed : this._speedAt(block);

    if (left <= first * firstSpeed) {
      return delay + left / firstSpeed;
    }

    left -= first * firstSpeed;

    if (!this._steady) {
      for (let i = 0, count = Math.ceil(RATE_SETTLE_SECONDS / this._quantum) + 1; i < count; i++) {
        // A waiting source's target anchor can still be in the future.
        if (cursor - this._at >= RATE_SETTLE_SECONDS) {
          break;
        }

        const speed = this._speedAt(cursor);

        if (left <= this._quantum * speed) {
          return cursor - now + left / speed;
        }

        left -= this._quantum * speed;
        cursor += this._quantum;
      }
    }

    return cursor - now + left / this._targetSpeed;
  }

  private get _steady(): boolean {
    return Math.fround(this._rate) === this._rateTarget && Math.fround(this._detune) === this._detuneTarget;
  }

  private get _targetSpeed(): number {
    return this._rateTarget * 2 ** (this._detuneTarget / 1200);
  }

  private _speedAt(time: number): number {
    const decay = Math.exp(-(time - this._at) / RATE_TIME_CONSTANT);
    const rate = Math.fround(this._rateTarget + (this._rate - this._rateTarget) * decay);
    const detune = Math.fround(this._detuneTarget + (this._detune - this._detuneTarget) * decay);

    return rate * 2 ** (detune / 1200);
  }

  private _blockAt(time: number): number {
    // currentTime comes from frame/sampleRate division. Repair only its
    // floating-point boundary noise, not meaningful fractional-block time.
    const block = time / this._quantum;

    return Math.floor(block + Number.EPSILON * Math.max(1, block) * 4) * this._quantum;
  }
}

/** Playback window within the buffer for a {@link SoundVoice}. */
export interface SoundVoiceWindow {
  /** Buffer offset (seconds) where this voice's span begins - 0 for a full sound, `clip.start` for a sprite. */
  base: number;
  /** Buffer offset (seconds) where playback ends - buffer duration for a full sound, `clip.end` for a sprite. */
  end: number;
  /** Loop window start (seconds). */
  loopStart: number;
  /** Loop window end (seconds). */
  loopEnd: number;
}

/** Construction parameters for {@link SoundVoice}. */
export interface SoundVoiceInit extends BaseVoiceInit {
  buffer: AudioBuffer;
  loop: boolean;
  playbackRate: number;
  detune: number;
  /** Buffer offset (seconds) to start playback at. */
  offset: number;
  /** Absolute AudioContext start time (seconds). Omit to start immediately. */
  startAt?: number;
  /** @internal Recheck the requested deadline when prepared playback actually starts. */
  skipLate?: boolean;
  window: SoundVoiceWindow;
}

/**
 * Active playback handle for one {@link Sound} play call, backed by a single
 * `AudioBufferSourceNode`. Each `AudioSystem.play(sound)` creates an
 * independent SoundVoice; concurrent plays each get their own.
 *
 * Mixes in {@link Seekable}, {@link Loopable} and {@link Pausable} - all three
 * recreate the buffer source at the current position, since a source can be
 * neither repositioned, re-bounded, nor halted-and-restarted in place - plus
 * {@link RatePitched} and (via {@link BaseVoice}) {@link Spatializable}.
 *
 * **Pause is a stop-and-restart, not a freeze.** `pause()` reads the playhead
 * and throws the source away; `resume()` starts a fresh one at that offset. The
 * offset follows the source's sampled rate automation, but control/render
 * scheduling can differ by a render quantum. The restart is not phase-continuous: the new
 * source begins a new render quantum, so on sustained tonal material the seam
 * can be audible as a small click or phase step. Percussive and ambient
 * material hides it; a held pad may not.
 *
 * @internal
 */
export class SoundVoice extends BaseVoice implements Seekable, Loopable, RatePitched, Pausable {
  private readonly _buffer: AudioBuffer;
  private readonly _window: SoundVoiceWindow;
  private _source: AudioBufferSourceNode;
  private _loop: boolean;
  private _playbackRate: number;
  private _detune: number;
  private readonly _clock: SoundPlaybackClock;
  /** Effective native onset; replacements retain it until playback begins. */
  private _startAt = 0;
  /** Context delay retained by a caller pause or owner hold before onset. */
  private _remainingDelay = 0;
  /**
   * `true` while the voice is paused by its caller or held by its owner
   * (see {@link BaseVoice._setHeld}). Waiting for onset alone is not a halt. While
   * set there is NO live source: `_source` still points at the retired node so
   * the field can stay non-nullable, but nothing may be scheduled on it and
   * nothing may start a replacement until `resume()`.
   */
  private _halted = false;
  /** Buffer offset (absolute seconds) the paused playhead sits at. */
  private _pausedAt = 0;
  private readonly _preparedStartAt: number;
  private readonly _skipLate: boolean;

  public constructor(init: SoundVoiceInit) {
    super(init);

    this._buffer = init.buffer;
    this._window = init.window;
    this._loop = init.loop;
    this._playbackRate = init.playbackRate;
    this._detune = init.detune;
    this._clock = new SoundPlaybackClock(this._audioContext);
    this._preparedStartAt = init.startAt ?? 0;
    this._skipLate = init.skipLate ?? false;

    if (this._preparing) {
      this._source = this._audioContext.createBufferSource();
      this._halted = true;
      this._pausedAt = init.offset;
    } else {
      this._source = this._startSource(init.offset, init.startAt ?? 0);
    }
  }

  /** @internal The deadline is absolute even while effects are being prepared. */
  public override _startPrepared(): void {
    if (!this._preparing || this._ended) {
      return;
    }

    const now = this._audioContext.currentTime;

    if (this._skipLate && this._preparedStartAt < now) {
      this._finish();

      return;
    }

    this._remainingDelay = Math.max(0, this._preparedStartAt - now);
    this._source.disconnect();
    super._startPrepared();
  }

  // -------------------------------------------------------------------------
  // Seekable
  // -------------------------------------------------------------------------

  /** Playback span in seconds (`end - base` of the window). */
  public get duration(): number {
    return this._window.end - this._window.base;
  }

  public get time(): number {
    if (this._ended) {
      return 0;
    }

    // Paused: the context clock keeps running, the playhead does not.
    if (this._halted) {
      return clamp(this._pausedAt - this._window.base, 0, this.duration);
    }

    return this._timeAt(this._audioContext.currentTime);
  }

  public set time(value: number) {
    this.seek(value);
  }

  private _timeAt(now: number): number {
    const span = this.duration;
    let pos = this._clock.read(now) - this._window.base;

    if (this._loop && span > 0) {
      pos %= span;

      if (pos < 0) {
        pos += span;
      }
    }

    return clamp(pos, 0, span);
  }

  public seek(t: number): void {
    if (this._ended) {
      return;
    }

    const offset = this._window.base + clamp(t, 0, this.duration);

    // Paused: move the point playback will resume from. Starting a source here
    // would make a seek audibly un-pause the voice.
    if (this._halted) {
      this._pausedAt = offset;

      return;
    }

    this._restartSourceAt(offset);
  }

  // -------------------------------------------------------------------------
  // Pausable
  // -------------------------------------------------------------------------

  /**
   * Halt playback, keeping the playhead. A buffer source can be neither
   * repositioned nor stopped-and-restarted, so the running source is retired
   * outright - with its `onended` cleared first, so the teardown does not
   * finish the voice - and {@link SoundVoice.resume} starts a fresh one at the
   * remembered offset.
   *
   * The offset accounts for sampled automation, but control/render scheduling
   * can differ by a quantum. The restart is not phase-continuous: on
   * sustained tonal material the seam can be audible.
   *
   * A voice whose source has already played out ends here instead of pausing.
   */
  public pause(): void {
    if (this._ended) {
      return;
    }

    this._halt();

    // A voice that was already over ends instead of pausing.
    if (!this._ended) {
      this._pauseRequested = true;
    }
  }

  /**
   * Restart from the offset {@link SoundVoice.pause} kept. While the voice's
   * owner holds it (a paused scene), playback restarts once the hold is
   * released.
   */
  public resume(): void {
    if (this._ended) {
      return;
    }

    this._pauseRequested = false;

    if (!this._held && !this._preparing) {
      this._unhalt();
    }
  }

  public get paused(): boolean {
    return this._pauseRequested;
  }

  /**
   * Whether the voice is paused by its caller or held by its owner. What pool
   * eviction protects, since a held voice is as idle as a paused one. Merely
   * waiting for a future onset does not protect a voice from eviction.
   * @internal
   */
  public get _isHalted(): boolean {
    return this._halted;
  }

  /**
   * Seconds of context time until the voice plays out, or `Infinity` while
   * it loops. Follows the current playhead, playback rate and detune; a
   * halted voice reports the time it would need once resumed.
   * @internal
   */
  public get _remainingTime(): number {
    if (this._loop) {
      return Infinity;
    }

    // A fresh source discards automation and Doppler when it resumes.
    return this._halted
      ? this._remainingDelay + (this.duration - this.time) / this._speed
      : this._clock.remaining(this._audioContext.currentTime, this._window.end);
  }

  /** Playhead speed in buffer seconds per context second. */
  private get _speed(): number {
    return Math.fround(this._playbackRate) * 2 ** (Math.fround(this._detune) / 1200);
  }

  protected override _applyHold(): void {
    if (this._held || this._preparing) {
      this._halt();
    } else if (!this._pauseRequested) {
      this._unhalt();
    }
  }

  private _halt(): void {
    if (this._ended || this._halted) {
      return;
    }

    // Sample once: the audio render thread can advance currentTime between
    // reads. End detection and the saved offset must describe one playhead.
    const now = this._audioContext.currentTime;
    const position = this._timeAt(now);
    const delay = Math.max(0, this._startAt - now);

    // `onended` is an asynchronous task in a real browser, so a source can be
    // past its window end while the callback is still in flight. Retiring it
    // clears that callback, so pausing here would strand the voice as
    // permanently paused-but-not-ended: holding its pool slot, its entry in the
    // system's voice registry, and its owner's hold, with nothing left that
    // could ever finish it. It is over - end it properly.
    if (!this._loop && delay === 0 && position >= this.duration) {
      this._finish();

      return;
    }

    this._pausedAt = this._window.base + position;
    this._remainingDelay = delay;
    this._halted = true;
    this._retireSource();
  }

  private _unhalt(): void {
    if (this._ended || this._preparing || !this._halted) {
      return;
    }

    const now = this._audioContext.currentTime;
    const when = this._remainingDelay > 0 ? now + this._remainingDelay : 0;

    this._halted = false;
    this._remainingDelay = 0;
    this._source = this._startSource(this._pausedAt, when, now);
  }

  // -------------------------------------------------------------------------
  // Loopable
  // -------------------------------------------------------------------------

  public get loop(): boolean {
    return this._loop;
  }

  public set loop(value: boolean) {
    // Paused too: there is no live source to re-bound, and `_startSource`
    // reads `_loop` when `resume()` builds the replacement, so recording the
    // flag is all that is needed - and all that is allowed.
    if (this._loop === value || this._ended || this._halted) {
      this._loop = value;

      return;
    }

    // Read the playhead before the flag flips - `time` wraps modulo the span
    // while looping, and the value needed below is the pre-change position.
    const now = this._audioContext.currentTime;
    const position = this._timeAt(now);

    this._loop = value;

    // The clip window is an invariant of the voice, not a property of the loop
    // flag - and a buffer source can be neither repositioned nor re-bounded in
    // place, so flipping `loop` on the live source is not enough in either
    // direction:
    //
    // - A non-looping start is capped by `start()`'s `duration`, which the
    //   spec measures over all played content "including any whole or partial
    //   loop iterations". Enabling loop would not lift that cap; the source
    //   would still end at the clip end and finish the voice.
    // - A looping start carries no cap at all. Disabling loop would let the
    //   source run on to the end of the whole buffer and bleed into whatever
    //   sprite comes next in the atlas.
    //
    // Rebuilding at the current position settles both: the fresh source gets
    // exactly the bound the new mode calls for, expressed in buffer time and
    // therefore immune to later rate changes and to the per-frame Doppler
    // modulation, and the restart rebases the playhead so `time` keeps
    // reporting correctly across the switch.
    this._restartSourceAt(this._window.base + position, now);
  }

  // -------------------------------------------------------------------------
  // RatePitched
  // -------------------------------------------------------------------------

  public get playbackRate(): number {
    return this._playbackRate;
  }

  public set playbackRate(value: number) {
    const rate = clamp(value, 0.1, 20);

    // Paused: no live param to ramp, and no playhead to re-base (`time` is
    // frozen). The resumed source picks the rate up from `_startSource`.
    if (this._playbackRate === rate || this._ended || this._halted) {
      this._playbackRate = rate;

      return;
    }

    this._playbackRate = rate;

    const now = this._clock.automationTime(this._audioContext.currentTime);

    this._source.playbackRate.setTargetAtTime(rate, now, RATE_TIME_CONSTANT);
    this._clock.setRate(now, rate);
  }

  public get detune(): number {
    return this._detune;
  }

  public set detune(value: number) {
    this._detune = value;

    if (!this._ended && !this._halted) {
      const now = this._clock.automationTime(this._audioContext.currentTime);

      this._source.detune.setTargetAtTime(value, now, RATE_TIME_CONSTANT);
      this._clock.setDetune(now, value);
    }
  }

  // -------------------------------------------------------------------------
  // BaseVoice hooks
  // -------------------------------------------------------------------------

  protected override _applyDopplerRate(ratio: number): void {
    // Paused: the per-frame spatial tick still runs (the voice is not ended and
    // stays registered), but there is no live rate param to modulate. The
    // ratio is recomputed on the next tick after resume anyway.
    if (this._ended || this._halted) {
      return;
    }

    const now = this._clock.automationTime(this._audioContext.currentTime);
    const target = this._playbackRate * ratio;

    this._source.playbackRate.setTargetAtTime(target, now, RATE_TIME_CONSTANT);
    this._clock.setRate(now, target);
  }

  protected override _routeThroughPanner(panner: PannerNode): void {
    this._source.disconnect();
    this._source.connect(panner);
    panner.connect(this._output);
  }

  protected override _routeDirect(): void {
    this._source.disconnect();
    this._source.connect(this._output);
  }

  protected override _teardownSource(): void {
    this._retireSource();
  }

  /**
   * Stop and disconnect the current buffer source, clearing its `onended`
   * first so retiring it never finishes the voice. Idempotent: an already
   * stopped or already disconnected node is fine, which is what lets
   * {@link SoundVoice.pause} and a later `_finish()` both call it.
   */
  private _retireSource(): void {
    this._source.onended = null;

    try {
      this._source.stop(0);
    } catch {
      // already stopped
    }

    this._source.disconnect();
  }

  /**
   * Retire the running buffer source and start a fresh one at `offset`
   * (absolute buffer seconds), rebasing the playhead bookkeeping. Buffer
   * sources can be neither repositioned nor re-bounded in place, so this is
   * the only way to change where playback sits or where it must end.
   */
  private _restartSourceAt(offset: number, now = this._audioContext.currentTime): void {
    const when = this._startAt > now ? this._startAt : 0;
    this._retireSource();

    this._source = this._startSource(offset, when, now);
  }

  /** Create, connect, and start a buffer source at `offset` seconds. */
  private _startSource(offset: number, when: number, now = this._audioContext.currentTime): AudioBufferSourceNode {
    const ctx = this._audioContext;
    const source = ctx.createBufferSource();
    source.buffer = this._buffer;
    source.loop = this._loop;
    source.playbackRate.value = this._playbackRate;
    source.detune.value = this._detune;

    // Always stamped, not only for a looping start: the loop window belongs to
    // the voice's clip, so enabling loop later must not have to reconstruct it
    // from state the source no longer carries.
    source.loopStart = this._window.loopStart;
    source.loopEnd = this._window.loopEnd;

    source.connect(this._panner ?? this._output);

    source.onended = (): void => {
      if (this._source === source && !this._halted) {
        this._finish();
      }
    };

    this._startAt = Math.max(now, when);
    this._clock.reset(now, offset, this._playbackRate, this._detune, this._startAt);

    if (this._loop) {
      source.start(when, offset);
    } else {
      // Always capped, including when nothing is left to play: `seek()` clamps
      // inclusively, so an offset exactly at the window end must render silence
      // and end the voice rather than fall through to an uncapped start that
      // would spill into the rest of the atlas buffer.
      source.start(when, offset, Math.max(0, this._window.end - offset));
    }

    return source;
  }
}
