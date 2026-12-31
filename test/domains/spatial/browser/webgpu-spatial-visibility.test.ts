import { Color } from '@codexo/exojs';
import type { Frustum } from '@codexo/exojs/math';
import { Matrix4 } from '@codexo/exojs/math';
import { RenderTexture } from '@codexo/exojs/rendering';
import { expect, test, vi } from 'vitest';

import { Camera3D } from '#rendering/3d/Camera3D';
import { createQuad3D } from '#rendering/3d/geometryPrimitives';
import { gpuSpatialVisibility } from '#rendering/3d/gpuSpatialVisibility';
import { InstancedMesh3D } from '#rendering/3d/InstancedMesh3D';
import { Material3D } from '#rendering/3d/Material3D';
import { SpatialOcclusion } from '#rendering/3d/rendering/SpatialOcclusion';
import { PreparedLayer } from '#rendering/3d/rendering/spatialRendering';
import { type GpuSpatialVisibilityState, WebGpuSpatialVisibility } from '#rendering/3d/rendering/WebGpuSpatialVisibility';
import { SpatialEnvironment } from '#lighting/3d/SpatialEnvironment';
import { SpatialRenderer } from '#rendering/3d/SpatialRenderer';
import { InstanceFlag } from '#rendering/3d/spatialTypes';

import { createWebGpuTestBackend } from '../../../rendering/browser/_backendSetup';
import { occlusionPixels } from './_spatialOcclusion';

const snapshot = async (device: GPUDevice, state: GpuSpatialVisibilityState): Promise<{ arguments: number[][]; groups: number[][] }> => {
  const buffer = device.createBuffer({ size: 80 + state.order.size, usage: GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST });

  try {
    const encoder = device.createCommandEncoder();
    encoder.copyBufferToBuffer(state.indirect, 0, buffer, 0, 80);
    encoder.copyBufferToBuffer(state.order, 0, buffer, 80, state.order.size);
    device.queue.submit([encoder.finish()]);
    await buffer.mapAsync(GPUMapMode.READ);
    const values = new Uint32Array(buffer.getMappedRange());
    const args: number[][] = [];
    const groups: number[][] = [];

    for (let group = 0; group < 4; group++) {
      args.push(Array.from(values.subarray(group * 5, group * 5 + 5)));
      const count = values[group * 5 + 1]!;
      expect(count).toBeLessThanOrEqual(state.capacity);
      const offset = 20 + (group * state.stride) / 4;
      groups.push(Array.from(values.subarray(offset, offset + count)).sort((first, second) => first - second));
    }

    buffer.unmap();

    return { arguments: args, groups };
  } finally {
    buffer.destroy();
  }
};

// The oracle uses double-precision geometry/matrix mathematics, not the shader's
// scaled arithmetic, packed planes, membership decoding or atomic compaction.
const oracle = (source: InstancedMesh3D, frusta: readonly Frustum[]): number[][] => {
  const output: number[][] = [[], [], [], []];
  const vertices = source.geometry.vertices;
  let geometryRadius = 0;

  for (let vertex = 0; vertex < vertices.length; vertex += source.geometry.stride / 4) {
    geometryRadius = Math.max(geometryRadius, Math.hypot(vertices[vertex]!, vertices[vertex + 1]!, vertices[vertex + 2]!));
  }

  const matrix = new Matrix4();

  for (let slot = 0; slot < source.count; slot++) {
    if (!source.isActive(slot)) {
      continue;
    }

    const m = source.getInstanceWorldMatrix(slot, matrix).elements;
    const radius = geometryRadius * Math.hypot(m[0]!, m[1]!, m[2]!, m[4]!, m[5]!, m[6]!, m[8]!, m[9]!, m[10]!);
    const determinant =
      m[0]! * m[5]! * m[10]! +
      m[4]! * m[9]! * m[2]! +
      m[8]! * m[1]! * m[6]! -
      m[8]! * m[5]! * m[2]! -
      m[4]! * m[1]! * m[10]! -
      m[0]! * m[9]! * m[6]!;

    for (let view = 0; view < 2; view++) {
      if (view === 1 && (source.instanceData[slot * 24 + 21]! & InstanceFlag.CastShadow) === 0) {
        continue;
      }

      const visible =
        !source.frustumCulling ||
        frusta[view]!.planes.every(
          plane => plane.normal.x * m[12]! + plane.normal.y * m[13]! + plane.normal.z * m[14]! + plane.constant >= -radius,
        );

      if (visible) {
        output[view * 2 + (determinant < 0 ? 1 : 0)]!.push(slot);
      }
    }
  }

  return output;
};

