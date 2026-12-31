import { Frustum } from '@codexo/exojs/math';
import { Matrix4 } from '@codexo/exojs/math';
import { describe, expect, test, vi } from 'vitest';

import { Camera3D } from '#rendering/3d/Camera3D';
import { createBox3D } from '#rendering/3d/geometryPrimitives';
import { InstancedMesh3D } from '#rendering/3d/InstancedMesh3D';
import { PreparedLayer } from '#rendering/3d/rendering/spatialRendering';

describe('retained spatial visibility selections', () => {
  test('independent cameras reuse their own exact selection without revisiting instances', () => {
    const source = new InstancedMesh3D(createBox3D());
    source.add({ position: { x: 0, y: 0, z: 0 } });
    source.add({ position: { x: 100, y: 0, z: 0 } });
    const left = new Camera3D({ projection: 'orthographic', orthoHeight: 4, position: { x: 0, y: 0, z: 5 }, target: { x: 0, y: 0, z: 0 } });
    const right = new Camera3D({
      projection: 'orthographic',
      orthoHeight: 4,
      position: { x: 100, y: 0, z: 5 },
      target: { x: 100, y: 0, z: 0 },
    });
    left.sync();
    right.sync();
    const layer = new PreparedLayer(source, source.textureBindings);
    const selections = vi.spyOn(source, '_prepareVisibility');
    layer.prepare(left, false, left.frustum);
    expect(layer.mainCount).toBe(1);
    expect(layer.mainOrder[0]).toBe(0);
    const leftOrder = layer.mainOrder;
    const leftVersion = layer.mainVersion;
    layer.prepare(right, false, right.frustum);
    expect(layer.mainOrder[0]).toBe(1);
    expect(layer.mainVersion).not.toBe(leftVersion);
    layer.prepare(left, false, left.frustum);
    expect(layer.mainOrder).toBe(leftOrder);
    expect(layer.mainVersion).toBe(leftVersion);
    expect(selections).toHaveBeenCalledTimes(2);
    source.setPositionFast(0, 100, 0, 0);
    layer.prepare(left, false, left.frustum);
    expect(layer.mainCount).toBe(0);
    layer.prepare(right, false, right.frustum);
    expect(Array.from(layer.mainOrder.subarray(0, layer.mainCount))).toEqual([0, 1]);
    expect(selections).toHaveBeenCalledTimes(4);
    source.destroy();
  });

  test('light planes, culling policy, visibility and membership independently invalidate cached results', () => {
    const source = new InstancedMesh3D(createBox3D());
    source.add({ position: { x: 0, y: 0, z: -5 } });
    source.add({ position: { x: 100, y: 0, z: -5 } });
    const camera = new Camera3D();
    camera.sync();
    const light = new Frustum().setFromProjectionMatrix(new Matrix4().makeOrthographic(-5, 5, -5, 5, 0.1, 20));
    const layer = new PreparedLayer(source, source.textureBindings);
    const selections = vi.spyOn(source, '_prepareVisibility');
    layer.prepare(camera, true, light);
    expect(layer.shadowCount).toBe(1);
    layer.prepare(camera, true, light);
    expect(selections).toHaveBeenCalledTimes(1);
    light.setFromProjectionMatrix(new Matrix4().makeOrthographic(-150, 150, -5, 5, 0.1, 20));
    layer.prepare(camera, true, light);
    expect(layer.shadowCount).toBe(2);
    source.visible = false;
    layer.prepare(camera, true, light);
    expect(layer.shadowCount).toBe(0);
    source.visible = true;
    source.remove(1);
    layer.prepare(camera, true, light);
    expect(layer.shadowCount).toBe(1);
    source.frustumCulling = false;
    source.setPositionFast(0, 1000, 0, 0);
    layer.prepare(camera, true, light);
    expect(layer.shadowCount).toBe(1);
    source.destroy();
  });
});
