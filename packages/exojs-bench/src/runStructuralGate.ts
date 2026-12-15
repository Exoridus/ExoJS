import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';

import { runMatrix, SOFTWARE_LAUNCH_FLAGS } from './rendering/driver';
import type { CellResult } from './rendering/EngineAdapter';
import { resolveMatrixCells } from './rendering/plan';
import type { GateBaseline } from './rendering/structuralGate';
import {
  compareToBaseline,
  formatGateOutcome,
  isGateFailure,
  recordBaseline,
  selectGateCells,
  UNGUARDED_ARCHETYPES,
} from './rendering/structuralGate';
import { parseArgs } from './shared/args';
import { withBenchmarkLock } from './shared/benchmarkLock';

/**
 * Run the structural regression gate.
 *
 * ```
 * pnpm --filter @codexo/exojs-bench gate:structural            # compare
 * pnpm --filter @codexo/exojs-bench gate:structural --update   # re-record
 * ```
 *
 * Deliberately a SOFTWARE-rasterizer run (`SOFTWARE_LAUNCH_FLAGS`). The gate
 * reads integer draw/bind/upload counters, which are decided CPU-side, so it
 * needs no GPU - and by asking for the software rasterizer explicitly it gets
 * the same numbers on a developer's machine, on a hosted CI runner and on a
 * laptop with a switched-off discrete GPU. It measures only the ExoJS arms: the
 * gate compares ExoJS against its own past, so no competitor library is
 * installed or loaded, which is what lets it live in CI while the timing matrix
 * cannot.
 */

/** Baseline location, relative to the package root. */
const BASELINE_PATH = 'baselines/structural.json';

/**
 * Node count the gate measures at.
 *
 * One count, and a small one. The counters the gate guards are steady-state per
 * frame, and a batching collapse shows up at any count - so a second count would
 * double the gate's wall clock to re-detect the same defect.
 *
 * 200 rather than 1 000, from measurement: at 1 000 the full gate took roughly
 * 55 minutes on a software rasterizer, which is unusable in a pre-push hook and
 * uncomfortably close to a CI job timeout. Software rasterization is fill-bound,
 * so the cost falls with the node count while the batch STRUCTURE - which is what
 * the counters record - does not: every archetype still forms its plateaus and
 * breaks its batches here.
 */
const GATE_NODE_COUNT = 200;

/** Timed frames per cell. Counters are steady-state, so a handful is enough to divide evenly and prove it. */
const GATE_TIMED_FRAMES = 3;

/** The ExoJS arms the gate guards: the default path and the retained tier. */
const GATE_CONFIGS = ['current', 'retained'];

const main = async (): Promise<void> => {
  const args = parseArgs(process.argv.slice(2));
  const update = args.get('update') !== undefined;
  const baselinePath = resolve(args.get('baseline') ?? BASELINE_PATH);
  let baseline: GateBaseline | undefined;

  if (!update) {
    if (!existsSync(baselinePath)) {
      throw new Error(`No baseline at '${baselinePath}'. Record one with --update, then commit it.`);
    }

    baseline = JSON.parse(readFileSync(baselinePath, 'utf8')) as GateBaseline;
  }

  const cells = selectGateCells(
    resolveMatrixCells({
      backends: ['webgl2'],
      selection: { engines: ['exojs'], configs: GATE_CONFIGS, nodeCounts: [GATE_NODE_COUNT] },
      timedFramesOverride: GATE_TIMED_FRAMES,
    }),
    baseline,
  );

  console.log(`Structural gate: software rasterizer, exojs arms [${GATE_CONFIGS.join(', ')}], webgl2, n=${String(GATE_NODE_COUNT)}.`);
  console.log(`Unguarded archetypes: ${Object.keys(UNGUARDED_ARCHETYPES).join(', ')} (see structuralGate.ts for why).`);
  console.log(`Acquiring ${cells.length} guarded cell(s).`);

  const outcome = await runMatrix({
    backends: ['webgl2'],
    cells,
    launchFlags: SOFTWARE_LAUNCH_FLAGS,
  });

  const results: readonly CellResult[] = outcome.results;
  const adapter = outcome.provenance[0]?.adapter ?? 'unknown';

  if (baseline === undefined) {
    const updated = recordBaseline(results, {
      at: new Date().toISOString(),
      engineVersion: outcome.provenance[0]?.engineVersion ?? 'unknown',
      adapter,
    });

    if (updated.cells.length === 0) {
      throw new Error('Cannot update the structural baseline: no guarded cells were measured.');
    }

    mkdirSync(dirname(baselinePath), { recursive: true });
    writeFileSync(baselinePath, `${JSON.stringify(updated, null, 2)}\n`);

    console.log(`Recorded ${String(updated.cells.length)} cell(s) to ${baselinePath} on adapter "${adapter}".`);

    return;
  }

  const comparison = compareToBaseline(baseline, results);

  console.log(formatGateOutcome(comparison));

  if (isGateFailure(comparison)) {
    throw new Error(
      'Structural gate FAILED. These counters do not drift, so a deviation is a change in what the engine submits - either an intended one (re-record with --update in the same commit) or the batching/invalidation regression this gate exists to catch.',
    );
  }

  console.log('Structural gate passed.');
};

withBenchmarkLock(main).catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
});
