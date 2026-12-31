import { PhysicsBody3D, PhysicsWorld3D } from '@codexo/exojs/physics/3d';
import { describe, expect, it } from 'vitest';

import { box, capsule, sphere, step, turnZ, v } from './fixtures';

describe('3D integration in SI units', () => {
  it.each([1, 4, 8])('matches the discrete free fall trajectory for %i substeps', substeps => {
    const world = new PhysicsWorld3D({ substeps });
    const body = world.add(new PhysicsBody3D({ shape: sphere(), mass: 7, position: v(0, 10), gravityScale: 0.7 }));
    step(world, 60);
    const n = 60 * substeps;
    const g = -9.81 * 0.7;
    // Semi-implicit Euler integrates the right-hand endpoints, not the continuous parabola.
    expect(body.position.y).toBeCloseTo(10 + (0.5 * g * (n + 1)) / n, 9);
    expect(body.linearVelocity.y).toBeCloseTo(g, 9);
  });

  it('integrates forces and torques for exactly one fixed step', () => {
    const world = new PhysicsWorld3D({ gravity: v() });
    const body = world.add(new PhysicsBody3D({ shape: sphere(), mass: 2 }));
    body.applyForce(v(0, 50), v(1));
    body.applyTorque(v(0, 0, -10));
    step(world, 3, 1 / 50);
    expect(body.linearVelocity.y).toBeCloseTo(0.5, 10);
    // I = 2/5 * 2 * (1/2)^2. Net z torque = 50 - 10.
    expect(body.angularVelocity.z).toBeCloseTo(4, 10);
  });

  it('transforms anisotropic inverse inertia into world coordinates', () => {
    const world = new PhysicsWorld3D();
    const body = world.add(new PhysicsBody3D({ shape: box(1, 2, 3), mass: 3, rotation: turnZ(Math.PI / 4), position: v(10) }));
    // Local principal moments are 13, 10 and 5. R diag(1/I) R^T couples world X and Y.
    body.applyAngularImpulse(v(260));
    expect(body.angularVelocity.x).toBeCloseTo(23, 9);
    expect(body.angularVelocity.y).toBeCloseTo(-3, 9);
    body.applyImpulse(v(0, 5), v(12));
    expect(body.angularVelocity.z).toBeCloseTo(2, 9);
    expect(body.linearVelocity.y).toBeCloseTo(5 / 3, 10);
  });

  it('includes the axial displacement of capsule hemispheres', () => {
    const world = new PhysicsWorld3D();
    const body = world.add(new PhysicsBody3D({ shape: capsule(1, 1), mass: 10 }));
    // Cylinder mass 6, caps mass 4. Transverse moment includes 2*h*(3*r/8) for each cap.
    body.applyAngularImpulse(v(12.1, 4.6, -12.1));
    expect(body.angularVelocity.x).toBeCloseTo(1, 9);
    expect(body.angularVelocity.y).toBeCloseTo(1, 9);
    expect(body.angularVelocity.z).toBeCloseTo(-1, 9);
  });

  it('keeps constant spin on a unit quaternion through a long run', () => {
    const world = new PhysicsWorld3D({ gravity: v() });
    const body = world.add(new PhysicsBody3D({ shape: sphere(), angularVelocity: v(0, 0, Math.PI) }));
    step(world, 30);
    expect(Math.abs(body.rotation.z)).toBeCloseTo(Math.SQRT1_2, 4);
    step(world, 6000);
    const { x, y, z, w } = body.rotation;
    expect(x * x + y * y + z * z + w * w).toBeCloseTo(1, 12);
    expect(body.angularVelocity.z).toBeCloseTo(Math.PI, 10);
  });

  it('damps linear and angular motion independently of gravity', () => {
    const world = new PhysicsWorld3D();
    const body = world.add(
      new PhysicsBody3D({
        shape: box(),
        gravityScale: 0,
        linearVelocity: v(1),
        angularVelocity: v(0, 2),
        linearDamping: 1,
        angularDamping: 2,
      }),
    );
    step(world, 60);
    expect(body.linearVelocity.y).toBe(0);
    expect(body.linearVelocity.x).toBeCloseTo(Math.exp(-1), 2);
    expect(body.angularVelocity.y).toBeCloseTo(2 * Math.exp(-2), 2);
  });
});

