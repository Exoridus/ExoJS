import type { Seconds } from './units';

/**
 * Readonly timing view of the latest begun {@link Application} frame.
 * The application updates the same view in place; copy its fields to keep
 * history. Hidden or inactive updates that skip the frame leave it unchanged.
 */
export interface FrameTime {
  /** Begun frame count, starting at one. Zero before the first active frame. */
  readonly frameIndex: number;
  /** Uncapped elapsed host-frame time in seconds, available before preFrame. */
  readonly rawDelta: Seconds;
  /** Capped delta delivered to frame-update recipients, in seconds. */
  readonly delta: Seconds;
  /** Configured fixed-step duration, in seconds, available before the first frame. */
  readonly fixedDelta: Seconds;
  /**
   * Fully completed fixed dispatches in this frame. Zero in preFrame; during
   * a fixed callback it excludes that in-progress step. After the fixed loop
   * it is the executed total. A throwing step is not counted. If a callback
   * synchronously begins another frame, this view belongs to that newer frame;
   * completions from the older frame cannot increase its count.
   */
  readonly fixedSteps: number;
}
