/**
 * Focused Core storage diagnostics. Run identical copies in independent source checkouts:
 * node --expose-gc --conditions=@codexo/exojs-source --import ./scripts/glsl-register.ts
 *   --import tsx/esm test/perf/core-storage-benchmark.ts --mode transform --count 10000
 *
 * Transform mode measures CPU row packing and snapshot hashing, not a render frame.
 * Retention mode forces GC with the dirty index alive, then resets it as a control.
 * Neither mode measures a GPU or samples allocations during timing.
 */
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { cpus } from 'node:os';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';

import { Color } from '#core/Color';
import { detachedNodeDirtyIndex, DirtyChannel } from '#core/nodeDirtyIndex';
import { Matrix } from '#math/Matrix';
import { Container } from '#rendering/Container';
import { type PixelSnapMode } from '#rendering/pixelSnap';
import { TransformBuffer } from '#rendering/TransformBuffer';

const { values } = parseArgs({
  options: {
    mode: { type: 'string', default: 'transform' },
    count: { type: 'string', default: '10000' },
    warmup: { type: 'string', default: '120' },
    frames: { type: 'string', default: '240' },
    generations: { type: 'string', default: '7' },
    out: { type: 'string' },
  },
});

const positiveInteger = (name: string, value: string): number => {
  const parsed = Number(value);

  if (!Number.isSafeInteger(parsed) || parsed < 1) {
    throw new Error(`${name} must be a positive safe integer.`);
  }

  return parsed;
};

const count = positiveInteger('count', values.count);
const warmup = positiveInteger('warmup', values.warmup);
const frames = positiveInteger('frames', values.frames);
const generations = positiveInteger('generations', values.generations);
const sha256 = (value: string | Buffer): string => createHash('sha256').update(value).digest('hex');
const git = (...args: string[]): string => execFileSync('git', args, { encoding: 'utf8' }).trim();
const sourceFiles = ['src/core/nodeDirtyIndex.ts', 'src/rendering/TransformBuffer.ts'];
const provenance = {
  head: git('rev-parse', 'HEAD'),
  tree: git('rev-parse', 'HEAD^{tree}'),
  trackedDiffSha256: sha256(execFileSync('git', ['diff', '--binary', 'HEAD'])),
  status: git('status', '--porcelain'),
  lockSha256: sha256(readFileSync('pnpm-lock.yaml')),
  harnessSha256: sha256(readFileSync(fileURLToPath(import.meta.url))),
  sourceSha256: Object.fromEntries(sourceFiles.map(path => [path, sha256(readFileSync(path))])),
  node: process.version,
  v8: process.versions.v8,
  platform: process.platform,
  architecture: process.arch,
  cpu: cpus()[0]?.model ?? 'unknown',
};

const forceGc = async (): Promise<void> => {
  if (globalThis.gc === undefined) {
    throw new Error('Memory diagnostics require --expose-gc.');
  }

  for (let attempt = 0; attempt < 3; attempt++) {
    await new Promise(resolve => setTimeout(resolve, 0));
    globalThis.gc();
  }
};

const packTransforms = (): object => {
  const buffer = new TransformBuffer();
  const matrices = Array.from(
    { length: count },
    (_, index) => new Matrix(1 + (index % 17) / 17, -index / 193, index * 0.625, index / 233, -1 - (index % 29) / 29, -index * 0.375),
  );
  const tint = new Color(31, 127, 254, 0.625);

  const run = (): number => {
    buffer.begin(count);

    for (let index = 0; index < count; index++) {
      buffer.write(index, matrices[index]!, tint, (index % 3) as PixelSnapMode);
    }

    return buffer.commitSnapshot().hash;
  };

  let checksum = 0;

  for (let frame = 0; frame < warmup; frame++) {
    checksum = run();
  }

  globalThis.gc?.();
  const samplesMs: number[] = [];

  for (let frame = 0; frame < frames; frame++) {
    const started = performance.now();
    checksum = run();
    samplesMs.push(performance.now() - started);
  }

  const sorted = [...samplesMs].sort((a, b) => a - b);
  const percentile = (fraction: number): number => sorted[Math.min(sorted.length - 1, Math.ceil(sorted.length * fraction) - 1)]!;

  return {
    boundary: 'TransformBuffer.begin + count writes of existing matrices + commitSnapshot; CPU only, no rendering or GPU',
    count,
    warmup,
    frames,
    samplesMs,
    medianMs: percentile(0.5),
    p95Ms: percentile(0.95),
    worstMs: sorted[sorted.length - 1],
    checksum,
    rowBackingBytes: buffer.data.byteLength + buffer.tintData.byteLength,
  };
};

const createRetiredPopulation = (): { references: Array<WeakRef<Container>>; afterMarks: NodeJS.MemoryUsage } => {
  const nodes = Array.from({ length: count }, () => new Container());

  for (let generation = 0; generation < generations; generation++) {
    for (const node of nodes) {
      detachedNodeDirtyIndex.mark(node, generation % 2 === 0 ? DirtyChannel.Transform : DirtyChannel.Tint);
    }

    if (generation + 1 < generations) {
      detachedNodeDirtyIndex.advance();
    }
  }

  globalThis.gc?.();
  const afterMarks = process.memoryUsage();
  const references = nodes.map(node => new WeakRef(node));

  for (const node of nodes) {
    node.destroy();
  }

  return { references, afterMarks };
};

const measureRetention = async (): Promise<object> => {
  detachedNodeDirtyIndex.reset();
  await forceGc();
  const before = process.memoryUsage();
  const { references, afterMarks } = createRetiredPopulation();
  await forceGc();
  const afterDestroy = process.memoryUsage();
  const retainedNodes = references.reduce((total, reference) => total + Number(reference.deref() !== undefined), 0);
  const sequenceWhileAlive = detachedNodeDirtyIndex.sequence;
  detachedNodeDirtyIndex.reset();
  await forceGc();
  const afterReset = process.memoryUsage();
  const retainedNodesAfterReset = references.reduce((total, reference) => total + Number(reference.deref() !== undefined), 0);

  return {
    boundary:
      'Repeated dirty-generation migration, node.destroy, macrotask hops and forced GC with index alive; reset is a separate control',
    count,
    generations,
    sequenceWhileAlive,
    retainedNodes,
    retainedNodesAfterReset,
    before,
    afterMarks,
    afterDestroy,
    afterReset,
    note: 'Heap deltas include WeakRef wrappers and bucket backing storage; retainedNodes is a reachability observation, not allocation traffic or GPU memory.',
  };
};

if (values.mode !== 'transform' && values.mode !== 'dirty-retention') {
  throw new Error('mode must be transform or dirty-retention.');
}

const result = {
  schema: 1,
  mode: values.mode,
  recordedAt: new Date().toISOString(),
  provenance,
  measurement: values.mode === 'transform' ? packTransforms() : await measureRetention(),
};
const serialized = `${JSON.stringify(result, null, 2)}\n`;

if (values.out !== undefined) {
  writeFileSync(values.out, serialized);
}

process.stdout.write(serialized);
