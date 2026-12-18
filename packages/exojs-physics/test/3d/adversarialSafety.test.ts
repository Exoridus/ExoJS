import { describe, expect, it } from 'vitest';

import { createHeightfield3D, createTriangleMesh3D, PhysicsBody3D, PhysicsWorld3D, SphericalJoint3D } from '../../src/3d';
import { Body } from '../../src/3d/Body';
import { HybridCcd, type HybridWorldHost } from '../../src/3d/HybridCcd';
import { certifiedBoxPrefix, createLocalSweepScratch } from '../../src/3d/HybridCcdBounds';
import { SweptGroupPartition } from '../../src/3d/HybridCcdGroups';
import { Vec } from '../../src/3d/math';
import { FrozenBodyMotion } from '../../src/3d/Rotation';
import { box, sphere, turnZ, v } from './fixtures';

const internals = (w: PhysicsWorld3D) => w as unknown as { _hybridCcd: HybridCcd; _hybridHost: HybridWorldHost };
const dt = 1 / 60;

const totalKineticEnergy = (bodies: readonly PhysicsBody3D[]): number => {
  let ke = 0;

  for (const b of bodies) {
    if (b.type !== 'dynamic') {
      continue;
    }

    const lv = b.linearVelocity;
    ke += 0.5 * b.mass * (lv.x * lv.x + lv.y * lv.y + lv.z * lv.z);
  }

  return ke;
};

