import type { Tween } from './Tween';
import type { TweenSystem } from './TweenSystem';
import { TweenState } from './types';

interface TweenStage {
  readonly type: 'tweens';
  readonly tweens: readonly Tween[];
}

interface DelayStage {
  readonly type: 'delay';
  readonly seconds: number;
}

type Stage = TweenStage | DelayStage;

/**
 * Lifecycle states of a {@link TweenSequencer}. Mirrors {@link TweenState}
 * semantics: starts `Idle`, becomes `Active` on {@link TweenSequencer.start},
 * and ends in `Complete` (all stages exhausted) or `Stopped` (cancelled via
 * {@link TweenSequencer.stop}). `Paused` is reachable from `Active` only.
 */
export enum TweenSequencerState {
  Idle = 'idle',
  Active = 'active',
  Paused = 'paused',
  Complete = 'complete',
  Stopped = 'stopped',
}

/**
 * Composes multiple {@link Tween} instances into a multi-stage animation.
 *
 * Each stage added via {@link TweenSequencer.then} plays after the previous
 * one finishes. Within a single stage, multiple tweens run simultaneously
 * (parallel); the stage advances when **all** of them complete.
 *
 * Delay stages inserted via {@link TweenSequencer.wait} create a timed pause
 * between stages without needing a dummy tween.
 *
 * The sequencer integrates with {@link TweenSystem} via
 * {@link TweenSystem.addTicker} so it is driven automatically each frame.
 * It can also be used stand-alone by calling {@link TweenSequencer.update}
 * manually - in that mode the sequencer also advances its child tweens.
 *
 * @example
 * ```ts
 * app.tweens.createSequencer()
 *   .then(fadeIn)
 *   .wait(0.5)
 *   .then([moveLeft, scaleUp])
 *   .then(fadeOut)
 *   .onComplete(() => console.log('done!'))
 *   .start();
 * ```
 * @stable
 */
export class TweenSequencer {
  private readonly _stages: Stage[] = [];
  private _state: TweenSequencerState = TweenSequencerState.Idle;
  private _system: TweenSystem | null;

  /** Index into `_stages` for the current pass (0-based). */
  private _currentStageIndex = 0;

  /** 1 = forward through stages, -1 = reversed (yoyo pass). */
  private _direction: 1 | -1 = 1;

  /** Remaining repeat cycles. -1 = infinite. */
  private _repeatCount = 0;
  /** The value configured by {@link TweenSequencer.repeat}. Preserved for restart. */
  private _repeatTotal = 0;
  private _yoyo = false;

  /** Accumulated seconds within the current delay stage. */
  private _delayElapsed = 0;

  private _onStartCb: (() => void) | null = null;
  private _onCompleteCb: (() => void) | null = null;
  private _startFired = false;
  private _revision = 0;

  public constructor(system?: TweenSystem) {
    this._system = system ?? null;
  }

  /**
   * Attach this sequencer to a system after construction - used by
   * `SceneTweens` to bind a cold (buffered) sequencer, constructed without
   * a system while its owning scope was dormant, once the scope becomes
   * `Active`. Mirrors {@link Tween._attachSystem}.
   * @internal
   */
  public _attachSystem(system: TweenSystem): void {
    this._system = system;
  }

  // ── State ────────────────────────────────────────────────────────────────

  /** Current lifecycle state of the sequencer. */
  public get state(): TweenSequencerState {
    return this._state;
  }

  /**
   * Playback progress in 0..1, advancing in discrete steps as each stage
   * completes in either direction; it resets to `0` when a repeat starts.
   * Equals `1` when the entire sequence has finished.
   */
  public get progress(): number {
    const n = this._stages.length;

    if (n === 0) {
      return 1;
    }

    return Math.min(this._currentStageIndex / n, 1);
  }

  // ── Builder ──────────────────────────────────────────────────────────────

