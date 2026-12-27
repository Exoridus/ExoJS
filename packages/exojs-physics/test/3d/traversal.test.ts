import { CharacterController3D, CharacterTraversal3D, PhysicsBody3D, PhysicsWorld3D, type TraversalKind3D } from '@codexo/exojs/physics/3d';
import { MotionWarp3D, SpatialAnimationClip } from '@codexo/exojs/spatial/animation';
import { describe, expect, it } from 'vitest';

import { box, floor, v } from './fixtures';

const dt = 1 / 60;

const course = (height = 0, size = 1, width = 1) => {
  const world = new PhysicsWorld3D();
  floor(world);
  const block = (x: number, y: number, w: number, h: number) =>
    world.add(new PhysicsBody3D({ type: 'static', shape: box(w, h, 2), position: v(x, y) }));
  const obstacle = height ? block(0.6 + width / 2, height / 2, width / 2, height / 2) : null;
  const actor = new CharacterController3D(world, {
    radius: 0.25 * size,
    halfHeight: 0.55 * size,
    position: v(0, size),
    stepHeight: 0.24 * size,
  });
  actor.move(v(0, -size), dt);
  const motion = new CharacterTraversal3D(actor, {
    distance: 3,
    drop: 1,
    jumpHeight: 0.9,
    vaultHeight: 1,
    mantleHeight: 2.5,
    hangHeight: 1.75,
    reach: 1,
    clearance: 0.08,
  });

  return { actor, motion, obstacle, block, world };
};

