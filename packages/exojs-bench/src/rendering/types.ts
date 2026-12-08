import type { ClockReport } from '../shared/clock';
import type { BaseProvenance, LibraryProvenance, PlatformVersionStamp, PrereleaseStamp, RenderingBrowser } from '../shared/provenance';
import type { Backend, CellResult, CellSpec } from './EngineAdapter';

export interface Provenance extends BaseProvenance {
  /** GPU/adapter identity string (`WEBGL_debug_renderer_info` unmasked renderer). */
  readonly adapter: string;
  /** Rendering backend this provenance describes. */
  readonly backend: Backend;
  /** Browser engine the run was measured in. */
  readonly browser: RenderingBrowser;
  /** Browser build the run was measured in, as the browser reported it. */
  readonly browserVersion: string;
  /** Operating system of the host that drove the browser (`os.platform()` + `os.release()`). */
  readonly os: string;
  /** The operating system's major version, and what established it. */
  readonly platformVersion: PlatformVersionStamp;
  /** Whether the platform is a pre-release build, and what that rests on. */
  readonly prerelease: PrereleaseStamp;
  /**
   * Browser launch flags used for the run. Empty under WebKit, which takes none
   * of the Chromium arguments and needs none: the harness page sizes its own
   * canvas backing store, so nothing depends on a pinned device scale factor.
   */
  readonly flags: readonly string[];
  /** Whether the browser ran headless. */
  readonly headless: boolean;
  /** True when the adapter is a software rasterizer - timings are then untrusted. */
  readonly software: boolean;
  /**
   * Set when the adapter identity could not be read. The run is not verified
   * hardware, so its timings carry the untrusted mark even though `software`
   * is false.
   */
  readonly adapterUnverified?: boolean;
  /** Observed renderer identities disagree, or a measured backend differs from the requested backend. */
  readonly adapterMismatch?: boolean;
  /**
   * The clock grid the run's FIRST session observed; `null` where no session
   * opened, and on a CPU profile, which probes no clock.
   *
   * Provenance only. A run opens one session per arm, so this describes the
   * conditions rather than qualifying any particular measurement; each cell
   * carries the grid of the session that actually timed it.
   */
  readonly clock: ClockReport | null;
  /**
   * Resolved WebGPU sprite-batch texture-slot tier for this run's adapter (8 /
   * 16 / 32), or `undefined` for the WebGL2 backend (whose batcher uses a fixed
   * 16-slot ceiling, not this negotiated tier). Slot-sensitive archetypes (e.g.
   * `batch-breaking`) measure a different code path depending on this tier, so
   * stamping it here makes a future ceiling change visible in the data instead
   * of silently invalidating those archetypes across machines.
   */
  readonly slotTier?: number;
}

export interface MatrixOutcome {
  /** One provenance stamp per backend exercised. */
  readonly provenance: Provenance[];
  /** Version + resolution provenance for each committed competitor library arm. */
  readonly libraries: LibraryProvenance[];
  /** One result per matrix cell, in completion order. */
  readonly results: CellResult[];
}

/** One aggregated row of a CPU profile: a source location and the self time attributed to it. */
export interface ProfileRow {
  /** Function name as the V8 sampler reported it (empty for top-level/anonymous frames). */
  readonly functionName: string;
  /** Source URL the frame came from, trimmed to a repository-relative path where possible. */
  readonly source: string;
  /** Self time in milliseconds, summed over every sampler node with this (function, source, line). */
  readonly selfMs: number;
  /** Share of the whole profile's self time, in percent. */
  readonly selfPercent: number;
}

/** Result of one CPU-profiling run: the cell profiled, the wall clock it took, and self time by frame. */
export interface ProfileOutcome {
  readonly samplingIntervalUs: number;
  /** Original CDP sample nodes and time deltas, retained for independent reanalysis. */
  readonly raw: CdpProfile;
  /** The cell that was profiled. */
  readonly spec: CellSpec;
  /** GPU/backend provenance for the profiled session. */
  readonly provenance: Provenance;
  /** Number of frames the profiled loop rendered. */
  readonly frames: number;
  /** Wall clock the in-page frame loop took, in milliseconds. */
  readonly wallMs: number;
  /** Total self time the sampler attributed, in milliseconds (below `wallMs` by the sampler's blind spots). */
  readonly totalSelfMs: number;
  /** Self time per source frame, descending. */
  readonly rows: readonly ProfileRow[];
  /** Self time aggregated per source FILE, descending - the view that answers "which subsystem". */
  readonly byFile: ReadonlyArray<{ readonly source: string; readonly selfMs: number; readonly selfPercent: number }>;
}

/** Minimal shape of the `Profiler.stop` payload this driver consumes. */
export interface CdpProfile {
  readonly nodes: ReadonlyArray<{
    readonly id: number;
    readonly hitCount?: number;
    readonly callFrame: { readonly functionName: string; readonly url: string; readonly lineNumber: number };
  }>;
  readonly startTime: number;
  readonly endTime: number;
  readonly samples?: readonly number[];
  readonly timeDeltas?: readonly number[];
}
