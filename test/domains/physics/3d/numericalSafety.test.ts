import { expect, it } from 'vitest';

import type { AdaptiveSolver } from '../../../../src/physics/3d/AdaptiveSolver';
import { Body } from '../../../../src/physics/3d/Body';
import type { HybridCcd, HybridWorldHost } from '../../../../src/physics/3d/HybridCcd';
import { needsSweptCheck } from '../../../../src/physics/3d/hybridCcdBounds';
import { PhysicsWorld3D, RevoluteJoint3D, SphericalJoint3D, SpringJoint3D } from '../../../../src/physics/3d/index';
import { Vec } from '../../../../src/physics/3d/math';
import { FrozenBodyMotion } from '../../../../src/physics/3d/rotation';
import { box, sphere, turnZ, v } from './fixtures';

const internals = (w: PhysicsWorld3D) => w as unknown as { _hybridCcd: HybridCcd; _hybridHost: HybridWorldHost; _adaptive: AdaptiveSolver };
const scene = () => new PhysicsWorld3D({ gravity: v(), substeps: 1, restitutionThreshold: 0 });
const dt = 1 / 60;

it.each([0, 5e-13, 1e-8])('resolves an elastic boundary collision with %s seconds left', early => {
  const w = scene();
  const a = w.add(new Body({ shape: sphere(), mass: 2, linearVelocity: v(60), restitution: 1, friction: 0 }));
  const b = w.add(new Body({ shape: sphere(), mass: 3, position: v(2 - 60 * early), restitution: 1, friction: 0 }));
  const events: string[] = [];
  w.onEvent(e => events.push(e.type));
  w.step(dt);
  expect(a.linearVelocity.x).toBeCloseTo(-12, 9);
  expect(b.linearVelocity.x).toBeCloseTo(48, 9);
  expect(events).toEqual(['collisionenter']);
  w.step(dt);
  expect(b.linearVelocity.x).toBeCloseTo(48, 9);
  expect(events.filter(e => e === 'collisionenter')).toHaveLength(1);
});

it.each([
  [0.7, 0],
  [0.7, 0.7],
])('keeps the normal moment on partial face overlap at %s, %s', (y, z) => {
  const w = scene();
  w.add(new Body({ type: 'static', shape: box(0.5, 0.3, 0.3), position: v(0.5, y, z), friction: 0 }));
  const a = w.add(new Body({ shape: box(), position: v(-1.5), linearVelocity: v(90), friction: 0 }));
  w.step(dt);
  expect(a.angularVelocity.z).toBeGreaterThan(1);

  if (z) {
    expect(a.angularVelocity.y).toBeLessThan(-1);
  }
});

it('preserves torque on a light offset collider', () => {
  const w = scene();
  w.add(new Body({ type: 'static', shape: box(0.5, 0.3, 0.3), position: v(0.5, 1), friction: 0 }));
  const a = w.add(new Body({ shape: sphere(0.2), mass: 10, position: v(-1.5), linearVelocity: v(90), friction: 0 }));
  a.addCollider({ shape: box(0.25, 0.25, 0.25), offset: v(0, 1), mass: 1 });
  w.step(dt);
  expect(a.angularVelocity.z).toBeGreaterThan(1);
});

it.each([0.060005, 0.059999])('does not certify a full turn from a receding witness at %s', height => {
  const w = scene();
  w.add(new Body({ type: 'static', shape: sphere(0.05), position: v(0.8, height) }));
  const b = w.add(new Body({ shape: box(1, 0.01, 0.02), angularVelocity: v(0, 0, (-2 * Math.PI) / dt), restitution: 0.5 }));
  w.step(dt);
  const d = internals(w)._hybridCcd.diagnostics;
  expect(d.verifiedImpacts + d.heldStalls).toBeGreaterThan(0);
  expect(Math.abs(b.angularVelocity.z)).toBeLessThan((2 * Math.PI) / dt);
});

it.each(['dynamic', 'kinematic'] as const)('clips a pose correction against a %s body', type => {
  const w = scene();
  const a = new Body({ shape: sphere(0.05), position: v(-1) });
  w.add(a);
  w.add(new Body({ shape: box(0.005, 2, 2), type }));
  w.step(dt);
  const { _hybridCcd, _hybridHost } = internals(w);
  _hybridCcd.applyGuardedDisplacement(_hybridHost, a, 2, 0, 0);
  expect(a.position.x).toBeLessThanOrEqual(-0.055);
  expect(a.linearVelocity.x).toBe(0);
});