describe('capsule traversal', () => {
  it.each<[TraversalKind3D, number, number]>([
    ['step', 0.2, 1],
    ['jump', 0, 2],
    ['vault', 0.8, 2],
    ['mantle', 1.25, 1],
    ['grab', 2.2, 1],
  ])('runs %s without clips', (kind, height, x) => {
    for (const scale of [0.85, 1, 1.3]) {
      const { actor, motion } = course(height, scale);
      const to = v(x, x === 2 ? 0 : height);
      expect(motion.detect(kind, to)).not.toBeNull();
      expect(motion.active).toBeNull();
      expect(motion.start(kind, to, 1)).toBe(true);
      expect(motion.start('jump', to, 1)).toBe(false);

      for (let i = 0; i < 60; i++) {
        if (kind === 'grab' && i === 18) {
          expect(motion.hanging).toBe(true);
          const held = { ...actor.position };

          for (let tick = 0; tick < 20; tick++) {
            expect(motion.step(dt)).toBe('running');
          }

          expect({ ...actor.position }).toEqual(held);
          expect(motion.climb()).toBe(true);
        }

        expect(motion.step(dt)).toBe(i === 59 ? 'complete' : 'running');
      }

      expect(actor.position.x).toBeCloseTo(x, 5);
      expect(actor.position.y).toBeCloseTo(to.y + 0.8 * scale, 4);
      expect(actor.grounded).toBe(true);
      expect(motion.active).toBeNull();
    }
  });
  it('rejects unreachable targets, low ceilings, gaps and wrong obstacle kinds', () => {
    const { motion, block } = course(0.8);
    expect(motion.detect('step', v(1, 0.8))).toBeNull();
    expect(motion.detect('jump', v(4))).toBeNull();
    expect(motion.detect('vault', v(1, 0.8))).toBeNull();
    expect(motion.detect('mantle', v(1, 1))).toBeNull();
    block(0.5, 2, 0.8, 0.1);
    expect(motion.detect('mantle', v(1, 0.8))).toBeNull();
    expect(motion.detect('jump', v(2))).toBeNull();
    expect(motion.detect('jump', v(0, 0, 1.9))).toBeNull();
  });
  it('checks an inserted obstacle every tick and stops short of it', () => {
    const { motion, actor, block } = course();
    expect(motion.start('jump', v(2), 1)).toBe(true);
    motion.step(dt);
    block(1, 1, 0.05, 2);

    for (let i = 0; i < 60 && motion.active; i++) {
      motion.step(dt);
    }

    expect(actor.position.x).toBeLessThan(0.71);
    expect(motion.active).toBeNull();
  });
  it('interrupts a hang on removal or displacement, without teleporting', () => {
    for (const remove of [true, false]) {
      const { motion, actor, obstacle } = course(2.2);
      motion.start('grab', v(1, 2.2), 1);

      for (let i = 0; i < 20; i++) {
        motion.step(dt);
      }

      expect(motion.hanging).toBe(true);
      const before = { ...actor.position };

      if (remove) {
        obstacle!.destroy();
      } else {
        obstacle!.teleport(v(1.1, 1.2));
      }

      expect(motion.step(dt)).toBe('failed');
      expect({ ...actor.position }).toEqual(before);
      expect(motion.climb()).toBe(false);
    }
  });
  it('rejects invalid input and a tick that would skip the trajectory', () => {
    const { motion, actor } = course();
    expect(() => motion.detect('jump', v(NaN))).toThrow(RangeError);
    expect(() => motion.start('jump', v(2), 0)).toThrow(RangeError);
    expect(motion.start('jump', v(2), 0.5)).toBe(true);
    expect(motion.step(0.5)).toBe('failed');
    expect(actor.position.x).toBe(0);
    expect(actor.grounded).toBe(true);
  });

  it('releases refiltered anchors and never corrects an external teleport back to the path', () => {
    const { motion, actor, obstacle } = course(1.2);
    expect(motion.start('mantle', v(1, 1.2), 1)).toBe(true);
    obstacle!.collider.setFilter({ mask: 0 });
    expect(motion.step(dt)).toBe('failed');
    expect(motion.detect('mantle', v(1, 1.2))).toBeNull();
    expect(motion.start('jump', v(2), 1)).toBe(true);
    actor.teleport(v(4, 1));
    expect(motion.step(dt)).toBe('failed');
    expect(actor.position.x).toBe(4);
  });

  it('allows a held grab to be abandoned into ordinary falling motion', () => {
    const { motion, actor } = course(2.2);
    expect(motion.start('grab', v(1, 2.2), 1)).toBe(true);

    for (let i = 0; i < 20; i++) {
      motion.step(dt);
    }

    expect(motion.hanging).toBe(true);
    const y = actor.position.y;
    motion.cancel();
    expect(motion.hanging).toBe(false);
    expect(motion.climb()).toBe(false);
    actor.move(v(0, -0.2), dt);
    expect(actor.position.y).toBeLessThan(y);
  });

  it('drops a held ledge transferred to another world with the same body ID', () => {
    const { motion, world, obstacle } = course(2.2);
    const other = new PhysicsWorld3D();
    floor(other);
    expect(motion.start('grab', v(1, 2.2), 1)).toBe(true);

    for (let i = 0; i < 20; i++) {
      motion.step(dt);
    }

    expect(motion.hanging).toBe(true);
    const id = obstacle!.id;
    world.remove(obstacle!);
    other.add(obstacle!);
    expect(obstacle!.id).toBe(id);
    expect(motion.step(dt)).toBe('failed');
    expect(motion.hanging).toBe(false);
    expect(obstacle!.destroyed).toBe(false);
    world.destroy();
    other.destroy();
  });

  it('isolates navigation operation ownership and replays the same fixed steps', () => {
    const run = () => {
      const { motion, actor } = course();
      const start = motion.handler('jump', 0.5);
      const old = start({ to: v(1) });
      const failed = start({ to: v(2) });
      expect(failed.step(dt)).toBe('failed');
      failed.cancel();
      expect(motion.active).not.toBeNull();
      old.cancel();
      const current = start({ to: v(2) });
      old.cancel();
      expect(old.step(dt)).toBe('failed');
      const path = [];

      for (let i = 0; i < 31; i++) {
        const result = current.step(dt);
        path.push({ ...actor.position });

        if (result === 'complete') {
          return path;
        }
      }

      throw new Error('Did not arrive');
    };

    expect(run()).toEqual(run());
  });
});