test('GPU compaction and indirect counts match independent affine sphere and winding oracles', async () => {
  const backend = await createWebGpuTestBackend(32);
  const device = backend.device;
  const renderer = new SpatialRenderer(backend, { gpuVisibility: gpuSpatialVisibility });
  const geometry = createQuad3D(0.5, 0.5, { centeredY: true });
  const material = new Material3D();
  const source = new InstancedMesh3D(geometry, material, { initialCapacity: 192, visibility: 'gpu' });
  const camera = new Camera3D({ projection: 'orthographic', orthoHeight: 10, near: 0.1, far: 100, position: { x: 0, y: 0, z: 10 } });
  const light = new Camera3D({ projection: 'orthographic', orthoHeight: 10, near: 0.1, far: 100, position: { x: 9, y: 0, z: 10 } });
  camera.sync('webgpu', 1);
  light.sync('webgpu', 1);

  for (let index = 0; index < 144; index++) {
    const slot = source.add({ position: { x: 0, y: 0, z: 0 }, flags: index % 3 === 0 ? InstanceFlag.Unlit : InstanceFlag.CastShadow });
    const sx = (index % 2 === 0 ? -1 : 1) * (0.25 + (index % 7) * 0.125);
    const sy = 0.125 + (index % 5) * 0.1;
    source.setMatrix(
      slot,
      new Matrix4().fromArray([
        sx,
        0.15,
        0,
        0,
        0.3,
        sy,
        0.125,
        0,
        0,
        0.1,
        0.5,
        0,
        (index % 12) * 2 - 9,
        Math.floor(index / 12) * 2 - 9,
        index % 11 === 0 ? 15 : -1,
        1,
      ]),
    );

    if (index % 13 === 0) {
      source.remove(slot);
    }
  }

  source.add({ position: { x: 0, y: 0, z: 0 }, scale: { x: -1e30, y: 1e-30, z: 1 } });
  source.add({ position: { x: 1e30, y: 0, z: 0 }, scale: { x: 1e28, y: 1e28, z: 1e28 } });
  source.add({ position: { x: 0, y: 0, z: 0 }, scale: { x: 1e-30, y: 1e-30, z: 1e-30 } });
  source.add({ position: { x: 5, y: 0, z: 0 }, scale: { x: 0, y: 0, z: 0 } });
  source.add({ position: { x: 5.001, y: 0, z: 0 }, scale: { x: 0, y: 0, z: 0 } });
  const prepared = new PreparedLayer(source, { textures: [] });
  prepared.gpuMain = prepared.gpuShadow = true;
  const records = source.instanceData;
  const instance = device.createBuffer({ size: records.byteLength, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST });
  device.queue.writeBuffer(instance, 0, records);
  device.pushErrorScope('validation');
  const visibility = new WebGpuSpatialVisibility(backend, renderer.metrics);

  const verify = async (): Promise<GpuSpatialVisibilityState> => {
    visibility.beginFrame(camera.frustum, light.frustum);
    const state = visibility.prepare(prepared, instance, true);
    visibility.dispatch();
    const result = await snapshot(device, state);
    expect((await device.popErrorScope())?.message ?? null).toBeNull();
    device.pushErrorScope('validation');
    expect(result.groups).toEqual(oracle(source, [camera.frustum, light.frustum]));

    for (let index = 0; index < 4; index++) {
      expect(result.arguments[index]).toEqual([geometry.indexCount, result.groups[index]!.length, 0, 0, 0]);
    }

    return state;
  };

  try {
    expect(backend._targetHasContent(backend.renderTarget)).toBe(false);
    const state = await verify();
    expect(backend._targetHasContent(backend.renderTarget)).toBe(false);
    expect(renderer.metrics.gpuVisibilityDispatches).toBe(2);
    expect(renderer.metrics.gpuVisibilityInstances).toBe(source.count * 2);
    const uploaded = renderer.metrics.gpuVisibilityUploadedBytes;
    const owned = renderer.metrics.gpuMemoryBytes;
    await verify();
    expect(renderer.metrics.gpuVisibilityDispatches).toBe(2);
    expect(renderer.metrics.gpuVisibilityUploadedBytes).toBe(uploaded);
    expect(renderer.metrics.gpuMemoryBytes).toBe(owned);
    camera.position.x = 2;
    camera.sync('webgpu', 1);
    visibility.beginFrame(camera.frustum, light.frustum);
    visibility.prepare(prepared, instance, true);
    // A later population can fail preparation before the queued cull submits.
    // Retrying that frame must still produce the changed camera's selection.
    await verify();
    expect(renderer.metrics.gpuVisibilityDispatches).toBe(4);
    expect(renderer.metrics.gpuVisibilityInstances).toBe(source.count * 3);
    source.remove(1);
    await verify();
    expect(renderer.metrics.gpuVisibilityDispatches).toBe(6);
    source.frustumCulling = false;
    await verify();
    source.frustumCulling = true;
    camera.projection = 'perspective';
    camera.far = Infinity;
    camera.sync('webgpu', 1);
    await verify();
    expect((await device.popErrorScope())?.message ?? null).toBeNull();
    visibility.disposeLayer(source);
    expect(renderer.metrics.gpuMemoryBytes).toBe(owned - state.bytes);
    visibility.destroy();
    expect(renderer.metrics.gpuMemoryBytes).toBe(0);
  } finally {
    visibility.destroy();
    instance.destroy();
    source.destroy();
    material.destroy();
    geometry.destroy();
    camera.destroy();
    light.destroy();
    renderer.destroy();
    backend.destroy();
  }
});

