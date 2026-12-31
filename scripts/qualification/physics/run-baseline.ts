import { resolve } from 'node:path';
import { parseArgs } from 'node:util';

import {
  type AllocationProfileResult,
  collectProvenance,
  computeStats,
  type CpuProfileResult,
  measureTimedSteps,
  runFreshProcessComparison,
  sampleAllocations,
  sampleCpuProfile,
  type TimingStats,
  writeJsonArtifact,
} from './harness.ts';
import { runQualitySuite } from './quality.ts';
import { createScenario, loadPhysics2D, loadPhysics3D, SCENARIO_IDS, type ScenarioId } from './scenarios.ts';

const { values } = parseArgs({
  options: {
    mode: { type: 'string', default: 'suite' },
    scenario: { type: 'string' },
    quality: { type: 'string', default: 'precision' },
    entry3d: { type: 'string' },
    entry2d: { type: 'string' },
    compare3d: { type: 'string' },
    rounds: { type: 'string', default: '3' },
    warmup: { type: 'string' },
    steps: { type: 'string' },
    out: { type: 'string' },
  },
});

const qualityProfile = values.quality;

if (qualityProfile !== 'precision' && qualityProfile !== 'balanced' && qualityProfile !== 'performance') {
  throw new RangeError('Unknown simulation quality profile.');
}

const worktreeRoot = resolve(import.meta.dirname, '../../..');
const defaultEntry3d = resolve(worktreeRoot, 'dist/esm/physics/3d/index.js');
const defaultEntry2d = resolve(worktreeRoot, 'dist/esm/physics/2d/index.js');
const entry3d = values.entry3d ? resolve(values.entry3d) : defaultEntry3d;
const entry2d = values.entry2d ? resolve(values.entry2d) : defaultEntry2d;
const mod3d = await loadPhysics3D(entry3d);
const namedProfiles = Reflect.has(mod3d.PhysicsWorld3D.prototype, 'setQuality');

if (!namedProfiles && qualityProfile !== 'precision') {
  throw new Error(`The selected build does not support the ${qualityProfile} quality profile: ${entry3d}`);
}

const measuredQuality = (id: ScenarioId) => (id.startsWith('2d-') ? '2d' : namedProfiles ? qualityProfile : 'legacy-default');

const runTimingSingle = async (ids: readonly ScenarioId[]) => {
  const mod2d = await loadPhysics2D(entry2d);
  const out: Record<
    string,
    {
      descriptor: ReturnType<typeof createScenario>['descriptor'];
      timing: TimingStats;
      state: Readonly<Record<string, number | boolean>>;
    }
  > = {};

  for (const id of ids) {
    const tStart = performance.now();
    const scenario = createScenario(id, mod3d, mod2d, { profile: false, quality: qualityProfile });
    const warmupSteps = values.warmup ? Number(values.warmup) : scenario.descriptor.defaultWarmup;
    const timedSteps = values.steps ? Number(values.steps) : scenario.descriptor.defaultSteps;
    const { stats } = measureTimedSteps(scenario.step, { warmupSteps, timedSteps, gc: true });
    const state = scenario.getStateSummary();
    scenario.destroy();
    process.stderr.write(
      `[timing] ${id}: med=${stats.medianMs.toFixed(3)}ms p95=${stats.p95Ms.toFixed(3)}ms wall=${((performance.now() - tStart) / 1000).toFixed(2)}s\n`,
    );
    out[id] = {
      descriptor: { ...scenario.descriptor, params: { ...scenario.descriptor.params, quality: measuredQuality(id) } },
      timing: stats,
      state,
    };
  }

  return out;
};

