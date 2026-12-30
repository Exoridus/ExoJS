import { execFileSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { type HeapProfiler, type Profiler, Session } from 'node:inspector';
import os from 'node:os';
import { dirname } from 'node:path';

export interface EnvironmentProvenance {
  readonly gitCommit: string;
  readonly gitTree: string;
  readonly nodeVersion: string;
  readonly v8Version: string;
  readonly platform: string;
  readonly arch: string;
  readonly cpuModel: string;
  readonly cpuCores: number;
  readonly totalMemoryMb: number;
  readonly timestampIso: string;
}

export interface TimingStats {
  readonly count: number;
  readonly medianMs: number;
  readonly meanMs: number;
  readonly p95Ms: number;
  readonly p99Ms: number;
  readonly minMs: number;
  readonly maxMs: number;
  readonly iqrMs: number;
  readonly stdMs: number;
  readonly cv: number;
  readonly totalMs: number;
}

export interface FunctionBucket {
  readonly fn: string;
  readonly url: string;
  readonly line: number;
  readonly value: number;
  readonly pct: number;
}

export interface AllocationProfileResult {
  readonly totalBytes: number;
  readonly bytesPerStep: number;
  readonly steps: number;
  readonly warmupSteps: number;
  readonly samplingInterval: number;
  readonly topSelf: readonly FunctionBucket[];
  readonly topInclusive: readonly FunctionBucket[];
  readonly subsystemBytes: Readonly<Record<string, number>>;
}

export interface CpuProfileResult {
  readonly totalTimeMs: number;
  readonly steps: number;
  readonly msPerStep: number;
  readonly sampleCount: number;
  readonly samplingIntervalUs: number;
  readonly topSelf: readonly FunctionBucket[];
  readonly subsystemTimeMs: Readonly<Record<string, number>>;
  readonly subsystemPct: Readonly<Record<string, number>>;
}

export const mulberry32 = (seed: number): (() => number) => {
  let state = seed >>> 0;

  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;

    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
};

export const collectProvenance = (cwd = process.cwd()): EnvironmentProvenance => {
  const git = (args: string[]): string => {
    try {
      return execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
    } catch {
      return 'unknown';
    }
  };

  const cpus = os.cpus();

  return {
    gitCommit: git(['rev-parse', 'HEAD']),
    gitTree: git(['rev-parse', 'HEAD^{tree}']),
    nodeVersion: process.version,
    v8Version: process.versions.v8,
    platform: `${process.platform} ${os.release()}`,
    arch: process.arch,
    cpuModel: cpus[0]?.model ?? 'unknown',
    cpuCores: cpus.length,
    totalMemoryMb: Math.round(os.totalmem() / (1024 * 1024)),
    timestampIso: new Date().toISOString(),
  };
};

const quantile = (sorted: Float64Array, q: number): number => {
  const n = sorted.length;

  if (n === 0) {
    return 0;
  }

  const pos = (n - 1) * q;
  const lo = Math.floor(pos);
  const hi = Math.ceil(pos);

  if (lo === hi) {
    return sorted[lo]!;
  }

  const frac = pos - lo;

  return sorted[lo]! * (1 - frac) + sorted[hi]! * frac;
};

export const computeStats = (samples: Float64Array | readonly number[]): TimingStats => {
  const n = samples.length;

  if (n === 0) {
    return { count: 0, medianMs: 0, meanMs: 0, p95Ms: 0, p99Ms: 0, minMs: 0, maxMs: 0, iqrMs: 0, stdMs: 0, cv: 0, totalMs: 0 };
  }

  const sorted = new Float64Array(n);
  let sum = 0;

  for (let i = 0; i < n; i++) {
    const v = samples[i]!;
    sorted[i] = v;
    sum += v;
  }

  sorted.sort();
  const meanMs = sum / n;
  let varianceSum = 0;

  for (let i = 0; i < n; i++) {
    const d = sorted[i]! - meanMs;
    varianceSum += d * d;
  }

  const stdMs = Math.sqrt(varianceSum / Math.max(1, n - 1));
  const q25 = quantile(sorted, 0.25);
  const q75 = quantile(sorted, 0.75);

  return {
    count: n,
    medianMs: quantile(sorted, 0.5),
    meanMs,
    p95Ms: quantile(sorted, 0.95),
    p99Ms: quantile(sorted, 0.99),
    minMs: sorted[0]!,
    maxMs: sorted[n - 1]!,
    iqrMs: q75 - q25,
    stdMs,
    cv: meanMs > 0 ? stdMs / meanMs : 0,
    totalMs: sum,
  };
};

export const measureTimedSteps = (
  stepFn: (stepIndex: number) => void,
  options: { readonly warmupSteps: number; readonly timedSteps: number; readonly gc?: boolean },
): { readonly stats: TimingStats; readonly samplesMs: Float64Array } => {
  for (let i = 0; i < options.warmupSteps; i++) {
    stepFn(i);
  }

  if (options.gc !== false && typeof global.gc === 'function') {
    global.gc();
  }

  const samplesMs = new Float64Array(options.timedSteps);

  for (let i = 0; i < options.timedSteps; i++) {
    const t0 = performance.now();
    stepFn(options.warmupSteps + i);
    samplesMs[i] = performance.now() - t0;
  }

  return { stats: computeStats(samplesMs), samplesMs };
};

export const classifyPhysicsSubsystem = (fn: string, url: string): string => {
  const f = fn || '(anonymous)';
  const u = url || '';

  if (f === '(garbage collector)' || f === '(program)' || f === '(idle)' || u.startsWith('node:')) {
    return 'runtime_gc';
  }

  if (u.includes('Tree') || u.includes('BroadPhase') || f === '_scan' || f === 'queryNeighbors' || f === 'move' || f === '_query') {
    return 'broadphase';
  }

  if (
    u.includes('Polyhedron') ||
    u.includes('Collision') ||
    u.includes('narrowphase') ||
    u.includes('SurfaceContact') ||
    f === '_contact'
  ) {
    return 'narrowphase';
  }

  if (u.includes('ShapeCast') || f === '_advanceSphere' || u.includes('sweep')) {
    return 'ccd';
  }

  if (u.includes('PhysicsBinding') || f === 'sync' || f === 'syncToPhysics') {
    return 'binding_sync';
  }

  if (f === 'coupleLinearSplit' || f === 'coupleAngularSplit' || f === 'coupleSplit' || f === '_solveSplit') {
    return 'split_coupling';
  }

  if (f === 'warm' || f === 'warmStart') {
    return 'warm_start';
  }

  if (
    f === 'prepare' ||
    f === '_prepareJoints' ||
    f === 'inverseRow' ||
    f === 'inverse' ||
    f === '_cone' ||
    f === '_limits' ||
    f === '_axial'
  ) {
    return 'preparation';
  }

  if (u.includes('Joint') && (f === 'solve' || f === '_solve')) {
    return 'joint_solve';
  }

  if (
    (u.includes('Pair') || u.includes('ContactSolver')) &&
    (f === 'solve' || f === 'apply' || f === 'normalSpeed' || f === 'solveVelocities')
  ) {
    return 'contact_solve';
  }

  if (f === '_solve') {
    return 'solver_dispatch';
  }

  if (f === 'integrate' || f === 'accelerate' || f === 'refresh' || f === 'update' || f === 'updateBounds' || f === 'begin') {
    return 'integration';
  }

  if (f === '_sleep' || f === '_connect' || f === '_connectJoints' || f === '_union' || f === 'root' || f === '_wake' || f === '_expire') {
    return 'islands_sleep';
  }

  if (u.includes('Pair') && (f === 'capture' || f === '_capture' || f === '_link' || f === '_unlink')) {
    return 'manifold_maintenance';
  }

  if (u.includes('math')) {
    return 'math_primitives';
  }

  return 'other';
};

const postInspector = <T>(session: Session, method: string, params?: Record<string, unknown>): Promise<T> =>
  new Promise((resolve, reject) => {
    session.post(method, params, (error: Error | null, result?: unknown) => {
      if (error) {
        reject(error);

        return;
      }

      resolve(result as T);
    });
  });

export const sampleAllocations = async (
  stepFn: (stepIndex: number) => void,
  options: { readonly warmupSteps: number; readonly steps: number; readonly samplingInterval?: number; readonly topN?: number },
): Promise<AllocationProfileResult> => {
  const samplingInterval = options.samplingInterval ?? 512;
  const topN = options.topN ?? 15;

  for (let i = 0; i < options.warmupSteps; i++) {
    stepFn(i);
  }

  const session = new Session();
  session.connect();

  try {
    await postInspector(session, 'HeapProfiler.enable');
    await postInspector(session, 'HeapProfiler.startSampling', {
      samplingInterval,
      includeObjectsCollectedByMajorGC: true,
      includeObjectsCollectedByMinorGC: true,
    });

    for (let i = 0; i < options.steps; i++) {
      stepFn(options.warmupSteps + i);
    }

    const { profile } = await postInspector<{ profile: HeapProfiler.SamplingHeapProfile }>(session, 'HeapProfiler.stopSampling');
    await postInspector(session, 'HeapProfiler.disable');

    const selfMap = new Map<string, { fn: string; url: string; line: number; value: number }>();
    const inclMap = new Map<string, { fn: string; url: string; line: number; value: number }>();
    const subsystemBytes: Record<string, number> = {};

    const walk = (node: HeapProfiler.SamplingHeapProfileNode): number => {
      let subtree = node.selfSize;

      for (const child of node.children) {
        subtree += walk(child);
      }

      const fn = node.callFrame.functionName || '(anonymous)';
      const url = node.callFrame.url || '';
      const line = node.callFrame.lineNumber + 1;
      const key = `${fn}@${url}:${line}`;

      if (node.selfSize > 0) {
        const entry = selfMap.get(key) ?? { fn, url, line, value: 0 };
        entry.value += node.selfSize;
        selfMap.set(key, entry);

        const sub = classifyPhysicsSubsystem(fn, url);
        subsystemBytes[sub] = (subsystemBytes[sub] ?? 0) + node.selfSize;
      }

      if (subtree > 0) {
        const entry = inclMap.get(key) ?? { fn, url, line, value: 0 };
        entry.value += subtree;
        inclMap.set(key, entry);
      }

      return subtree;
    };

    const totalBytes = walk(profile.head);
    const toBuckets = (map: Map<string, { fn: string; url: string; line: number; value: number }>): FunctionBucket[] =>
      Array.from(map.values())
        .sort((a, b) => b.value - a.value)
        .slice(0, topN)
        .map(item => ({
          ...item,
          pct: totalBytes > 0 ? (item.value / totalBytes) * 100 : 0,
        }));

    return {
      totalBytes,
      bytesPerStep: totalBytes / options.steps,
      steps: options.steps,
      warmupSteps: options.warmupSteps,
      samplingInterval,
      topSelf: toBuckets(selfMap),
      topInclusive: toBuckets(inclMap),
      subsystemBytes,
    };
  } finally {
    session.disconnect();
  }
};

export const sampleCpuProfile = async (
  stepFn: (stepIndex: number) => void,
  options: { readonly warmupSteps: number; readonly steps: number; readonly samplingIntervalUs?: number; readonly topN?: number },
): Promise<CpuProfileResult> => {
  const samplingIntervalUs = options.samplingIntervalUs ?? 100;
  const topN = options.topN ?? 20;

  for (let i = 0; i < options.warmupSteps; i++) {
    stepFn(i);
  }

  const session = new Session();
  session.connect();

  try {
    await postInspector(session, 'Profiler.enable');
    await postInspector(session, 'Profiler.setSamplingInterval', { interval: samplingIntervalUs });
    await postInspector(session, 'Profiler.start');

    for (let i = 0; i < options.steps; i++) {
      stepFn(options.warmupSteps + i);
    }

    const { profile } = await postInspector<{ profile: Profiler.Profile }>(session, 'Profiler.stop');
    await postInspector(session, 'Profiler.disable');

    const nodeById = new Map<number, Profiler.ProfileNode>();

    for (const node of profile.nodes) {
      nodeById.set(node.id, node);
    }

    const samples = profile.samples ?? [];
    const timeDeltas = profile.timeDeltas ?? [];
    const selfMap = new Map<string, { fn: string; url: string; line: number; value: number }>();
    const subsystemTimeUs: Record<string, number> = {};
    let totalUs = 0;

    for (let i = 0; i < samples.length; i++) {
      const node = nodeById.get(samples[i]!);
      const dtUs = timeDeltas[i] ?? 0;

      if (!node || dtUs <= 0) {
        continue;
      }

      totalUs += dtUs;
      const fn = node.callFrame.functionName || '(anonymous)';
      const url = node.callFrame.url || '';
      const line = node.callFrame.lineNumber + 1;
      const key = `${fn}@${url}:${line}`;
      const entry = selfMap.get(key) ?? { fn, url, line, value: 0 };
      entry.value += dtUs / 1000;
      selfMap.set(key, entry);

      const sub = classifyPhysicsSubsystem(fn, url);
      subsystemTimeUs[sub] = (subsystemTimeUs[sub] ?? 0) + dtUs;
    }

    const totalTimeMs = totalUs / 1000;
    const subsystemTimeMs: Record<string, number> = {};
    const subsystemPct: Record<string, number> = {};

    for (const [k, us] of Object.entries(subsystemTimeUs)) {
      subsystemTimeMs[k] = us / 1000;
      subsystemPct[k] = totalUs > 0 ? (us / totalUs) * 100 : 0;
    }

    const topSelf: FunctionBucket[] = Array.from(selfMap.values())
      .sort((a, b) => b.value - a.value)
      .slice(0, topN)
      .map(item => ({
        ...item,
        pct: totalTimeMs > 0 ? (item.value / totalTimeMs) * 100 : 0,
      }));

    return {
      totalTimeMs,
      steps: options.steps,
      msPerStep: totalTimeMs / options.steps,
      sampleCount: samples.length,
      samplingIntervalUs,
      topSelf,
      subsystemTimeMs,
      subsystemPct,
    };
  } finally {
    session.disconnect();
  }
};

export interface CandidateSpec {
  readonly id: string;
  readonly args: readonly string[];
}

export interface FreshProcessComparisonResult<T> {
  readonly rounds: number;
  readonly orderPerRound: ReadonlyArray<readonly string[]>;
  readonly resultsByCandidate: Readonly<Record<string, readonly T[]>>;
}

export const runFreshProcessComparison = <T>(
  scriptPath: string,
  candidates: readonly CandidateSpec[],
  options: { readonly rounds: number; readonly cwd?: string; readonly nodeArgs?: readonly string[] },
): FreshProcessComparisonResult<T> => {
  const orderPerRound: string[][] = [];
  const resultsByCandidate: Record<string, T[]> = {};

  for (const c of candidates) {
    resultsByCandidate[c.id] = [];
  }

  for (let round = 0; round < options.rounds; round++) {
    const rotated = candidates.map((_, idx) => candidates[(idx + round) % candidates.length]!);
    orderPerRound.push(rotated.map(c => c.id));

    for (const candidate of rotated) {
      const stdout = execFileSync(process.execPath, ['--expose-gc', ...(options.nodeArgs ?? []), scriptPath, ...candidate.args], {
        cwd: options.cwd ?? process.cwd(),
        encoding: 'utf8',
        maxBuffer: 32 * 1024 * 1024,
      });
      const lines = stdout
        .trim()
        .split(/\r?\n/)
        .filter(line => line.trim().startsWith('{') || line.trim().startsWith('['));
      const jsonLine = lines[lines.length - 1];

      if (!jsonLine) {
        throw new Error(`No JSON output produced by ${scriptPath} for candidate ${candidate.id}`);
      }

      resultsByCandidate[candidate.id]!.push(JSON.parse(jsonLine) as T);
    }
  }

  return { rounds: options.rounds, orderPerRound, resultsByCandidate };
};

export const runParameterSweep = <P, R>(params: readonly P[], evaluate: (param: P) => R): Array<{ param: P; result: R }> =>
  params.map(param => ({ param, result: evaluate(param) }));

export const compareMetric = (baseline: number, candidate: number): { delta: number; ratio: number; pctChange: number } => ({
  delta: candidate - baseline,
  ratio: baseline !== 0 ? candidate / baseline : Number.NaN,
  pctChange: baseline !== 0 ? ((candidate - baseline) / baseline) * 100 : Number.NaN,
});

export const writeJsonArtifact = (filePath: string, data: unknown): void => {
  mkdirSync(dirname(filePath), { recursive: true });
  writeFileSync(filePath, `${JSON.stringify(data, null, 2)}\n`, 'utf8');
};

export const formatMarkdownTable = (headers: readonly string[], rows: ReadonlyArray<readonly string[]>): string => {
  const sep = headers.map(() => '---');
  const lines = [`| ${headers.join(' | ')} |`, `| ${sep.join(' | ')} |`];

  for (const row of rows) {
    lines.push(`| ${row.join(' | ')} |`);
  }

  return lines.join('\n');
};
