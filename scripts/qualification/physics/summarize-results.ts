import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

const dir = resolve(import.meta.dirname, '../../../.workspace/physics-modernization-results');
const read = (name: string) => JSON.parse(readFileSync(resolve(dir, name), 'utf8'));

const fmt = (n: number, d = 3) => (Number.isFinite(n) ? n.toFixed(d) : String(n));
const exp = (n: number) => (Number.isFinite(n) ? n.toExponential(2) : String(n));

// --- 1. Baseline summary ---
const base = read('baseline.json');
console.log('=== BASELINE TIMING (3 rotated fresh-process rounds) ===');

const candidate = base.timing.candidate ?? base.timing['ref-rem3'];
const baseline = base.timing.baseline ?? base.timing['orig-433ce1e'];

for (const id of Object.keys(candidate)) {
  const r = candidate[id];
  const o = baseline?.[id];
  const pct = o ? (((r.medianOfMediansMs - o.medianOfMediansMs) / o.medianOfMediansMs) * 100).toFixed(1) : 'n/a';
  console.log(
    `${id.padEnd(26)} | candidate=${fmt(r.medianOfMediansMs)}ms (p95=${fmt(r.medianOfP95Ms)}, spread=${fmt(r.relativeSpreadPct, 1)}%) | baseline=${o ? fmt(o.medianOfMediansMs) : 'n/a'}ms | delta=${pct}% | kind=${r.descriptor.kind}`,
  );
}

console.log('\n=== BASELINE PROFILING (Built-in metrics & V8 CPU profile) ===');

for (const [id, p] of Object.entries(base.profiling) as Array<
  [
    string,
    {
      builtinMetricsMeanMs?: Record<string, number>;
      cpuProfile: { msPerStep: number; subsystemPct: Record<string, number>; topSelf: Array<{ fn: string; pct: number }> };
    },
  ]
>) {
  const bm = p.builtinMetricsMeanMs
    ? Object.entries(p.builtinMetricsMeanMs)
        .map(([k, v]) => `${k}=${fmt(v)}`)
        .join(' ')
    : 'n/a';
  const sub = Object.entries(p.cpuProfile.subsystemPct)
    .sort((a, b) => b[1] - a[1])
    .slice(0, 6)
    .map(([k, v]) => `${k}:${fmt(v, 1)}%`)
    .join(' ');
  const top3 = p.cpuProfile.topSelf
    .slice(0, 4)
    .map(t => `${t.fn}(${fmt(t.pct, 1)}%)`)
    .join(', ');
  console.log(`${id.padEnd(26)} | metrics:[${bm}]\n  cpu(${fmt(p.cpuProfile.msPerStep)}ms): ${sub}\n  topSelf: ${top3}`);
}

console.log('\n=== BASELINE ALLOCATIONS (2 fresh processes x warmup windows) ===');

for (const id of Object.keys(base.allocations.freshProcessRuns[0])) {
  const r0 = base.allocations.freshProcessRuns[0][id];
  const r1 = base.allocations.freshProcessRuns[1][id];
  const line0 = r0
    .map((w: { warmupSteps: number; bytesPerStep: number }) => `w${w.warmupSteps}=${fmt(w.bytesPerStep / 1024, 1)}kB`)
    .join(', ');
  const line1 = r1
    .map((w: { warmupSteps: number; bytesPerStep: number }) => `w${w.warmupSteps}=${fmt(w.bytesPerStep / 1024, 1)}kB`)
    .join(', ');
  const lastWin = r0[r0.length - 1];
  const top3 = lastWin.topSelf
    .slice(0, 4)
    .map((t: { fn: string; pct: number }) => `${t.fn}(${fmt(t.pct, 1)}%)`)
    .join(', ');
  console.log(`${id.padEnd(26)} | run1:[${line0}] | run2:[${line1}]\n  topAlloc: ${top3}`);
}

console.log('\n=== BASELINE QUALITY & AUDIT FINDINGS ===');
console.log(JSON.stringify(base.quality, null, 2));

// --- 2. Data Layout Summary ---
const dl = read('data-layout.json');
console.log('\n=== DATA LAYOUT BENCHMARKS (median of 3 rotated rounds, ms) ===');

for (const scale of ['small', 'medium', 'large']) {
  console.log(`-- scale=${scale} --`);
  const kernels = Object.keys(dl.layouts['obj-f64'].scales[scale]);

  for (const k of kernels) {
    const row = Object.keys(dl.layouts)
      .map(l => `${l}=${fmt(dl.layouts[l].scales[scale][k].medianMs, 4)}`)
      .join(' | ');
    console.log(`  ${k.padEnd(15)}: ${row}`);
  }
}

console.log(
  'Medium alloc B/step:',
  Object.keys(dl.layouts)
    .map(l => `${l}=${fmt(dl.layouts[l].mediumAllocBytesPerStep, 0)}`)
    .join(' | '),
);
console.log(
  'BVH:',
  JSON.stringify(
    dl.broadphaseBvh.map(
      (b: { nLeaves: number; objBvh: { medianMs: number }; soaF64Bvh: { medianMs: number }; soaF32Bvh: { medianMs: number } }) => ({
        n: b.nLeaves,
        obj: fmt(b.objBvh.medianMs, 4),
        soa64: fmt(b.soaF64Bvh.medianMs, 4),
        soa32: fmt(b.soaF32Bvh.medianMs, 4),
      }),
    ),
  ),
);
console.log(
  'Lifecycle:',
  JSON.stringify(
    dl.lifecycleAndGatherScatter.map(
      (l: {
        nBodies: number;
        gatherScatterMs: { medianMs: number };
        soaGrowthAndSwapRemoveMs: { medianMs: number };
        objCreateAndSwapRemoveMs: { medianMs: number };
      }) => ({
        n: l.nBodies,
        gatherScatter: fmt(l.gatherScatterMs.medianMs, 4),
        soaChurn: fmt(l.soaGrowthAndSwapRemoveMs.medianMs, 4),
        objChurn: fmt(l.objCreateAndSwapRemoveMs.medianMs, 4),
      }),
    ),
  ),
);