describe('3D impulses', () => {
  it.each([0, 0.5, 1])('conserves momentum at restitution %s', restitution => {
    const world = new PhysicsWorld3D({ gravity: v() });
    const options = { shape: sphere(), friction: 0, restitution };
    const a = world.add(new PhysicsBody3D({ ...options, mass: 1, linearVelocity: v(5) }));
    const b = world.add(new PhysicsBody3D({ ...options, mass: 3, position: v(1), linearVelocity: v(-3) }));
    world.step(1 / 60);
    // Momentum -4, separating speed 8e. For e=1 this means -7, +1 and impulse 12.
    expect(a.linearVelocity.x + 3 * b.linearVelocity.x).toBeCloseTo(-4, 9);
    expect(a.linearVelocity.x).toBeCloseTo(-1 - 6 * restitution, 6);
    expect(b.linearVelocity.x).toBeCloseTo(-1 + 2 * restitution, 6);
  });

  it.each([0.25, 4])('uses the approach speed threshold at %s m/s', speed => {
    const world = new PhysicsWorld3D({ gravity: v(), restitutionThreshold: 1 });
    world.add(new PhysicsBody3D({ type: 'static', shape: box(), restitution: 1 }));
    const body = world.add(new PhysicsBody3D({ shape: sphere(), position: v(1), restitution: 1, linearVelocity: v(-speed) }));
    world.step(1 / 60);
    expect(body.linearVelocity.x).toBeCloseTo(speed < 1 ? 0 : speed, 6);
  });

  it('responds to impacts that first occur partway through a fixed step', () => {
    const world = new PhysicsWorld3D({ gravity: v(), substeps: 4 });
    world.add(new PhysicsBody3D({ type: 'static', shape: box(), restitution: 1 }));
    const body = world.add(new PhysicsBody3D({ shape: sphere(), position: v(1 + 2 / 240), restitution: 1, linearVelocity: v(-2) }));
    world.step(1 / 60);
    expect(body.linearVelocity.x).toBeCloseTo(2, 5);
  });

  it.each([0, 0.5, 0.9])('recovers the first bounce height for restitution %s', restitution => {
    const world = new PhysicsWorld3D({ substeps: 8 });
    world.add(new PhysicsBody3D({ shape: box(4, 0.5, 4), position: v(0, -0.5), type: 'static', restitution }));
    const ball = world.add(new PhysicsBody3D({ shape: sphere(), position: v(0, 5.5), restitution }));
    // Free fall takes sqrt(10 / 9.81) seconds. Sample after contact and allow discrete impact timing.
    step(world, 61);
    let apex = 0;

    for (let i = 0; i < 60; i++) {
      apex = Math.max(apex, ball.position.y - 0.5);
      world.step(1 / 60);
    }

    expect(Math.abs(apex - 5 * restitution * restitution)).toBeLessThan(0.06);
  });
});

it('conserves total angular momentum in an off-center frictionless impact', () => {
  const world = new PhysicsWorld3D({ gravity: v() });
  const options = { friction: 0, restitution: 0.5 };
  const ball = world.add(new PhysicsBody3D({ ...options, shape: sphere(), mass: 2, position: v(-1, 0.25), linearVelocity: v(23 / 6) }));
  const block = world.add(new PhysicsBody3D({ ...options, shape: box(), mass: 3 }));
  world.step(1 / 60);
  // Izz = 1/2, effective inverse mass = 1/2 + 1/3 + (.25)^2 / .5 = 23/24.
  // J = (1 + e) * (23/6) * (24/23) = 6, so delta omega_z = -.25 * J / Izz.
  expect(ball.linearVelocity.x).toBeCloseTo(5 / 6, 8);
  expect(block.linearVelocity.x).toBeCloseTo(2, 8);
  expect(block.angularVelocity.z).toBeCloseTo(-3, 8);
  expect(-2 * 0.25 * ball.linearVelocity.x + 0.5 * block.angularVelocity.z).toBeCloseTo(-23 / 12, 8);
});

it('does not inject energy into repeated elastic rebounds', () => {
  const world = new PhysicsWorld3D({ gravity: v() });
  const wall = { type: 'static', shape: box(1, 2, 2), restitution: 1 } as const;
  world.add(new PhysicsBody3D({ ...wall, position: v(-3) }));
  world.add(new PhysicsBody3D({ ...wall, position: v(3) }));
  const ball = world.add(new PhysicsBody3D({ shape: sphere(), restitution: 1, linearVelocity: v(9) }));
  let speed = 9;
  let rebounds = 0;
  let maxError = 0;

  for (let i = 0; i < 600; i++) {
    world.step(1 / 60);

    if (speed * ball.linearVelocity.x < 0) {
      rebounds++;
    }

    speed = ball.linearVelocity.x;
    maxError = Math.max(maxError, Math.abs(Math.abs(speed) - 9));
  }

  expect(rebounds).toBeGreaterThan(25);
  expect(maxError).toBeLessThan(1e-6);
});
