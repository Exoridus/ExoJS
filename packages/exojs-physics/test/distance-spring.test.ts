import { BoxShape, CircleShape, DistanceJoint, PhysicsBody, PhysicsWorld } from '@codexo/exojs/physics';
import { afterEach, describe, expect, it } from 'vitest';

const FRAME = 1 / 120;
const LENGTH = 100;
const worlds: PhysicsWorld[] = [];

afterEach(() => {
  for (const world of worlds) {
    world.destroy();
  }

  worlds.length = 0;
});

const makeSpring = (hertz: number, dampingRatio: number, gravity: number, subStepCount: number, initialLength = LENGTH) => {
  const world = new PhysicsWorld({ gravity: { x: 0, y: gravity }, fixedDelta: FRAME, subStepCount, enableSleeping: false });
  worlds.push(world);

  const anchor = world.add(new PhysicsBody({ type: 'static' }));
  const bob = world.add(new PhysicsBody({ position: { x: 0, y: initialLength }, colliders: [{ shape: new CircleShape(5) }] }));
  const joint = world.addJoint(
    new DistanceJoint({ bodyA: anchor, bodyB: bob, length: LENGTH, hertz, dampingRatio, collideConnected: false }),
  );

  return { world, anchor, bob, joint };
};

const advance = (world: PhysicsWorld, seconds: number): void => {
  for (let frame = 0; frame < Math.round(seconds / FRAME); frame++) {
    world.step(FRAME);
  }
};

const makeOffsetSpring = () => {
  const world = new PhysicsWorld({ fixedDelta: FRAME, enableSleeping: false });
  worlds.push(world);

  const bodyA = world.add(
    new PhysicsBody({
      position: { x: 15, y: 20 },
      angle: 0.3,
      colliders: [{ shape: new CircleShape(7), offset: { x: 9, y: -4 } }],
    }),
  );
  const bodyB = world.add(
    new PhysicsBody({
      position: { x: 140, y: 90 },
      angle: -0.4,
      colliders: [{ shape: new BoxShape(20, 8), offset: { x: -7, y: 6 }, density: 3 }],
    }),
  );
  bodyA.linearVelocityX = 10;
  bodyA.linearVelocityY = -5;
  bodyA.angularVelocity = 12;
  bodyB.linearVelocityX = -7;
  bodyB.linearVelocityY = 4;
  bodyB.angularVelocity = -8;

  const joint = world.addJoint(
    new DistanceJoint({
      bodyA,
      bodyB,
      anchorA: { x: 18, y: 8 },
      anchorB: { x: 150, y: 100 },
      length: 110,
      hertz: 6,
      dampingRatio: 0.3,
      collideConnected: false,
    }),
  );

  return { world, bodies: [bodyA, bodyB] as const, joint };
};

