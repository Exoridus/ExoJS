import { describe, expect, it, vi } from 'vitest';

import { PointLight3D } from '#lighting/3d/PointLight3D';
import { PunctualLight3D } from '#lighting/3d/PunctualLight3D';
import { SpatialEnvironment } from '#lighting/3d/SpatialEnvironment';
import {
  spatialLightInputHeader,
  spatialLightInputStride,
  spatialLightRecordTexel,
  spatialLightTextureWidth,
} from '#lighting/3d/SpatialLightAssignment';
import { Camera3D } from '#rendering/3d/Camera3D';
import { enableClusteredLights } from '#rendering/3d/clustered-lights/enableClusteredLights';
import { Node3D } from '#rendering/3d/Node3D';
import {
  ClusteredSpatialLightAssignment,
  spatialLightClusterCount,
} from '#rendering/3d/rendering/lightAssignment/ClusteredSpatialLightAssignment';
import { WebGpuLightAssignmentTexture } from '#rendering/3d/rendering/lightAssignment/lightAssignmentTextures';
import type { SpatialFrameMetrics } from '#rendering/3d/rendering/spatialRendering';

const create = (count: number, covering: number): PointLight3D[] =>
  Array.from(
    { length: count },
    (_, i) =>
      new PointLight3D({
        position: { x: (i % 16) - 8, y: (i % 7) - 3, z: -3 - (i % 21) },
        radius: (i * 37) % count < covering ? 160 : 0.6,
        intensity: i % 5,
      }),
  );

const compare = (actual: ClusteredSpatialLightAssignment, reference: ClusteredSpatialLightAssignment): void => {
  for (const key of [
    'pairs',
    'overflow',
    'overflowClusters',
    'maxPerCluster',
    'occupiedClusters',
    'assignedLights',
    'candidatePairs',
    'listMode',
  ] as const) {
    expect(actual[key]).toBe(reference[key]);
  }

  const a = actual.data;
  const b = reference.data;
  expect(a.slice(0, 8)).toEqual(b.slice(0, 8));
  expect(a.slice(spatialLightRecordTexel * 4, a[7]! * 4)).toEqual(b.slice(spatialLightRecordTexel * 4, b[7]! * 4));
  let logical = 0;

  for (let header = 8; header < 8 + 4 * spatialLightClusterCount; header += 4) {
    const from = a[header]!;
    const size = a[header + 1]!;

    if (size !== b[header + 1] || from < a[7]! * 4 || from + size > actual.texels * 4) {
      throw new Error(`Invalid header at word ${header}`);
    }

    for (let i = 0; i < size; i++) {
      if (a[from + i] !== b[b[header]! + i]) {
        throw new Error(`Different ordered light at header ${header}, rank ${i}`);
      }
    }

    logical += size;
  }

  expect(logical).toBe(actual.pairs);
};

