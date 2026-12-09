/**
 * Rendering benchmark - CPU-side traversal / culling cost.
 *
 * Measures wall-clock time for Container.render() across scenes of varying
 * density and camera coverage.  No GPU work is performed: the stub backend
 * records draw calls but never actually submits them to a GPU.
 *
 * Output: test/perf/results/rendering.{json,md}
 */

import { performance } from 'node:perf_hooks';

import { Container } from '../../src/rendering/Container';
import { Drawable } from '../../src/rendering/Drawable';
import { MeshMaterial } from '../../src/rendering/material/MeshMaterial';
import type { RenderBackend } from '../../src/rendering/RenderBackend';
import { createRenderStats, resetRenderStats } from '../../src/rendering/RenderStats';
import { RenderTarget } from '../../src/rendering/RenderTarget';
import { Shader } from '../../src/rendering/shader/Shader';
import { RenderTexture } from '../../src/rendering/texture/RenderTexture';
import { BlendModes } from '../../src/rendering/types';
import { createRenderBackendDouble } from '../support/render-backend-double';
import type { BenchmarkResult, ColumnDef } from './harness';
import { formatResults, runScenario as measureScenario, writeResults } from './harness';

// ---------------------------------------------------------------------------
// Rendering-specific types
// ---------------------------------------------------------------------------

interface RenderingScenario {
  readonly name: string;
  readonly root: Container;
  beforeFrame(frame: number, runtime: RenderBackend): void;
}

interface RenderingResult extends BenchmarkResult {
  readonly nodeCount: number;
  readonly avgDrawn: number;
  readonly avgCulled: number;
}

// ---------------------------------------------------------------------------
// Stub runtime
// ---------------------------------------------------------------------------

const VIEWPORT_W = 800;
const VIEWPORT_H = 600;
const FRAME_COUNT = 240;

const createStubRuntime = (): RenderBackend => {
  const renderTarget = new RenderTarget(VIEWPORT_W, VIEWPORT_H, true);
  const stats = createRenderStats();

  return {
    ...createRenderBackendDouble({ renderTarget, stats }),
    stats,
    renderTarget,
    get view() {
      return renderTarget.view;
    },
    async initialize() {
      return this;
    },
    resetStats() {
      resetRenderStats(stats);

      return this;
    },
    clear() {
      return this;
    },
    resize(w, h) {
      renderTarget.resize(w, h);

      return this;
    },
    setView(v) {
      renderTarget.setView(v);

      return this;
    },
    setRenderTarget() {
      return this;
    },
    pushScissorRect() {
      return this;
    },
    popScissorRect() {
      return this;
    },
    composeWithAlphaMask() {
      return this;
    },
    acquireRenderTexture(w, h) {
      return new RenderTexture(w, h);
    },
    releaseRenderTexture(t) {
      t.destroy();

      return this;
    },
    draw() {
      stats.submittedNodes++;

      return this;
    },
    execute() {
      return this;
    },
    flush() {
      return this;
    },
    destroy() {
      renderTarget.destroy();
    },
  };
};

// ---------------------------------------------------------------------------
// Scene helpers
// ---------------------------------------------------------------------------

const createNode = (x: number, y: number, size = 16): Drawable => {
  const node = new Drawable();
  node.setLocalBounds(0, 0, size, size);
  node.setPosition(x, y);

  return node;
};

const createGridScene = (cols: number, rows: number, spacing: number, ox = 0, oy = 0): Container => {
  const root = new Container();

  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < cols; c++) {
      root.addChild(createNode(ox + c * spacing, oy + r * spacing));
    }
  }

  return root;
};

// ---------------------------------------------------------------------------
// Scenario runner
// ---------------------------------------------------------------------------

const runScenario = (scenario: RenderingScenario): RenderingResult => {
  const runtime = createStubRuntime();
  let frameTimeSum = 0;
  let drawnSum = 0;
  let culledSum = 0;
  const samplesMs = new Array<number>(FRAME_COUNT);

  for (let frame = 0; frame < FRAME_COUNT; frame++) {
    runtime.resetStats();
    scenario.beforeFrame(frame, runtime);

    const t0 = performance.now();
    scenario.root.render(runtime);
    runtime.flush();
    const elapsed = performance.now() - t0;

    samplesMs[frame] = elapsed;
    frameTimeSum += elapsed;

    drawnSum += runtime.stats.submittedNodes;
    culledSum += runtime.stats.culledNodes;
  }

  // Storage is allocated before timing; distribution work happens afterward.
  // Preserve every cold-inclusive sample and the existing rounded mean.
  const sorted = [...samplesMs].sort((a, b) => a - b);
  const middle = Math.floor(FRAME_COUNT / 2);
  const result: RenderingResult = {
    scenario: scenario.name,
    iterations: FRAME_COUNT,
    avgMs: Number((frameTimeSum / FRAME_COUNT).toFixed(4)),
    minMs: Number(sorted[0]!.toFixed(4)),
    maxMs: Number(sorted[sorted.length - 1]!.toFixed(4)),
    medianMs: (sorted[middle - 1]! + sorted[middle]!) / 2,
    p95Ms: sorted[Math.ceil(FRAME_COUNT * 0.95) - 1],
    p99Ms: sorted[Math.ceil(FRAME_COUNT * 0.99) - 1],
    samplesMs,
    nodeCount: scenario.root.children.length,
    avgDrawn: Number((drawnSum / FRAME_COUNT).toFixed(1)),
    avgCulled: Number((culledSum / FRAME_COUNT).toFixed(1)),
  };

  scenario.root.destroy();
  runtime.destroy();

  return result;
};