test('native indirect opaque, cutout and WBOIT pixels match CPU runs without rendering readback', async () => {
  const backend = await createWebGpuTestBackend(48);
  const device = backend.device;
  const geometry = createQuad3D(0.65, 0.8, { centeredY: true });
  const material = new Material3D({ unlit: true, cullMode: 'back' });
  const source = new InstancedMesh3D(geometry, material, { visibility: 'cpu' });
  source.add({ position: { x: -0.5, y: 0, z: 0 }, color: [1, 0, 0, 0.25] });
  source.add({ position: { x: 0.5, y: 0, z: 0 }, scale: { x: -1, y: 1, z: 1 }, color: [0, 1, 0, 0.75] });
  source.add({ position: { x: 100, y: 0, z: 0 }, color: [0, 0, 1, 1] });
  const hole = source.add({ position: { x: 0, y: 0, z: 0 }, color: [0, 0, 1, 1] });
  source.remove(hole);
  const camera = new Camera3D({ projection: 'orthographic', orthoHeight: 2, position: { x: 0, y: 0, z: 5 } });
  const target = new RenderTexture(48, 32, { depth: true });
  const renderer = new SpatialRenderer(backend, { gpuVisibility: gpuSpatialVisibility });
  const environment = new SpatialEnvironment();
  environment.shadowEnabled = false;
  const view = { camera, viewport: { x: 0, y: 0, width: 1, height: 1 }, clear: Color.black };
  const draws = vi.spyOn(GPURenderPassEncoder.prototype, 'drawIndexedIndirect');
  const maps = vi.spyOn(GPUBuffer.prototype, 'mapAsync');
  device.pushErrorScope('validation');

  const draw = (): void => {
    renderer.resetFrameMetrics();
    draws.mockClear();
    maps.mockClear();
    renderer.renderView(view, target, [source], environment);
  };

  try {
    for (const mode of ['opaque', 'cutout', 'wboit'] as const) {
      material.transparency = mode;
      source.visibility = 'cpu';
      draw();
      expect(draws).not.toHaveBeenCalled();
      const expected = await backend.readPixels(target, 0, 0, 48, 32);
      source.visibility = 'gpu';
      draw();
      expect(maps).not.toHaveBeenCalled();
      expect(draws).toHaveBeenCalledTimes(2);
      expect(renderer.metrics.gpuIndirectDrawCalls).toBe(2);
      expect(renderer.metrics.gpuVisibilityDispatches).toBe(2);
      expect(renderer.metrics.orderUploadedBytes).toBe(0);
      expect(renderer.metrics.visibleInstances).toBe(0);
      expect(renderer.metrics.visibilityCounts).toBe('gpu-pending');
      const actual = await backend.readPixels(target, 0, 0, 48, 32);

      for (let index = 0; index < actual.length; index++) {
        expect(Math.abs(actual[index]! - expected[index]!)).toBeLessThanOrEqual(mode === 'wboit' ? 1 : 0);
      }

      draw();
      expect(renderer.metrics.gpuVisibilityDispatches).toBe(0);
      expect(renderer.metrics.instanceUploadedBytes).toBe(0);
      expect(renderer.metrics.gpuVisibilityUploadedBytes).toBe(0);
      expect(renderer.metrics.gpuIndirectDrawCalls).toBe(2);
    }

    material.transparency = 'opaque';
    source.setColor(0, 1, 0, 0, 1);
    draw();
    source.setPositionFast(0, -0.25, 0, 0);
    draw();
    expect(renderer.metrics.instanceUploadedBytes).toBe(48);
    expect(renderer.metrics.gpuVisibilityDispatches).toBe(2);
    const moved = await backend.readPixels(target, 20, 16, 1, 1);
    expect(Array.from(moved)).toEqual([255, 0, 0, 255]);
    source.setColor(0, 0, 0, 1, 1);
    draw();
    expect(renderer.metrics.instanceUploadedBytes).toBe(96);
    expect(Array.from(await backend.readPixels(target, 20, 16, 1, 1))).toEqual([0, 0, 255, 255]);
    source.remove(0);
    draw();
    expect(renderer.metrics.instanceUploadedBytes).toBe(0);
    expect(renderer.metrics.gpuVisibilityDispatches).toBe(2);
    expect(Array.from(await backend.readPixels(target, 20, 16, 1, 1))).toEqual([0, 0, 0, 255]);
    const beforeGrowth = renderer.metrics.gpuMemoryBytes;
    source.reserve(128);
    source.add({ position: { x: -0.8, y: 0, z: 0 }, color: [1, 0, 0, 1] });
    draw();
    expect(renderer.metrics.gpuMemoryBytes).toBeGreaterThan(beforeGrowth);
    expect(renderer.metrics.instanceUploadedBytes).toBe(source.count * 96);
    expect(Array.from(await backend.readPixels(target, 10, 16, 1, 1))).toEqual([255, 0, 0, 255]);
    material.transparency = 'sorted';
    draw();
    expect(draws).not.toHaveBeenCalled();
    expect(renderer.metrics.visibilityCounts).toBe('cpu');
    expect(renderer.metrics.sortedInstances).toBeGreaterThan(0);
    expect((await device.popErrorScope())?.message ?? null).toBeNull();
    source.destroy();
    renderer.destroy();
    expect(renderer.metrics.gpuMemoryBytes).toBe(0);
  } finally {
    draws.mockRestore();
    maps.mockRestore();
    renderer.destroy();
    source.destroy();
    material.destroy();
    geometry.destroy();
    camera.destroy();
    target.destroy();
    backend.destroy();
  }
});