it('sweeps crossing microscopic bodies below the absolute travel shortcut', () => {
  const w = scene();
  const a = w.add(new Body({ shape: sphere(0.00001), position: v(-0.00004), linearVelocity: v(0.0048), restitution: 1 }));
  w.add(new Body({ type: 'static', shape: sphere(0.00001) }));
  w.step(dt);
  expect(a.linearVelocity.x).toBeLessThan(0);
});

it('bounds split and physical rotation separately', () => {
  const b = new Body({ shape: box(1, 0.02, 0.15), angularVelocity: v(10, 20, 30) });
  b.turn.set(-10, -20, -30);
  expect(needsSweptCheck(b, dt, false, Infinity)).toBe(true);
});

it('rejects apparent convergence when two opposed anchor errors cancel every pass', () => {
  const w = new PhysicsWorld3D({ gravity: v(), substeps: 1, iterations: 24 });
  const b = w.add(new Body({ shape: sphere(), mass: 1000 }));

  for (const sign of [-1, 1]) {
    const a = w.add(new Body({ shape: sphere(), type: 'static', position: v(sign) }));
    w.addJoint(new SphericalJoint3D({ a, b }));
  }

  w.step(dt);
  expect(internals(w)._adaptive.diagnostics.totalIterations).toBe(24);
});

it('resolves both simultaneous terminal collisions', () => {
  const w = scene();
  const balls = [0, 3].map(y => {
    w.add(new Body({ shape: sphere(), position: v(2, y), restitution: 1 }));

    return w.add(new Body({ shape: sphere(), position: v(0, y), linearVelocity: v(60), restitution: 1 }));
  });
  w.step(dt);

  for (const ball of balls) {
    expect(ball.linearVelocity.x).toBeCloseTo(0, 10);
  }

  expect(internals(w)._hybridCcd.diagnostics.verifiedImpacts).toBe(2);
});

it('charges damping and the connected spring only once across a fractional hit', () => {
  const run = (hit: boolean) => {
    const w = scene();
    const a = w.add(new Body({ shape: sphere(), linearVelocity: v(120), linearDamping: 3, restitution: 1, friction: 0 }));
    const b = w.add(new Body({ shape: sphere(), linearVelocity: v(120), linearDamping: 3, position: v(0, 2) }));
    w.addJoint(new SpringJoint3D({ a, b, length: 1, frequency: 2, dampingRatio: 0.5 }));

    if (hit) {
      w.add(new Body({ type: 'static', shape: box(0.05, 1, 1), position: v(1.5), friction: 0 }));
    }

    w.step(dt);

    return [a.linearVelocity.x, a.linearVelocity.y, b.linearVelocity.x, b.linearVelocity.y];
  };

  const control = run(false);
  expect(control[1]).toBeGreaterThan(0);
  const impact = run(true);
  expect(impact[0]).toBeCloseTo(-control[0]!, 8);
  expect(impact.slice(1)).toEqual(control.slice(1));
});

it('cannot snap a rotating kinematic target past the last certified pose on exhaustion', () => {
  const w = scene();

  for (const x of [-0.13, 0.13]) {
    w.add(new Body({ type: 'static', shape: box(0.01, 4, 4), position: v(x) }));
  }

  w.add(new Body({ shape: sphere(0.1), linearVelocity: v(500), restitution: 1, friction: 0 }));
  const k = w.add(new Body({ type: 'kinematic', shape: box(), position: v(0, 10) }));
  k.setTarget(v(2, 10), turnZ(2));
  w.step(dt);
  expect(internals(w)._hybridCcd.diagnostics.heldStalls).toBeGreaterThan(0);
  expect(k.position.x).toBeLessThan(1);
  expect(k.rotation.z).toBeCloseTo(Math.sin(k.position.x / 2), 10);
});

it('keeps stale sweep views invalid after motion edits and scratch reuse', () => {
  const b = new Body({ shape: box() });
  const motion = new FrozenBodyMotion();
  motion.freeze(b, dt);
  const view = motion.toSweepMotion(b, new Vec());
  expect(view.boundsValid).toBe(true);
  b.setVelocity(v(1));
  expect(view.boundsValid).toBe(false);
  motion.freeze(b, dt);
  expect(view.boundsValid).toBe(false);
});

