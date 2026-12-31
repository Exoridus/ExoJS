import { Box3, Matrix4, Vector3 } from '@codexo/exojs/math';
import { Node3D } from '@codexo/exojs/rendering/3d';

import { distortionBoundsRadius3D, distortionProjectedRadius3D } from '../../../src/vfx/3d/optical/distortionMath3D';
import { DistortionSource3D } from '../../../src/vfx/3d/optical/DistortionSource3D';

describe('DistortionSource3D native controls and lifecycle', () => {
  test('keeps bounded deterministic phase and rejects invalid controls without mutation', () => {
    const source = new DistortionSource3D({ radius: 2, strength: -24, mode: 'shockwave', opacity: 0.6, phase: Math.PI });
    source.update(0.125);
    expect(source.phase).toBeCloseTo(Math.PI * 1.25, 12);
    source.update(1_000_000);
    expect(source.phase).toBeCloseTo(Math.PI * 1.25, 12);
    source.phase = -Math.PI;
    expect(source.phase).toBeCloseTo(Math.PI, 12);

    for (const value of [NaN, Infinity, -1]) {
      expect(() => source.update(value)).toThrow(RangeError);
      expect(() => {
        source.radius = value;
      }).toThrow(RangeError);
      expect(() => {
        source.softDistance = value;
      }).toThrow(RangeError);
    }

    expect(() => {
      source.strength = 4097;
    }).toThrow(RangeError);
    expect(() => {
      source.opacity = 1.01;
    }).toThrow(RangeError);
    expect(source.strength).toBe(-24);
    expect(source.opacity).toBe(0.6);
    expect(source.radius).toBe(2);
    expect(source.transparency).toBe('weighted');
    source.destroy();
    source.destroy();
    expect(() => source.update(0)).toThrow('destroyed');
  });

  test('bounds follow a mirrored nonuniform parent and survive child-hook teardown failures', () => {
    const parent = new Node3D();
    const source = new DistortionSource3D({ radius: 2 });
    parent.addChild(source);
    parent.position.set(5, -1, 3);
    parent.scale.set(-2, 3, 0.5);
    source.position.set(1, 2, -4);
    const bounds = source.getWorldBounds(new Box3());
    expect(bounds.min).toEqual(new Vector3(-3, -1, -5));
    expect(bounds.max).toEqual(new Vector3(9, 11, 7));
    source.onDestroy.subscribe(() => {
      throw new Error('observer');
    });
    expect(() => source.destroy()).toThrow('observer');
    expect(source.destroyed).toBe(true);
    expect(source.parent).toBeNull();
    parent.destroy();
  });
});

describe('spatial distortion conservative affine footprints', () => {
  test('projection uses the transformed sphere support function, including reflections and shear', () => {
    const matrix = new Matrix4().fromArray([-2, 0, 0, 0, 1, 3, 0, 0, 0, 2, 0.5, 0, 4, 5, 6, 1]);
    expect(distortionProjectedRadius3D(matrix, { x: 1, y: 0, z: 0 }, 2)).toBeCloseTo(2 * Math.sqrt(5), 12);
    expect(distortionProjectedRadius3D(matrix, { x: 0, y: 1, z: 0 }, 2)).toBeCloseTo(2 * Math.sqrt(13), 12);
    expect(distortionProjectedRadius3D(matrix, { x: 0, y: 0, z: 1 }, 2)).toBe(1);
    const bound = distortionBoundsRadius3D(matrix, 2);
    expect(bound).toBe(2 * Math.sqrt(18));
    const axis = new Vector3();

    for (let index = 0; index < 1000; index++) {
      const z = (2 * (index + 0.5)) / 1000 - 1;
      const phi = index * Math.PI * (3 - Math.sqrt(5));
      axis.set(Math.sqrt(1 - z * z) * Math.cos(phi), Math.sqrt(1 - z * z) * Math.sin(phi), z);
      expect(distortionProjectedRadius3D(matrix, axis, 2)).toBeLessThanOrEqual(bound);
    }
  });

  test('identity and uniformly scaled rotations keep tight radius bounds', () => {
    const node = new Node3D();
    expect(distortionBoundsRadius3D(node.getWorldMatrix(), 3)).toBe(3);
    node.scale.set(-4, 4, 4);
    node.setRotationEuler(0.7, 0.4, -0.2);
    expect(distortionBoundsRadius3D(node.getWorldMatrix(), 3)).toBeCloseTo(12, 12);
    node.destroy();
  });
});