const runPhaseAndCpuProfile = async (ids: readonly ScenarioId[]) => {
  const mod2d = await loadPhysics2D(entry2d);
  const out: Record<
    string,
    {
      quality: string;
      builtinMetricsMeanMs?: Readonly<Record<string, number>>;
      cpuProfile: CpuProfileResult;
    }
  > = {};

  for (const id of ids) {
    // 1. Built-in per-phase metrics (separate from CPU profiler)
    let builtinMetricsMeanMs: Record<string, number> | undefined;
    const scMetrics = createScenario(id, mod3d, mod2d, { profile: true, quality: qualityProfile });

    if (scMetrics.getMetrics) {
      const warmup = scMetrics.descriptor.defaultWarmup;
      const steps = scMetrics.descriptor.defaultSteps;

      for (let i = 0; i < warmup; i++) {
        scMetrics.step(i);
      }

      const totals: Record<string, number> = {};

      for (let i = 0; i < steps; i++) {
        scMetrics.step(warmup + i);
        const m = scMetrics.getMetrics();

        for (const [k, v] of Object.entries(m)) {
          totals[k] = (totals[k] ?? 0) + v;
        }
      }

      builtinMetricsMeanMs = {};

      for (const [k, v] of Object.entries(totals)) {
        builtinMetricsMeanMs[k] = v / steps;
      }
    }

    scMetrics.destroy();

    // 2. V8 Inspector CPU profile (uninstrumented, profile: false)
    const scCpu = createScenario(id, mod3d, mod2d, { profile: false, quality: qualityProfile });
    const cpuSteps = id === '3d-convex-hull-pile-24' ? 30 : Math.max(scCpu.descriptor.defaultSteps, 240);
    const cpuProfile = await sampleCpuProfile(scCpu.step, {
      warmupSteps: scCpu.descriptor.defaultWarmup,
      steps: cpuSteps,
      samplingIntervalUs: 100,
    });
    scCpu.destroy();
    process.stderr.write(`[profile] ${id}: cpuMs/step=${cpuProfile.msPerStep.toFixed(3)} samples=${cpuProfile.sampleCount}\n`);

    out[id] = { quality: measuredQuality(id), builtinMetricsMeanMs, cpuProfile };
  }

  return out;
};

const runAllocationWindows = async (ids: readonly ScenarioId[], warmups: readonly number[], steps: number) => {
  const mod2d = await loadPhysics2D(entry2d);
  const out: Record<string, readonly AllocationProfileResult[]> = {};

  for (const id of ids) {
    const windows: Array<AllocationProfileResult & { quality: string }> = [];
    const scWarmups = id === '3d-convex-hull-pile-24' ? [20, 40] : warmups;
    const scSteps = id === '3d-convex-hull-pile-24' ? 20 : Math.min(steps, 240);
    // Avoid V8 Inspector 512 MiB JSON string overflow on multi-MB/step allocating workloads.
    const samplingInterval = id === '3d-convex-hull-pile-24' ? 32768 : 4096;

    for (const warmupSteps of scWarmups) {
      const sc = createScenario(id, mod3d, mod2d, { profile: false, quality: qualityProfile });
      const res = await sampleAllocations(sc.step, { warmupSteps, steps: scSteps, samplingInterval, topN: 12 });
      sc.destroy();
      process.stderr.write(
        `[alloc] ${id} (warmup=${warmupSteps}): ${(res.bytesPerStep / 1024).toFixed(1)} kB/step (interval=${samplingInterval}B)\n`,
      );
      windows.push({ ...res, quality: measuredQuality(id) });
    }

    out[id] = windows;
  }

  return out;
};

