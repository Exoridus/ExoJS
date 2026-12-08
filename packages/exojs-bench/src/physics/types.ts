import type { BaseProvenance, HostInfo, LibraryProvenance, PrereleaseStamp, RenderingBrowser } from '../shared/provenance';
import type { PhysicsClockReport } from './page/contract';
import type { PhysicsCellResult } from './PhysicsAdapter';

export interface PhysicsProvenance extends BaseProvenance {
  /** Browser engine the step times were measured in. */
  readonly browser: RenderingBrowser;
  /** Browser build the step times were measured in, as the browser reported it. */
  readonly browserVersion: string;
  /** CPU host that drove the browser. */
  readonly host: HostInfo;
  /** Whether the platform is a pre-release build, and what that rests on. */
  readonly prerelease: PrereleaseStamp;
  /** Fixed physics timestep (seconds) each timed `step` advanced. */
  readonly fixedDelta: number;
  /**
   * What the page's clock could resolve, and whether it reached a
   * cross-origin-isolated context.
   *
   * The fastest cells in this matrix step in single-digit microseconds, within
   * an order of magnitude of the browser's `performance.now()` grid, so the
   * resolution is part of what a step-time median means. It is also what the
   * per-cell `stepsPerSample` was derived from.
   */
  readonly clock: PhysicsClockReport;
  /** Disclosed caveats about how these numbers were produced. */
  readonly caveats: readonly string[];
}

/** Full outcome of a physics matrix run: provenance, arm-version provenance, and every cell result. */
export interface PhysicsMatrixOutcome {
  /** The single provenance stamp for the run (one browser session, one host). */
  readonly provenance: PhysicsProvenance;
  /** Version + resolution provenance for each physics engine arm. */
  readonly libraries: readonly LibraryProvenance[];
  /** One result per matrix cell, in completion order. */
  readonly results: readonly PhysicsCellResult[];
}
