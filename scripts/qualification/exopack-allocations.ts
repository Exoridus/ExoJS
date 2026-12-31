/**
 * Sample cumulative V8 heap allocation, including collected objects, separately
 * from retained process memory. Run after an ordinary production build:
 * node --expose-gc scripts/qualification/exopack-allocations.ts --file <initial.exopack>
 * Writes a readable JSON summary and a deterministic gzip of the complete report.
 */
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { createReadStream, readFileSync } from 'node:fs';
import { glob, mkdir, open, readFile, stat, writeFile } from 'node:fs/promises';
import { Session } from 'node:inspector/promises';
import { cpus } from 'node:os';
import { basename, dirname, extname, join, relative, resolve } from 'node:path';
import { performance, PerformanceObserver } from 'node:perf_hooks';
import { setImmediate as nextTurn } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { gzipSync } from 'node:zlib';

import type { Loader as LoaderInstance } from '../../src/assets/Loader.ts';
import type { AssetPack as PackInstance } from '../../src/assets/exopack/AssetPack.ts';
import { coreSourceRoots, hashSourceTree, readSourceStamp } from '../source-hash.ts';

const PHASES = ['metadata-open', 'loader-mount', 'warm-sparse-reads', 'large-stream'] as const;
type Phase = (typeof PHASES)[number];
type Cell = Phase | 'collected-object-probe';

interface ProfileNode {
  id: number;
  selfSize: number;
  callFrame: { functionName: string; scriptId: string; url: string; lineNumber: number; columnNumber: number };
  children: ProfileNode[];
}

/** Current V8 protocol fields are newer than Node's generated inspector declarations. */
interface SamplingProfile {
  head: ProfileNode;
  samples: Array<{ size: number; nodeId: number; ordinal: number }>;
}

interface MemoryReading {
  heapUsed: number;
  arrayBuffers: number;
  external: number;
  rss: number;
}

interface GcEvent {
  startTime: number;
  durationMs: number;
  kind: number;
  flags: number;
}

interface WorkloadResult {
  operations: number;
  returnedBytes: number;
  checksum: number;
}

const root = resolve(import.meta.dirname, '../..');
const script = fileURLToPath(import.meta.url);
const { values } = parseArgs({
  options: {
    file: { type: 'string' },
    output: { type: 'string', default: 'scripts/qualification/results/exopack/allocations.json' },
    count: { type: 'string', default: '100000' },
    repeats: { type: 'string', default: '3' },
    interval: { type: 'string', default: '32768' },
    cell: { type: 'string' },
  },
});
const count = Number(values.count);
const repeats = Number(values.repeats);
const interval = Number(values.interval);

assert(values.file, 'Pass --file pointing to the initial.exopack fixture produced by exopack-performance.ts.');
assert(Number.isSafeInteger(count) && count > 0 && count <= 100_000);
assert(Number.isSafeInteger(repeats) && repeats > 0 && repeats <= 10);
assert(Number.isSafeInteger(interval) && interval >= 4096 && interval <= 1024 * 1024);
const filePath = resolve(values.file);
const samplingOptions = {
  samplingInterval: interval,
  includeObjectsCollectedByMajorGC: true,
  includeObjectsCollectedByMinorGC: true,
};
const digest = (bytes: Uint8Array): string => createHash('sha256').update(bytes).digest('hex');
const keyAt = (index: number): string => `catalog/${String(index).padStart(6, '0')}.json`;
const sparseKeys = Array.from({ length: 100 }, (_, index) => keyAt((index * 997) % count));

const memory = (): MemoryReading => {
  const { heapUsed, arrayBuffers, external, rss } = process.memoryUsage();

  return { heapUsed, arrayBuffers, external, rss };
};

const memoryDelta = (before: MemoryReading, after: MemoryReading): MemoryReading => ({
  heapUsed: after.heapUsed - before.heapUsed,
  arrayBuffers: after.arrayBuffers - before.arrayBuffers,
  external: after.external - before.external,
  rss: after.rss - before.rss,
});

const collect = async (): Promise<void> => {
  const gc = (globalThis as unknown as { gc?: () => void }).gc;

  assert(gc, 'Run this harness with --expose-gc.');
  gc();
  await nextTurn();
  gc();
  await nextTurn();
};

