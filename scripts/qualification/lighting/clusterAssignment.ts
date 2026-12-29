/** Deterministic Node assignment comparison. Use the browser runner for native uploads and GPU timings. */
import assert from 'node:assert/strict';

import { Camera3D } from '@codexo/exojs/spatial';

import {
  ClusteredSpatialLightAssignment,
  spatialLightClusterCount,
} from '../../../packages/exojs-spatial/src/rendering/lightAssignment/ClusteredSpatialLightAssignment.ts';
import { createLights } from './pointLights.ts';

const frames = 48;
const modes = ['linear', 'clusters', 'list', 'auto'] as const;
const samples: Array<Record<string, string | number>> = [];
const median = (series: number[]): number => series.sort((a, b) => a - b)[Math.floor(series.length / 2)];

for (const layout of ['uniform', 'mixed-10', 'mixed-15', 'hotspot', 'overlap'] as const) {
  for (const count of [4, 8, 12, 16, 32, 64, 128, 256, 512]) {
    const lights = createLights(count, layout);
    const camera = new Camera3D({ fovY: 0.65, near: 0.1, far: 80 });
    const assignments = modes.map(() => new ClusteredSpatialLightAssignment());
    const times = modes.map(() => [] as number[]);
    const totals = modes.map(() => [] as number[]);
    const iterations = layout === 'overlap' ? 8 : frames;

    const orbit = (i: number): void => {
      camera.setOrbit(0.32 + Math.sin((i / 60) * 0.15) * 0.12, 0.58, 21, 0, 1.2, 0);
      camera.sync('webgpu', 16 / 9);
    };

    const changes = modes.map(() => 0);

    const paths = modes.map(() => new Set<boolean>());

    for (let round = -4; round < 11; round++) {
      for (const index of round % 2 ? [3, 2, 1, 0] : [0, 1, 2, 3]) {
        const a = assignments[index];
        const mode = modes[index];
        const data = a.data;
        const startVersion = a.version;
        let assignMs = 0;
        const start = performance.now();

        for (let i = 0; i < iterations; i++) {
          orbit(i);
          const before = performance.now();
          a.assign(camera, lights, mode);
          assignMs += performance.now() - before;
          paths[index].add(a.listMode);
        }

        const end = performance.now();
        assert.equal(a.version - startVersion, iterations);

        if (round >= 0) {
          times[index].push((assignMs * 1000) / iterations);
          totals[index].push(((end - start) * 1000) / iterations);

          if (a.data !== data) {
            changes[index]++;
          }
        }
      }
    }

    for (const [index, mode] of modes.entries()) {
      const a = assignments[index];
      samples.push({
        layout,
        count,
        mode,
        path: a.listMode ? 'list' : 'clusters',
        paths: paths[index].size,
        pairRatio: +(a.candidatePairs / (count * spatialLightClusterCount)).toFixed(4),
        uploadBytes: a.listMode ? 32 + count * 32 : a.texels * 16,
        assignUs: +median(times[index]).toFixed(2),
        orbitAndAssignUs: +median(totals[index]).toFixed(2),
        worstBlockUs: +Math.max(...times[index]).toFixed(2),
        liveBytes: a.texels * 16,
        retainedBytes: a.data.byteLength,
        changes: changes[index],
      });
    }

    camera.destroy();
  }
}

console.table(samples);
console.log(JSON.stringify({ node: process.version, samples }));
