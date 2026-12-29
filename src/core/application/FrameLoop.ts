import { Clock } from '#core/Clock';
import { FixedTimestep } from '#core/FixedTimestep';
import type { FrameTime } from '#core/FrameTime';
import { type Seconds, seconds } from '#core/units';
import type { PlatformAdapter } from '#platform/PlatformAdapter';

/** Default fixed-timestep size in milliseconds (60 Hz). */
export const defaultFixedStepMs = 1000 / 60;
/**
 * Upper bound on the simulation delta a single frame may report. Debugger
 * pauses, device sleep/resume and severe scheduling gaps would otherwise
 * advance animation by the whole gap at once.
 */
export const maxDeltaMs = 100;

/** Number of recent frames the display-cadence estimate takes its minimum over. */
const displayFrameWindow = 60;
/** Estimate seeded and clamped to this range, in seconds: 240 Hz down to 30 Hz. */
const minDisplayFrameSeconds = 1 / 240;
const maxDisplayFrameSeconds = 1 / 30;
const defaultDisplayFrameSeconds = 1 / 60;

/** What one frame is given to work with, derived once at the top of the frame. */
export interface FrameTiming {
  /** Identity of this begun frame, used to attribute completed work across nested updates. */
  readonly frameIndex: number;
  /** Unclamped host time since the previous frame began. */
  readonly rawDeltaMs: number;
  /** `rawDeltaMs` capped at {@link maxDeltaMs} - the delta the simulation actually advances by. */
  readonly clampedDeltaMs: number;
  /** {@link FrameTiming.clampedDeltaMs} in seconds, as handed to every update recipient. */
  readonly frameDelta: Seconds;
  /** Fixed steps this frame owes, zero or more. */
  readonly fixedSteps: number;
}

/**
 * The frame loop's timekeeping and scheduling: the host frame request, the
 * three runtime clocks, the fixed-step accumulator, and the frame counter.
 *
 * It answers *when* a frame runs and *how long* it may advance. What happens
 * inside a frame belongs to the application that owns the scene graph, so the
 * frame body is the caller's - passed in as `tick` and driven from here.
 *
 * Every clock reads the host through the same {@link PlatformAdapter} as the
 * scheduling does, so a platform with a deterministic time source makes the
 * whole loop deterministic.
 */
export class FrameLoop {
  private readonly _startupClock: Clock;
  private readonly _activeClock: Clock;
  private readonly _frameClock: Clock;
  private readonly _fixed: FixedTimestep;
  private readonly _fixedSeconds: Seconds;
  private _handler: ((timestamp: number) => void) | null = null;
  private readonly _frameTime = { frameIndex: 0, rawDelta: seconds(0), delta: seconds(0), fixedDelta: seconds(0), fixedSteps: 0 };

  private _active = false;
  private _request: number | null = null;
  private _frameCount = 0;
  private _alpha = 0;
  /**
   * Host timestamp of the frame the loop most recently began. The frame delta
   * is the distance between two of these rather than two readings taken inside
   * the callback, so a frame that starts late does not also report a short
   * delta.
   */
  private _lastFrameTimestamp = 0;
  /**
   * Ring of the last {@link displayFrameWindow} raw frame deltas, in
   * milliseconds, whose minimum is the display-cadence estimate.
   */
  private readonly _rawDeltaWindow = new Float64Array(displayFrameWindow);
  private _rawDeltaCursor = 0;
  private _rawDeltaFilled = 0;
  private _displayFrameSeconds: Seconds = seconds(defaultDisplayFrameSeconds);
  private readonly _displayFrameOverride: Seconds | null;

  public constructor(
    private readonly _platform: PlatformAdapter,
    private readonly _tick: (timestamp: number) => void,
    fixedStepMs: number,
    displayFrameSeconds?: Seconds,
    private readonly _onScheduleFailure?: (error: unknown) => void,
  ) {
    this._displayFrameOverride = displayFrameSeconds ?? null;

    if (displayFrameSeconds !== undefined) {
      this._displayFrameSeconds = displayFrameSeconds;
    }

    this._startupClock = new Clock(false, _platform);
    this._activeClock = new Clock(false, _platform);
    this._frameClock = new Clock(false, _platform);
    this._fixed = new FixedTimestep(fixedStepMs, FixedTimestep.deriveMaxSteps(maxDeltaMs, fixedStepMs));
    this._fixedSeconds = seconds(fixedStepMs / 1000);
    this._frameTime.fixedDelta = this._fixedSeconds;
  }

