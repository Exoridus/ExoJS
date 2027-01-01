import {
  AnimationClip3D,
  createModelAnimationController3D,
  ModelAnimationTarget3D,
  RootMotion3D,
  TwoBoneIk3D,
} from '@codexo/exojs/animation';
import { Quaternion, Vector3 } from '@codexo/exojs/math';
import { CharacterController3D, PhysicsBody3D, PhysicsWorld3D } from '@codexo/exojs/physics/3d';
import { Node3D } from '@codexo/exojs/rendering/3d';
import { describe, expect, it } from 'vitest';

const v = (x = 0, y = 0, z = 0) => new Vector3(x, y, z);
const world = (node: Node3D) => node.transform.toWorld(v(), v());

const limb = () => {
  const rig = new Node3D();
  const a = new Node3D(),
    b = new Node3D().setPosition(1, 0, 0),
    c = new Node3D().setPosition(1, 0, 0);
  rig.addChild(a);
  a.addChild(b);
  b.addChild(c);

  return { rig, a, b, c, ik: new TwoBoneIk3D(a, b, c) };
};

describe('TwoBoneIk3D', () => {
  it('resolves world contacts on reflected, rotated and scaled chains with opposite poles', () => {
    for (const mirror of [-1, 1]) {
      const { rig, a, b, c, ik } = limb();
      rig
        .setPosition(4, 2, 1)
        .setRotationEuler(0.7, 0.44, -0.6)
        .setScale(mirror * 2, 2, 2);
      a.setRotationEuler(0.4, 0.1, 0.8).setScale(1, mirror, 1);
      b.setRotationEuler(-0.8, 0.4, -0.23);
      const target = v(4, 2, 3);

      for (const side of [-1, 1]) {
        expect(ik.solve({ target, pole: v(4, 2 + side, 1) })).toBeLessThan(1e-8);
        expect(world(b).y).toBeCloseTo(2 + side * Math.sqrt(3), 7);
        expect(world(a).distanceTo(world(b))).toBeCloseTo(2, 8);
        expect(world(c).distanceTo(world(b))).toBeCloseTo(2, 8);
      }
    }
  });
  it('bounds roundoff across the chain relative to scale and preserves reflections', () => {
    for (const scale of [0.01, 1, 100]) {
      const { rig, a, ik } = limb();
      rig.setScale(-scale, scale * 1.000014, scale);
      const target = v(-scale, scale);
      expect(ik.solve({ target }) / scale).toBeLessThan(0.00002);
      expect(rig.scale.y).toBe(scale * 1.000014);
      a.setScale(1, 1.00001, 1);
      expect(() => ik.solve({ target })).toThrow(/scale/);
      a.setScale(1);
      rig.setScale(scale, scale * 0.999989, scale * 1.000011);
      expect(() => ik.solve({ target })).toThrow(/scale/);
    }
  });

  it('rejects singular scale and overflowing bone lengths before writing rotations', () => {
    const { rig, a, ik } = limb();

    for (const scale of [0, Number.MAX_VALUE]) {
      rig.setScale(scale);
      expect(() => ik.solve({ target: v(1, 1) })).toThrow(/scale|finite/);
      expect(a.rotation.clone()).toEqual(new Quaternion());
    }
  });

  it('handles straight, antiparallel, coincident and unreachable targets with bounded flexion', () => {
    const { ik, b, c } = limb();
    expect(ik.solve({ target: v(-5), pole: v(1) })).toBeCloseTo(3);
    expect(ik.solve({ target: v() })).toBeCloseTo(0);
    expect(ik.solve({ target: v(), maxBend: Math.PI / 2 })).toBeCloseTo(Math.SQRT2);
    expect(ik.solve({ target: v(2), minBend: Math.PI / 2 })).toBeCloseTo(2 - Math.SQRT2);
    c.setPosition(0.5, 0, 0);
    expect(ik.solve({ target: v() })).toBeCloseTo(0.5);
    expect(world(b).length).toBeCloseTo(1);
  });
  it('blends from FK and rejects stale or degenerate chains before editing', () => {
    const { ik, a, b, c } = limb();
    const target = v(0, 2);
    expect(ik.solve({ target, weight: 0 })).toBeCloseTo(Math.sqrt(8));
    ik.solve({ target, weight: 0.5, endRotation: new Quaternion().setFromEuler(1) });
    expect(world(b).y).toBeCloseTo(Math.SQRT1_2);
    expect(c.rotation.y).toBeCloseTo(Math.sin(0.25));
    const saved = a.rotation.clone();
    expect(() => ik.solve({ target, weight: 2 })).toThrow();
    expect(() => ik.solve({ target, pole: v(NaN) })).toThrow();
    b.setScale(1, 2, 1);
    expect(() => ik.solve({ target })).toThrow();
    b.setScale(1).setPosition(0, 0, 0);
    expect(() => ik.solve({ target })).toThrow();
    c.removeFromParent();
    expect(() => ik.solve({ target })).toThrow();
    expect(a.rotation.clone()).toEqual(saved);
    expect(c.destroyed).toBe(false);
  });
});