it('checks a driven stop even when a quiet body and the stopped arm report no net change', () => {
  const w = new PhysicsWorld3D({ gravity: v(), substeps: 1, iterations: 24 });
  const a = w.add(new Body({ shape: sphere(), type: 'static' }));
  const b = w.add(new Body({ shape: box() }));
  w.add(new Body({ shape: box(), position: v(10) }));
  w.addJoint(new RevoluteJoint3D({ a, b, axis: v(0, 0, 1), max: 0, motorSpeed: 10, maxForce: 1e6 }));
  w.step(dt);
  expect(internals(w)._adaptive.diagnostics.totalIterations).toBe(24);
  expect(b.angularVelocity.z).toBeCloseTo(0, 10);
});

it('reconditions the world on activity changes and expires the old trajectory', () => {
  const w = scene();
  const thin = new Body({ type: 'static', shape: box(0.001, 2, 2) });
  w.add(thin);
  w.add(new Body({ shape: sphere(), position: v(-2) }));
  w.step(dt);
  const host = internals(w)._hybridHost;
  const motion = new FrozenBodyMotion();
  motion.freeze(thin, dt);
  expect(host.minSolidThickness).toBeCloseTo(0.002, 12);
  thin.setActive(false);
  expect(motion.valid).toBe(false);
  w.step(dt);
  expect(host.minSolidThickness).toBe(1);
  thin.setActive(true);
  w.step(dt);
  expect(host.minSolidThickness).toBeCloseTo(0.002, 12);
});

it('clips joint pivot recovery against a moving-tree obstacle without a physical kick', () => {
  const w = scene();
  const a = w.add(new Body({ type: 'static', shape: sphere(0.01), position: v(1) }));
  const b = w.add(new Body({ shape: sphere(0.04), position: v(-0.3) }));
  w.add(new Body({ type: 'kinematic', shape: box(0.005, 1, 1) }));
  w.addJoint(new SphericalJoint3D({ a, b }));
  w.step(dt);
  expect(internals(w)._hybridCcd.diagnostics.guardedProjections).toBeGreaterThan(0);
  expect(b.position.x).toBeLessThanOrEqual(-0.045);
  expect(b.linearVelocity.x).toBe(0);
});

it('keeps the first barrier when a later hit was considered first', () => {
  const w = scene();

  for (const x of [3, 1]) {
    w.add(new Body({ type: 'static', shape: box(0.001, 1, 1), position: v(x) }));
  }

  const b = w.add(new Body({ shape: sphere(0.1), linearVelocity: v(240), restitution: 1, friction: 0 }));
  w.step(dt);
  expect(b.linearVelocity.x).toBeCloseTo(-240, 9);
  expect(b.position.x).toBeCloseTo(2 * 0.899 - 4, 6);
  expect(internals(w)._hybridCcd.diagnostics.verifiedImpacts).toBe(1);
});

it('does not cross an unresolved gap smaller than the coordinate error budget', () => {
  const w = scene();
  const origin = 2 ** 39;
  w.add(new Body({ type: 'static', shape: box(0.005, 1, 1), position: v(origin) }));
  const b = w.add(new Body({ shape: sphere(0.05), position: v(origin - 1), linearVelocity: v(120), restitution: 1 }));
  const events: string[] = [];
  w.onEvent(e => events.push(e.type));
  w.step(dt);
  expect(b.position.x).toBeLessThan(origin - 0.05);
  expect(internals(w)._hybridCcd.diagnostics.heldStalls).toBeGreaterThan(0);
  expect(events).toEqual([]);
});

it.each([0, 1])('shares the pre-impact state across two coupled terminal impacts, restitution %s', restitution => {
  const w = scene();
  const balls = [-1, 0, 1].map(side =>
    w.add(new Body({ shape: sphere(), position: v(2 * side), linearVelocity: v(-60 * side), restitution, friction: 0 })),
  );
  w.step(dt);

  for (let i = 0; i < balls.length; i++) {
    expect(balls[i]!.linearVelocity.x).toBeCloseTo((i - 1) * 60 * restitution, 9);
  }

  expect(internals(w)._hybridCcd.diagnostics.verifiedImpacts).toBe(2);
});