test('GPU shadow selections reuse stable light views and release all visibility ownership on device loss', async () => {
  const backend = await createWebGpuTestBackend(32);
  const geometry = createQuad3D(0.7, 0.8, { centeredY: true });
  const material = new Material3D({ unlit: true, transparency: 'cutout', cullMode: 'back' });
  const source = new InstancedMesh3D(geometry, material, { visibility: 'gpu' });
  source.add({ position: { x: -0.5, y: 0, z: 0 } });
  source.add({ position: { x: 0.5, y: 0, z: 0 }, scale: { x: -1, y: 1, z: 1 } });
  const camera = new Camera3D({ projection: 'orthographic', orthoHeight: 2, position: { x: 0, y: 0, z: 5 } });
  const target = new RenderTexture(32, 32, { depth: true });
  const renderer = new SpatialRenderer(backend, { shadowMapSize: 32, gpuVisibility: gpuSpatialVisibility });
  const environment = new SpatialEnvironment();
  environment.shadowEnabled = true;
  environment.shadowExtent = 4;
  environment.sunDirection.set(0, 0, 1);
  const view = { camera, viewport: { x: 0, y: 0, width: 1, height: 1 }, clear: Color.black };

  const draw = (): void => {
    renderer.resetFrameMetrics();
    renderer.renderView(view, target, [source], environment);
  };

  backend.device.pushErrorScope('validation');

  try {
    draw();
    expect(renderer.metrics.shadowDrawCalls).toBe(2);
    expect(renderer.metrics.gpuIndirectDrawCalls).toBe(4);
    expect(renderer.metrics.gpuVisibilityInstances).toBe(source.count * 2);
    expect(Array.from(await backend.readPixels(target, 8, 16, 1, 1))).toEqual([255, 255, 255, 255]);
    draw();
    expect(renderer.metrics.shadowDrawCalls).toBe(0);
    expect(renderer.metrics.shadowCacheHits).toBe(1);
    expect(renderer.metrics.gpuVisibilityDispatches).toBe(0);
    camera.position.x = 0.1;
    draw();
    expect(renderer.metrics.shadowDrawCalls).toBe(0);
    expect(renderer.metrics.shadowCacheHits).toBe(1);
    expect(renderer.metrics.gpuVisibilityInstances).toBe(source.count);
    source.setPositionFast(0, -0.4, 0, 0);
    draw();
    expect(renderer.metrics.shadowDrawCalls).toBe(2);
    expect(renderer.metrics.gpuVisibilityInstances).toBe(source.count * 2);
    material.opacity = 0.25;
    draw();
    expect(renderer.metrics.shadowDrawCalls).toBe(2);
    expect(Array.from(await backend.readPixels(target, 8, 16, 1, 1))).toEqual([0, 0, 0, 255]);
    expect((await backend.device.popErrorScope())?.message ?? null).toBeNull();
    expect(renderer.metrics.gpuMemoryBytes).toBeGreaterThan(0);
    const lost = new Promise<void>(resolve => backend.onDeviceLost.once(() => resolve()));
    backend.device.destroy();
    await lost;
    expect(renderer.metrics.gpuMemoryBytes).toBe(0);
    expect(renderer.metrics.cachedShaders).toBe(0);
    expect(renderer.metrics.cachedPipelines).toBe(0);
    draw();
    expect(renderer.metrics.drawCalls).toBe(0);
  } finally {
    renderer.destroy();
    source.destroy();
    material.destroy();
    geometry.destroy();
    camera.destroy();
    target.destroy();
    backend.destroy();
  }
});