const main = async () => {
  const mode = values.mode;

  if (mode === 'timing') {
    const ids: readonly ScenarioId[] = values.scenario ? [values.scenario as ScenarioId] : SCENARIO_IDS;
    const result = await runTimingSingle(ids);
    console.log(JSON.stringify(result));

    return;
  }

  if (mode === 'profile') {
    const ids: readonly ScenarioId[] = values.scenario
      ? [values.scenario as ScenarioId]
      : [
          '3d-box-stack-10',
          '3d-dynamic-pile-64',
          '3d-convex-hull-pile-24',
          '3d-chain-50',
          '3d-ragdoll-4',
          '3d-mixed-ragdolls-2',
          '3d-ccd-bullets-16',
          '3d-binding-sync-100',
          '2d-box-stacks-200',
          '2d-joint-chains-160',
        ];
    const result = await runPhaseAndCpuProfile(ids);
    console.log(JSON.stringify(result));

    return;
  }

  if (mode === 'alloc') {
    const ids: readonly ScenarioId[] = values.scenario
      ? [values.scenario as ScenarioId]
      : ['3d-chain-50', '3d-mixed-ragdolls-2', '3d-dynamic-pile-64', '3d-convex-hull-pile-24', '2d-box-stacks-200'];
    const warmups = values.warmup ? values.warmup.split(',').map(Number) : [180, 600, 1020];
    const steps = values.steps ? Number(values.steps) : 400;
    const result = await runAllocationWindows(ids, warmups, steps);
    console.log(JSON.stringify(result));

    return;
  }

  if (mode === 'quality') {
    const mod2d = await loadPhysics2D(entry2d);
    const quality = runQualitySuite(mod3d, mod2d, qualityProfile);
    console.log(JSON.stringify(quality));

    return;
  }

  if (mode === 'suite') {
    const rounds = Math.max(1, Number(values.rounds));
    const scriptPath = resolve(import.meta.dirname, 'run-baseline.ts');
    const provenance = collectProvenance(worktreeRoot);

    // 1. Fresh-process repeated timing runs (with optional rotated comparison against baseline commit)
    const candidates = [
      { id: 'candidate', args: ['--quality', qualityProfile, '--mode', 'timing', '--entry3d', entry3d, '--entry2d', entry2d] },
    ];

    if (values.compare3d) {
      candidates.push({
        id: 'baseline',
        args: ['--quality', 'precision', '--mode', 'timing', '--entry3d', resolve(values.compare3d), '--entry2d', entry2d],
      });
    }

    type TimingMap = Record<
      string,
      { descriptor: ReturnType<typeof createScenario>['descriptor']; timing: TimingStats; state: Record<string, number | boolean> }
    >;

    const freshTiming = runFreshProcessComparison<TimingMap>(scriptPath, candidates, {
      rounds,
      cwd: worktreeRoot,
    });

    // Aggregate fresh-process medians per scenario
    const aggregatedTiming: Record<
      string,
      Record<
        string,
        {
          readonly medianOfMediansMs: number;
          readonly medianOfP95Ms: number;
          readonly medianOfP99Ms: number;
          readonly runMediansMs: readonly number[];
          readonly spanMs: number;
          readonly relativeSpreadPct: number;
          readonly descriptor: ReturnType<typeof createScenario>['descriptor'];
          readonly state: Record<string, number | boolean>;
        }
      >
    > = {};

    for (const candidate of candidates) {
      const runs = freshTiming.resultsByCandidate[candidate.id]!;
      aggregatedTiming[candidate.id] = {};

      for (const scenarioId of SCENARIO_IDS) {
        const meds = runs.map(r => r[scenarioId]!.timing.medianMs);
        const p95s = runs.map(r => r[scenarioId]!.timing.p95Ms);
        const p99s = runs.map(r => r[scenarioId]!.timing.p99Ms);
        const medStats = computeStats(meds);
        const p95Stats = computeStats(p95s);
        const p99Stats = computeStats(p99s);
        const span = medStats.maxMs - medStats.minMs;
        aggregatedTiming[candidate.id]![scenarioId] = {
          medianOfMediansMs: medStats.medianMs,
          medianOfP95Ms: p95Stats.medianMs,
          medianOfP99Ms: p99Stats.medianMs,
          runMediansMs: meds,
          spanMs: span,
          relativeSpreadPct: medStats.medianMs > 0 ? (span / medStats.medianMs) * 100 : 0,
          descriptor: runs[0]![scenarioId]!.descriptor,
          state: runs[0]![scenarioId]!.state,
        };
      }
    }

    // 2. CPU & phase profiling (separate uninstrumented process)
    const profileRes = runFreshProcessComparison<Record<string, unknown>>(
      scriptPath,
      [{ id: 'profile', args: ['--quality', qualityProfile, '--mode', 'profile', '--entry3d', entry3d, '--entry2d', entry2d] }],
      { rounds: 1, cwd: worktreeRoot },
    ).resultsByCandidate['profile']![0]!;

    // 3. Multi-window allocation profiling across 2 fresh processes to capture run-to-run & phase variance
    const allocRuns = runFreshProcessComparison<Record<string, readonly AllocationProfileResult[]>>(
      scriptPath,
      [
        {
          id: 'alloc',
          args: [
            '--quality',
            qualityProfile,
            '--mode',
            'alloc',
            '--entry3d',
            entry3d,
            '--entry2d',
            entry2d,
            '--warmup',
            '180,600,1020',
            '--steps',
            '400',
          ],
        },
      ],
      { rounds: 2, cwd: worktreeRoot },
    ).resultsByCandidate['alloc']!;

    // 4. Numerical quality & audit findings
    const mod2d = await loadPhysics2D(entry2d);
    const quality = runQualitySuite(mod3d, mod2d, qualityProfile);

    const payload = {
      provenance,
      qualityProfile,
      entries: { entry3d, entry2d, compare3d: values.compare3d ? resolve(values.compare3d) : null },
      freshProcessOrder: freshTiming.orderPerRound,
      timing: aggregatedTiming,
      profiling: profileRes,
      allocations: { freshProcessRuns: allocRuns },
      quality,
    };

    const outPath = values.out ? resolve(values.out) : resolve(worktreeRoot, '.workspace/physics-modernization-results/baseline.json');
    writeJsonArtifact(outPath, payload);
    console.log(JSON.stringify({ ok: true, outPath, scenarios: SCENARIO_IDS.length, rounds }));

    return;
  }

  throw new Error(`Unknown mode: ${mode}`);
};

await main();
