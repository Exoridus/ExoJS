import { Vector } from '@codexo/exojs/math';
import { Quaternion } from '@codexo/exojs/math';
import { Vector3 } from '@codexo/exojs/math';
import { PhysicsBody, PhysicsWorld } from '@codexo/exojs/physics/2d';
import { describe, expect, test } from 'vitest';

import { PlanarPhysicsBinding } from '#rendering/3d/integration/PlanarPhysicsBinding';
import { SpatialPlane, type SpatialPlaneAxes } from '#rendering/3d/integration/SpatialPlane';
import { Node3D } from '#rendering/3d/Node3D';

describe('explicit spatial plane conversion', () => {
  test.each<SpatialPlaneAxes>(['xy', 'xz', 'yz'])('roundtrips %s with origin, scale and independent elevation', axes => {
    const origin = { x: 10, y: 20, z: 30 };
    const plane = new SpatialPlane(axes, 2, origin);
    origin.x = 999;
    const spatial = new Vector3();
    const planar = new Vector();
    expect(plane.toSpatial({ x: 3, y: -4 }, spatial, 7)).toBe(spatial);
    const reference = axes === 'xy' ? [16, 12, 37] : axes === 'xz' ? [16, 27, 22] : [17, 26, 22];
    expect([spatial.x, spatial.y, spatial.z]).toEqual(reference);
    expect(plane.toPlanar(spatial, planar)).toBe(planar);
    expect([planar.x, planar.y]).toEqual([3, -4]);
    const rotation = plane.rotation(Math.PI / 3);
    expect(plane.angle(rotation)).toBeCloseTo(Math.PI / 3, 12);
    expect(axes === 'xz' ? rotation.y : axes === 'xy' ? rotation.z : rotation.x).toBeCloseTo(axes === 'xz' ? -0.5 : 0.5);
  });

  test('keeps huge finite quaternion scales and rejects off-plane tilt or invalid inputs', () => {
    const plane = new SpatialPlane('xy');
    expect(plane.angle({ x: 0, y: 0, z: 1e308, w: 1e308 })).toBeCloseTo(Math.PI / 2);
    expect(() => plane.angle(new Quaternion(1, 0, 0, 1))).toThrow('outside');
    expect(() => plane.angle(new Quaternion(0, 0, 0, 0))).toThrow('nonzero');
    expect(() => new SpatialPlane('xz', 0)).toThrow();
    expect(() => new SpatialPlane('xz', 1, { x: NaN, y: 0, z: 0 })).toThrow();
    expect(() => plane.toSpatial({ x: Infinity, y: 1 })).toThrow();
    const out = new Vector3(1, 2, 3);
    expect(() => new SpatialPlane('xz', 2).toSpatial({ x: 1e308, y: 0 }, out)).toThrow('finite');
    expect([out.x, out.y, out.z]).toEqual([1, 2, 3]);
    expect(() => new SpatialPlane('xy', Number.MIN_VALUE).toPlanar(new Vector3(1, 0, 0))).toThrow();
  });
});

describe('existing 2D physics presented in an explicit spatial plane', () => {
  test('interpolates real PhysicsWorld fixed-step state without moving or owning the simulation', () => {
    const world = new PhysicsWorld();
    const body = world.add(new PhysicsBody({ type: 'kinematic', position: { x: 2, y: 3 } }));
    body.linearVelocityX = 12;
    body.linearVelocityY = -6;
    body.angularVelocity = Math.PI;
    const parent = new Node3D();
    parent.position.set(100, 200, 300);
    const node = new Node3D();
    parent.addChild(node);
    const plane = new SpatialPlane('xz', 0.5);
    const binding = new PlanarPhysicsBinding(body, node, plane);
    binding.elevation = 4;
    world.step(1 / 60);
    binding.sync(0.5);
    expect(node.position.x).toBeCloseTo((body.previousX + body.x) / 4, 12);
    expect(node.position.z).toBeCloseTo((body.previousY + body.y) / 4, 12);
    expect(node.position.y).toBe(4);
    expect(plane.angle(node.rotation)).toBeCloseTo((body.previousAngle + body.angle) / 2, 12);
    expect(body.x).toBeCloseTo(2.2, 10);
    binding.sync();
    expect(node.position.x).toBeCloseTo(body.x * 0.5, 12);
    binding.destroy();
    expect(body.destroyed).toBe(false);
    expect(node.destroyed).toBe(false);
    expect(() => binding.sync()).toThrow('live');
    parent.destroy();
    world.destroy();
  });

  test('teleports explicitly, rejects non-planar orientation and observes borrowed destruction', () => {
    const body = new PhysicsBody({ type: 'kinematic' });
    const node = new Node3D();
    const plane = new SpatialPlane('xy', 0.25, { x: 1, y: 2, z: 3 });
    const binding = new PlanarPhysicsBinding(body, node, plane);
    node.position.set(6, 12, 999);
    plane.rotation(0.7, node.rotation);
    binding.syncToPhysics();
    expect(body.x).toBe(20);
    expect(body.y).toBe(40);
    expect(body.angle).toBeCloseTo(0.7, 12);
    expect(() => binding.sync(-0.1)).toThrow('interpolation');
    expect(() => binding.sync(NaN)).toThrow('interpolation');
    node.rotation.setFromAxisAngle({ x: 1, y: 0, z: 0 }, 1);
    expect(() => binding.syncToPhysics()).toThrow('outside');
    expect(body.angle).toBeCloseTo(0.7, 12);
    node.destroy();
    expect(() => binding.sync()).toThrow('live');
  });
});