occlusionPixels(createWebGpuTestBackend);

test('two occluders compact only main IDs and recover after an abandoned preparation', async () => {
  const backend = await createWebGpuTestBackend(32);
  const renderer = new SpatialRenderer(backend);
  const visibility = new WebGpuSpatialVisibility(backend, renderer.metrics);
  const layer = new InstancedMesh3D(createQuad3D(0.1, 0.1, { centeredY: true }));
  const wall = new InstancedMesh3D(createQuad3D(2, 3, { centeredY: true }));
  const camera = new Camera3D({ position: { x: 0, y: 0, z: 4 }, fovY: Math.PI / 2 });
  camera.sync('webgpu', 1);
  wall.add({ position: { x: -1.5, y: 0, z: 0 } });
  wall.add({ position: { x: 1.5, y: 0, z: 0 } });
  const occlusion = new SpatialOcclusion([
    { layer: wall, slot: 0 },
    { layer: wall, slot: 1 },
  ]);
  const expected: number[][] = [[], [], [], []];
  const moved: number[][] = [[], [], [], []];

  for (let i = 0; i < 4096; i++) {
    const x = [-3, 3, 0, 0.98, 1.02, 6, -6, 0][(i >> 1) % 8]!;
    const z = i % 32 < 16 ? -4 : 1;
    layer.add({
      position: { x: z === 1 ? x * 0.25 : x, y: 0, z },
      scale: { x: i % 2 === 0 ? 1 : -1, y: 1, z: 1 },
      flags: InstanceFlag.CastShadow,
    });

    if (z === 1 || Math.abs(x) !== 3) {
      expected[i % 2]!.push(i);
    }

    expected[2 + (i % 2)]!.push(i);

    // Sliding the left wall exposes x=-3 and hides x=-6. Counts alone miss the change.
    if (z === 1 || (x !== 3 && x !== -6)) {
      moved[i % 2]!.push(i);
    }

    moved[2 + (i % 2)]!.push(i);
  }

  const prepared = new PreparedLayer(layer, layer.textureBindings);
  prepared.gpuMain = prepared.gpuShadow = true;
  const records = layer.instanceData;
  const device = backend.device;
  const instance = device.createBuffer({ size: records.byteLength, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST });
  device.queue.writeBuffer(instance, 0, records);

  const prepare = () => {
    const active = occlusion._prepare(camera, 'webgpu', 960, 960, [wall, layer]);
    prepared.occluderCount = active?._count ?? 0;
    visibility.beginFrame(camera.frustum, camera.frustum, active);

    return visibility.prepare(prepared, instance, true);
  };

  try {
    const state = prepare();
    visibility.dispatch();
    const first = await snapshot(device, state);
    expect(first.groups).toEqual(expected);
    expect(first.arguments.every(args => args[4] === 0)).toBe(true);
    wall.setPositionFast(0, -2.8, 0, 0);
    prepare();
    prepare();
    visibility.dispatch();
    expect(renderer.metrics.gpuVisibilityInstances).toBe(3 * layer.count);
    const opened = await snapshot(device, state);
    expect(opened.groups).toEqual(moved);
    wall.visible = false;
    prepare();
    visibility.dispatch();
    expect((await snapshot(device, state)).groups).toEqual(oracle(layer, [camera.frustum, camera.frustum]));
  } finally {
    visibility.destroy();
    instance.destroy();
    renderer.destroy();
    layer.destroy();
    layer.geometry.destroy();
    wall.destroy();
    wall.geometry.destroy();
    camera.destroy();
    backend.destroy();
  }
});