describe('extended adversarial safety coverage (IV finalization)', () => {
  it.each([1e-6, 1e-4, 0])('conserves momentum and never adds energy in nearly simultaneous mixed-restitution chains (gap %s m)', gap => {
    const w = new PhysicsWorld3D({ gravity: v(), substeps: 1, restitutionThreshold: 0 });
    const striker = w.add(
      new Body({ shape: sphere(0.5), mass: 2, position: v(-1.5), linearVelocity: v(120), restitution: 1, friction: 0 }),
    );
    const middle = w.add(new Body({ shape: sphere(0.5), mass: 1, position: v(0), restitution: 0.5, friction: 0 }));
    const end = w.add(new Body({ shape: sphere(0.5), mass: 3, position: v(1 + gap), restitution: 0, friction: 0 }));
    const bodies = [striker, middle, end];
    const p0 = striker.mass * striker.linearVelocity.x;
    const ke0 = totalKineticEnergy(bodies);

    w.step(dt);

    const p1 = striker.mass * striker.linearVelocity.x + middle.mass * middle.linearVelocity.x + end.mass * end.linearVelocity.x;
    const ke1 = totalKineticEnergy(bodies);
    const diag = internals(w)._hybridCcd.diagnostics;

    // Momentum must be conserved; kinetic energy must never exceed initial energy.
    expect(p1).toBeCloseTo(p0, 6);
    expect(ke1).toBeLessThanOrEqual(ke0 * (1 + 1e-9));
    expect(end.linearVelocity.x).toBeGreaterThan(0);
    // Ordering must be preserved (no missed crossings).
    expect(striker.position.x).toBeLessThan(middle.position.x);
    expect(middle.position.x).toBeLessThan(end.position.x);
    expect(diag.heldStalls).toBe(0);
  });

  it('bounds a transient corner crossing even when both endpoint projections separate', () => {
    const spin = Math.PI / (2 * dt);
    const a = new Body({ shape: box(), angularVelocity: v(0, 0, spin) });
    const b = new Body({ shape: box(), position: v(1.2) });
    b.turn.set(0, 0, -spin);
    const n = new Vec(1);
    const scratch = createLocalSweepScratch();
    const acceleration = (a.reach + b.reach) * spin ** 2;
    const safe = certifiedBoxPrefix(a, b, n, 1.2, acceleration, 1.2, b.reach, dt, scratch);
    const firstTouch = (Math.PI / 4 - Math.acos(1.2 / Math.SQRT2)) / spin;

    expect(safe).toBeGreaterThan(0);
    expect(safe).toBeLessThanOrEqual(firstTouch);
    expect(certifiedBoxPrefix(a, b, n, 1, acceleration, 1, b.reach, dt, scratch)).toBe(0);
  });

  it('certifies shallow rotating box approaches on a two-triangle floor without stalling the world', () => {
    const w = new PhysicsWorld3D({ gravity: v(0, -9.81), substeps: 4 });
    const mesh = createTriangleMesh3D({
      vertices: [-12, 0, -12, 12, 0, -12, 12, 0, 12, -12, 0, 12],
      indices: [0, 2, 1, 0, 3, 2],
    });
    w.add(new PhysicsBody3D({ type: 'static', shape: mesh }));
    const cubes = Array.from({ length: 12 }, (_, i) => {
      const angle = (i * Math.PI * 2) / 12;
      const x = Math.cos(angle);
      const z = Math.sin(angle);

      return w.add(
        new PhysicsBody3D({
          shape: box(0.25, 0.25, 0.25),
          position: v(x * 3, 1.5 + (i % 3) * 0.8, z * 3),
          linearVelocity: v(-x * 4, -8, -z * 4),
          restitution: 0.3,
        }),
      );
    });
    let bottom = Infinity;

    for (let frame = 0; frame < 180; frame++) {
      w.step(dt);

      for (const cube of cubes) {
        bottom = Math.min(bottom, cube.bounds.min.y);
      }
    }

    expect(bottom).toBeGreaterThan(-0.017354);
    expect(internals(w)._hybridCcd.diagnostics.heldStalls).toBe(0);
    expect(w.activeCount).toBe(0);
    w.destroy();
  });

  it('handles grazing high-speed traversal across flat mesh seams without ghost snags or missed impact', () => {
    // 2x2 flat mesh floor at y = 0 with shared diagonal and interior edges.
    const mesh = createTriangleMesh3D({
      vertices: [-4, 0, -4, 0, 0, -4, 4, 0, -4, -4, 0, 0, 0, 0, 0, 4, 0, 0, -4, 0, 4, 0, 0, 4, 4, 0, 4],
      indices: [0, 3, 1, 1, 3, 4, 1, 4, 2, 2, 4, 5, 3, 6, 4, 4, 6, 7, 4, 7, 5, 5, 7, 8],
    });

    const w = new PhysicsWorld3D({ gravity: v(0, -9.81, 0), substeps: 4, restitutionThreshold: 0 });
    w.add(new PhysicsBody3D({ type: 'static', shape: mesh, friction: 0, restitution: 0 }));

    // High-speed shallow-angle sphere gliding right across the central vertex (0,0,0) and seams.
    const glider = w.add(
      new PhysicsBody3D({
        shape: sphere(0.15),
        position: v(-3.5, 0.25, -0.05),
        linearVelocity: v(100, -15, 2),
        friction: 0,
        restitution: 0,
        linearDamping: 0,
      }),
    );

    for (let i = 0; i < 6; i++) {
      w.step(dt);
    }

    // Must not tunnel below the flat mesh or snag backwards horizontally on an internal seam.
    expect(glider.position.y).toBeGreaterThanOrEqual(0.1);
    expect(glider.linearVelocity.x).toBeGreaterThan(95);
    expect(internals(w)._hybridCcd.diagnostics.heldStalls).toBe(0);
  });

  it('catches high-speed grazing impact across a heightfield seam without tunneling', () => {
    const hf = createHeightfield3D({ heights: [0, 0, 0, 0, 0, 0, 0, 0, 0], columns: 3, rows: 3, spacingX: 4, spacingZ: 4 });
    const w = new PhysicsWorld3D({ gravity: v(), substeps: 4, restitutionThreshold: 0 });
    w.add(new PhysicsBody3D({ type: 'static', shape: hf, friction: 0, restitution: 0.8 }));

    const ball = w.add(
      new PhysicsBody3D({
        shape: sphere(0.1),
        position: v(1, 0.3, 1),
        linearVelocity: v(90, -45, 90),
        friction: 0,
        restitution: 0.8,
        linearDamping: 0,
      }),
    );

    w.step(dt);

    expect(ball.position.y).toBeGreaterThan(0);
    expect(ball.linearVelocity.y).toBeGreaterThan(0);
    expect(internals(w)._hybridCcd.diagnostics.heldStalls).toBe(0);
  });

  it('catches off-axis thin compound blade rotating into static and dynamic obstacles', () => {
    const w = new PhysicsWorld3D({ gravity: v(), substeps: 4, restitutionThreshold: 0 });
    const target = w.add(new PhysicsBody3D({ shape: sphere(0.08), mass: 1, position: v(0, 0.9, 0.75), restitution: 0.7, friction: 0 }));

    const spinner = new PhysicsBody3D({
      shape: sphere(0.15),
      mass: 5,
      position: v(0, 0, 0),
      angularVelocity: v(0, -120, 0),
      restitution: 0.7,
      friction: 0,
      angularDamping: 0,
    });
    // Thin high-aspect blade offset significantly from compound COM along the spin axis.
    spinner.addCollider({ shape: box(0.95, 0.008, 0.03), offset: v(0, 0.9, 0), mass: 0.5 });
    w.add(spinner);

    const events: string[] = [];
    w.onEvent(e => events.push(e.type));
    w.step(dt);

    expect(events).toContain('collisionenter');
    expect(target.linearVelocity.z).toBeGreaterThan(1);
    expect(internals(w)._hybridCcd.diagnostics.heldStalls).toBe(0);

    // Also test triaxial off-axis compound (tilted principal frame) sweeping into a vertical post.
    const w2 = new PhysicsWorld3D({ gravity: v(), substeps: 4, restitutionThreshold: 0 });
    const post = w2.add(
      new PhysicsBody3D({ shape: box(0.05, 0.6, 0.05), mass: 1, position: v(0, 0.85, 0.7), restitution: 0.7, friction: 0 }),
    );
    const wobbly = new PhysicsBody3D({
      shape: sphere(0.15),
      mass: 5,
      position: v(0, 0, 0),
      angularVelocity: v(0, -120, 0),
      restitution: 0.7,
      friction: 0,
      angularDamping: 0,
    });
    wobbly.addCollider({ shape: box(0.95, 0.008, 0.03), offset: v(0.25, 0.9, 0), mass: 0.5 });
    w2.add(wobbly);

    const events2: string[] = [];
    w2.onEvent(e => events2.push(e.type));
    w2.step(dt);

    expect(events2).toContain('collisionenter');
    expect(Math.hypot(post.linearVelocity.x, post.linearVelocity.y, post.linearVelocity.z)).toBeGreaterThan(1);
    expect(internals(w2)._hybridCcd.diagnostics.heldStalls).toBe(0);
  });

  it.each([1e6, 1e7])('preserves exact hit and grazing-miss separation at large coordinate offset %s m', origin => {
    // 1. Direct elastic hit
    const wHit = new PhysicsWorld3D({ gravity: v(), substeps: 1, restitutionThreshold: 0 });
    wHit.add(new Body({ type: 'static', shape: box(0.01, 2, 2), position: v(origin, origin * 0.5, -origin * 0.25), friction: 0 }));
    const striker = wHit.add(
      new Body({
        shape: sphere(0.1),
        position: v(origin - 1, origin * 0.5, -origin * 0.25),
        linearVelocity: v(120, 0, 0),
        restitution: 1,
        friction: 0,
      }),
    );
    const hitEvents: string[] = [];
    wHit.onEvent(e => hitEvents.push(e.type));
    wHit.step(dt);

    expect(striker.position.x).toBeLessThan(origin - 0.05);
    expect(striker.linearVelocity.x).toBeCloseTo(-120, 4);
    expect(hitEvents).toEqual(['collisionenter']);
    expect(internals(wHit)._hybridCcd.diagnostics.heldStalls).toBe(0);

    // 2. Clean grazing miss (no false proximity event)
    const wMiss = new PhysicsWorld3D({ gravity: v(), substeps: 1, restitutionThreshold: 0 });
    wMiss.add(new Body({ type: 'static', shape: box(0.01, 0.5, 0.5), position: v(origin, origin * 0.5, 0), friction: 0 }));
    const grazer = wMiss.add(
      new Body({
        shape: sphere(0.1),
        position: v(origin - 1, origin * 0.5 + 0.65, 0),
        linearVelocity: v(120, 0, 0),
        restitution: 1,
        friction: 0,
      }),
    );
    const missEvents: string[] = [];
    wMiss.onEvent(e => missEvents.push(e.type));
    wMiss.step(dt);

    expect(grazer.position.x).toBeCloseTo(origin + 1, 5);
    expect(grazer.linearVelocity.x).toBeCloseTo(120, 6);
    expect(missEvents).toEqual([]);
    expect(internals(wMiss)._hybridCcd.diagnostics.heldStalls).toBe(0);
  });

  it('invalidates conditioning, geometry, teleport, and motion bounds dynamically mid-simulation', () => {
    const w = new PhysicsWorld3D({ gravity: v(), substeps: 1, restitutionThreshold: 0 });
    const wall = new Body({ type: 'static', shape: box(0.002, 2, 2), position: v(1, 0, 0) });
    const compound = new Body({ shape: sphere(0.5), position: v(-2, 0, 0) });
    w.add(wall);
    w.add(compound);
    w.step(dt);

    const motion = new FrozenBodyMotion();
    motion.freeze(compound, dt);
    const view = motion.toSweepMotion(compound, new Vec());
    expect(view.boundsValid).toBe(true);

    // Adding a thin child collider must invalidate motion bounds and update conditioning.
    const child = compound.addCollider({ shape: box(0.001, 0.5, 0.5), offset: v(0, 1, 0), mass: 0.2 });
    expect(motion.valid).toBe(false);
    expect(view.boundsValid).toBe(false);
    w.step(dt);
    expect(internals(w)._hybridHost.minSolidThickness).toBeCloseTo(0.002, 12);

    // Removing the thin child and disabling the thin wall restores normal thickness.
    child.destroy();
    wall.setActive(false);
    w.step(dt);
    expect(internals(w)._hybridHost.minSolidThickness).toBeCloseTo(1, 12);

    // Teleporting the wall back into the path and re-enabling it must block a fast bullet.
    wall.setActive(true);
    wall.teleport(v(0.5, 0, 0));
    compound.teleport(v(-1, 0, 0));
    compound.setVelocity(v(180, 0, 0));
    w.step(dt);
    expect(compound.position.x).toBeLessThan(0.5);
  });

  it('resolves a fast rotating kinematic sweep against a moving dynamic body without tunneling', () => {
    const w = new PhysicsWorld3D({ gravity: v(), substeps: 2, restitutionThreshold: 0 });
    const paddle = w.add(new Body({ type: 'kinematic', shape: box(0.01, 1, 1), position: v(-1, 0, 0), restitution: 0.8, friction: 0 }));
    const target = w.add(
      new Body({ shape: sphere(0.15), mass: 1, position: v(0.2, 0, 0), linearVelocity: v(-30, 0, 0), restitution: 0.8, friction: 0 }),
    );

    paddle.setTarget(v(1, 0, 0), turnZ(0.2));
    w.step(dt);

    // Paddle sweeping +X into target moving -X must knock target to the +X side of the paddle.
    expect(target.position.x).toBeGreaterThan(paddle.position.x);
    expect(target.linearVelocity.x).toBeGreaterThan(0);
    expect(internals(w)._hybridCcd.diagnostics.heldStalls).toBe(0);
  });

  it('clips joint pivot positional correction against a moving dynamic obstacle without adding velocity', () => {
    const w = new PhysicsWorld3D({ gravity: v(), substeps: 1, restitutionThreshold: 0 });
    const anchor = w.add(new Body({ type: 'static', shape: sphere(0.01), position: v(1, 0, 0) }));
    const bob = w.add(new Body({ shape: sphere(0.04), mass: 1, position: v(-0.3, 0, 0) }));
    const movingWall = w.add(
      new Body({ type: 'dynamic', shape: box(0.006, 2, 2), mass: 100, position: v(0.02, 0, 0), linearVelocity: v(-1, 0, 0) }),
    );
    w.addJoint(new SphericalJoint3D({ a: anchor, b: bob }));

    w.step(dt);

    expect(internals(w)._hybridCcd.diagnostics.guardedProjections).toBeGreaterThan(0);
    // Bob must stay on the left side of the moving dynamic wall.
    expect(bob.position.x).toBeLessThanOrEqual(movingWall.position.x - 0.04);
    // Positional guard itself must not invent artificial energy on bob.
    expect(Math.abs(bob.linearVelocity.x)).toBeLessThan(1e-6);
  });

  it('does not globally escalate distant ordinary bodies solely because a mesh or thin wall exists elsewhere', () => {
    const w = new PhysicsWorld3D({ gravity: v(0, -9.81, 0), substeps: 4 });
    // Distant open mesh and thin wall 200 m away.
    const mesh = createTriangleMesh3D({
      vertices: [-10, -200, -10, 10, -200, -10, 10, -200, 10, -10, -200, 10],
      indices: [0, 2, 1, 0, 3, 2],
    });
    w.add(new PhysicsBody3D({ type: 'static', shape: mesh }));
    w.add(new PhysicsBody3D({ type: 'static', shape: box(0.002, 4, 4), position: v(200, 0, 0) }));
    w.add(new PhysicsBody3D({ type: 'static', shape: box(20, 0.5, 20), position: v(0, -0.5, 0) }));

    // Ordinary falling box at y = 2 with v = -6 m/s (travel = 0.025 m/substep: > 0.015 global thin limit, < 0.12*0.8 intrinsic limit).
    const mover = w.add(new PhysicsBody3D({ shape: box(0.4, 0.4, 0.4), position: v(0, 2, 0), linearVelocity: v(0, -6, 0) }));
    w.step(dt);

    expect(mover.position.y).toBeGreaterThan(1.5);
    expect(internals(w)._hybridCcd.diagnostics.substepsSwept).toBe(0);

    // Now move a moving thin dynamic wall right into the path of a moderately fast normal sphere -> MUST escalate and bounce!
    const w2 = new PhysicsWorld3D({ gravity: v(), substeps: 4, restitutionThreshold: 0 });
    const thinMover = w2.add(
      new PhysicsBody3D({
        shape: box(0.002, 2, 2),
        mass: 50,
        position: v(0.2, 0, 0),
        linearVelocity: v(-2, 0, 0),
        restitution: 1,
        friction: 0,
      }),
    );
    const ball = w2.add(
      new PhysicsBody3D({
        shape: sphere(0.4),
        mass: 1,
        position: v(-0.22, 0, 0),
        linearVelocity: v(8, 0, 0),
        restitution: 1,
        friction: 0,
      }),
    );
    w2.step(dt);

    expect(internals(w2)._hybridCcd.diagnostics.substepsSwept).toBeGreaterThan(0);
    expect(ball.position.x).toBeLessThan(thinMover.position.x);
    expect(ball.linearVelocity.x).toBeLessThan(0);
  });

  it.each(['static', 'dynamic', 'kinematic'] as const)('clips a short compound correction at a %s obstacle', type => {
    const w = new PhysicsWorld3D({ gravity: v(), substeps: 1 });
    const body = new Body({ shape: sphere(0.5), position: v(-1.0001) });
    body.addCollider({ shape: sphere(0.5), offset: v(0, 2) });
    w.add(body);
    w.add(new Body({ shape: box(), position: v(0, 2), type }));
    w.step(dt);
    const { _hybridCcd, _hybridHost } = internals(w);
    _hybridCcd.applyGuardedDisplacement(_hybridHost, body, 0.001, 0, 0);
    expect(body.position.x).toBeGreaterThan(-1.0001);
    expect(body.position.x).toBeLessThanOrEqual(-1);
    expect(body.linearVelocity.x).toBe(0);
    expect(_hybridCcd.diagnostics.guardedProjections).toBe(1);
  });

  it.each([false, true])('resolves a distant projectile and cross-group ricochet with experimental isolation %s', experimental => {
    // 1. Isolation: 1 fast bullet at x = 100 alongside 40 active tumbling boxes near x = 0.
    const w = new PhysicsWorld3D({ gravity: v(), substeps: 1, restitutionThreshold: 0 });

    for (let i = 0; i < 40; i++) {
      w.add(
        new PhysicsBody3D({
          shape: box(0.3, 0.3, 0.3),
          position: v((i % 10) * 1.2, Math.floor(i / 10) * 1.2, 0),
          linearVelocity: v(0, -0.5, 0),
        }),
      );
    }

    w.add(new PhysicsBody3D({ type: 'static', shape: box(0.005, 3, 3), position: v(101, 0, 0), friction: 0 }));
    const bullet = w.add(
      new PhysicsBody3D({
        shape: sphere(0.15),
        position: v(100, 0, 0),
        linearVelocity: v(150, 0, 0),
        restitution: 1,
        friction: 0,
      }),
    );

    if (experimental) {
      internals(w)._hybridCcd = new HybridCcd(new SweptGroupPartition());
    }

    w.step(dt);

    const d = internals(w)._hybridCcd.diagnostics;
    expect(bullet.position.x).toBeLessThan(101);
    expect(bullet.linearVelocity.x).toBeCloseTo(-150, 6);
    expect(d.verifiedImpacts).toBe(1);
    expect(d.heldStalls).toBe(0);

    if (experimental) {
      expect(d.frozenTrajectories).toBeLessThanOrEqual(4);
    } else {
      expect(d.frozenTrajectories).toBeGreaterThanOrEqual(41);
    }

    // 2. Dynamic cross-group merge: bullet at x = 0.5 flying +X into wall at x = 1.0 ricochets -X
    // into an initially deferred active target at x = -0.35 (disjoint from bullet's initial +X swept AABB).
    const w2 = new PhysicsWorld3D({ gravity: v(), substeps: 1, restitutionThreshold: 0 });

    for (let i = 0; i < 12; i++) {
      w2.add(new PhysicsBody3D({ shape: sphere(0.15), position: v(-10 - i * 1.5, 0, 0), linearVelocity: v(0, 0.2, 0) }));
    }

    const deferredTarget = w2.add(
      new PhysicsBody3D({
        shape: sphere(0.15),
        mass: 1,
        position: v(-0.35, 0, 0),
        linearVelocity: v(0, 0.2, 0),
        restitution: 1,
        friction: 0,
      }),
    );
    w2.add(new PhysicsBody3D({ type: 'static', shape: box(0.005, 3, 3), position: v(1, 0, 0), friction: 0 }));
    const ricochet = w2.add(
      new PhysicsBody3D({
        shape: sphere(0.15),
        mass: 1,
        position: v(0.5, 0, 0),
        linearVelocity: v(180, 0, 0),
        restitution: 1,
        friction: 0,
      }),
    );

    if (experimental) {
      internals(w2)._hybridCcd = new HybridCcd(new SweptGroupPartition());
    }

    w2.step(dt);

    const d2 = internals(w2)._hybridCcd.diagnostics;
    // Ricochet hit wall (+X) and then hit deferredTarget (-X), transferring momentum without tunneling.
    expect(d2.verifiedImpacts).toBeGreaterThanOrEqual(2);
    expect(d2.heldStalls).toBe(0);
    expect(deferredTarget.linearVelocity.x).toBeLessThan(-100);
    expect(ricochet.position.x).toBeGreaterThan(deferredTarget.position.x);
  });
});