const normalizeUrl = (url: string): string => {
  const path = url.startsWith('file:') ? fileURLToPath(url) : url;
  const portable = path.replaceAll('\\', '/');

  return portable.startsWith(`${root.replaceAll('\\', '/')}/`) ? relative(root, path).replaceAll('\\', '/') : url;
};

const summarizeProfile = (profile: SamplingProfile) => {
  assert(Array.isArray(profile.samples), 'This V8 inspector does not expose the required sampling records.');
  const pending = [profile.head];
  const sites = [];
  let treeEstimate = 0;

  while (pending.length > 0) {
    const node = pending.pop()!;

    assert(Number.isFinite(node.selfSize) && node.selfSize >= 0);
    node.callFrame.url = normalizeUrl(node.callFrame.url);
    treeEstimate += node.selfSize;
    sites.push({ nodeId: node.id, estimatedBytes: node.selfSize, ...node.callFrame });
    pending.push(...node.children);
  }

  let sampleEstimate = 0;

  for (const sample of profile.samples) {
    assert(Number.isFinite(sample.size) && sample.size >= 0);
    sampleEstimate += sample.size;
  }

  return {
    estimatedAllocatedHeapBytes: sampleEstimate,
    callTreeEstimatedBytes: treeEstimate,
    sampleRecords: profile.samples.length,
    callTreeNodes: sites.length,
    topSelfAllocationSites: sites.sort((a, b) => b.estimatedBytes - a.estimatedBytes).slice(0, 20),
    profile,
  };
};

let probeReference: WeakRef<number[]> | undefined;

const collectedObjectProbe = async (): Promise<WorkloadResult> => {
  const arrays: number[][] = [];

  for (let index = 0; index < 1024; index++) {
    arrays.push(new Array<number>(1024).fill(index));
  }

  probeReference = new WeakRef(arrays[0]!);
  const checksum = arrays[1023]![1023]!;

  arrays.length = 0;

  return { operations: 1024, returnedBytes: 0, checksum };
};

const profileWorkload = async (run: () => Promise<WorkloadResult>) => {
  const session = new Session();
  const events: GcEvent[] = [];
  let observedStart = Number.POSITIVE_INFINITY;
  const observer = new PerformanceObserver(list => {
    for (const entry of list.getEntries()) {
      if (entry.startTime >= observedStart) {
        const detail = (entry as typeof entry & { detail: { kind: number; flags: number } }).detail;

        events.push({ startTime: entry.startTime, durationMs: entry.duration, kind: detail.kind, flags: detail.flags });
      }
    }
  });

  session.connect();
  observer.observe({ entryTypes: ['gc'] });

  try {
    await session.post('HeapProfiler.enable');
    await collect();
    const before = memory();

    observedStart = performance.now();
    await session.post('HeapProfiler.startSampling', samplingOptions);
    const workloadStart = performance.now();
    const workload = await run();
    const workloadEnd = performance.now();
    const afterOperation = memory();
    const retentionStart = performance.now();

    await collect();
    const retentionEnd = performance.now();
    // The inspector result is not materialized until AFTER this retained snapshot.
    const afterForcedGc = memory();
    const response = await session.post('HeapProfiler.stopSampling');

    await nextTurn();
    const gcEvents = events.map(event => ({
      ...event,
      startOffsetMs: event.startTime - workloadStart,
      stage:
        event.startTime >= workloadStart && event.startTime < workloadEnd
          ? 'workload'
          : event.startTime >= retentionStart && event.startTime < retentionEnd
            ? 'forced-retention'
            : 'profiler-lifecycle',
    }));

    return {
      workload,
      profiledWorkloadMs: workloadEnd - workloadStart,
      memory: { before, afterOperation, afterForcedGc, retainedDelta: memoryDelta(before, afterForcedGc) },
      forcedRetentionCollections: 2,
      garbageCollection: {
        workloadEvents: gcEvents.filter(event => event.stage === 'workload').length,
        workloadDurationMs: gcEvents.filter(event => event.stage === 'workload').reduce((sum, event) => sum + event.durationMs, 0),
        forcedRetentionEvents: gcEvents.filter(event => event.stage === 'forced-retention').length,
        forcedRetentionDurationMs: gcEvents
          .filter(event => event.stage === 'forced-retention')
          .reduce((sum, event) => sum + event.durationMs, 0),
        events: gcEvents,
      },
      sampling: summarizeProfile(response.profile as unknown as SamplingProfile),
    };
  } finally {
    observer.disconnect();
    session.disconnect();
  }
};

