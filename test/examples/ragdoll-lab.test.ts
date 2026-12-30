import { PhysicsBody3D, PhysicsWorld3D } from '@codexo/exojs/physics/3d';
import { expect, it } from 'vitest';

import { createRagdoll } from '../../examples/shared/ragdoll';

it('collides, collapses and reassembles two full mannequins without orphan bodies', () => {
  const world = new PhysicsWorld3D({ iterations: 24 });
  const floor = world.add(
    new PhysicsBody3D({
      type: 'static',
      shape: { type: 'box', halfExtents: { x: 6, y: 0.15, z: 5 } },
      position: { x: 0, y: -0.15, z: 0 },
    }),
  );

  for (let cycle = 0; cycle < 2; cycle++) {
    const left = createRagdoll(world, -0.85);
    const right = createRagdoll(world, 0.85);
    let collided = false;
    const off = world.onEvent(({ a, b, type }) => {
      if (type === 'collisionenter' && left.bodies.includes(a) && right.bodies.includes(b)) {
        collided = true;
      }
    });

    for (const doll of [left, right]) {
      expect(doll.bodies).toHaveLength(12);
      expect(doll.head.position.y).toBe(1.69);
      const side = doll === left ? 1 : -1;
      doll.torso.applyImpulse({ x: 85 * side, y: 54, z: 9 * side });
      doll.head.applyAngularImpulse({ x: 0, y: 0.65, z: -side * 1.6 });
    }

    for (let frame = 0; frame < 300; frame++) {
      world.step(1 / 60);
    }

    expect(collided).toBe(true);
    off();

    for (const doll of [left, right]) {
      expect(doll.head.position.y).toBeLessThan(0.65);

      for (const body of doll.bodies) {
        expect(body.bounds.min.y).toBeGreaterThan(-0.02);
        expect(Math.hypot(body.linearVelocity.x, body.linearVelocity.y, body.linearVelocity.z)).toBeLessThan(0.15);
        body.destroy();
      }
    }

    expect(world.bodies).toEqual([floor]);
  }

  world.destroy();
});

it('preserves full-ragdoll joint anchors during split-impulse limit recovery without excessive kinetic energy', () => {
  const world = new PhysicsWorld3D({ gravity: { x: 0, y: 0, z: 0 }, iterations: 12 });
  const doll = createRagdoll(world, 0);
  const neckPivot = { x: 0, y: 1.565, z: 0 };
  const angle = 1.2;
  const s = Math.sin(angle / 2),
    c = Math.cos(angle / 2);
  const q = { x: s, y: 0, z: 0, w: c };
  const dy = 1.565 - 1.69;
  // Rotate anchorB = (0, dy, 0) by q around X and place head so the neck anchor stays coincident.
  const rotY = dy * Math.cos(angle);
  const rotZ = dy * Math.sin(angle);
  doll.head.teleport({ x: neckPivot.x, y: neckPivot.y - rotY, z: neckPivot.z - rotZ }, q);

  let maxAnchorErr = 0;
  let peakKE = 0;

  for (let frame = 0; frame < 120; frame++) {
    world.step(1 / 60);

    // Measure separation across every joint attached to the mannequin.
    const seen = new Set<unknown>();
    let ke = 0;

    for (const body of doll.bodies) {
      const b = body as unknown as {
        mass: number;
        inertia: { x: number; y: number; z: number };
        linearVelocity: { x: number; y: number; z: number };
        angularVelocity: { x: number; y: number; z: number };
        joints?: Set<{
          a: { position: { x: number; y: number; z: number }; rotation: { x: number; y: number; z: number; w: number } };
          b: { position: { x: number; y: number; z: number }; rotation: { x: number; y: number; z: number; w: number } };
          _anchorA: { x: number; y: number; z: number };
          _anchorB: { x: number; y: number; z: number };
        }>;
      };
      const lv = b.linearVelocity,
        av = b.angularVelocity;
      ke +=
        0.5 * b.mass * (lv.x * lv.x + lv.y * lv.y + lv.z * lv.z) +
        0.5 * (b.inertia.x * av.x * av.x + b.inertia.y * av.y * av.y + b.inertia.z * av.z * av.z);

      if (!b.joints) {
        continue;
      }

      for (const j of b.joints) {
        if (seen.has(j)) {
          continue;
        }

        seen.add(j);

        const rot = (p: { x: number; y: number; z: number }, r: { x: number; y: number; z: number; w: number }) => {
          const tx = 2 * (r.y * p.z - r.z * p.y);
          const ty = 2 * (r.z * p.x - r.x * p.z);
          const tz = 2 * (r.x * p.y - r.y * p.x);

          return {
            x: p.x + r.w * tx + r.y * tz - r.z * ty,
            y: p.y + r.w * ty + r.z * tx - r.x * tz,
            z: p.z + r.w * tz + r.x * ty - r.y * tx,
          };
        };

        const pa = rot(j._anchorA, j.a.rotation);
        const pb = rot(j._anchorB, j.b.rotation);
        const err = Math.hypot(
          j.b.position.x + pb.x - (j.a.position.x + pa.x),
          j.b.position.y + pb.y - (j.a.position.y + pa.y),
          j.b.position.z + pb.z - (j.a.position.z + pa.z),
        );
        maxAnchorErr = Math.max(maxAnchorErr, err);
      }
    }

    peakKE = Math.max(peakKE, ke);
  }

  expect(maxAnchorErr).toBeLessThan(0.003);
  expect(peakKE).toBeLessThan(0.05);
  world.destroy();
});

