import { describe, expect, it } from 'vitest';

import { Camera3D } from '#Camera3D';
import type { ClipDepthMode } from '#math/Matrix4';
import { PointLight3D } from '#PointLight3D';
import {
  SpatialLightAssignment,
  spatialLightClusterCount,
  spatialLightGridDepth,
  spatialLightGridHeight,
  spatialLightGridWidth,
  spatialLightRecordTexel,
  spatialLightsPerCluster,
  spatialLightTextureWidth,
} from '#rendering/lightAssignment/SpatialLightAssignment';

const random = (seed: number): (() => number) => {
  let state = seed >>> 0;

  return () => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;

    return state / 4294967296;
  };
};

const decode = (assignment: SpatialLightAssignment): Array<Set<number>> => {
  const data = assignment.data;
  const indexTexel = data[7]!;
  const clusters: Array<Set<number>> = [];

  for (let cluster = 0; cluster < spatialLightClusterCount; cluster++) {
    const word = data[(2 + cluster) * 4]!;
    const count = data[(2 + cluster) * 4 + 1]!;
    expect(word).toBeGreaterThanOrEqual(indexTexel * 4);
    const lights = new Set<number>();

    for (let entry = 0; entry < count; entry++) {
      lights.add(data[word + entry]!);
    }

    clusters.push(lights);
  }

  return clusters;
};

/** Mirrors the fragment lookup in double precision. */
const clusterOf = (assignment: SpatialLightAssignment, camera: Camera3D, x: number, y: number, z: number): number => {
  const floats = new Float32Array(assignment.data.buffer, 0, 8);
  const depth = -(floats[0]! * x + floats[1]! * y + floats[2]! * z + floats[3]!);
  const position = assignment.data[6] !== 0 ? Math.log(Math.max(depth, 1e-30)) : depth;
  const slice = Math.min(spatialLightGridDepth - 1, Math.max(0, Math.floor(position * floats[4]! + floats[5]!)));
  const m = camera.viewProjectionMatrix.elements;
  const w = m[3]! * x + m[7]! * y + m[11]! * z + m[15]!;
  const ndcX = (m[0]! * x + m[4]! * y + m[8]! * z + m[12]!) / w;
  const ndcY = (m[1]! * x + m[5]! * y + m[9]! * z + m[13]!) / w;
  const tileX = Math.min(spatialLightGridWidth - 1, Math.max(0, Math.floor((ndcX * 0.5 + 0.5) * spatialLightGridWidth)));
  const tileY = Math.min(spatialLightGridHeight - 1, Math.max(0, Math.floor((ndcY * 0.5 + 0.5) * spatialLightGridHeight)));

  return (slice * spatialLightGridHeight + tileY) * spatialLightGridWidth + tileX;
};

/** True when the world point lies inside the camera's clip volume. */
const visible = (camera: Camera3D, x: number, y: number, z: number, depthMode: ClipDepthMode): boolean => {
  const m = camera.viewProjectionMatrix.elements;
  const w = m[3]! * x + m[7]! * y + m[11]! * z + m[15]!;

  if (!(w > 0)) {
    return false;
  }

  const nx = (m[0]! * x + m[4]! * y + m[8]! * z + m[12]!) / w;
  const ny = (m[1]! * x + m[5]! * y + m[9]! * z + m[13]!) / w;
  const nz = (m[2]! * x + m[6]! * y + m[10]! * z + m[14]!) / w;

  return Math.abs(nx) <= 1 && Math.abs(ny) <= 1 && nz >= (depthMode === 'webgpu' ? 0 : -1) && nz <= 1;
};

const cameras: Array<{ name: string; depth: ClipDepthMode; aspect: number; create: () => Camera3D }> = [
  {
    name: 'perspective',
    depth: 'webgl2',
    aspect: 16 / 9,
    create: () => new Camera3D({ position: { x: 0, y: 3, z: 9 }, target: { x: 0, y: 0, z: 0 }, near: 0.1, far: 60 }),
  },
  {
    name: 'rotated perspective with an infinite far plane',
    depth: 'webgpu',
    aspect: 1.3,
    create: () => new Camera3D({ fovY: 1.1, position: { x: -6, y: 1, z: 2 }, target: { x: 1, y: 0.5, z: -3 }, near: 0.5, far: Infinity }),
  },
  {
    name: 'orthographic',
    depth: 'webgl2',
    aspect: 1.6,
    create: () =>
      new Camera3D({
        projection: 'orthographic',
        orthoHeight: 12,
        position: { x: 2, y: 6, z: 8 },
        target: { x: 0, y: 0, z: 0 },
        near: 0,
        far: 40,
      }),
  },
];