const measureCell = async (phase: Cell) => {
  const { AssetPack } = (await import(
    new URL('../../dist/esm/assets/exopack/index.js', import.meta.url).href
  )) as typeof import('../../src/assets/exopack/index.ts');
  const { Loader } = (await import(
    new URL('../../dist/esm/assets/index.js', import.meta.url).href
  )) as typeof import('../../src/assets/index.ts');
  const file = await open(filePath, 'r');
  const byteLength = (await file.stat()).size;
  const io = { requests: 0, acquiredBytes: 0 };
  const originalFetch = globalThis.fetch;
  let pack: PackInstance | undefined;
  let loader: LoaderInstance | undefined;

  // Initialize Node's web constructors before recording a workload.
  assert.equal(new Response(null, { headers: new Headers() }).status, 200);

  globalThis.fetch = async (_input, init) => {
    const match = /^bytes=(\d+)-(\d+)$/u.exec(new Headers(init?.headers).get('range') ?? '');

    assert(match, 'The allocation fixture permits only explicit range requests.');
    const start = Number(match[1]);
    const end = Number(match[2]);

    assert(start >= 0 && end >= start && end < byteLength);
    const bytes = new Uint8Array(end - start + 1);
    let position = 0;

    while (position < bytes.length) {
      const read = await file.read(bytes, position, bytes.length - position, start + position);

      assert(read.bytesRead > 0);
      position += read.bytesRead;
    }

    io.requests++;
    io.acquiredBytes += bytes.length;

    return new Response(bytes, {
      status: 206,
      headers: {
        'content-length': String(bytes.length),
        'content-range': `bytes ${start}-${end}/${byteLength}`,
        etag: '"allocation-fixture-version"',
        'accept-ranges': 'bytes',
      },
    });
  };

  try {
    if (phase !== 'metadata-open' && phase !== 'collected-object-probe') {
      pack = new AssetPack('https://allocation.invalid/content.exopack');
      await pack.open();
      assert.equal(pack.count, count + 3);
    }

    if (phase === 'warm-sparse-reads' || phase === 'large-stream') {
      loader = new Loader({ basePath: 'https://allocation.invalid/loose/' });
      await loader.mount(pack!);
    }

    if (phase === 'warm-sparse-reads') {
      for (const key of sparseKeys) {
        await pack!.read(key);
      }
    }

    const beforeIo = { ...io };
    const result = await profileWorkload(async () => {
      if (phase === 'collected-object-probe') {
        return collectedObjectProbe();
      }

      if (phase === 'metadata-open') {
        pack = new AssetPack('https://allocation.invalid/content.exopack');
        await pack.open();
        assert.equal(pack.count, count + 3);

        return { operations: 1, returnedBytes: 0, checksum: pack.count };
      }

      if (phase === 'loader-mount') {
        loader = new Loader({ basePath: 'https://allocation.invalid/loose/' });
        await loader.mount(pack!);

        return { operations: 1, returnedBytes: 0, checksum: pack!.count };
      }

      let operations = 0;
      let returnedBytes = 0;
      let checksum = 0;

      if (phase === 'warm-sparse-reads') {
        for (let index = 0; index < 1000; index++) {
          const bytes = await pack!.read(sparseKeys[index % sparseKeys.length]!);

          operations++;
          returnedBytes += bytes.byteLength;
          checksum += bytes[0] ?? 0;
        }
      } else {
        for await (const bytes of pack!.stream('large/geometry.bin')) {
          operations++;
          returnedBytes += bytes.byteLength;
          checksum += bytes[0] ?? 0;
        }

        assert.equal(returnedBytes, 8 * 1024 * 1024);
      }

      return { operations, returnedBytes, checksum };
    });
    const acquiredBytes = io.acquiredBytes - beforeIo.acquiredBytes;

    if (phase === 'warm-sparse-reads' || phase === 'loader-mount') {
      assert.equal(acquiredBytes, 0, 'This phase must reuse its already acquired metadata/payload blocks.');
    }

    if (phase === 'collected-object-probe') {
      assert.equal(probeReference?.deref(), undefined, 'The probe object must be collected before inspecting allocation history.');
      assert(
        result.sampling.topSelfAllocationSites.some(
          site => site.functionName === 'collectedObjectProbe' && site.estimatedBytes > 1024 * 1024,
        ),
        'Collected-object sampling was not observed; do not publish live-only allocation results.',
      );
    }

    return {
      phase,
      ...result,
      io: { acquiredBytes, requests: io.requests - beforeIo.requests },
      packStats: pack?.stats ?? null,
    };
  } finally {
    loader?.destroy();
    await pack?.close();
    globalThis.fetch = originalFetch;
    await file.close();
  }
};