const climb = new SpatialAnimationClip({
  channels: [
    {
      nodeIndex: 0,
      path: 'translation',
      itemSize: 3,
      times: [0, 0.2, 0.5, 0.7, 0.9, 1],
      values: [0, 0, 0, 0, 0.1, 0, 0, 1.2, 0, 0.55, 1.2, 0, 1, 1.13, 0, 1, 1, 0],
    },
  ],
});
const bounds = { begin: 0.1, end: 0.85, maxCorrection: 0.4, maxCorrectionSpeed: 0.8, maxSpeed: 5, maxYaw: 0.5, maxYawSpeed: 1 };
const warp = new MotionWarp3D(climb, 0, bounds);

describe('matched root motion', () => {
  it('uses the same track at multiple heights, distances and fixed rates', () => {
    for (const hz of [30, 60, 120]) {
      for (const h of [0.85, 1.13]) {
        const { actor, motion } = course(h);
        const x = h + 0.07;
        expect(motion.startWarped('mantle', v(x, h), warp, 0.3)).toBe(true);

        for (let i = 1; i <= hz; i++) {
          const p = { ...actor.position };
          expect(motion.step(1 / hz)).toBe(i === hz ? 'complete' : 'running');
          expect(Math.hypot(actor.position.x - p.x, actor.position.y - p.y) * hz).toBeLessThanOrEqual(5);
        }

        expect(actor.position.x).toBeCloseTo(x, 7);
        expect(actor.position.y).toBeCloseTo(h + actor.centerHeight + actor.skinWidth, 6);
        expect(motion.yawOffset).toBeCloseTo(0.3);
      }
    }
  });
  it('rejects unreachable, excessive and obstructed motion before moving', () => {
    const { actor, motion, block } = course(1);
    const start = { ...actor.position };
    expect(motion.startWarped('mantle', v(1.5, 1), warp)).toBe(false);
    expect(motion.startWarped('mantle', v(1, 1), warp, 0.6)).toBe(false);
    expect(motion.startWarped('mantle', v(1, 1), new MotionWarp3D(climb, 0, { ...bounds, maxSpeed: 1 }))).toBe(false);
    block(0.7, 2.7, 1, 0.1);
    expect(motion.startWarped('mantle', v(1, 1), warp)).toBe(false);
    expect({ ...actor.position }).toEqual(start);
  });
  it('rejects a STEP excursion between preview samples on the first actual sweep', () => {
    const { motion, actor } = course();
    const jump = new SpatialAnimationClip({
      duration: 1,
      channels: [
        {
          nodeIndex: 0,
          path: 'translation',
          interpolation: 'STEP',
          itemSize: 3,
          times: [0, 0.005, 0.03],
          values: [0, 0, 0, 2, 0, 0, 0, 0, 0],
        },
      ],
    });
    const plan = new MotionWarp3D(jump, 0, { begin: 0, end: 1, maxCorrection: 1.5, maxCorrectionSpeed: 2, maxSpeed: 4 });
    expect(motion.startWarped('jump', v(1), plan)).toBe(true);
    expect(motion.step(1 / 120)).toBe('failed');
    expect(actor.position.x).toBe(0);
    expect(motion.active).toBeNull();
  });
  it('restarts from support, refuses a competing start and stops at a new blocker', () => {
    const { motion, actor } = course(1);
    const begin = () => motion.startWarped('mantle', v(1, 1), warp);
    expect(begin()).toBe(true);
    motion.cancel();
    expect(begin()).toBe(true);
    expect(begin()).toBe(false);
    expect(motion.step(dt)).toBe('running');
    motion.cancel();
    expect(begin()).toBe(false);
    expect(motion.step(dt)).toBe('failed');
    const fresh = course(1);
    expect(fresh.motion.startWarped('mantle', v(1, 1), warp)).toBe(true);
    fresh.motion.step(dt);
    expect({ ...fresh.actor.position }).toEqual({ ...actor.position });
    fresh.block(0.7, 2.7, 1, 0.1);

    for (let i = 0; i < 60 && fresh.motion.active; i++) {
      fresh.motion.step(dt);
    }

    expect(fresh.motion.active).toBeNull();
    expect(fresh.actor.position.x).toBeCloseTo(0);
    expect(fresh.actor.position.y).toBeLessThan(1.8);
  });
});
