import { Ray3 } from '@codexo/exojs/math';
import { Vector3 } from '@codexo/exojs/math';
import { describe, expect, test } from 'vitest';

import { Camera3D } from '#rendering/3d/Camera3D';
import { Node3D } from '#rendering/3d/Node3D';

describe('camera targeting with an explicit transform origin', () => {
  test.each(['perspective', 'orthographic'] as const)('lookAt centers its target with a nonzero origin for %s projection', projection => {
    const camera = new Camera3D({ projection });
    camera.position.set(0, 0, 10);
    camera.transform.origin.set(2, 1, 0);
    const target = new Vector3();
    const projected = new Vector3();
    const eye = camera.getWorldMatrix().transformPoint(new Vector3(), new Vector3());

    try {
      camera.lookAt(target).sync('webgpu');
      expect(camera.worldToScreen(target, 800, 600, projected)).toBe(true);
      expect(projected.x).toBeCloseTo(400, 8);
      expect(projected.y).toBeCloseTo(300, 8);
      const after = camera.getWorldMatrix().transformPoint(new Vector3(), new Vector3());
      expect(after.distanceTo(eye)).toBeLessThan(1e-12);
    } finally {
      camera.destroy();
    }
  });

  test('world-space orbit centers its target through a transformed parent and camera origin', () => {
    const parent = new Node3D().setPosition(3, 4, 5).setRotationEuler(0.7).setScale(2, 3, 4);
    const camera = new Camera3D();
    parent.addChild(camera);
    camera.transform.origin.set(2, 1, 0);
    const projected = new Vector3();

    try {
      camera.setOrbit(0.3, 0.4, 12, 1, 2, 3).sync('webgpu');
      const eye = camera.getWorldMatrix().transformPoint(new Vector3(), new Vector3());
      expect(eye.x).toBeCloseTo(1 + Math.sin(0.3) * Math.cos(0.4) * 12, 11);
      expect(eye.y).toBeCloseTo(2 + Math.sin(0.4) * 12, 11);
      expect(eye.z).toBeCloseTo(3 + Math.cos(0.3) * Math.cos(0.4) * 12, 11);
      expect(camera.worldToScreen(new Vector3(1, 2, 3), 800, 600, projected)).toBe(true);
      expect(projected.x).toBeCloseTo(400, 8);
      expect(projected.y).toBeCloseTo(300, 8);
    } finally {
      parent.destroy();
    }
  });

  test.each([1, -1])('preserves pivoted lookAt through local depth scale sign %s', sign => {
    const camera = new Camera3D().setPosition(2, 4, 10).setScale(2, 3, sign * 4);
    camera.transform.origin.set(0.2, 0.1, 0.3);
    const target = new Vector3(-2, 1, 0);
    const eye = camera.getWorldMatrix().transformPoint(new Vector3(), new Vector3());
    camera.lookAt(target).sync('webgpu');
    const out = new Vector3();
    expect(camera.worldToScreen(target, 800, 600, out)).toBe(true);
    expect(out.x).toBeCloseTo(400, 10);
    expect(out.y).toBeCloseTo(300, 10);
    expect(camera.getWorldMatrix().transformPoint(new Vector3(), out).distanceTo(eye)).toBeLessThan(1e-12);
    const ray = camera.screenToRay(400, 300, 800, 600, new Ray3());
    const direction = target.clone().subtract(eye).normalize();
    expect(ray.direction.distanceTo(direction)).toBeLessThan(1e-12);
    camera.destroy();
  });
});