describe('distance springs', () => {
  it.each([3, 8, 12])('settles a %s Hz spring at its loaded equilibrium with no residual velocity', hertz => {
    const gravity = 780;
    const { world, bob } = makeSpring(hertz, 1, gravity, 4);
    const omega = 2 * Math.PI * hertz;
    // With frequency-defined stiffness k = m * omega^2, static sag is mg / k.
    const equilibrium = LENGTH + gravity / (omega * omega);

    advance(world, 12);

    let minY = Infinity;
    let maxY = -Infinity;
    let maxSpeed = 0;
    let maxStepSpeed = 0;

    for (let frame = 0; frame < 240; frame++) {
      const previousY = bob.y;
      world.step(FRAME);
      minY = Math.min(minY, bob.y);
      maxY = Math.max(maxY, bob.y);
      maxSpeed = Math.max(maxSpeed, Math.abs(bob.linearVelocityY));
      maxStepSpeed = Math.max(maxStepSpeed, Math.abs(bob.y - previousY) / FRAME);
    }

    expect.soft(bob.isSleeping).toBe(false);
    expect.soft(bob.y).toBeCloseTo(equilibrium, 3);
    expect.soft(maxY - minY).toBeLessThan(0.001);
    // Read the native velocity independently of position change; interpolation is not a velocity source.
    expect.soft(maxSpeed).toBeLessThan(0.001);
    expect.soft(maxStepSpeed).toBeLessThan(0.001);
  });

  it.each([1, 4, 8])('oscillates without gaining energy with %s solver substeps', subStepCount => {
    const hertz = 2;
    const amplitude = 20;
    const { world, bob } = makeSpring(hertz, 0, 0, subStepCount, LENGTH + amplitude);
    const omega = 2 * Math.PI * hertz;
    const initialEnergy = 0.5 * omega * omega * amplitude * amplitude;
    let maxEnergy = initialEnergy;
    let minY = bob.y;
    let minVelocity = 0;
    let maxVelocity = 0;

    for (let frame = 0; frame < 240; frame++) {
      world.step(FRAME);
      const extension = bob.y - LENGTH;
      const velocity = bob.linearVelocityY;
      // Mechanical energy per unit mass: no gravity, body damping or other contacts.
      const energy = 0.5 * (velocity * velocity + omega * omega * extension * extension);
      maxEnergy = Math.max(maxEnergy, energy);
      minY = Math.min(minY, bob.y);
      minVelocity = Math.min(minVelocity, velocity);
      maxVelocity = Math.max(maxVelocity, velocity);
    }

    expect.soft(minY).toBeLessThan(LENGTH - amplitude / 2);
    expect.soft(minVelocity).toBeLessThan(-50);
    expect.soft(maxVelocity).toBeGreaterThan(50);
    expect.soft(maxEnergy).toBeLessThanOrEqual(initialEnergy * 1.01);
  });

  it.each([0.25, 1, 2])('settles with damping ratio %s and preserves its overshoot behavior', dampingRatio => {
    const { world, bob } = makeSpring(2, dampingRatio, 0, 4, LENGTH + 20);
    let minExtension = 20;

    for (let frame = 0; frame < 360; frame++) {
      world.step(FRAME);
      minExtension = Math.min(minExtension, bob.y - LENGTH);
    }

    expect(Math.abs(bob.y - LENGTH)).toBeLessThan(0.1);
    expect(Math.abs(bob.linearVelocityY)).toBeLessThan(1);

    if (dampingRatio < 1) {
      expect(minExtension).toBeLessThan(-5);
    } else {
      expect(minExtension).toBeGreaterThanOrEqual(-1e-9);
    }
  });

  it('approaches the undamped oscillator as the substep count increases', () => {
    const hertz = 2;
    const omega = 2 * Math.PI * hertz;
    const amplitude = 20;
    const seconds = 2;
    const exactExtension = amplitude * Math.cos(omega * seconds);
    const exactVelocity = -amplitude * omega * Math.sin(omega * seconds);
    const errors = [1, 8].map(subStepCount => {
      const { world, bob } = makeSpring(hertz, 0, 0, subStepCount, LENGTH + amplitude);
      advance(world, seconds);

      return Math.hypot(bob.y - LENGTH - exactExtension, (bob.linearVelocityY - exactVelocity) / omega);
    });

    expect(errors[1]!).toBeLessThan(errors[0]! / 2);
  });

  it.each([0.1, 1, 10])('preserves relative spring motion and momentum at mass ratio %s', massRatio => {
    const reference = makeSpring(2, 0.25, 0, 4, LENGTH + 20);
    const world = new PhysicsWorld({ fixedDelta: FRAME, subStepCount: 4, enableSleeping: false });
    worlds.push(world);

    const bodyA = world.add(new PhysicsBody({ colliders: [{ shape: new CircleShape(5), density: massRatio }] }));
    const bodyB = world.add(new PhysicsBody({ position: { x: 0, y: LENGTH + 20 }, colliders: [{ shape: new CircleShape(5) }] }));
    world.addJoint(new DistanceJoint({ bodyA, bodyB, length: LENGTH, hertz: 2, dampingRatio: 0.25, collideConnected: false }));

    const totalMass = bodyA.mass + bodyB.mass;
    const centerY = (bodyA.mass * bodyA.y + bodyB.mass * bodyB.y) / totalMass;
    let maxRelativeError = 0;
    let maxCenterError = 0;
    let maxMomentum = 0;

    for (let frame = 0; frame < 240; frame++) {
      world.step(FRAME);
      reference.world.step(FRAME);
      maxRelativeError = Math.max(maxRelativeError, Math.abs(bodyB.y - bodyA.y - reference.bob.y));
      maxCenterError = Math.max(maxCenterError, Math.abs((bodyA.mass * bodyA.y + bodyB.mass * bodyB.y) / totalMass - centerY));
      maxMomentum = Math.max(maxMomentum, Math.abs(bodyA.mass * bodyA.linearVelocityY + bodyB.mass * bodyB.linearVelocityY));
    }

    expect(maxRelativeError).toBeLessThan(1e-8);
    expect(maxCenterError).toBeLessThan(1e-8);
    expect(maxMomentum).toBeLessThan(1e-6);
    expect(bodyA.angularVelocity).toBe(0);
    expect(bodyB.angularVelocity).toBe(0);
  });

  it('supports downstream weight in a three-spring assembly', () => {
    const gravity = 600;
    const hertz = 5;
    const omega = 2 * Math.PI * hertz;
    const world = new PhysicsWorld({ gravity: { x: 0, y: gravity }, fixedDelta: FRAME, subStepCount: 4, enableSleeping: false });
    worlds.push(world);

    const anchor = world.add(new PhysicsBody({ type: 'static' }));
    const bodies = [1, 2, 0.5].map((density, index) =>
      world.add(
        new PhysicsBody({
          position: { x: 0, y: (index + 1) * LENGTH },
          colliders: [{ shape: new CircleShape(5), density }],
        }),
      ),
    );

    for (const [index, body] of bodies.entries()) {
      world.addJoint(
        new DistanceJoint({
          bodyA: index === 0 ? anchor : bodies[index - 1]!,
          bodyB: body,
          length: LENGTH,
          hertz,
          dampingRatio: 1,
          collideConnected: false,
        }),
      );
    }

    advance(world, 12);
    let maxSpeed = 0;

    for (let frame = 0; frame < 240; frame++) {
      world.step(FRAME);

      for (const body of bodies) {
        maxSpeed = Math.max(maxSpeed, Math.hypot(body.linearVelocityX, body.linearVelocityY));
      }
    }

    for (const [index, body] of bodies.entries()) {
      const previous = index === 0 ? anchor : bodies[index - 1]!;
      const reducedMass = 1 / (previous.invMass + body.invMass);
      const supportedMass = bodies.slice(index).reduce((total, supported) => total + supported.mass, 0);
      const sag = (supportedMass * gravity) / (reducedMass * omega * omega);

      expect(body.y - previous.y).toBeCloseTo(LENGTH + sag, 3);
      expect(body.x).toBe(0);
      expect(body.isSleeping).toBe(false);
    }

    expect(maxSpeed).toBeLessThan(0.001);
  });

  it('keeps distance limits rigid when a positive hertz value is supplied', () => {
    const run = (hertz: number): number[] => {
      const world = new PhysicsWorld({ gravity: { x: 0, y: 780 }, fixedDelta: FRAME, enableSleeping: false });
      worlds.push(world);
      const anchor = world.add(new PhysicsBody({ type: 'static' }));
      const bob = world.add(new PhysicsBody({ position: { x: 0, y: LENGTH }, colliders: [{ shape: new CircleShape(5) }] }));
      world.addJoint(new DistanceJoint({ bodyA: anchor, bodyB: bob, minLength: 90, maxLength: 110, hertz, collideConnected: false }));
      const trace: number[] = [];

      for (let frame = 0; frame < 120; frame++) {
        world.step(FRAME);
        trace.push(bob.y, bob.linearVelocityY);
      }

      return trace;
    };

    expect(run(8)).toEqual(run(0));
  });

  it.each([true, false])('solves the current offset-anchor pose in either pass (useBias=%s)', useBias => {
    const sampled = makeOffsetSpring();
    const finalized = makeOffsetSpring();
    const h = FRAME / 4;
    const rigid = { biasRate: 0, massScale: 1, impulseScale: 0 };

    sampled.joint._prepare(h, rigid);

    // The same physical pose represented by accumulated substeps or by the
    // finalized transform must produce the same linear and angular response.
    for (const fixture of [sampled, finalized]) {
      for (const body of fixture.bodies) {
        body._integratePosition(3 * h);
      }
    }

    for (const body of finalized.bodies) {
      body._finalizePosition();
    }

    finalized.joint._prepare(h, rigid);
    sampled.joint._solve(useBias);
    finalized.joint._solve(useBias);

    for (const index of [0, 1] as const) {
      const actual = sampled.bodies[index];
      const expected = finalized.bodies[index];
      expect.soft(actual.linearVelocityX).toBeCloseTo(expected.linearVelocityX, 9);
      expect.soft(actual.linearVelocityY).toBeCloseTo(expected.linearVelocityY, 9);
      expect.soft(actual.angularVelocity).toBeCloseTo(expected.angularVelocity, 9);
    }
  });

  it('warm-starts on the current arms and axis of two rotating bodies', () => {
    const sampled = makeOffsetSpring();
    const finalized = makeOffsetSpring();
    const h = FRAME / 4;
    const rigid = { biasRate: 0, massScale: 1, impulseScale: 0 };

    for (const fixture of [sampled, finalized]) {
      fixture.joint._prepare(h, rigid);
      fixture.joint._solve(true);

      for (const body of fixture.bodies) {
        body._integratePosition(3 * h);
      }
    }

    for (const body of finalized.bodies) {
      body._finalizePosition();
    }

    finalized.joint._prepare(h, rigid);
    sampled.joint._warmStart();
    finalized.joint._warmStart();

    for (const index of [0, 1] as const) {
      const actual = sampled.bodies[index];
      const expected = finalized.bodies[index];
      expect.soft(actual.linearVelocityX).toBeCloseTo(expected.linearVelocityX, 9);
      expect.soft(actual.linearVelocityY).toBeCloseTo(expected.linearVelocityY, 9);
      expect.soft(actual.angularVelocity).toBeCloseTo(expected.angularVelocity, 9);
    }
  });
});