const scatter = (next: () => number, count: number): PointLight3D[] =>
  Array.from(
    { length: count },
    () =>
      new PointLight3D({
        position: { x: (next() - 0.5) * 20, y: (next() - 0.5) * 8, z: (next() - 0.5) * 24 },
        radius: 0.2 + next() * 3,
      }),
  );

describe('spatial light assignment', () => {
  it.each(cameras)('lists every light that reaches a point of a cluster ($name)', ({ depth, aspect, create }) => {
    const next = random(7);
    const camera = create().sync(depth, aspect);
    const lights = scatter(next, 240);
    const assignment = new SpatialLightAssignment();
    assignment.assign(camera, lights);
    expect(assignment.overflow).toBe(0);
    const clusters = decode(assignment);
    let checked = 0;

    for (const light of lights) {
      for (let sample = 0; sample < 40; sample++) {
        const u = next() * 2 - 1;
        const v = next() * 2 - 1;
        const w = next() * 2 - 1;
        const length = Math.hypot(u, v, w);

        if (length > 1 || length === 0) {
          continue;
        }

        // Bias toward the sphere boundary, where conservative bounds are tightest.
        const distance = Math.cbrt(next()) * light.radius * 0.9999;
        const x = light.position.x + (u / length) * distance;
        const y = light.position.y + (v / length) * distance;
        const z = light.position.z + (w / length) * distance;

        if (!visible(camera, x, y, z, depth)) {
          continue;
        }

        const listed = clusters[clusterOf(assignment, camera, x, y, z)]!;

        for (let index = 0; index < lights.length; index++) {
          const candidate = lights[index]!;

          if (Math.hypot(candidate.position.x - x, candidate.position.y - y, candidate.position.z - z) < candidate.radius) {
            expect(listed.has(index)).toBe(true);
            checked++;
          }
        }
      }
    }

    expect(checked).toBeGreaterThan(500);
  });

  it('packs consistent offsets, ascending indices and light records', () => {
    const camera = cameras[0]!.create().sync('webgl2', 16 / 9);
    const lights = scatter(random(3), 64);
    const assignment = new SpatialLightAssignment();
    assignment.assign(camera, lights);
    const data = assignment.data;
    const indexTexel = data[7]!;
    expect(indexTexel).toBe(spatialLightRecordTexel + lights.length * 2);
    let entries = 0;
    let expectedWord = indexTexel * 4;

    for (let cluster = 0; cluster < spatialLightClusterCount; cluster++) {
      const word = data[(2 + cluster) * 4]!;
      const count = data[(2 + cluster) * 4 + 1]!;
      expect(word).toBe(expectedWord);
      expectedWord += count;
      entries += count;

      for (let entry = 1; entry < count; entry++) {
        expect(data[word + entry]!).toBeGreaterThan(data[word + entry - 1]!);
      }

      for (let entry = 0; entry < count; entry++) {
        expect(data[word + entry]!).toBeLessThan(lights.length);
      }
    }

    expect(entries).toBeGreaterThan(0);
    expect(assignment.rows).toBe(Math.ceil((indexTexel + Math.ceil(entries / 4)) / spatialLightTextureWidth));
    expect(assignment.data.length).toBeGreaterThanOrEqual(assignment.rows * spatialLightTextureWidth * 4);
    const records = new Float32Array(data.buffer, spatialLightRecordTexel * 16, lights.length * 8);

    for (const [index, light] of lights.entries()) {
      expect(Array.from(records.subarray(index * 8, index * 8 + 8))).toEqual(
        [light.position.x, light.position.y, light.position.z, light.radius, ...light.color, light.intensity].map(Math.fround),
      );
    }
  });

  it('keeps the highest intensity * radius^2 lights of a full cluster, ties by lower index', () => {
    const camera = cameras[0]!.create().sync('webgl2', 16 / 9);
    const lights = Array.from(
      { length: 300 },
      (_, index) => new PointLight3D({ position: { x: 0, y: 0, z: 0 }, radius: 2, intensity: index % 3 === 0 ? 2 : 1 }),
    );
    const assignment = new SpatialLightAssignment();
    assignment.assign(camera, lights);
    const bright = lights.flatMap((light, index) => (light.intensity === 2 ? [index] : []));
    const dim = lights.flatMap((light, index) => (light.intensity === 1 ? [index] : []));
    const expected = new Set([...bright, ...dim.slice(0, spatialLightsPerCluster - bright.length)]);

    for (const cluster of decode(assignment)) {
      if (cluster.size > 0) {
        expect([...cluster].sort((a, b) => a - b)).toEqual([...expected].sort((a, b) => a - b));
      }
    }

    expect(assignment.overflowClusters).toBeGreaterThan(0);
    expect(assignment.overflow).toBe(assignment.overflowClusters * (lights.length - spatialLightsPerCluster));
    expect(assignment.maxPerCluster).toBe(spatialLightsPerCluster);
  });

  it('bounds each cluster, keeps the lowest light indices and counts dropped pairs', () => {
    const camera = cameras[0]!.create().sync('webgl2', 16 / 9);
    const lights = Array.from({ length: 300 }, () => new PointLight3D({ position: { x: 0, y: 0, z: 0 }, radius: 2 }));
    const assignment = new SpatialLightAssignment();
    assignment.assign(camera, lights);
    const clusters = decode(assignment);
    let full = 0;

    for (const cluster of clusters) {
      if (cluster.size > 0) {
        expect(cluster.size).toBe(spatialLightsPerCluster);
        expect(Math.max(...cluster)).toBe(spatialLightsPerCluster - 1);
        full++;
      }
    }

    expect(full).toBeGreaterThan(0);
    expect(assignment.overflow).toBe(full * (lights.length - spatialLightsPerCluster));
    expect(assignment.overflowClusters).toBe(full);
    expect(assignment.occupiedClusters).toBe(full);
    expect(assignment.pairs).toBe(full * spatialLightsPerCluster);
    expect(assignment.assignedLights).toBe(lights.length);
  });

  it('spans every tile for lights crossing the near plane', () => {
    const camera = cameras[0]!.create().sync('webgl2', 16 / 9);
    const assignment = new SpatialLightAssignment();
    assignment.assign(camera, [new PointLight3D({ position: { x: 0, y: 3, z: 9 }, radius: 1 })]);
    const clusters = decode(assignment);

    for (let tile = 0; tile < spatialLightGridWidth * spatialLightGridHeight; tile++) {
      expect(clusters[tile]!.has(0)).toBe(true);
    }

    const behind = new SpatialLightAssignment();
    behind.assign(camera, [new PointLight3D({ position: { x: 0, y: 3, z: 12 }, radius: 1 })]);
    expect(decode(behind).every(cluster => cluster.size === 0)).toBe(true);
  });

  it('reuses its assignment for unchanged inputs and allocates nothing across frames of one light count', () => {
    const camera = cameras[0]!.create().sync('webgl2', 16 / 9);
    const lights = scatter(random(11), 128);
    const assignment = new SpatialLightAssignment();
    assignment.assign(camera, lights);
    const version = assignment.version;
    assignment.assign(camera, lights);
    expect(assignment.version).toBe(version);
    lights[5]!.intensity = 3;
    assignment.assign(camera, lights);
    expect(assignment.version).toBe(version + 1);

    const fields = ['data', '_floats', '_inputs', '_centers', '_boxes', '_order', '_orderScratch', '_priorities'] as const;
    const crowded = Array.from({ length: 128 }, () => new PointLight3D({ position: { x: 0, y: 0, z: 0 }, radius: 4 }));

    const run = (): void => {
      for (let frame = 0; frame < 16; frame++) {
        camera.position.x = Math.sin(frame) * 2;
        camera.lookAt({ x: 0, y: 0, z: 0 });
        camera.sync('webgl2', 16 / 9);
        assignment.assign(camera, frame % 2 === 0 ? lights : crowded);
      }
    };

    run();
    const retained = fields.map(field => Reflect.get(assignment, field) as unknown);
    run();
    run();

    for (const [index, field] of fields.entries()) {
      expect({ field, retained: Reflect.get(assignment, field) === retained[index] }).toEqual({ field, retained: true });
    }
  });
});