  /** Whether the loop is live - a strict superset of the application being in its running state. */
  public get active(): boolean {
    return this._active;
  }

  /** Frames completed since construction, counted only while the loop is live. */
  public get frameCount(): number {
    return this._frameCount;
  }

  /** Stable timing view of the latest begun frame, forwarded by Application. */
  public get frameTime(): FrameTime {
    return this._frameTime;
  }

  /** Interpolation factor `[0, 1)` as of the last frame that reached its fixed steps. */
  public get alpha(): number {
    return this._alpha;
  }

  /** Fixed-step size in milliseconds, as configured. */
  public get stepMs(): number {
    return this._fixed.stepMs;
  }

  /** Fixed-step size as handed to every fixed-update recipient. */
  public get stepSeconds(): Seconds {
    return this._fixedSeconds;
  }

  /**
   * Estimated duration of one display frame, and therefore the target a frame
   * has to stay inside to hold cadence.
   *
   * There is no platform API for the refresh rate, but `requestAnimationFrame`
   * is vsync-locked, so raw frame deltas are multiples of the refresh interval
   * and the minimum over a rolling window is the interval itself. A minimum
   * rather than a median because vsync cannot be undercut: an overshooting
   * frame lengthens the deltas and would drag a median up with it, feeding
   * back on itself.
   *
   * Seeded at 1/60 s until the window has filled and clamped to
   * `[1/240, 1/30]` s. An explicit application setting replaces the estimate
   * outright.
   */
  public get displayFrameSeconds(): Seconds {
    return this._displayFrameSeconds;
  }

  public get startupSeconds(): Seconds {
    return this._startupClock.elapsedSeconds;
  }

  public get activeSeconds(): Seconds {
    return this._activeClock.elapsedSeconds;
  }

  public get frameSeconds(): Seconds {
    return this._frameClock.elapsedSeconds;
  }

  /** Begin measuring startup time. Separate from construction, which happens well before the application is built. */
  public startStartupClock(): void {
    this._startupClock.start();
  }

  /**
   * Go live: schedule the first frame and reset every clock the frame body
   * depends on, so every call site that can start the loop does so
   * identically.
   */
  public start(): void {
    if (this._active) {
      return;
    }

    const handler = this._createHandler();
    this._handler = handler;
    this._active = true;
    this._schedule(handler);

    if (!this._active || this._handler !== handler) {
      return;
    }

    this._lastFrameTimestamp = this._platform.now();
    this._frameClock.restart();
    this._fixed.reset();
    this._activeClock.start();
  }

  private _schedule(handler: (timestamp: number) => void, successor = false): void {
    this._request = null;
    let request: number;

    try {
      request = this._platform.requestFrame(handler);
    } catch (error) {
      if (this._handler === handler && this._active) {
        this._handler = null;

        // Initial failures propagate to startup. A successor has no waiting
        // caller, so its owner must retire the live frame and navigation.
        if (successor) {
          this._onScheduleFailure?.(error);
        }

        if (this._handler === null) {
          this.stop();
        }
      }

      throw error;
    }

    // A custom scheduler may stop or replace the run before returning its handle.
    if (this._active && this._handler === handler) {
      this._request = request;
    } else {
      this._platform.cancelFrame(request);
    }
  }

  private _createHandler(): (timestamp: number) => void {
    // One callback per run. A cancelled request can arrive after a restart,
    // and the tick itself can stop and restart the loop.
    const handler = (timestamp: number): void => {
      if (this._handler !== handler) {
        return;
      }

      this._tick(timestamp);

      if (this._active && this._handler === handler) {
        this._schedule(handler, true);
      }
    };

    return handler;
  }

  /**
   * Halt the loop: cancel the pending frame request and stop the active and
   * frame clocks. Returns whether this call is the one that halted it, so a
   * caller can hang work that must happen exactly once - such as settling
   * whatever the loop was driving - off the transition rather than off the
   * state.
   */
  public stop(): boolean {
    if (!this._active) {
      return false;
    }

    this._active = false;

    try {
      if (this._request !== null) {
        this._platform.cancelFrame(this._request);
      }
    } finally {
      this._activeClock.stop();
      this._frameClock.stop();
    }

    return true;
  }