  /**
   * Append a stage to the sequence.
   *
   * - **Single tween**: the stage plays that tween, then advances.
   * - **Array of tweens**: all start simultaneously; the stage advances when
   *   every tween in the array has completed.
   */
  public then(tween: Tween | Tween[]): this {
    const tweens = Array.isArray(tween) ? tween : [tween];
    this._stages.push({ type: 'tweens', tweens });

    return this;
  }

  /** Insert a fixed pause of `seconds` between stages. */
  public wait(seconds: number): this {
    this._stages.push({ type: 'delay', seconds });

    return this;
  }

  /**
   * Number of additional repeat cycles. -1 = infinite. Default 0 (plays once).
   *
   * `repeat(2)` plays the full sequence three times total (initial pass + 2
   * repeats).
   */
  public repeat(count: number): this {
    this._repeatTotal = count;

    return this;
  }

  /**
   * Reverse stage order on each repeat cycle. Only meaningful when combined
   * with {@link TweenSequencer.repeat}.
   */
  public yoyo(enabled = true): this {
    this._yoyo = enabled;

    return this;
  }

  /**
   * Register a callback fired once on the first {@link TweenSequencer.update}
   * call after {@link TweenSequencer.start}.
   */
  public onStart(cb: () => void): this {
    this._onStartCb = cb;

    return this;
  }

  /**
   * Register a callback fired when the sequence finishes naturally (all stages
   * and repeat cycles exhausted). Does NOT fire when stopped via
   * {@link TweenSequencer.stop}.
   */
  public onComplete(cb: () => void): this {
    this._onCompleteCb = cb;

    return this;
  }

  // ── Control ──────────────────────────────────────────────────────────────

  /**
   * Start (or restart) the sequence from stage 0. Resets all internal state
   * and re-registers with the system if one is attached.
   */
  public start(): this {
    this.stop();

    if (this._system !== null && !this._system._registerTicker(this)) {
      this._state = TweenSequencerState.Stopped;

      return this;
    }

    this._state = TweenSequencerState.Active;
    this._currentStageIndex = 0;
    this._direction = 1;
    this._repeatCount = this._repeatTotal;
    this._revision++;
    this._startFired = false;
    this._startCurrentStage();

    return this;
  }

  /**
   * Pause the sequence. Tweens in the current stage are also paused. The
   * elapsed timer in delay stages is frozen.
   */
  public pause(): this {
    if (this._state === TweenSequencerState.Active) {
      this._state = TweenSequencerState.Paused;
      this._pauseCurrentStageTweens();
    }

    return this;
  }

  /** Resume a paused sequence (and its current-stage tweens) from where they left off. */
  public resume(): this {
    if (this._state === TweenSequencerState.Paused) {
      this._state = TweenSequencerState.Active;
      this._resumeCurrentStageTweens();
    }

    return this;
  }

  /**
   * Stop the sequence without finishing. Active tweens are stopped.
   * {@link TweenSequencer.onComplete} does NOT fire. The sequencer is removed
   * from its system if one is assigned.
   */
  public stop(): this {
    if (this._state === TweenSequencerState.Active || this._state === TweenSequencerState.Paused) {
      this._state = TweenSequencerState.Stopped;
      this._stopCurrentStageTweens();
      this._system?.removeTicker(this);
    }

    return this;
  }

  // ── Ticker ───────────────────────────────────────────────────────────────

