/**
 * Fixed-timestep accumulator (Gaffer's "Fix Your Timestep"). Converts the
 * variable per-frame delta into a whole number of fixed-size steps, carrying the
 * sub-step remainder across frames as an interpolation {@link FixedTimestep.alpha}.
 *
 * Pure timing logic - no scene or signal coupling - so the loop can drive it and
 * tests can exercise the step/alpha maths directly. The {@link maxSteps} cap is
 * the spiral-of-death guard: when a frame is so long it would need more than
 * `maxSteps` catch-up steps, the surplus whole-step backlog is dropped rather
 * than accumulated (which would make the next frame even longer).
 *
 * @internal
 */
export class FixedTimestep {
  private _accumulatorMs = 0;

  public constructor(
    private readonly _stepMs: number,
    private readonly _maxSteps: number,
  ) {
    if (!(_stepMs > 0) || !Number.isFinite(_stepMs)) {
      throw new RangeError(`FixedTimestep: step must be a positive finite number of ms, received ${_stepMs}.`);
    }
  }

  /** The fixed step size in milliseconds. */
  public get stepMs(): number {
    return this._stepMs;
  }

  /**
   * Derives a `maxSteps` cap from a frame-delta clamp so the spiral-of-death
   * guard scales with the configured step size instead of a fixed step count.
   * Always at least 1, so even a delta clamp smaller than one step still runs.
   */
  public static deriveMaxSteps(maxDeltaMs: number, stepMs: number): number {
    return Math.max(1, Math.ceil(maxDeltaMs / stepMs));
  }

  /** Leftover fraction `[0, 1)` of a step - the render interpolation factor. */
  public get alpha(): number {
    return this._accumulatorMs / this._stepMs;
  }

  /** Add a frame's elapsed time and return how many fixed steps to run now (capped at `maxSteps`). */
  public advance(frameDeltaMs: number): number {
    if (!Number.isFinite(frameDeltaMs) || frameDeltaMs <= 0) {
      return 0;
    }

    const total = this._accumulatorMs + frameDeltaMs;
    const step = this._stepMs;
    // Use the same tick tolerance for the cap and the fractional remainder.
    // Repeated subtraction can leave almost a full discarded tick in alpha.
    const due = Math.floor(total / step + 1e-9);
    const steps = Math.min(due, this._maxSteps);

    if (due > steps) {
      const remainder = total % step;
      this._accumulatorMs = remainder >= step * (1 - 1e-9) ? 0 : remainder;
    } else {
      this._accumulatorMs = Math.max(0, total - steps * step);
    }

    return steps;
  }

  /** Clear the accumulator (e.g. on start/resume so a paused gap is not caught up). */
  public reset(): void {
    this._accumulatorMs = 0;
  }
}
