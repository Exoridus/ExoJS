import { Ray3 } from '@codexo/exojs/math';
import { Vector3 } from '@codexo/exojs/math';
import { describe, expect, test } from 'vitest';

import { Camera3D } from '#rendering/3d/Camera3D';
import { Node3D } from '#rendering/3d/Node3D';

describe('spatial camera numerical references', () => {
  test.each(['webgl2', 'webgpu'] as const)('projects a perspective camera and creates the inverse input ray for %s', depth => {
    const camera = new Camera3D({ fovY: Math.PI / 2, aspect: 2, near: 1, far: 100 });
    camera.setPosition(0, 0, 10).lookAt(new Vector3()).sync(depth);
    const out = new Vector3();
    expect(camera.worldToScreen(new Vector3(5, 2, 0), 800, 400, out)).toBe(true);
    expect(out.x).toBeCloseTo(500, 10);
    expect(out.y).toBeCloseTo(160, 10);
    const ray = camera.screenToRay(out.x, out.y, 800, 400, new Ray3());
    const distance = (0 - ray.origin.z) / ray.direction.z;
    ray.at(distance, out);
    expect(out.x).toBeCloseTo(5, 10);
    expect(out.y).toBeCloseTo(2, 10);
    expect(out.z).toBeCloseTo(0, 10);
  });

  test.each(['webgl2', 'webgpu'] as const)('orthographic picking uses parallel rays and pixel-relative viewports for %s', depth => {
    const camera = new Camera3D({ projection: 'orthographic', orthoHeight: 10, aspect: 2, near: 0, far: 100 });
    camera.setPosition(0, 0, 10).lookAt(new Vector3()).sync(depth);
    const viewport = { x: 200, y: 100, width: 400, height: 200 };
    const out = new Vector3();
    expect(camera.worldToScreen(new Vector3(5, 2.5, 0), 1000, 800, out, viewport)).toBe(true);
    expect(out.x).toBeCloseTo(500, 12);
    expect(out.y).toBeCloseTo(150, 12);
    const first = camera.screenToRay(500, 150, 1000, 800, new Ray3(), viewport);
    const second = camera.screenToRay(300, 250, 1000, 800, new Ray3(), viewport);
    expect(first.direction.equals(second.direction)).toBe(true);
    expect(first.origin.x).toBeCloseTo(5, 12);
    expect(first.origin.y).toBeCloseTo(2.5, 12);
  });

  test('camera movement leaves scene instances and unchanged camera sync versions alone', () => {
    const root = new Node3D().addChild(new Node3D().setPosition(2, 3, 4));
    const camera = new Camera3D().setPosition(0, 0, 10).lookAt(new Vector3()).sync('webgpu');
    const contentVersion = root.contentVersion;
    const instanceVersion = root.children[0]!.getWorldVersion();
    const cameraVersion = camera.version;
    camera.sync('webgpu');
    expect(camera.version).toBe(cameraVersion);
    camera.position.x = 2;
    camera.lookAt(new Vector3()).sync('webgpu');
    expect(camera.version).toBeGreaterThan(cameraVersion);
    expect(root.contentVersion).toBe(contentVersion);
    expect(root.children[0]!.getWorldVersion()).toBe(instanceVersion);
  });

  test('orbit and lookAt work through a transformed camera parent', () => {
    const parent = new Node3D().setPosition(3, 4, 5).setRotationEuler(0.7).setScale(2, 3, 4);
    const camera = new Camera3D();
    parent.addChild(camera);
    camera.setOrbit(0.3, 0.4, 12, 1, 2, 3).sync('webgpu');
    const point = new Vector3();
    expect(camera.worldToScreen(new Vector3(1, 2, 3), 800, 800, point)).toBe(true);
    expect(point.x).toBeCloseTo(400, 9);
    expect(point.y).toBeCloseTo(400, 9);
  });

  test('collinear up vectors use a deterministic valid camera orientation', () => {
    const camera = new Camera3D().setPosition(0, 10, 0).lookAt(new Vector3()).sync();
    const ray = camera.screenToRay(200, 200, 400, 400, new Ray3());
    expect(ray.direction.x).toBeCloseTo(0, 12);
    expect(ray.direction.y).toBeCloseTo(-1, 12);
    expect(ray.direction.z).toBeCloseTo(0, 12);
    expect(() => camera.lookAt(camera.position)).toThrow(RangeError);
  });

  test('infinite perspective far planes still produce finite picking rays', () => {
    const camera = new Camera3D({ far: Infinity }).setPosition(1, 2, 3).sync('webgpu');
    const ray = camera.screenToRay(400, 400, 800, 800, new Ray3());
    expect(ray.direction.z).toBeCloseTo(-1, 12);
    expect(ray.origin.z).toBeCloseTo(2.9, 12);
  });

  test('invalid projection and viewport settings fail explicitly', () => {
    expect(() => new Camera3D({ near: 10, far: 1 }).sync()).toThrow(RangeError);
    expect(() => new Camera3D({ fovY: 0 }).sync()).toThrow(RangeError);
    expect(() => new Camera3D({ aspect: 0 }).sync()).toThrow(RangeError);
    expect(() => new Camera3D({ projection: 'orthographic', orthoHeight: -1 }).sync()).toThrow(RangeError);
    const camera = new Camera3D();
    expect(() => camera.screenToRay(0, 0, 0, 100, new Ray3())).toThrow(RangeError);
    expect(() => camera.worldToScreen(new Vector3(), 100, 100, new Vector3(), { x: 0, y: 0, width: 0, height: 10 })).toThrow(RangeError);
  });

  test('points behind the eye do not overwrite a successful screen result', () => {
    const camera = new Camera3D();
    const point = new Vector3(7, 8, 9);
    expect(camera.worldToScreen(new Vector3(0, 0, 1), 400, 400, point)).toBe(false);
    expect([point.x, point.y, point.z]).toEqual([7, 8, 9]);
  });
});