it('settles supported articulated islands and wakes only the loaded island', () => {
  const world = new PhysicsWorld3D({ iterations: 24 });
  world.add(
    new PhysicsBody3D({
      type: 'static',
      shape: { type: 'box', halfExtents: { x: 100, y: 0.25, z: 100 } },
      position: { x: 0, y: -0.25, z: 0 },
    }),
  );
  const left = createRagdoll(world, -0.85);
  const right = createRagdoll(world, 0.85);

  for (let i = 0; i < 600; i++) {
    world.step(1 / 60);
  }

  expect(world.activeCount).toBe(0);
  left.torso.applyImpulse({ x: 2, y: 1, z: 0 });
  expect(left.bodies.every(b => !b.sleeping)).toBe(true);
  expect(right.bodies.every(b => b.sleeping)).toBe(true);
  world.destroy();
});

it('recovers a head rotated about its center without converting neck displacement into motion', () => {
  const world = new PhysicsWorld3D({ gravity: { x: 0, y: 0, z: 0 }, iterations: 12 });
  const doll = createRagdoll(world, 0);
  doll.head.teleport(doll.head.position, { x: Math.sin(0.6), y: 0, z: 0, w: Math.cos(0.6) });

  for (let i = 0; i < 60; i++) {
    world.step(1 / 60);

    for (const body of doll.bodies) {
      const v = body.linearVelocity,
        w = body.angularVelocity;
      expect(Math.hypot(v.x, v.y, v.z, w.x, w.y, w.z)).toBe(0);
    }
  }

  world.destroy();
});

it('drives both elbows and knees in free flight and releases every hinge', () => {
  const world = new PhysicsWorld3D({ gravity: { x: 0, y: 0, z: 0 } });
  const doll = createRagdoll(world, 0);
  doll.setFlex(true);

  for (let i = 0; i < 120; i++) {
    world.step(1 / 60);
  }

  for (const hinge of [...doll.elbows, ...doll.knees]) {
    const a = hinge.a.rotation,
      b = hinge.b.rotation;
    const angle = 2 * Math.acos(Math.min(1, Math.abs(a.x * b.x + a.y * b.y + a.z * b.z + a.w * b.w)));
    expect(angle).toBeCloseTo(doll.elbows.includes(hinge) ? 1.45 : 0.9, 2);
  }

  doll.setFlex(false);
  const arm = doll.elbows[0]!.b;
  arm.applyAngularImpulse({ x: 0.2, y: 0, z: 0 });

  for (let i = 0; i < 30; i++) {
    world.step(1 / 60);
  }

  expect(Number.isFinite(arm.rotation.w)).toBe(true);
  world.destroy();
});
