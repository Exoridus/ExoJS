/**
 * Scene-graph benchmark - Container / SceneNode operation cost.
 *
 * Measures the CPU cost of transform invalidation cascades, bounds cache
 * reads, addChild/removeChild churn, and z-index update churn.
 *
 * Output: test/perf/results/scene-graph.{json,md}
 */

import { SceneNode } from '../../src/core/SceneNode';
import { Container } from '../../src/rendering/Container';
import { Drawable } from '../../src/rendering/Drawable';
import { RetainedContainer } from '../../src/rendering/RetainedContainer';
import { Sprite } from '../../src/rendering/sprite/Sprite';
import type { BenchmarkResult } from './harness';
import { runScenario, writeResults } from './harness';

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

const makeDrawable = (x = 0, y = 0, size = 16): Drawable => {
  const d = new Drawable();
  d.setLocalBounds(0, 0, size, size);
  d.setPosition(x, y);

  return d;
};

// ---------------------------------------------------------------------------
// Results accumulator
// ---------------------------------------------------------------------------

const results: BenchmarkResult[] = [];

// ---------------------------------------------------------------------------
// Scenario 1 - Deep tree transform invalidation
// Levels: 1+10+100+1000+10000 = 11111 nodes
// Each iteration sets position on the root. Descendant matrices are lazy,
// so this measures invalidation only, not a whole-tree matrix recompute.
// ---------------------------------------------------------------------------

{
  let root: Container | null = null;

  results.push(
    runScenario({
      name: 'deep-tree-invalidation-11k',
      setup() {
        root = new Container();

        // Level 1 → 10 children of root
        for (let a = 0; a < 10; a++) {
          const lvl1 = new Container();
          root.addChild(lvl1);

          // Level 2 → 10 children each (100 total)
          for (let b = 0; b < 10; b++) {
            const lvl2 = new Container();
            lvl1.addChild(lvl2);

            // Level 3 → 10 children each (1000 total)
            for (let c = 0; c < 10; c++) {
              const lvl3 = new Container();
              lvl2.addChild(lvl3);

              // Level 4 → 10 leaf drawables each (10000 total)
              for (let d = 0; d < 10; d++) {
                lvl3.addChild(makeDrawable(d * 20, c * 20));
              }
            }
          }
        }
      },
      tick(i) {
        // Setting position triggers _setPositionDirty → _invalidateSubtreeTransform on root
        root!.setPosition(i % 100, i % 100);
      },
      teardown() {
        root!.destroy();
        root = null;
      },
    }),
  );
}

// ---------------------------------------------------------------------------
// Scenario 2 - Bounds cache reads (1 000 nodes, 100 getBounds() calls/frame)
// ---------------------------------------------------------------------------

{
  let root: Container | null = null;
  const nodes: Drawable[] = [];

  results.push(
    runScenario({
      name: 'bounds-cache-1k-nodes',
      setup() {
        root = new Container();

        for (let i = 0; i < 1000; i++) {
          const d = makeDrawable((i % 50) * 20, Math.floor(i / 50) * 20);
          root.addChild(d);
          nodes.push(d);
        }
      },
      tick(i) {
        // Invalidate once every 10 frames to mix cache-hit and recompute paths
        if (i % 10 === 0) {
          root!.setPosition(i % 50, 0);
        }

        // Read bounds on 100 random-ish nodes
        for (let j = 0; j < 100; j++) {
          nodes[(i * 97 + j * 31) % nodes.length].getBounds();
        }
      },
      teardown() {
        root!.destroy();
        root = null;
        nodes.length = 0;
      },
    }),
  );
}

// ---------------------------------------------------------------------------
// Scenario 3 - addChild/removeChild churn (1 000 nodes, 50 swaps/frame)
// ---------------------------------------------------------------------------

{
  let parentA: Container | null = null;
  let parentB: Container | null = null;
  const pool: Drawable[] = [];

  results.push(
    runScenario({
      name: 'addchild-removechild-churn',
      setup() {
        parentA = new Container();
        parentB = new Container();

        for (let i = 0; i < 1000; i++) {
          const d = makeDrawable(i * 5, 0);
          pool.push(d);
          parentA.addChild(d);
        }
      },
      tick(frame) {
        // Move 50 nodes from A→B or B→A each frame, alternating
        const src = frame % 2 === 0 ? parentA! : parentB!;
        const dest = frame % 2 === 0 ? parentB! : parentA!;
        const srcChildren = src.children;

        const count = Math.min(50, srcChildren.length);
        const toMove: Drawable[] = [];

        for (let i = 0; i < count; i++) {
          toMove.push(srcChildren[i] as Drawable);
        }

        for (const child of toMove) {
          dest.addChild(child);
        }
      },
      teardown() {
        // All nodes are inside one of the parents
        parentA!.destroy();
        parentB!.destroy();
        parentA = null;
        parentB = null;
        pool.length = 0;
      },
    }),
  );
}