  /**
   * Advance the sequencer by `deltaSeconds`. Called automatically by the
   * attached {@link TweenSystem} each frame. When used stand-alone (no
   * system), call this manually and child tweens will also be advanced.
   */
  public update(deltaSeconds: number): void {
    if (this._state !== TweenSequencerState.Active) {
      return;
    }

    const revision = this._revision;

    if (!this._startFired) {
      this._startFired = true;
      this._onStartCb?.();

      if (!this._isActive(revision)) {
        return;
      }
    }

    if (this._stages.length === 0) {
      this._finish();

      return;
    }

    const stageIndex = this._getActualStageIndex();
    const stage = this._stages[stageIndex];

    if (stage === undefined) {
      return;
    }

    if (stage.type === 'delay') {
      this._delayElapsed += deltaSeconds;

      if (this._delayElapsed >= stage.seconds) {
        // The time past the stage's own duration belongs to the next stage.
        // Dropping it costs up to one frame per stage, which a repeated
        // sequence accumulates - `Tween.update` carries the same overshoot
        // into its next repeat cycle for the same reason.
        this._advanceStage(this._delayElapsed - stage.seconds);
      }
    } else {
      // In stand-alone mode (no system), the sequencer ticks tweens itself.
      if (this._system === null) {
        for (const tween of stage.tweens) {
          if (tween.state === TweenState.Active) {
            tween.update(deltaSeconds);

            if (!this._isActive(revision)) {
              return;
            }
          }
        }
      }

      // Advance as soon as every tween in this stage has settled.
      const allDone = stage.tweens.every(t => t.state === TweenState.Complete || t.state === TweenState.Stopped);

      if (allDone) {
        this._advanceStage();
      }
    }
  }

  // ── Private helpers ──────────────────────────────────────────────────────

  /**
   * Map the logical `_currentStageIndex` to the real index in `_stages`,
   * accounting for yoyo reversal.
   */
  private _isActive(revision: number): boolean {
    return this._revision === revision && this._state === TweenSequencerState.Active;
  }

  private _getActualStageIndex(): number {
    if (this._direction === 1) {
      return this._currentStageIndex;
    }

    return this._stages.length - 1 - this._currentStageIndex;
  }

  /**
   * @param carrySeconds - Overshoot handed over from the stage that just
   *   finished. Only a delay stage can absorb it, and never more than its own
   *   duration, so one update advances at most one stage - the bound
   *   `Tween.update` puts on a carried repeat cycle.
   */
  private _startCurrentStage(carrySeconds = 0): void {
    const stageIndex = this._getActualStageIndex();
    const stage = this._stages[stageIndex];

    if (stage === undefined) {
      return;
    }

    this._delayElapsed = stage.type === 'delay' ? Math.min(carrySeconds, stage.seconds) : 0;

    if (stage.type === 'tweens') {
      for (const tween of stage.tweens) {
        if (this._system !== null) {
          // Bind only - a stage tween may have been built stand-alone and know
          // no system yet. The `start()` below is what enters it into the
          // update list, so the system ticks it each frame.
          tween._attachSystem(this._system);
        }

        tween.play();
      }
    }
    // Delay stages need only the elapsed counter reset (done above).
  }

  private _advanceStage(carrySeconds = 0): void {
    this._currentStageIndex++;

    if (this._currentStageIndex >= this._stages.length) {
      // All stages in this pass are done.
      const hasMoreRepeats = this._repeatCount === -1 || this._repeatCount > 0;

      if (hasMoreRepeats) {
        if (this._repeatCount !== -1) {
          this._repeatCount--;
        }

        if (this._yoyo) {
          this._direction = this._direction === 1 ? -1 : 1;
        }

        this._currentStageIndex = 0;
        this._startCurrentStage(carrySeconds);
      } else {
        this._finish();
      }
    } else {
      this._startCurrentStage(carrySeconds);
    }
  }

  private _finish(): void {
    this._state = TweenSequencerState.Complete;
    this._system?.removeTicker(this);
    this._onCompleteCb?.();
  }

  private _getCurrentStageTweens(): readonly Tween[] {
    if (this._stages.length === 0) {
      return [];
    }

    const stageIndex = this._getActualStageIndex();
    const stage = this._stages[stageIndex];

    if (stage?.type === 'tweens') {
      return stage.tweens;
    }

    return [];
  }

  private _pauseCurrentStageTweens(): void {
    for (const tween of this._getCurrentStageTweens()) {
      tween.pause();
    }
  }

  private _resumeCurrentStageTweens(): void {
    for (const tween of this._getCurrentStageTweens()) {
      tween.resume();
    }
  }

  private _stopCurrentStageTweens(): void {
    for (const tween of this._getCurrentStageTweens()) {
      tween.stop();
    }
  }
}