  /**
   * Take a frame's timing and advance the fixed-step accumulator by it.
   *
   * The returned step count is owed immediately: the accumulator has already
   * been debited, so a caller that skips the steps loses them.
   */
  public beginFrame(timestamp: number): FrameTiming {
    const rawDeltaMs = Math.max(0, timestamp - this._lastFrameTimestamp);

    this._lastFrameTimestamp = timestamp;

    // Separate domain from the delta above: this one is the in-frame stopwatch
    // behind `frameSeconds`, restarted at the top of the frame so a reader
    // inside the frame body sees how long the frame has been running rather
    // than how long the previous one took.
    this._frameClock.restart();

    this._recordRawDelta(rawDeltaMs);

    const clampedDeltaMs = Math.min(rawDeltaMs, maxDeltaMs);
    const frameDelta = seconds(clampedDeltaMs / 1000);

    this._frameTime.frameIndex++;
    this._frameTime.rawDelta = seconds(rawDeltaMs / 1000);
    this._frameTime.delta = frameDelta;
    this._frameTime.fixedSteps = 0;

    return {
      frameIndex: this._frameTime.frameIndex,
      rawDeltaMs,
      clampedDeltaMs,
      frameDelta,
      fixedSteps: this._fixed.advance(clampedDeltaMs),
    };
  }

  /** Record a fixed dispatch only after every recipient returned successfully. */
  public completeFixedStep(frameIndex: number): void {
    // A recipient can synchronously call Application.update(). The live view
    // then belongs to that newer frame, not to the older caller unwinding.
    if (this._frameTime.frameIndex === frameIndex) {
      this._frameTime.fixedSteps++;
    }
  }

  /**
   * Publish the interpolation factor for {@link FrameLoop.alpha}.
   *
   * Deliberately not folded into {@link FrameLoop.beginFrame}, even
   * though the accumulator no longer moves after it: the caller invokes this
   * once its fixed steps have actually run, so a frame that throws part-way
   * through them leaves the previous frame's factor standing rather than
   * publishing one for steps that never completed. A skipped frame keeps it
   * for the same reason.
   */
  public captureAlpha(): void {
    this._alpha = this._fixed.alpha;
  }

  /**
   * Drop a frame without running it, holding the delta at zero for the next
   * one: the timestamp is adopted and the accumulator cleared, so resuming
   * after a long pause does not advance the simulation by the whole pause.
   */
  public skipFrame(timestamp: number): void {
    this._lastFrameTimestamp = timestamp;
    this._frameClock.restart();
    this._fixed.reset();
  }

  /** Close out a frame. Counted only while the loop is live, so a manual tick does not inflate the count. */
  public endFrame(): void {
    if (this._active) {
      this._frameCount++;
    }
  }

  /**
   * Fold one raw delta into the cadence window and republish the estimate.
   *
   * A zero delta is dropped rather than recorded: two frames sharing a
   * timestamp - a manual `update()` next to a live loop, or a platform whose
   * clock has not moved - would otherwise pin the minimum at zero for the rest
   * of the window and force every later reading up to the clamp floor.
   */
  private _recordRawDelta(rawDeltaMs: number): void {
    if (this._displayFrameOverride !== null || rawDeltaMs <= 0) {
      return;
    }

    this._rawDeltaWindow[this._rawDeltaCursor] = rawDeltaMs;
    this._rawDeltaCursor = (this._rawDeltaCursor + 1) % displayFrameWindow;

    if (this._rawDeltaFilled < displayFrameWindow) {
      this._rawDeltaFilled++;

      // Until the window has filled, the seed stands: a minimum over two or
      // three frames is not yet a cadence, and a single early short frame
      // would otherwise set the target for the next second.
      if (this._rawDeltaFilled < displayFrameWindow) {
        return;
      }
    }

    let minimum = this._rawDeltaWindow[0]!;

    for (let i = 1; i < displayFrameWindow; i++) {
      const candidate = this._rawDeltaWindow[i]!;

      if (candidate < minimum) {
        minimum = candidate;
      }
    }

    this._displayFrameSeconds = seconds(Math.min(Math.max(minimum / 1000, minDisplayFrameSeconds), maxDisplayFrameSeconds));
  }

  public destroy(): void {
    this._handler = null;
    this.stop();
    this._startupClock.destroy();
    this._activeClock.destroy();
    this._frameClock.destroy();
  }
}