describe('shared light lists', () => {
  it('decodes the linear order across sparse, mixed, dense, tied, overflowing and capacity cases', () => {
    const eye = new Camera3D({ position: { x: 0, y: 0, z: 5 }, target: { x: 0, y: 0, z: 0 }, far: 60 });
    const reference = new ClusteredSpatialLightAssignment();
    const actual = new ClusteredSpatialLightAssignment();

    for (const [count, covering] of [
      [0, 0],
      [1, 0],
      [64, 3],
      [64, 4],
      [128, 12],
      [256, 0],
      [256, 25],
      [255, 255],
      [256, 256],
      [257, 257],
      [512, 255],
      [4096, 320],
    ] as const) {
      const lights = create(count, covering);

      for (let tick = 0; tick < 3; tick++) {
        eye.projection = tick === 2 ? 'orthographic' : 'perspective';
        eye.near = 0.1 + tick * 0.1;
        eye.far = 60 - tick * 5;
        eye.setOrbit(tick * 0.6, 0.2, 12, 0, 0, 0);
        eye.sync(tick === 1 ? 'webgl2' : 'webgpu', 1 + tick / 2);

        if (lights.length > 0) {
          lights[0]!.intensity = 10 - tick * 5;
          lights[0]!.position.x += 1;
        }

        reference.assign(eye, lights, 'linear');
        actual.assign(eye, lights, 'clusters');
        compare(actual, reference);

        if (covering < 4) {
          expect(actual.texels).toBe(reference.texels);
        } else if (covering === count) {
          expect(actual.texels).toBe(spatialLightRecordTexel + count * 2 + Math.ceil(Math.min(256, count) / 4));
        }
      }
    }
  });

  it('sizes camera history locally and reuses it as the number of lights fluctuates', () => {
    const assignment = new ClusteredSpatialLightAssignment();
    const large = new Camera3D().sync('webgpu', 1);
    const small = new Camera3D().sync('webgpu', 1);
    const lights = create(4096, 0);
    const twenty = lights.slice(0, 20);
    const nineteen = lights.slice(0, 19);
    assignment.assign(large, lights);
    const allocations = vi.spyOn(globalThis, 'Float64Array');

    try {
      assignment.assign(small, twenty);
      const initial = allocations.mock.calls.length;
      assignment.assign(small, nineteen);
      assignment.assign(small, twenty);
      expect(allocations.mock.calls).toHaveLength(initial);
      expect(allocations.mock.calls).toContainEqual([spatialLightInputHeader + spatialLightInputStride * twenty.length]);
      expect(allocations.mock.calls).not.toContainEqual([spatialLightInputHeader + spatialLightInputStride * lights.length]);
    } finally {
      allocations.mockRestore();
    }
  });

  it('switches on unchanged inputs and keeps the automatic list fallback when sharing is disabled', () => {
    const env = new SpatialEnvironment();
    const eye = new Camera3D({ far: 60 }).sync('webgpu', 1);
    const lights = create(128, 12);
    env.pointLights.push(...lights);
    const actual = new ClusteredSpatialLightAssignment();
    enableClusteredLights(env);
    env._assignLights(eye, actual);
    const compact = actual.texels;
    enableClusteredLights(env, { shareLists: false });
    env._assignLights(eye, actual);
    expect(actual.texels).toBeGreaterThan(compact);
    env.pointLights.splice(0, lights.length, ...create(128, 128));
    env._assignLights(eye, actual);
    env.pointLights.splice(0, lights.length, ...lights);
    expect(actual.listMode).toBe(true);
    enableClusteredLights(env);
    env._assignLights(eye, actual);
    expect(actual.texels).toBe(compact);
  });

  it('uses shared lists for moderate coverage without changing unshared or dense views', () => {
    const eye = new Camera3D({ far: 60 }).sync('webgpu', 1);
    const assignment = new ClusteredSpatialLightAssignment();
    const mixed = create(256, 64);
    assignment.assign(eye, mixed);
    expect(assignment.listMode).toBe(false);

    for (const [count, list] of [
      [128, false],
      [127, false],
      [112, false],
      [111, true],
      [127, true],
      [128, false],
    ] as const) {
      assignment.assign(eye, create(count, Math.floor(count / 4)));
      expect(assignment.listMode).toBe(list);
    }

    assignment.assign(eye, mixed, 'unshared');
    expect(assignment.listMode).toBe(true);
    assignment.assign(eye, create(256, 128));
    expect(assignment.listMode).toBe(true);
    eye.destroy();
  });

  it('counts hidden nodes for admission but only visible punctual lights for assignment', () => {
    const env = new SpatialEnvironment();
    const eye = new Camera3D().sync('webgpu', 1);
    const a = new ClusteredSpatialLightAssignment();
    const node = new Node3D().setPosition(0, 0, -4);
    const spot = new PunctualLight3D('spot', node);
    spot.range = 1;
    env.maxPointLights = 16;
    env.pointLights.push(...create(15, 0));
    env.punctualLights.push(spot);

    try {
      node.visible = false;
      expect(() => {
        env.maxPointLights = 15;
      }).toThrow(RangeError);
      env._assignLights(eye, a);
      expect(a.listMode).toBe(true);
      expect(a.data[7]).toBe(spatialLightRecordTexel + 30);
      node.visible = true;
      env._assignLights(eye, a);
      expect(a.listMode).toBe(false);
      expect(a.data[7]).toBe(spatialLightRecordTexel + 32);
      node.destroy();
      env._assignLights(eye, a);
      expect(a.data[7]).toBe(spatialLightRecordTexel + 30);
    } finally {
      if (!node.destroyed) {
        node.destroy();
      }

      eye.destroy();
    }
  });

  it('invalidates partial writes on skipped versions, overflow, growth and native texture reset', () => {
    const eye = new Camera3D({ far: 60 }).sync('webgpu', 1);
    const a = new ClusteredSpatialLightAssignment();
    const lights = create(128, 12);
    let bytes = 0;
    let allocated = 0;
    const texture = new WebGpuLightAssignmentTexture({
      allocate: n => {
        allocated += n;
      },
      free: n => {
        allocated -= n;
      },
      upload: vi.fn(),
    });
    const metrics = { lightAssignmentUploadedBytes: 0, textureUploadedBytes: 0 } as SpatialFrameMetrics;
    const destroy = vi.fn();
    const flush = vi.fn();
    const device = {
      limits: { maxTextureDimension2D: 4096 },
      createTexture: vi.fn(() => ({ createView: () => ({}), destroy })),
      queue: {
        writeTexture: (_: unknown, data: Uint32Array, layout: { offset: number }, [width, height]: number[]) => {
          const length = width! * height! * 16;
          expect(layout.offset + length).toBeLessThanOrEqual(data.byteLength);
          bytes += length;
        },
      },
    } as unknown as GPUDevice;

    const sync = (expected: number): void => {
      const before = bytes;
      texture.sync(device, a, metrics, flush);
      expect(bytes - before).toBe(expected);
      expect(metrics.lightAssignmentUploadedBytes).toBe(bytes);
      expect(metrics.textureUploadedBytes).toBe(bytes);
      expect(allocated).toBeGreaterThanOrEqual(a.rows * spatialLightTextureWidth * 16);
    };

    vi.stubGlobal('GPUTextureUsage', { TEXTURE_BINDING: 1, COPY_DST: 2 });

    try {
      const small = lights.slice(0, 8);
      a.assign(eye, small);
      sync(32 + small.length * 32);
      a.assign(eye, small);
      sync(0);
      a.assign(eye, lights, 'list');
      sync(32 + lights.length * 32);
      a.assign(eye, create(128, 128));
      sync(32 + 128 * 32);
      expect(device.createTexture).toHaveBeenCalledTimes(1);
      expect(flush).not.toHaveBeenCalled();
      a.assign(eye, lights, 'clusters');
      sync(a.texels * 16);
      sync(0);
      lights[0]!.color[0] = 0.5;
      a.assign(eye, lights, 'clusters');
      sync(lights.length * 32);
      texture.reset();
      expect(allocated).toBe(0);
      sync(a.texels * 16);
      lights[1]!.radius = 2;
      a.assign(eye, lights, 'clusters');
      lights[0]!.intensity++;
      a.assign(eye, lights, 'clusters');
      sync(a.texels * 16);
      const crowded = create(300, 300);
      a.assign(eye, crowded, 'linear');
      sync(a.texels * 16);
      expect(flush).toHaveBeenCalled();
      a.assign(eye, crowded, 'clusters');
      sync(a.texels * 16);
      crowded[1]!.intensity = 99;
      a.assign(eye, crowded, 'clusters');
      sync(a.texels * 16);
      const spot = new PunctualLight3D('spot', new Node3D());
      const mixed = [...lights, spot];
      a.assign(eye, mixed, 'list');
      sync(32 + mixed.length * 32 + 32);
      a.assign(eye, mixed, 'clusters');
      const floats = new Float32Array(a.data.buffer);
      const extra = -floats[(spatialLightRecordTexel + lights.length * 2) * 4 + 3]!;
      expect(extra).toBe(a.texels - 2);
      expect(floats[extra * 4 + 4]).toBe(2);
      sync(a.texels * 16);
      spot.color[1] = 0.25;
      a.assign(eye, mixed, 'clusters');
      sync(mixed.length * 32);
      const cone = floats[extra * 4 + 5];
      spot.outerConeAngle = 0.5;
      a.assign(eye, mixed, 'clusters');
      expect(floats[extra * 4 + 5]).not.toBe(cone);
      sync(a.texels * 16);
      a.assign(eye, [], 'list');
      sync(32);
      texture.reset();
      expect(allocated).toBe(0);
      expect(destroy.mock.calls.length).toBe(flush.mock.calls.length + 2);
    } finally {
      vi.unstubAllGlobals();
    }
  });
});