describe('fixed animation before collision and IK', () => {
  it('strips blended translation once, samples a masked layer and leaves collision authoritative', () => {
    const w = new PhysicsWorld3D();
    w.add(new PhysicsBody3D({ type: 'static', shape: { type: 'box', halfExtents: v(0.1, 2, 2) }, position: v(1) }));
    const body = new CharacterController3D(w, { radius: 0.25, halfHeight: 0.5 });
    const { rig, a, b, c, ik } = limb();
    const root = new Node3D();
    root.addChild(rig);
    const motion = new RootMotion3D(rig);
    const channel = (nodeIndex: number, x: number) => ({
      nodeIndex,
      path: 'translation' as const,
      itemSize: 3,
      times: [0, 1],
      values: [0, 0, 0, x, 0, 0],
    });
    const walk = new AnimationClip3D({ channels: [channel(0, 2), channel(1, 0)] });
    const reach = new AnimationClip3D({ channels: [channel(0, 20), channel(1, 1)] });
    const controller = createModelAnimationController3D({
      target: new ModelAnimationTarget3D([rig, a], new Map(), 'fixed'),
      clock: 'fixed',
      states: { walk },
      layers: { arm: { states: { reach }, initial: 'reach', mask: ['nodes/1'], weight: 0.5 } },
    });
    const tick = () => controller.update(0.25);

    for (let i = 1; i <= 3; i++) {
      const delta = motion.sample(tick);
      expect(delta.x).toBeCloseTo(0.5);
      expect(rig.position.x).toBe(0);
      body.move(delta, 0.25);
      root.position.copy(body.position);
      expect(a.position.x).toBeCloseTo(i * 0.125);
      expect(ik.solve({ target: v(1, 1), pole: v(0, 0, 2) })).toBeCloseTo(0);
      expect(world(c).x).toBeCloseTo(1);
    }

    expect(root.position.x).toBeCloseTo(0.65, 4);
    expect(b.destroyed).toBe(false);
    controller.destroy();
    w.destroy();
    root.destroy();
  });
  it('resets seeks, handles signed loop offsets and paused ticks, restores the anchor on failure', () => {
    const parent = new Node3D().setScale(2).setRotationEuler(Math.PI / 2);
    const joint = new Node3D().setPosition(0, 2, 0);
    parent.addChild(joint);
    const motion = new RootMotion3D(joint);
    joint.position.x = 0.9;
    motion.reset();
    expect(motion.sample(() => joint.setPosition(0.1, 2, 0), v(1)).z).toBeCloseTo(-0.4);
    expect(motion.sample(() => joint.setPosition(0.9, 2, 0), v(-1)).z).toBeCloseTo(0.4);
    expect(motion.sample(() => {}).x).toBe(0);
    expect(() =>
      motion.sample(() => {
        throw new Error('stop');
      }),
    ).toThrow();
    expect(joint.position.x).toBe(0);
    expect(joint.position.y).toBe(2);
  });
});
