import { Time } from '@codexo/exojs';
import { AnimationClip, AnimationController, type AnimationPose, AnimationSystem } from '@codexo/exojs/animation';
import { Quaternion } from '@codexo/exojs/math';
import { describe, expect, test } from 'vitest';

import { QuaternionAnimationSource } from '#animation/3d/QuaternionAnimationSource';
import { QuaternionLayerBlending } from '#animation/3d/quaternionBlending';
import { SpatialAnimationTarget } from '#animation/3d/SpatialAnimationTarget';
import { Node3D } from '#rendering/3d/Node3D';

const rotateY = (radians: number): Quaternion => new Quaternion().setFromAxisAngle({ x: 0, y: 1, z: 0 }, radians);
const norm = (q: Quaternion): number => Math.hypot(q.x, q.y, q.z, q.w);
const radiansY = (q: Quaternion): number => 2 * Math.atan2(q.y, q.w);

describe('native spatial animation through the existing controller and system', () => {
  test('SLERP agrees with an independent half-angle reference and events see the finalized pose', () => {
    const node = new Node3D();
    const source = new QuaternionAnimationSource({
      keys: [
        [0, rotateY(0)],
        [2, rotateY(Math.PI)],
      ],
      events: [{ time: 0.75, name: 'before-half' }],
    });
    const controller = new AnimationController({ target: new SpatialAnimationTarget(node), states: { spin: source } });
    const system = new AnimationSystem();
    const events: number[] = [];
    controller.onEvent.add(() => {
      events.push(node.rotation.y);
    });
    system.add(controller);
    system.preFrame(Time.seconds(0));
    system.preFrame(Time.seconds(1));
    expect(node.rotation.x).toBe(0);
    expect(node.rotation.y).toBeCloseTo(Math.SQRT1_2, 12);
    expect(node.rotation.w).toBeCloseTo(Math.SQRT1_2, 12);
    expect(norm(node.rotation)).toBeCloseTo(1, 14);
    expect(events).toHaveLength(1);
    expect(events[0]).toBeCloseTo(Math.SQRT1_2, 12);
    controller.destroy();
    system.preFrame(Time.seconds(0.1));
    expect(system.has(controller)).toBe(false);
    node.destroy();
    system.destroy();
  });

  test('rotation-only clips leave unanimated position and scale to their other writers', () => {
    const node = new Node3D();
    const controller = new AnimationController({
      target: new SpatialAnimationTarget(node),
      states: { spin: new QuaternionAnimationSource({ keys: [[0, rotateY(Math.PI / 2)]], duration: 1 }) },
    });
    controller.update(0);
    node.position.set(3, 4, 5);
    node.scale.set(2, 2, 2);
    controller.update(0.25);
    expect([node.position.x, node.position.y, node.position.z]).toEqual([3, 4, 5]);
    expect([node.scale.x, node.scale.y, node.scale.z]).toEqual([2, 2, 2]);
    expect(radiansY(node.rotation)).toBeCloseTo(Math.PI / 2, 12);
    controller.destroy();
    node.destroy();
  });

  test('shortest-hemisphere crossfades traverse 180 degrees instead of reversing through zero', () => {
    const node = new Node3D();
    const target = new SpatialAnimationTarget(node);
    const controller = new AnimationController({
      target,
      states: {
        left: new QuaternionAnimationSource({ keys: [[0, rotateY((170 * Math.PI) / 180)]], duration: 1 }),
        right: new QuaternionAnimationSource({ keys: [[0, rotateY((-170 * Math.PI) / 180)]], duration: 1 }),
      },
    });
    controller.update(0);
    expect(radiansY(node.rotation)).toBeCloseTo((170 * Math.PI) / 180, 12);
    controller.play('right', { fade: 1 });
    controller.update(0.5);
    expect(Math.abs(radiansY(node.rotation))).toBeCloseTo(Math.PI, 12);
    expect(norm(node.rotation)).toBeCloseTo(1, 14);
    controller.update(0.5);
    expect(Math.cos(radiansY(node.rotation))).toBeCloseTo(Math.cos((170 * Math.PI) / 180), 12);
    controller.destroy();
    node.destroy();
  });

  test('layer blending normalizes rotations of any length and rejects unusable ones', () => {
    const names = ['x', 'y', 'z', 'w'];
    const pose = { size: 4, path: (index: number) => `rotation.${names[index]!}` } as unknown as AnimationPose;
    const blending = new QuaternionLayerBlending(/^rotation\.[xyzw]$/);

    const blend = (below: number, above: number) => {
      const current = new Float64Array([below, -2 * below, 2 * below, 4 * below]);
      const values = new Float64Array([-above, 2 * above, -2 * above, -4 * above]);
      blending.apply(pose, current, values, new Float64Array(4).fill(0.25), false);

      return { current, values };
    };

    for (const below of [2 ** -600, 2 ** -334, 1, 2 ** 330, 2 ** 1021]) {
      for (const above of [2 ** -600, 2 ** -334, 1, 2 ** 330, 2 ** 1021]) {
        const { current, values } = blend(below, above);
        // The opposite sign is the same rotation, so the upper layer is flipped onto the lower one.
        expect([...current]).toEqual([0.2, -0.4, 0.4, 0.8]);
        expect([...values]).toEqual([0.05, -0.1, 0.1, 0.2]);
      }
    }

    expect(() => blend(0, 1)).toThrow(RangeError);
    expect(() => blend(1, NaN)).toThrow(RangeError);
    expect(() => blend(Infinity, 1)).toThrow(RangeError);
  });

  test('antipodal authored keys are identical rotations and source snapshots are independent of later edits', () => {
    const node = new Node3D();
    const start = new Quaternion(0, 1, 0, 0);
    const end = new Quaternion(0, -1, 0, 0);
    const event = { time: 0.5, name: 'snapshot' };
    const source = new QuaternionAnimationSource({
      keys: [
        [0, start],
        [1, end],
      ],
      events: [event],
    });
    start.identity();
    end.identity();
    event.time = 10;
    const controller = new AnimationController({ target: new SpatialAnimationTarget(node), states: { hold: source } });
    controller.update(0.5);
    expect(Math.abs(node.rotation.y)).toBe(1);
    expect(node.rotation.w).toBe(0);
    expect(source.events[0]!.time).toBe(0.5);
    controller.destroy();
    node.destroy();
  });

  test('a completed full turn fades to rest without cancelling opposite quaternion representations', () => {
    const node = new Node3D();
    const controller = new AnimationController({
      target: new SpatialAnimationTarget(node),
      states: {
        spin: new QuaternionAnimationSource({
          keys: [
            [0, rotateY(0)],
            [1, rotateY(Math.PI)],
            [2, new Quaternion(0, 0, 0, -1)],
          ],
        }),
      },
    });

    try {
      controller.evaluate();
      controller.seek(1).evaluate();
      controller.seek(1.5).evaluate();
      controller.seek(2).evaluate();
      controller.setLayerWeight('base', 0, 1);
      controller.update(0.5);
      expect(Math.abs(node.rotation.w)).toBeCloseTo(1, 12);
      expect(norm(node.rotation)).toBeCloseTo(1, 14);
    } finally {
      controller.destroy();
      node.destroy();
    }
  });

  test('a partial spatial rotation layer takes the short arc across the opposite signed half-turn', () => {
    const node = new Node3D();
    const controller = new AnimationController({
      target: new SpatialAnimationTarget(node),
      states: { left: new QuaternionAnimationSource({ keys: [[0, rotateY((170 * Math.PI) / 180)]], duration: 1 }) },
      layers: {
        upper: {
          states: { right: new QuaternionAnimationSource({ keys: [[0, rotateY((-170 * Math.PI) / 180)]], duration: 1 }) },
          initial: 'right',
          weight: 0.5,
        },
      },
    });

    try {
      controller.evaluate();
      expect(Math.abs(node.rotation.y)).toBeCloseTo(1, 12);
      expect(Math.abs(node.rotation.w)).toBeCloseTo(0, 12);
    } finally {
      controller.destroy();
      node.destroy();
    }
  });

  test('ordinary position and scale clips use the same spatial target on the fixed clock', () => {
    const node = new Node3D();
    node.rotation.set(0, 0, 0, 1000);
    const target = new SpatialAnimationTarget(node, 'fixed');
    const controller = new AnimationController({
      target,
      states: {
        move: new AnimationClip({
          duration: 1,
          tracks: {
            'position.x': [
              [0, 0],
              [1, 10],
            ],
            'position.z': [
              [0, -2],
              [1, 4],
            ],
            'scale.y': [
              [0, 1],
              [1, -3],
            ],
          },
        }),
      },
    });
    const system = new AnimationSystem();
    system.add(controller);
    system.preFrame(Time.seconds(0.5));
    expect(node.position.x).toBe(0);
    node.position.y = 8;
    node.scale.x = 2;
    node.scale.z = 3;
    system.fixedUpdate(Time.seconds(0.5));
    expect(node.position.x).toBe(5);
    expect(node.position.y).toBe(8);
    expect(node.position.z).toBe(1);
    expect([node.scale.x, node.scale.y, node.scale.z]).toEqual([2, -1, 3]);
    // Rotation is not animated by this clip, so the caller's value is left untouched.
    expect(node.rotation.w).toBe(1000);
    controller.destroy();
    system.destroy();
    node.destroy();
  });

  test('rejects duplicate times, invalid quaternions, invalid events and destroyed targets', () => {
    expect(() => new QuaternionAnimationSource({ keys: [] })).toThrow();
    expect(
      () =>
        new QuaternionAnimationSource({
          keys: [
            [0, rotateY(0)],
            [0, rotateY(1)],
          ],
        }),
    ).toThrow('increasing');
    expect(() => new QuaternionAnimationSource({ keys: [[0, new Quaternion(0, 0, 0, 0)]] })).toThrow('nonzero');
    expect(() => new QuaternionAnimationSource({ keys: [[2, rotateY(0)]], duration: 1 })).toThrow('duration');
    expect(() => new QuaternionAnimationSource({ keys: [[0, rotateY(0)]], events: [{ time: 1, name: 'outside' }] })).toThrow('events');
    expect(() => new QuaternionAnimationSource({ keys: [[0, rotateY(0)]], path: '__proto__.rotation' })).toThrow('path');
    const node = new Node3D();
    const target = new SpatialAnimationTarget(node);
    node.destroy();
    expect(() => target.animationApplied()).toThrow('destroyed');
    expect(() => new SpatialAnimationTarget(node)).toThrow('live');
  });
});