const hashFile = async (path: string): Promise<string> => {
  const hash = createHash('sha256');

  for await (const bytes of createReadStream(path)) {
    hash.update(bytes as Buffer);
  }

  return hash.digest('hex');
};

const artifactIdentity = async () => {
  const paths = [];

  for await (const path of glob('**/*.js', { cwd: join(root, 'dist/esm') })) {
    paths.push(path);
  }

  paths.sort();
  const hash = createHash('sha256');

  for (const path of paths) {
    hash
      .update(path)
      .update('\0')
      .update(await readFile(join(root, 'dist/esm', path)))
      .update('\0');
  }

  return { sha256: hash.digest('hex'), javaScriptFiles: paths.length };
};

const distribution = (observations: number[]) => {
  const sorted = observations.toSorted((a, b) => a - b);

  assert(sorted.length > 0);

  return {
    min: sorted[0]!,
    median: (sorted[Math.floor((sorted.length - 1) / 2)]! + sorted[Math.floor(sorted.length / 2)]!) / 2,
    max: sorted[sorted.length - 1]!,
  };
};

if (values.cell !== undefined) {
  assert(values.cell === 'collected-object-probe' || PHASES.includes(values.cell as Phase));
  process.stdout.write(JSON.stringify(await measureCell(values.cell as Cell)));
} else {
  const sourceHash = hashSourceTree(coreSourceRoots(root));

  assert.equal(readSourceStamp(join(root, 'dist')), sourceHash, 'Run pnpm build before profiling the production artifacts.');
  const artifact = await artifactIdentity();
  const fixtureHash = await hashFile(filePath);
  const execute = (phase: Cell) =>
    JSON.parse(
      execFileSync(
        process.execPath,
        ['--expose-gc', script, '--cell', phase, '--file', filePath, '--count', String(count), '--interval', String(interval)],
        { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 },
      ),
    ) as Awaited<ReturnType<typeof measureCell>>;
  const probe = execute('collected-object-probe');
  const measurements: Array<Awaited<ReturnType<typeof measureCell>> & { repeat: number }> = [];

  for (let repeat = 0; repeat < repeats; repeat++) {
    for (let offset = 0; offset < PHASES.length; offset++) {
      const phase = PHASES[(repeat + offset) % PHASES.length]!;

      measurements.push({ repeat, ...execute(phase) });
    }
  }

  assert.equal(await hashFile(filePath), fixtureHash, 'The fixture changed during profiling.');
  assert.equal(hashSourceTree(coreSourceRoots(root)), sourceHash, 'Runtime sources changed during profiling.');
  assert.deepEqual(await artifactIdentity(), artifact, 'Built JavaScript changed during profiling.');
  const summaries = PHASES.map(phase => {
    const cells = measurements.filter(cell => cell.phase === phase);

    return {
      phase,
      estimatedAllocatedHeapBytes: distribution(cells.map(cell => cell.sampling.estimatedAllocatedHeapBytes)),
      retainedHeapDeltaBytes: distribution(cells.map(cell => cell.memory.retainedDelta.heapUsed)),
      retainedArrayBufferDeltaBytes: distribution(cells.map(cell => cell.memory.retainedDelta.arrayBuffers)),
      workloadGcEvents: distribution(cells.map(cell => cell.garbageCollection.workloadEvents)),
      workloadGcReportedDurationMs: distribution(cells.map(cell => cell.garbageCollection.workloadDurationMs)),
    };
  });
  const report = {
    schema: 1,
    generatedAt: new Date().toISOString(),
    scope:
      'Sampled cumulative V8 heap allocation and phase memory/GC observations; not exact allocation counts, exact temporary bytes or runtime throughput.',
    environment: {
      node: process.version,
      v8: process.versions.v8,
      platform: process.platform,
      architecture: process.arch,
      cpu: cpus()[0]?.model,
      logicalCpus: cpus().length,
    },
    source: {
      repositoryHead: execFileSync('git', ['rev-parse', 'HEAD'], { cwd: root, encoding: 'utf8' }).trim(),
      buildSourceHash: sourceHash,
      artifact,
      harness: { file: 'scripts/qualification/exopack-allocations.ts', sha256: digest(readFileSync(script)) },
      fixtureBuilder: {
        file: 'scripts/qualification/exopack-performance.ts',
        sha256: digest(readFileSync(join(root, 'scripts/qualification/exopack-performance.ts'))),
      },
    },
    fixture: { sha256: fixtureHash, bytes: (await stat(filePath)).size, catalogEntries: count, totalEntries: count + 3 },
    sampling: samplingOptions,
    repeats,
    command: 'node --expose-gc scripts/qualification/exopack-allocations.ts --file <initial.exopack> [--output results.json]',
    methodology: [
      'Each phase/repetition uses a fresh Node process; runtime imports, Node Response/Headers priming and phase prerequisites are outside sampling.',
      'The fixture transport is positional file reads wrapped in Fetch Response/Headers, as in the storage benchmark; it is not a real browser or network.',
      'Metadata opening includes AssetPack construction. Loader mount includes Loader construction against an already opened pack.',
      'Warm sparse reads repeat 100 prewarmed keys 10 times and assert zero source bytes. Large streaming begins with no acquired payload blocks.',
      'Two explicit collections and event-loop turns precede each baseline and retained snapshot. The retained snapshot precedes inspector profile materialization.',
      'Retained checkpoints are process-level observations with the sampler active; inspector bookkeeping and transport/runtime state are included.',
      'V8 weighted sampling records estimate cumulative allocated heap bytes, including collected objects. Sample records are not object counts.',
      'ArrayBuffer backing storage is not a cumulative V8 heap allocation metric. arrayBuffers is observed separately and is already included in external.',
      'Memory readings are checkpoints, not continuous peaks; metrics must not be summed into a synthetic peak.',
      'Sampled allocated bytes minus retained heap is not an exact temporary-allocation measure and is intentionally not reported as one.',
      'Profiling and forced GC perturb timings and GC behavior. The reported operation duration is diagnostic; use the unprofiled storage benchmark for timing.',
      'GC event durations are reported observations, not exact stop-the-world pauses, and must not be added to the enclosing workload duration.',
      'Harness, transport, promises and profiler lifecycle allocations are included. No empty-control subtraction is applied.',
    ],
    references: [
      'https://chromedevtools.github.io/devtools-protocol/tot/HeapProfiler/',
      'https://nodejs.org/api/inspector.html',
      'https://nodejs.org/api/process.html#processmemoryusage',
      'https://nodejs.org/learn/diagnostics/memory/using-gc-traces',
    ],
    collectedObjectProbe: probe,
    summaries,
    measurements,
  };
  const output = resolve(values.output);
  const detailOutput = join(dirname(output), `${basename(output, extname(output))}-detail.json.gz`);
  const detailBytes = Buffer.from(`${JSON.stringify(report, null, 2)}\n`);
  const detailGzip = gzipSync(detailBytes, { level: 9 });

  const withoutRawProfile = <T extends Awaited<ReturnType<typeof measureCell>>>(cell: T) => {
    const { profile, ...sampling } = cell.sampling;

    return { ...cell, sampling };
  };

  assert.equal(detailGzip.readUInt32LE(4), 0, 'The gzip header must have a deterministic zero timestamp.');
  const summary = {
    ...report,
    schema: 2,
    detailReport: {
      file: basename(detailOutput),
      encoding: 'gzip',
      compressionLevel: 9,
      gzipMtime: 0,
      sha256: digest(detailGzip),
      compressedBytes: detailGzip.byteLength,
      uncompressedSha256: digest(detailBytes),
      uncompressedBytes: detailBytes.byteLength,
      schema: report.schema,
    },
    collectedObjectProbe: withoutRawProfile(probe),
    measurements: measurements.map(withoutRawProfile),
  };

  await mkdir(dirname(output), { recursive: true });
  await writeFile(detailOutput, detailGzip);
  await writeFile(output, `${JSON.stringify(summary, null, 2)}\n`);
  console.log(JSON.stringify({ output, detailOutput, phases: PHASES.length, repeats, sampledProfiles: measurements.length + 1 }));
}
