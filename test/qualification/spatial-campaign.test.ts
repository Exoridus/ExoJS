import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { Node3D, type SpatialFrameMetrics } from '@codexo/exojs/rendering/3d';
import { describe, expect, test } from 'vitest';

import { planArms, unchangedSpatialWorld } from '../../scripts/qualification/spatial/campaign';
import { compareCells, type ComparisonCell } from '../../scripts/qualification/spatial/comparisons';
import { CORE2D_SCENARIOS, type FrameObservation, SPATIAL_SCENARIOS, summarizeFrames } from '../../scripts/qualification/spatial/contracts';
import { createHierarchyGroups, updateHierarchyGroups } from '../../scripts/qualification/spatial/hierarchy-workload';

describe('matched spatial qualification campaign', () => {
  test('runs both native revisions for every selected spatial and 2D workload on both backends', () => {
    for (const backend of ['webgl2', 'webgpu'] as const) {
      for (const scenario of [...SPATIAL_SCENARIOS, ...CORE2D_SCENARIOS]) {
        expect(planArms(backend, scenario, 1, true, false)).toEqual({
          arms: ['baseline', 'candidate'],
          threeComparison: false,
        });
        expect(planArms(backend, scenario, 2, true, false).arms).toEqual(['candidate', 'baseline']);
      }
    }
  });

  test('retains the spatial baseline when adding both Three references and rotates every arm through every position', () => {
    const orders = Array.from({ length: 4 }, (_, index) => planArms('webgl2', 'sparse', index + 1, true, true));

    for (const order of orders) {
      expect(order.threeComparison).toBe(true);
      expect([...order.arms].sort()).toEqual(['baseline', 'candidate', 'three-idiomatic', 'three-ranges']);
    }

    for (let position = 0; position < 4; position++) {
      expect(new Set(orders.map(order => order.arms[position])).size).toBe(4);
    }

    expect(planArms('webgl2', 'static', 1, false, true).arms).toEqual(['candidate', 'three-idiomatic', 'three-ranges']);
    expect(planArms('webgl2', 'static', 2, false, true).arms).toEqual(['three-idiomatic', 'three-ranges', 'candidate']);
    expect(planArms('webgpu', 'static', 1, true, true).threeComparison).toBe(false);
    expect(planArms('webgl2', 'hierarchy-deep', 1, true, true).arms).toEqual(['baseline', 'candidate']);
    expect(planArms('webgl2', '2d-static', 1, true, true).arms).toEqual(['baseline', 'candidate']);
  });

  test('applies unchanged-world invariants to static hierarchies and moving views without applying them to dirty parents', () => {
    expect(unchangedSpatialWorld('hierarchy-static')).toBe(true);
    expect(unchangedSpatialWorld('hierarchy-deep-static')).toBe(true);
    expect(unchangedSpatialWorld('multi-view-shadows')).toBe(true);
    expect(unchangedSpatialWorld('hierarchy-sparse')).toBe(false);
    expect(unchangedSpatialWorld('hierarchy-deep')).toBe(false);
    expect(unchangedSpatialWorld('graph-full-dynamic')).toBe(false);
  });

  test('counterbalances the optional previous candidate without dropping either native reference or Three mode', () => {
    const orders = Array.from({ length: 5 }, (_, index) => planArms('webgl2', 'sparse', index + 1, true, true, true));

    for (const order of orders) {
      expect(order.threeComparison).toBe(true);
      expect([...order.arms].sort()).toEqual(['baseline', 'candidate', 'previous', 'three-idiomatic', 'three-ranges']);
    }

    for (let position = 0; position < 5; position++) {
      expect(new Set(orders.map(order => order.arms[position])).size).toBe(5);
    }

    expect(planArms('webgpu', 'static', 1, true, true, true)).toEqual({
      arms: ['baseline', 'previous', 'candidate'],
      threeComparison: false,
    });
    expect(planArms('webgl2', 'static', 1, false, false, true).arms).toEqual(['previous', 'candidate']);
  });

  test('keeps unavailable legacy counters and device-resident visibility counts distinct from measured zero', () => {
    const frame = (spatial: Partial<SpatialFrameMetrics>): FrameObservation => ({
      frame: 1,
      cpuFrameMs: 1,
      sceneUpdateMs: 0,
      sceneDrawSubmissionMs: 1,
      rawFrameDeltaMs: 16,
      latestAvailableNativeGpuMs: null,
      drawCalls: 1,
      bufferUploadBytes: 0,
      textureUploadBytes: 0,
      downloadBytes: 0,
      nativeGpuMemoryBytes: null,
      jsHeapUsedBytes: null,
      preparationCount: 1,
      // Older independently compiled runtimes do not provide the newly added fields.
      spatial: spatial as SpatialFrameMetrics,
    });
    const legacy = summarizeFrames([frame({ visibleInstances: 12, culledInstances: 3 })]);
    expect(legacy['visibleInstances']?.median).toBe(12);
    expect(legacy['gpuVisibilityDispatches']).toBeNull();
    const gpu = summarizeFrames([
      frame({
        visibilityCounts: 'gpu-pending',
        visibleInstances: 0,
        culledInstances: 0,
        gpuVisibilityDispatches: 0,
        gpuVisibilityInstances: 1000,
      }),
    ]);
    expect(gpu['visibleInstances']).toBeNull();
    expect(gpu['culledInstances']).toBeNull();
    expect(gpu['gpuVisibilityDispatches']?.median).toBe(0);
    expect(gpu['gpuVisibilityInstances']?.median).toBe(1000);
  });

  test('requires exact RGB equality for a spatial baseline while retaining the independent-engine tolerance', () => {
    const directory = mkdtempSync(join(tmpdir(), 'exo-spatial-native-pair-'));
    // Independent one-pixel PNGs: RGB [1, 2, 3] and [2, 2, 3].
    const before = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGNgZGIGAAAOAAfXb+R4AAAAAElFTkSuQmCC', 'base64');
    const after = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGNgYmIGAAARAAiWxRQjAAAAAElFTkSuQmCC', 'base64');
    const numeric = (value: number) => ({ count: 1, min: value, mean: value, median: value, p95: value, p99: value, max: value });
    const cell = (arm: string, screenshot: string, cpu: number): ComparisonCell => ({
      arm,
      backend: 'webgl2',
      scenario: 'static',
      count: 10000,
      repeat: 1,
      status: 'passed',
      screenshot,
      summary: { cpuFrameMs: numeric(cpu), sceneDrawSubmissionMs: numeric(cpu / 2) },
    });

    try {
      writeFileSync(join(directory, 'before.png'), before);
      writeFileSync(join(directory, 'after.png'), after);
      const compared = compareCells(
        [
          cell('baseline', 'before.png', 2),
          cell('previous', 'before.png', 4),
          cell('three-ranges', 'before.png', 1),
          cell('candidate', 'after.png', 3),
        ],
        directory,
      );
      expect(compared.find(row => row.baselineArm === 'baseline')).toMatchObject({
        pixelPass: false,
        cpuFrameRatio: 1.5,
        submissionRatio: 1.5,
      });
      expect(compared.find(row => row.baselineArm === 'previous')).toMatchObject({
        pixelPass: false,
        cpuFrameRatio: 0.75,
        submissionRatio: 0.75,
      });
      expect(compared.find(row => row.baselineArm === 'three-ranges')).toMatchObject({
        pixelPass: true,
        cpuFrameRatio: 3,
        submissionRatio: null,
      });
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
  });

  test('preserves deep ancestry and updates only the selected partial parent subtree during a sparse frame', () => {
    const root = new Node3D();
    const groups = createHierarchyGroups(root, 257, 64);
    const leaves: Node3D[] = [];

    try {
      for (let index = 0; index < 257; index++) {
        const leaf = new Node3D().setPosition(index, 0, 0);
        groups[Math.floor(index / 128)].addChild(leaf);
        leaves.push(leaf);
      }

      expect(groups.map(group => group.children.length)).toEqual([128, 128, 1]);
      let depth = 0;

      for (let node: Node3D | null = leaves[0]; node !== root; node = node?.parent ?? null) {
        expect(node).not.toBeNull();
        depth++;
      }

      expect(depth).toBe(66);
      expect(leaves.every(leaf => leaf.getWorldMatrix().elements[13] === 0)).toBe(true);
      updateHierarchyGroups(groups, 1, true);
      expect(leaves.slice(0, 256).every(leaf => leaf.getWorldMatrix().elements[13] === 0)).toBe(true);
      expect(leaves[256].getWorldMatrix().elements[13]).not.toBe(0);
      expect(leaves.map(leaf => leaf.getWorldMatrix().elements[12])).toEqual(Array.from({ length: 257 }, (_, index) => index));
      updateHierarchyGroups(groups, 2, false);
      expect(leaves.every(leaf => leaf.getWorldMatrix().elements[13] !== 0)).toBe(true);
    } finally {
      root.destroy();
    }
  });
});
