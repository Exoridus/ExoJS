import type { ClipDepthMode } from '@codexo/exojs/math';
import { describe, expect, it } from 'vitest';

import { Camera3D } from '#rendering/3d/Camera3D';
import { enableClusteredLights } from '#rendering/3d/clustered-lights/enableClusteredLights';
import { Node3D } from '#rendering/3d/Node3D';
import { PointLight3D } from '#lighting/3d/PointLight3D';
import { PunctualLight3D } from '#lighting/3d/PunctualLight3D';
import {
  ClusteredSpatialLightAssignment,
  spatialLightClusterCount,
  spatialLightGridDepth,
  spatialLightGridHeight,
  spatialLightGridWidth,
  spatialLightListThresholdMoving,
  spatialLightListThresholdStatic,
  spatialLightsPerCluster,
} from '#rendering/3d/rendering/lightAssignment/ClusteredSpatialLightAssignment';
import {
  SpatialLightAssignment,
  spatialLightRecordTexel,
  spatialLightTextureWidth,
} from '#lighting/3d/SpatialLightAssignment';
import { SpatialEnvironment } from '#lighting/3d/SpatialEnvironment';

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
  const position = (assignment.data[6]! & 1) !== 0 ? Math.log(Math.max(depth, 1e-30)) : depth;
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
    const assignment = new ClusteredSpatialLightAssignment();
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
    const assignment = new ClusteredSpatialLightAssignment();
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
    const assignment = new ClusteredSpatialLightAssignment();
    assignment.assign(camera, lights, 'clusters');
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
    const assignment = new ClusteredSpatialLightAssignment();
    assignment.assign(camera, lights, 'clusters');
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
    const assignment = new ClusteredSpatialLightAssignment();
    // Distant small lights keep the view below the list-mode threshold so the cluster lists are packed.
    const distant = [-4, 0, 4].map(x => new PointLight3D({ position: { x, y: 0, z: -10 }, radius: 0.5 }));
    assignment.assign(camera, [new PointLight3D({ position: { x: 0, y: 3, z: 9 }, radius: 1 }), ...distant], 'clusters');
    expect(assignment.listMode).toBe(false);
    const clusters = decode(assignment);

    for (let tile = 0; tile < spatialLightGridWidth * spatialLightGridHeight; tile++) {
      expect(clusters[tile]!.has(0)).toBe(true);
    }

    const behind = new ClusteredSpatialLightAssignment();
    behind.assign(camera, [new PointLight3D({ position: { x: 0, y: 3, z: 12 }, radius: 1 })], 'clusters');
    expect(decode(behind).every(cluster => cluster.size === 0)).toBe(true);
  });

  it('reuses its assignment for unchanged inputs and allocates nothing across frames of one light count', () => {
    const camera = cameras[0]!.create().sync('webgl2', 16 / 9);
    const lights = scatter(random(11), 128);
    const assignment = new ClusteredSpatialLightAssignment();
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

  it.each([
    { name: 'perspective near 1e4', projection: 'perspective' as const, origin: 1e4 },
    { name: 'perspective near 1e5', projection: 'perspective' as const, origin: 1e5 },
    { name: 'orthographic near 1e5', projection: 'orthographic' as const, origin: 1e5 },
  ])('covers the float32 fragment lookup at large world coordinates ($name)', ({ projection, origin }) => {
    const f = Math.fround;
    const next = random(17);
    const eye = { x: origin * 0.7, y: origin * 0.2, z: -origin * 0.5 };
    const camera = new Camera3D({
      projection,
      orthoHeight: 6,
      fovY: 1.1,
      position: eye,
      target: { x: eye.x + 1, y: eye.y - 0.3, z: eye.z - 2 },
      near: 0.05,
      far: 200,
    }).sync('webgpu', 16 / 9);
    const forward = camera.forward;
    const lights = Array.from({ length: 160 }, () => {
      const distance = 0.06 + next() ** 3 * 30;
      const radius = 0.01 + next() * Math.min(0.5, distance);

      return new PointLight3D({
        position: {
          x: eye.x + forward.x * distance + (next() - 0.5) * distance,
          y: eye.y + forward.y * distance + (next() - 0.5) * distance * 0.6,
          z: eye.z + forward.z * distance + (next() - 0.5) * distance,
        },
        radius,
      });
    });
    const assignment = new ClusteredSpatialLightAssignment();
    assignment.assign(camera, lights);
    const clusters = decode(assignment);
    const floats = new Float32Array(assignment.data.buffer, 0, 8);
    const m = Float32Array.from(camera.viewProjectionMatrix.elements);
    const row = (a: number, b: number, c: number, d: number, x: number, y: number, z: number): number =>
      f(f(f(f(a * x) + f(b * y)) + f(c * z)) + d);

    // Float32 emulation of spatialLightCluster, operation by operation.
    const shaderCluster = (x: number, y: number, z: number): number => {
      const depth = f(-row(floats[0]!, floats[1]!, floats[2]!, floats[3]!, x, y, z));
      const position = (assignment.data[6]! & 1) !== 0 ? f(Math.log(Math.max(depth, 1e-30))) : depth;
      const slice = Math.min(23, Math.max(0, Math.floor(f(f(position * floats[4]!) + floats[5]!))));
      const w = row(m[3]!, m[7]!, m[11]!, m[15]!, x, y, z);
      const ndcX = f(row(m[0]!, m[4]!, m[8]!, m[12]!, x, y, z) / w);
      const ndcY = f(row(m[1]!, m[5]!, m[9]!, m[13]!, x, y, z) / w);
      const tileX = Math.min(15, Math.max(0, Math.floor(f(f(f(ndcX * 0.5) + 0.5) * 16))));
      const tileY = Math.min(8, Math.max(0, Math.floor(f(f(f(ndcY * 0.5) + 0.5) * 9))));

      return (slice * 9 + tileY) * 16 + tileX;
    };

    let checked = 0;

    for (const [index, light] of lights.entries()) {
      for (let sample = 0; sample < 200; sample++) {
        const u = next() * 2 - 1;
        const v = next() * 2 - 1;
        const w = next() * 2 - 1;
        const length = Math.hypot(u, v, w);

        if (length > 1 || length === 0) {
          continue;
        }

        // Surface points sit on the box boundaries, where lookup error matters.
        const distance = (sample % 2 === 0 ? 0.999 : Math.cbrt(next()) * 0.999) * light.radius;
        const x = f(light.position.x + (u / length) * distance);
        const y = f(light.position.y + (v / length) * distance);
        const z = f(light.position.z + (w / length) * distance);

        if (
          Math.hypot(x - light.position.x, y - light.position.y, z - light.position.z) >= light.radius ||
          !visible(camera, x, y, z, 'webgpu')
        ) {
          continue;
        }

        expect(clusters[shaderCluster(x, y, z)]!.has(index)).toBe(true);
        checked++;
      }
    }

    expect(checked).toBeGreaterThan(1000);
  });

  it('packs only parameters and light records without binning', () => {
    const camera = cameras[0]!.create().sync('webgl2', 16 / 9);
    const lights = scatter(random(23), 40);
    const assignment = new ClusteredSpatialLightAssignment();
    assignment.assign(camera, lights);
    const binned = assignment.version;
    assignment.assign(camera, lights, 'list');
    expect(assignment.version).toBe(binned + 1);
    expect(assignment.listMode).toBe(true);
    expect(assignment.data[7]).toBe(spatialLightRecordTexel + lights.length * 2);
    expect(assignment.rows).toBe(Math.ceil((spatialLightRecordTexel + lights.length * 2) / spatialLightTextureWidth));
    expect([assignment.pairs, assignment.assignedLights, assignment.occupiedClusters, assignment.overflow]).toEqual([0, 0, 0, 0]);
    const records = new Float32Array(assignment.data.buffer, spatialLightRecordTexel * 16, lights.length * 8);
    expect(Array.from(records.subarray(8, 12))).toEqual(
      [lights[1]!.position.x, lights[1]!.position.y, lights[1]!.position.z, lights[1]!.radius].map(Math.fround),
    );
    assignment.assign(camera, lights, 'list');
    expect(assignment.version).toBe(binned + 1);
    assignment.assign(camera, lights);
    expect(assignment.listMode).toBe(false);
    expect(assignment.pairs).toBeGreaterThan(0);
  });

  it('switches a view to list mode exactly above the candidate pair threshold', () => {
    const camera = cameras[0]!.create().sync('webgl2', 16 / 9);
    // Covers every cluster: the sphere contains the eye and reaches past the far plane.
    const covering = (): PointLight3D => new PointLight3D({ position: { x: 0, y: 3, z: 9 }, radius: 100 });
    const small = (index: number): PointLight3D =>
      new PointLight3D({ position: { x: (index % 5) - 2, y: 0, z: -Math.floor(index / 5) * 2 }, radius: 0.05 });
    const decisions = new Set<boolean>();

    for (let full = 0; full <= 20; full++) {
      const lights = [...Array.from({ length: full }, covering), ...Array.from({ length: 20 - full }, (_, index) => small(index))];
      const assignment = new ClusteredSpatialLightAssignment();
      assignment.assign(camera, lights);
      // A cold view pays for binning until its inputs settle.
      const limit = spatialLightListThresholdMoving * lights.length * spatialLightClusterCount;
      expect(assignment.listMode).toBe(assignment.candidatePairs > limit);
      expect(assignment.candidatePairs).toBeGreaterThanOrEqual(full * spatialLightClusterCount);
      expect((assignment.data[6]! & 2) !== 0).toBe(assignment.listMode);
      decisions.add(assignment.listMode);

      if (assignment.listMode) {
        expect([assignment.pairs, assignment.overflow, assignment.occupiedClusters]).toEqual([0, 0, 0]);
        expect(assignment.rows).toBe(Math.ceil((spatialLightRecordTexel + lights.length * 2) / spatialLightTextureWidth));
      } else {
        // The candidate total is exactly what the count pass distributes before the per-cluster bound.
        expect(assignment.pairs + assignment.overflow).toBe(assignment.candidatePairs);
      }

      expect(assignment.assignedLights).toBe(lights.length);
    }

    expect([...decisions].sort()).toEqual([false, true]);
    const dense = Array.from({ length: 10 }, covering);
    const forced = new ClusteredSpatialLightAssignment();
    forced.assign(camera, dense, 'clusters');
    expect(forced.listMode).toBe(false);
    expect(forced.pairs).toBe(10 * spatialLightClusterCount);
    forced.assign(camera, dense);
    expect(forced.listMode).toBe(true);
  });

  it('tracks motion per camera when several static views share one assignment', () => {
    const first = cameras[0]!.create().sync('webgl2', 16 / 9);
    const second = cameras[0]!.create();
    second.setOrbit(0.4, 0.3, 14, 0, 0, 0);
    second.sync('webgl2', 16 / 9);
    const covering = Array.from({ length: 6 }, () => new PointLight3D({ position: { x: 0, y: 3, z: 9 }, radius: 100 }));
    const small = Array.from({ length: 14 }, (_, index) => new PointLight3D({ position: { x: index - 3, y: 0, z: -4 }, radius: 0.05 }));
    const lights = [...covering, ...small];
    const assignment = new ClusteredSpatialLightAssignment();

    for (let frame = 0; frame < 7; frame++) {
      assignment.assign(first, lights);
      expect(assignment.listMode).toBe(frame < 4);
      assignment.assign(second, lights);
    }
  });

  it('keeps the packed grid for synchronized cameras when a point moves', () => {
    const first = cameras[0]!.create().sync('webgl2', 16 / 9);
    const second = cameras[0]!.create().sync('webgl2', 16 / 9);
    const lights = Array.from({ length: 256 }, () => new PointLight3D({ radius: 0.1 }));
    const a = new ClusteredSpatialLightAssignment();
    a.assign(first, lights);
    a.assign(second, lights);
    lights[0]!.position.x = 1;
    a.assign(first, lights);
    const version = a.version;
    a.assign(second, lights);
    expect(a.listMode).toBe(false);
    expect(a.version).toBe(version);
    first.destroy();
    second.destroy();
  });

  it('settles point lights independently of a rotating spot in another view', () => {
    const first = cameras[0]!.create().sync('webgl2', 16 / 9);
    const second = cameras[0]!.create().sync('webgl2', 16 / 9);
    const lights = Array.from({ length: 20 }, (_, i) => new PointLight3D({ radius: i < 6 ? 100 : 0.05 }));
    const spot = new PunctualLight3D('spot', new Node3D());
    const assignment = new ClusteredSpatialLightAssignment();

    for (let frame = 0; frame < 7; frame++) {
      assignment.assign(first, lights);
      expect(assignment.listMode).toBe(frame < 4);
      spot.node.setRotationEuler(frame * 0.1);
      assignment.assign(second, [spot]);
    }

    spot.node.destroy();
    first.destroy();
    second.destroy();
  });

  it('uses the moving threshold while inputs change every call and re-decides once they settle', () => {
    const camera = cameras[0]!.create().sync('webgl2', 16 / 9);
    const covering = Array.from({ length: 6 }, () => new PointLight3D({ position: { x: 0, y: 3, z: 9 }, radius: 100 }));
    const small = Array.from({ length: 14 }, (_, index) => new PointLight3D({ position: { x: index - 3, y: 0, z: -4 }, radius: 0.05 }));
    const lights = [...covering, ...small];
    const assignment = new ClusteredSpatialLightAssignment();
    assignment.assign(camera, lights);
    const ratio = assignment.candidatePairs / (lights.length * spatialLightClusterCount);
    expect(ratio).toBeGreaterThan(spatialLightListThresholdMoving);
    expect(ratio).toBeLessThanOrEqual(spatialLightListThresholdStatic);
    expect(assignment.listMode).toBe(true);

    small[0]!.position.x += 0.01;
    assignment.assign(camera, lights);
    expect(assignment.listMode).toBe(true);

    const version = assignment.version;

    for (let frame = 0; frame < 3; frame++) {
      assignment.assign(camera, lights);
      expect(assignment.listMode).toBe(true);
      expect(assignment.version).toBe(version);
    }

    assignment.assign(camera, lights);
    expect(assignment.listMode).toBe(false);
    expect(assignment.version).toBe(version + 1);
    assignment.assign(camera, lights);
    expect(assignment.version).toBe(version + 1);
  });

  it('avoids bounds and grid storage for small or fixed lists and holds the count crossover', () => {
    const eye = cameras[0]!.create().sync('webgpu', 1);
    const lights = scatter(random(23), 64);
    const a = new ClusteredSpatialLightAssignment();
    a.assign(eye, lights, 'list');
    a.assign(eye, lights.slice(0, 15));
    expect(a.listMode).toBe(true);
    expect(Reflect.get(a, '_centers')).toBeUndefined();

    for (const [n, list] of [
      [16, false],
      [15, false],
      [16, false],
      [12, false],
      [11, true],
      [12, true],
      [15, true],
    ] as const) {
      a.assign(eye, lights.slice(0, n));
      expect(a.listMode).toBe(list);
    }

    expect(a.listMode).toBe(true);
  });

  it('holds the active path through moving coverage jitter and avoids truncating hotspots', () => {
    const eye = cameras[0]!.create().sync('webgpu', 1);
    const lights = Array.from({ length: 100 }, () => new PointLight3D({ radius: 0.1 }));
    const a = new ClusteredSpatialLightAssignment();

    for (const [full, list] of [
      [10, false],
      [13, false],
      [12, false],
      [15, true],
      [12, true],
      [13, true],
      [10, false],
    ] as const) {
      lights.forEach((light, i) => {
        light.radius = i < full ? 100 : 0.1;
      });
      a.assign(eye, lights);
      expect(a.listMode).toBe(list);
    }

    const crowded = Array.from({ length: 300 }, () => new PointLight3D({ radius: 1 }));
    a.assign(eye, crowded);
    expect([a.listMode, a.overflow, a.pairs]).toEqual([true, 0, 0]);
    a.assign(eye, crowded, 'clusters');
    expect(a.overflow).toBeGreaterThan(0);
  });

  it.each([
    { near: 0.1245, far: 80, z: 99999.886 },
    { near: 0.01, far: 0.1255, z: 99999.864 },
  ])('includes packed lights reaching the view across a depth boundary at $z', ({ near, far, z }) => {
    const eye = new Camera3D({
      projection: 'orthographic',
      orthoHeight: 2,
      position: { x: 0, y: 0, z: 100000 },
      target: { x: 0, y: 0, z: 0 },
      near,
      far,
    }).sync('webgpu', 1);
    const light = new PointLight3D({ position: { x: 0, y: 0, z }, radius: 0.01 });
    const surface = 99999.875;
    expect(Math.abs(Math.fround(z) - surface)).toBeLessThan(light.radius);
    const a = new ClusteredSpatialLightAssignment();
    a.assign(eye, [light], 'clusters');
    expect(decode(a)[clusterOf(a, eye, 0, 0, surface)]).toContain(0);
    eye.destroy();
  });

  it('covers the shader minimum point radius across a tile boundary', () => {
    const eye = new Camera3D({
      projection: 'orthographic',
      orthoHeight: 2,
      position: { x: 0, y: 0, z: 5 },
      target: { x: 0, y: 0, z: 0 },
      near: 0.1,
      far: 80,
    }).sync('webgpu', 1);
    const lights = Array.from({ length: 16 }, () => new PointLight3D({ position: { x: -0.0002, y: 0, z: 0 }, radius: 0.00005 }));
    const a = new ClusteredSpatialLightAssignment();
    a.assign(eye, lights);
    expect(a.listMode).toBe(false);
    // A fragment at x = 0.0002 in the next tile receives 36 percent of peak falloff.
    expect(decode(a)[(23 * 9 + 4) * 16 + 8]!.size).toBe(lights.length);
    expect(new Float32Array(a.data.buffer)[spatialLightRecordTexel * 4 + 3]).toBe(Math.fround(0.00005));
    eye.destroy();
  });

  it.each(['auto', 'clusters', 'unshared', 'linear'] as const)('respects finite punctual ranges across a full tile in %s', mode => {
    const eye = new Camera3D({
      projection: 'orthographic',
      orthoHeight: 2,
      position: { x: 0, y: 0, z: 5 },
      target: { x: 0, y: 0, z: 0 },
      near: 0.1,
      far: 80,
    }).sync('webgpu', 1);
    const lights = Array.from({ length: spatialLightsPerCluster + 1 }, (_, index) => {
      const last = index === spatialLightsPerCluster;
      const light = new PunctualLight3D('point', new Node3D().setPosition(last ? 0.0004 : -0.0004, 0, 0));
      light.intensity = last ? 1 : 2;
      light.range = 0.0001;

      return light;
    });
    const a = new ClusteredSpatialLightAssignment();
    a.assign(eye, lights, mode);
    expect(a.listMode).toBe(false);
    expect(decode(a)[clusterOf(a, eye, 0.0004, 0, 0)]).toEqual(new Set([spatialLightsPerCluster]));
    expect(a.overflow).toBe(0);

    for (const light of lights) {
      light.node.destroy();
    }

    eye.destroy();
  });

  it('keeps camera recovery after another view builds a clear grid and only intensity changes', () => {
    const camera = () =>
      new Camera3D({ position: { x: 0, y: 0, z: 10 }, target: { x: 0, y: 0, z: 0 }, near: 0.1, far: 80 }).sync('webgpu', 16 / 9);
    const first = camera();
    const second = camera();
    const lights = Array.from({ length: 257 }, () => new PointLight3D({ radius: 0.5 }));
    const a = new ClusteredSpatialLightAssignment();
    a.assign(first, lights);
    expect(a.listMode).toBe(true);
    lights[256]!.position.x = -3;
    a.assign(second, lights);
    expect(a.listMode).toBe(false);
    lights[0]!.intensity = 2;
    a.assign(first, lights);
    expect(a.listMode).toBe(true);

    for (let frame = 0; frame < 4; frame++) {
      a.assign(first, lights);
    }

    expect(a.listMode).toBe(false);
    first.destroy();
    second.destroy();
  });

  it('recovers when another camera already packed the same cleared lights as a list', () => {
    const first = cameras[0]!.create().sync('webgl2', 16 / 9);
    const second = cameras[0]!.create().sync('webgl2', 16 / 9);
    const lights = Array.from({ length: 257 }, () => new PointLight3D({ radius: 0.5 }));
    const a = new ClusteredSpatialLightAssignment();
    a.assign(first, lights);
    a.assign(second, lights);
    lights[256]!.position.x = -3;
    a.assign(second, lights);
    expect(a.listMode).toBe(true);
    a.assign(first, lights);
    expect(a.listMode).toBe(true);

    for (let frame = 0; frame < 4; frame++) {
      a.assign(first, lights);
    }

    expect(a.listMode).toBe(false);
    first.destroy();
    second.destroy();
  });

  it('falls back immediately on overflow and waits for sustained clearance', () => {
    const eye = new Camera3D({ position: { x: 0, y: 0, z: 10 }, target: { x: 0, y: 0, z: 0 }, near: 0.1, far: 80 }).sync('webgpu', 16 / 9);
    const lights = Array.from({ length: 257 }, () => new PointLight3D({ radius: 0.5 }));
    const a = new ClusteredSpatialLightAssignment();
    const last = lights[256]!;
    last.position.x = -3;
    a.assign(eye, lights);
    expect(a.listMode).toBe(false);

    for (let frame = 0; frame < 10; frame++) {
      last.position.x = frame % 2 ? -3 : 0;
      a.assign(eye, lights);
      expect(a.listMode).toBe(true);
      expect(a.overflow).toBe(0);
    }

    for (let frame = 0; frame < 4; frame++) {
      a.assign(eye, lights);
    }

    expect(a.listMode).toBe(false);
    expect(a.maxPerCluster).toBe(256);
    eye.destroy();
  });

  it('packs only list-mode records without the clustered assignment', () => {
    const camera = cameras[0]!.create().sync('webgl2', 16 / 9);
    const lights = Array.from({ length: 5 }, (_, index) => new PointLight3D({ position: { x: index, y: 0, z: -3 }, radius: 0.5 }));
    const assignment = new SpatialLightAssignment();
    assignment.assign(camera, lights, 'clusters');
    expect(assignment.listMode).toBe(true);
    expect((assignment.data[6]! & 2) !== 0).toBe(true);
    expect(assignment.data[7]).toBe(spatialLightRecordTexel + lights.length * 2);
    expect([assignment.pairs, assignment.assignedLights, assignment.overflow]).toEqual([0, 0, 0]);
    const version = assignment.version;
    assignment.assign(camera, lights, 'clusters');
    expect(assignment.version).toBe(version);
  });

  it('keeps the helper atomic and resets omitted settings to automatic defaults', () => {
    const environment = new SpatialEnvironment();
    environment.lightingMode = 'fixed';
    environment.shareLists = false;
    enableClusteredLights(environment, { maxPointLights: 64 });
    expect(environment.lightingMode).toBe('auto');
    expect(environment.shareLists).toBe(true);
    expect(environment.maxPointLights).toBe(64);
    enableClusteredLights(environment);
    expect(environment.maxPointLights).toBe(4096);

    for (const maxPointLights of [7, 4097, 12.5, Number.NaN]) {
      expect(() => enableClusteredLights(environment, { maxPointLights })).toThrow(RangeError);
    }

    environment.pointLights.push(...Array.from({ length: 10 }, () => new PointLight3D()));
    expect(() => enableClusteredLights(environment, { maxPointLights: 9 })).toThrow(RangeError);
    expect(environment.maxPointLights).toBe(4096);
  });

  it('admits more than eight lights by default and enforces a lower budget', () => {
    const lights = Array.from({ length: 12 }, () => new PointLight3D());
    const plain = new SpatialEnvironment();
    plain.pointLights.push(...lights);
    expect(() => plain.validate()).not.toThrow();
    const clustered = new SpatialEnvironment();
    enableClusteredLights(clustered, { maxPointLights: 12 });
    clustered.pointLights.push(...lights);
    expect(() => clustered.validate()).not.toThrow();
    clustered.pointLights.push(new PointLight3D());
    expect(() => clustered.validate()).toThrow(/13 point and punctual lights, more than 12/);
  });
});
