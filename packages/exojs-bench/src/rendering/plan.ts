import { createRng } from '../shared/rng';
import type { RunPlan } from '../suite/plan';
import { buildMatrix } from './archetypes';
import { excaliburCovers, phaserCovers, pixiCulledCovers } from './coverage';
import type { ArchetypeSpec, Backend, CellSpec, EngineAdapter } from './EngineAdapter';
import { applyPlan, applySelection, type MatrixSelection } from './selection';
import type { MeasurementProfile } from './telemetry';
import { isScrolling } from './world';

const driverSideOnly = (): never => {
  throw new Error('Adapter lifecycle runs in the harness page, not in the driver process.');
};

const capabilityDescriptor = (
  engine: string,
  config: string,
  backends: readonly Backend[],
  coversArchetype?: (spec: ArchetypeSpec) => boolean,
): EngineAdapter => ({
  engine,
  config,
  supports: (backend: Backend): boolean => backends.includes(backend),
  ...(coversArchetype !== undefined && { coversArchetype }),
  init: driverSideOnly,
  buildScene: driverSideOnly,
  mutate: driverSideOnly,
  renderFrame: driverSideOnly,
  teardown: driverSideOnly,
});

const ADAPTER_CAPABILITIES: readonly EngineAdapter[] = [
  capabilityDescriptor('exojs', 'current', ['webgl2', 'webgpu']),
  capabilityDescriptor('exojs', 'retained', ['webgl2', 'webgpu']),
  // Pixi.js v8 is the direct renderer benchmark and the only other 2D library
  // that ships WebGPU, so it runs on both backends. It is a first-class,
  // committed arm (pinned exact devDependency); its version + provenance are
  // stamped into the report header via `readLibraryProvenance`.
  capabilityDescriptor('pixi', 'default', ['webgl2', 'webgpu']),
  capabilityDescriptor('pixi', 'culled', ['webgl2', 'webgpu'], pixiCulledCovers),
  // Phaser 4 and Excalibur are committed competitor arms (pinned exact
  // devDependencies). Both are WebGL2-only in this harness and never run WebGPU
  // (Phaser 4 ships no WebGPU renderer; Excalibur 0.32 has none). Phaser's
  // default renderer asks for WebGL1, so the adapter explicitly supplies and
  // verifies a WebGL2 context through Phaser's public context path; Excalibur
  // creates its own real WebGL2 context.
  //
  // A missing (unlinked) competitor degrades gracefully: its per-cell dynamic
  // import fails in isolation (`runCellInPage` records that cell `unavailable`
  // and the run continues), and it is left out of Vite's pre-bundle set below.
  //
  // Which archetypes each arm covers is `coverage.ts`, shared with the adapters
  // rather than restated here - this list decides which cells EXIST, so a copy
  // that drifted from an adapter's own answer would publish a row the adapter
  // never implemented.
  capabilityDescriptor('phaser', 'webgl2', ['webgl2'], phaserCovers),
  capabilityDescriptor('excalibur', 'default', ['webgl2'], excaliburCovers),
];

/**
 * Opt-in calibration arms for the retained capture margin: identical to
 * `exojs current` except for the ratio the retention layer grows its cull rect
 * by (see `ExoJsAdapterConfig`).
 *
 * Deliberately NOT in {@link ADAPTER_CAPABILITIES}: they answer an engine-tuning
 * question, not a cross-library one, and folding them into the default matrix
 * would silently redefine what a reportable run covers. They enter the matrix
 * only when `--config` names them, and they cover only the archetypes with real
 * off-screen content - on a fully-visible scene the margin cannot change the
 * selected set, so an arm there would just duplicate `current`.
 */
const CALIBRATION_CAPABILITIES: readonly EngineAdapter[] = ['1_32', '1_16', '3_32', '1_8', '3_16', '1_4'].map(ratio =>
  capabilityDescriptor('exojs', `cull-margin-${ratio}`, ['webgl2', 'webgpu'], spec => isScrolling(spec)),
);

/** The calibration arms this invocation explicitly asked for, if any. */
const requestedCalibrationArms = (selection: MatrixSelection | undefined): readonly EngineAdapter[] =>
  selection?.configs === undefined ? [] : CALIBRATION_CAPABILITIES.filter(adapter => selection.configs!.includes(adapter.config));

const applyFilter = (cells: readonly CellSpec[], filter: Partial<CellSpec>): CellSpec[] => {
  const entries = Object.entries(filter).filter(([, value]) => value !== undefined);

  return cells.filter(cell => entries.every(([key, value]) => cell[key as keyof CellSpec] === value));
};

/** The cell selection one matrix invocation would measure, resolved without touching a browser. */
export interface MatrixCellSelection {
  readonly backends: readonly Backend[];
  readonly plan?: RunPlan;
  readonly filter?: Partial<CellSpec>;
  readonly selection?: MatrixSelection;
  readonly timedFramesOverride?: number;
  readonly sampling?: MatrixSampling;
}

/** Explicit diagnostic acquisition budgets; repeated cycles share an arm session. */
export interface MatrixSampling {
  readonly profile: MeasurementProfile;
  readonly timedFrames: number;
  readonly warmupFrames: number;
  readonly cycles: number;
  readonly orderSeed: number;
}

/**
 * Resolve the cells a run would measure: the capability-gated matrix narrowed by
 * the suite plan, then by the free filter, then by the multi-value selection.
 *
 * Exported so `--dry-run` can report the real planned workload - cell count,
 * frame budgets, arms - from the same code path the run itself uses. A dry run
 * derived from a second, parallel enumeration would be a description of a run
 * nobody performs.
 */
export const resolveMatrixCells = (options: MatrixCellSelection): CellSpec[] => {
  const allCells = buildMatrix([...ADAPTER_CAPABILITIES, ...requestedCalibrationArms(options.selection)], options.backends);
  const planned = options.plan ? applyPlan(allCells, options.plan) : allCells;
  const filtered = options.filter ? applyFilter(planned, options.filter) : planned;
  const selected = options.selection ? applySelection(filtered, options.selection) : filtered;

  if (options.sampling !== undefined) {
    if (options.timedFramesOverride !== undefined) {
      throw new Error('Use either sampling or timedFramesOverride, not both.');
    }

    const sampling = options.sampling;

    if (
      ![sampling.timedFrames, sampling.warmupFrames, sampling.cycles].every(value => Number.isSafeInteger(value) && value > 0) ||
      !Number.isSafeInteger(sampling.orderSeed)
    ) {
      throw new Error('Sampling requires positive integer frame/cycle budgets and an integer order seed.');
    }

    const ordered = [...selected];
    const random = createRng(sampling.orderSeed);

    for (let index = ordered.length - 1; index > 0; index--) {
      const other = Math.floor(random() * (index + 1));
      [ordered[index], ordered[other]] = [ordered[other]!, ordered[index]!];
    }

    return Array.from({ length: sampling.cycles }, (_, cycle) =>
      ordered.map(cell => ({
        ...cell,
        timedFrames: sampling.timedFrames,
        warmupFrames: sampling.warmupFrames,
        measurement: { profile: sampling.profile, cycle },
      })),
    ).flat();
  }

  return options.timedFramesOverride === undefined
    ? selected
    : selected.map(cell => ({ ...cell, timedFrames: options.timedFramesOverride! }));
};