// ---------------------------------------------------------------------------
// Scenario 4 - zIndex churn (1 000 children, random z updates every frame)
// ---------------------------------------------------------------------------

{
  let root: Container | null = null;
  let state = 0x506f7365;

  const nextZ = (): number => {
    state ^= state << 13;
    state ^= state >>> 17;
    state ^= state << 5;

    return (state >>> 0) % 1000;
  };

  results.push(
    runScenario({
      name: 'zindex-churn-1k',
      setup() {
        root = new Container();
        state = 0x506f7365;

        for (let i = 0; i < 1000; i++) {
          const d = makeDrawable(i * 2, 0);
          d.zIndex = nextZ();
          root.addChild(d);
        }
      },
      tick() {
        // Shuffle zIndex values each frame.
        for (const child of root!.children) {
          child.zIndex = nextZ();
        }
      },
      teardown() {
        root!.destroy();
        root = null;
      },
    }),
  );
}

// Matched runtime cells use legacy-compatible calls so this exact harness can
// also be executed against a clean pre-facade baseline. These are engineering
// diagnostics; the canonical hardware campaign owns reportable GPU results.
for (const mode of ['translation', 'rotation-scale', 'shear'] as const) {
  const nodes: Drawable[] = [];
  let root: Container | null = null;

  results.push(
    runScenario({
      name: `affine-${mode}-bounds-2k`,
      setup() {
        root = new Container();

        for (let i = 0; i < 2048; i++) {
          const node = makeDrawable((i % 64) * 18, Math.floor(i / 64) * 18);
          root.addChild(node);
          nodes.push(node);
        }
      },
      tick(frame) {
        for (let i = 0; i < nodes.length; i++) {
          const node = nodes[i]!;

          if (mode === 'translation') {
            node.setPosition((i % 64) * 18 + (frame % 23), Math.floor(i / 64) * 18 + (frame % 17));
          } else if (mode === 'rotation-scale') {
            node.setRotation((frame + i) % 360).setScale(1 + (frame % 7) * 0.1, 0.5 + (i % 11) * 0.1);
          } else {
            node.setShear((frame % 31) - 15, ((frame + i) % 29) - 14);
          }

          node.getBounds();
        }
      },
      teardown() {
        root!.destroy();
        root = null;
        nodes.length = 0;
      },
    }),
  );
}

for (const retained of [false, true]) {
  const nodes: Drawable[] = [];
  let root: Container | null = null;

  results.push(
    runScenario({
      name: `parent-motion-world-bounds-${retained ? 'retained' : 'ordinary'}-2k`,
      setup() {
        root = retained ? new RetainedContainer() : new Container();

        for (let i = 0; i < 2048; i++) {
          const node = makeDrawable((i % 64) * 18, Math.floor(i / 64) * 18);
          root.addChild(node);
          nodes.push(node);
        }
      },
      tick(frame) {
        root!.setPosition(frame % 37, frame % 41).setRotation(frame % 360);

        for (const node of nodes) {
          node.getWorldTransform();
          node._getWorldBounds();
        }
      },
      teardown() {
        root!.destroy();
        root = null;
        nodes.length = 0;
      },
    }),
  );
}

for (const NodeType of [SceneNode, Drawable, Sprite]) {
  const nodes: SceneNode[] = [];

  results.push(
    runScenario({
      name: `${NodeType.name.toLowerCase()}-construction-destruction-512`,
      tick() {
        for (let i = 0; i < 512; i++) {
          nodes.push(new NodeType());
        }

        for (const node of nodes) {
          node.destroy();
        }

        nodes.length = 0;
      },
    }),
  );
}

// ---------------------------------------------------------------------------
// Write results
// ---------------------------------------------------------------------------

console.log('ExoJS scene-graph benchmark');
console.table(results);
writeResults('scene-graph', 'Scene-Graph Benchmark', results);