// ---------------------------------------------------------------------------
// Scenarios
// ---------------------------------------------------------------------------

const scenarios: RenderingScenario[] = [
  {
    name: 'dense-visible',
    root: createGridScene(200, 40, 20),
    beforeFrame: () => {
      /* camera at origin - most nodes visible */
    },
  },
  {
    name: 'dense-mostly-offscreen',
    root: createGridScene(200, 40, 20, 5000, 5000),
    beforeFrame: () => {
      /* all nodes placed far off-screen */
    },
  },
  {
    name: 'camera-pan',
    root: createGridScene(300, 20, 18),
    beforeFrame: (frame, runtime) => {
      runtime.view.setCenter(400 + frame * 18, 300);
    },
  },
];

/**
 * Isolates renderer-key preparation from GPU execution. Stable interleaved
 * materials expose registry/string work; the mutation variant invalidates a
 * key on every read so cache-hit results cannot conceal its worst-case cost.
 * Identical source and harness run on both comparison revisions.
 */
const runMaterialKeys = (count: number, mutate: boolean): BenchmarkResult => {
  const readsPerTick = 16384;
  const materials = Array.from(
    { length: count },
    () =>
      new MeshMaterial({
        shader: new Shader({ glsl: { vertex: 'void main() {}', fragment: 'void main() {}' } }),
      }),
  );
  let checksum = 0;

  const tick = (): void => {
    for (let read = 0; read < readsPerTick; read++) {
      const material = materials[read % count]!;

      if (mutate) {
        material.blendMode = material.blendMode === BlendModes.Normal ? BlendModes.Additive : BlendModes.Normal;
      }

      checksum = (checksum + material.pipelineKey) >>> 0;
    }
  };

  const result = measureScenario(
    {
      name: `material-keys-${count}-${mutate ? 'blend-change-per-read' : 'stable'}`,
      setup: () => {
        for (let warmup = 0; warmup < 32; warmup++) {
          tick();
        }
      },
      tick,
      teardown: () => {
        for (const material of materials) {
          material.destroy();
        }
      },
    },
    FRAME_COUNT,
  );

  return { ...result, extra: { materials: count, readsPerTick, checksum } };
};

// ---------------------------------------------------------------------------
// Entry point
// ---------------------------------------------------------------------------

const EXTRA_COLUMNS: ColumnDef[] = [
  { key: 'scenario', header: 'Scenario', align: 'left' },
  { key: 'iterations', header: 'Frames', align: 'right' },
  { key: 'nodeCount', header: 'Nodes', align: 'right' },
  { key: 'avgMs', header: 'Avg Frame ms', align: 'right' },
  { key: 'avgDrawn', header: 'Avg Drawn', align: 'right' },
  { key: 'avgCulled', header: 'Avg Culled', align: 'right' },
];

const run = (): void => {
  console.log('ExoJS rendering benchmark (CPU-side traversal/culling)');
  const results = scenarios.map(runScenario);
  console.table(results);
  console.log('\nMarkdown table:\n');
  console.log(formatResults(results, EXTRA_COLUMNS));
  writeResults('rendering', 'Rendering Benchmark', results, EXTRA_COLUMNS);

  const materialResults = [1, 16, 256].flatMap(count => [runMaterialKeys(count, false), runMaterialKeys(count, true)]);
  const materialColumns: ColumnDef[] = [
    { key: 'scenario', header: 'Scenario', align: 'left' },
    { key: 'materials', header: 'Materials', align: 'right' },
    { key: 'readsPerTick', header: 'Reads per tick', align: 'right' },
    { key: 'avgMs', header: 'Avg ms', align: 'right' },
    { key: 'minMs', header: 'Min ms', align: 'right' },
    { key: 'maxMs', header: 'Max ms', align: 'right' },
  ];
  console.log('Material pipeline-key preparation (CPU only, includes worst-case mutation)');
  console.log(formatResults(materialResults, materialColumns));
  writeResults('material-keys', 'Material Pipeline-Key Preparation', materialResults, materialColumns);
};

run();