// --- 3. Precision Summary ---
const prec = read('precision.json');
console.log('\n=== PRECISION SUMMARY ===');
console.log('Large coords:', JSON.stringify(prec.largeWorldCoords));
console.log('Broadphase conservative:', JSON.stringify(prec.broadphaseConservativeRounding));

// --- 4. Rotational Integrators Summary ---
const rot = read('rotational.json');
console.log('\n=== ROTATIONAL INTEGRATORS ===');

for (const sc of rot.scenarios) {
  console.log(`-- ${sc.id} (${sc.inertiaClass}, h=${fmt(sc.h, 5)}, refFlips=${sc.refFlipCount}, refKeDrift=${exp(sc.refKeDriftRel)}) --`);

  for (const [name, m] of Object.entries(sc.integrators) as Array<[string, Record<string, number | boolean>]>) {
    console.log(
      `  ${name.padEnd(22)} | stable=${m.stable} | maxKe=${exp(m.maxRelKeErr as number)} | maxL=${exp(m.maxRelMomErr as number)} | maxOri=${exp(m.maxOriErrRad as number)} | finalOri=${exp(m.finalOriErrRad as number)} | flips=${m.flipCount}`,
    );
  }
}

console.log('-- Rotational Runtime (1024 bodies/batch) & Allocations --');

for (const [name, p] of Object.entries(rot.performance.results) as Array<
  [string, { triaxial: { medianMs: number }; realisticMix: { medianMs: number }; allocBytesPerBatch: number }]
>) {
  console.log(
    `  ${name.padEnd(22)} | triaxial=${fmt(p.triaxial.medianMs, 4)}ms | mix=${fmt(p.realisticMix.medianMs, 4)}ms | alloc=${fmt(p.allocBytesPerBatch, 0)}B/batch`,
  );
}

console.log('Near-isotropic bounds:', JSON.stringify(rot.nearIsotropicBounds));
console.log('Split & TOI:', JSON.stringify(rot.splitAndToiInteraction));

// --- 5. SAT Narrowphase Summary ---
const sat = read('sat.json');
console.log('\n=== SAT NARROWPHASE EXPERIMENTS ===');
console.log('-- Support Crossover & Metadata --');

for (const row of sat.supportCrossoverAndMetadata) {
  console.log(
    `  ${row.shape.padEnd(8)} V=${row.vertices} F=${row.faces} E=${row.edges} | rIn/rOut=${fmt(row.inToOuterRatio, 3)} | mem=${row.memoryBytes}B | cook=${fmt(row.cookTimeMs, 3)}ms | lin=${fmt(row.linear1kMs, 4)}ms hillCold=${fmt(row.hillCold1kMs, 4)}ms (${fmt(row.hillColdSpeedup, 2)}x) hillWarm=${fmt(row.hillWarm1kMs, 4)}ms`,
  );
}

console.log('-- Differential Correctness (1400 cases) --');

for (const [name, d] of Object.entries(sat.differentialCorrectness) as Array<
  [
    string,
    {
      totalCases: number;
      classificationMismatches: number;
      falseSeparations: number;
      falseOverlaps: number;
      maxSepDiffColliding: number;
      counters: Record<string, number>;
    },
  ]
>) {
  console.log(
    `  ${name.padEnd(20)} | mismatches=${d.classificationMismatches} (falseSep=${d.falseSeparations}, falseOvl=${d.falseOverlaps}) | maxSepDiff=${exp(d.maxSepDiffColliding)} | faceElim=${d.counters.faceTestsEliminated}/${d.counters.faceTestsTotal} | edgeGauss=${d.counters.edgePairsEliminatedGauss}/${d.counters.edgePairsTotal} | edgeSph=${d.counters.edgePairsEliminatedSphere} | supports=${d.counters.supportQueries}`,
  );
}

console.log('-- Pairwise Benchmarks --');

for (const b of sat.pairwiseBenchmarks) {
  const vars = Object.entries(b.variants as Record<string, { medianMs: number }>)
    .map(([k, v]) => `${k}=${fmt(v.medianMs, 3)}ms`)
    .join(' | ');
  console.log(
    `  ${b.pairType} (n=${b.pairCount}, pen=${b.penetratingShare}) | exoCurrent=${fmt(b.exoCurrentPolyContactMs, 3)}ms | ${vars}`,
  );
}

console.log('-- Simulation Replay (60 frames of 24-hull pile) --');

for (const [name, r] of Object.entries(sat.simulationReplay) as Array<
  [string, { totalPairsOver60Frames: number; collidingPairs: number; medianPerFrameMs: number; counters: Record<string, number> }]
>) {
  console.log(
    `  ${name.padEnd(22)} | ${fmt(r.medianPerFrameMs, 4)}ms/frame | hits=${r.collidingPairs}/${r.totalPairsOver60Frames} | faceElim=${r.counters.faceTestsEliminated}/${r.counters.faceTestsTotal} | edgeGauss=${r.counters.edgePairsEliminatedGauss}/${r.counters.edgePairsTotal} | edgeSph=${r.counters.edgePairsEliminatedSphere} | cacheHits=${r.counters.cacheHits} | supports=${r.counters.supportQueries}`,
  );
}
