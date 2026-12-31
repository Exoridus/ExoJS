import { SystemRegistry, Time } from '@codexo/exojs';
import { afterEach, describe, expect, it, vi } from 'vitest';

import type { ContactSolvedEvent } from '../../../src/physics/2d/ContactSolvedEvent';
import { BoxShape, ChainShape, CircleShape, PhysicsBody, PhysicsWorld, type PhysicsWorldOptions } from '../../../src/physics/2d/index';

const DT = 1 / 60;
const worlds: PhysicsWorld[] = [];

const createWorld = (options: PhysicsWorldOptions = {}): PhysicsWorld => {
  const world = new PhysicsWorld({ gravity: { x: 0, y: 0 }, enableSleeping: false, ...options });
  worlds.push(world);

  return world;
};

const impact = (world: PhysicsWorld, restitution = 0): PhysicsBody => {
  world.add(new PhysicsBody({ type: 'static', position: { x: 0, y: 20 }, colliders: [{ shape: new BoxShape(200, 20), friction: 0 }] }));
  const body = world.add(
    new PhysicsBody({ type: 'dynamic', position: { x: 0, y: 5.1 }, colliders: [{ shape: new CircleShape(5), restitution, friction: 0 }] }),
  );
  body.linearVelocityY = 120;

  return body;
};

const observe = (world: PhysicsWorld): ContactSolvedEvent[] => {
  const events: ContactSolvedEvent[] = [];
  world.onContactSolved.add(event => events.push(event));

  return events;
};

afterEach(() => {
  for (const world of worlds) {
    world.destroy();
  }

  worlds.length = 0;
});

describe('solved contact observations', () => {
  it('samples incoming velocity before solving and dispatches after collision starts', () => {
    const world = createWorld({ subStepCount: 1 });
    const body = impact(world);
    const order: string[] = [];
    world.onCollisionStart.add(() => order.push('start'));
    world.onContactSolved.add(() => order.push('solved'));
    const events = observe(world);

    world.step(DT);

    expect(order).toEqual(['start', 'solved']);
    const event = events[0]!;
    expect(event.bodyB).toBe(body);
    expect(event.colliderB).toBe(body.colliders[0]);
    expect(event.normal).toEqual({ x: 0, y: -1 });
    expect(event.step).toBe(DT);
    expect(event.began).toBe(true);
    expect(event.partA).toBeNull();
    expect(event.partB).toBeNull();
    expect(event.points).toHaveLength(1);
    expect(event.points[0]!.incomingNormalVelocity).toBeCloseTo(-120, 10);
    expect(event.points[0]!.outgoingNormalVelocity).toBeCloseTo(0, 10);
    expect(body.linearVelocityY).toBeCloseTo(0, 10);
    expect(event.points[0]!.accumulatedNormalImpulse).toBeCloseTo(body.mass * 120, 8);
  });

  it('includes angular point velocity and preserves the detection-space points', () => {
    const world = createWorld();
    world.add(new PhysicsBody({ type: 'static', position: { x: 0, y: 20 }, colliders: [{ shape: new BoxShape(200, 20) }] }));
    const body = world.add(new PhysicsBody({ type: 'dynamic', position: { x: 3, y: 5.1 }, colliders: [{ shape: new BoxShape(10, 10) }] }));
    body.linearVelocityY = 20;
    body.angularVelocity = 2;
    const comX = body.worldCenterOfMassX;
    const events = observe(world);

    world.step(DT);

    expect(events[0]!.points).toHaveLength(2);

    for (const point of events[0]!.points) {
      expect(point.incomingNormalVelocity).toBeCloseTo(-(20 + 2 * (point.x - comX)), 10);
      expect(Number.isInteger(point.featureId)).toBe(true);
      expect(point.penetration).toBeGreaterThan(0);
      expect(Number.isFinite(point.outgoingNormalVelocity)).toBe(true);
    }

    expect(events[0]!.points[0]!.featureId).not.toBe(events[0]!.points[1]!.featureId);
  });

  it('includes restitution in the outgoing sample and final accumulator', () => {
    const world = createWorld({ subStepCount: 1 });
    const body = impact(world, 0.5);
    const events = observe(world);
    world.step(DT);
    const point = events[0]!.points[0]!;
    expect(point.incomingNormalVelocity).toBeCloseTo(-120, 10);
    expect(point.outgoingNormalVelocity).toBeCloseTo(60, 10);
    expect(point.accumulatedNormalImpulse).toBeCloseTo(body.mass * 180, 8);
  });

  it.each([1, 2, 4, 8])('reports the final substep load, not a frame-total impulse (%i substeps)', subStepCount => {
    const world = createWorld({ gravity: { x: 0, y: 600 }, subStepCount });
    const body = impact(world);
    body.linearVelocityY = 0;
    const events = observe(world);

    for (let i = 0; i < 40; i++) {
      world.step(DT);
    }

    const point = events.at(-1)!.points[0]!;
    expect(point.incomingNormalVelocity).toBeCloseTo(0, 8);
    expect(point.accumulatedNormalImpulse).toBeCloseTo((body.mass * 600 * DT) / subStepCount, 6);
  });

  it('orients tangent impulse along (-normal.y, normal.x), applied to B', () => {
    const world = createWorld({ gravity: { x: 0, y: 600 }, subStepCount: 1 });
    world.add(new PhysicsBody({ type: 'static', position: { x: 0, y: 20 }, colliders: [{ shape: new BoxShape(200, 20), friction: 0.5 }] }));
    const body = world.add(
      new PhysicsBody({
        type: 'dynamic',
        fixedRotation: true,
        position: { x: 0, y: 5.1 },
        colliders: [{ shape: new BoxShape(10, 10), friction: 0.5 }],
      }),
    );
    body.linearVelocityX = 100;
    const events = observe(world);
    world.step(DT);
    const points = events[0]!.points;
    const tangent = points.reduce((sum, point) => sum + point.accumulatedTangentImpulse, 0);
    expect(tangent).toBeLessThan(0);
    expect(body.linearVelocityX).toBeCloseTo(100 + tangent / body.mass, 10);
  });

  it('owns and freezes numeric snapshots across later steps and destruction', () => {
    const world = createWorld();
    const body = impact(world);
    const events = observe(world);
    world.step(DT);
    const first = events[0]!;
    const points = JSON.stringify(first.points);
    expect(Object.isFrozen(first)).toBe(true);
    expect(Object.isFrozen(first.normal)).toBe(true);
    expect(Object.isFrozen(first.points)).toBe(true);
    expect(first.points.every(Object.isFrozen)).toBe(true);
    body.linearVelocityY = 7;
    world.step(DT);
    world.destroy();
    expect(JSON.stringify(first.points)).toBe(points);
    expect(first.points).not.toBe(events[1]!.points);
    expect(first.bodyB.destroyed).toBe(true);
  });

  it('tracks discrete manifold starts and re-entry without repeating starts on persistence', () => {
    const world = createWorld();
    const body = impact(world);
    const events = observe(world);
    world.step(DT);
    world.step(DT);
    expect(events.map(event => event.began)).toEqual([true, false]);
    body.setTransform({ x: 500, y: 5 });
    world.step(DT);
    expect(events).toHaveLength(2);
    body.setTransform({ x: 0, y: 5.1 });
    world.step(DT);
    expect(events.at(-1)!.began).toBe(true);
  });

  it('distinguishes chain manifolds while retaining authored collider identity', () => {
    const world = createWorld({ gravity: { x: 0, y: 600 } });
    const floor = world.add(
      new PhysicsBody({
        type: 'static',
        colliders: [
          {
            shape: new ChainShape([
              { x: -40, y: 0 },
              { x: 0, y: 0 },
              { x: 40, y: 0 },
            ]),
          },
        ],
      }),
    );
    world.add(new PhysicsBody({ type: 'dynamic', position: { x: 0, y: -4.9 }, colliders: [{ shape: new BoxShape(20, 10) }] }));
    const starts = vi.fn();
    world.onCollisionStart.add(starts);
    const events = observe(world);
    world.step(DT);
    expect(starts).toHaveBeenCalledTimes(1);
    expect(events).toHaveLength(2);
    expect(events.map(event => event.partA)).toEqual([0, 1]);
    expect(events.every(event => event.colliderA === floor.colliders[0] && event.partB === null && event.began)).toBe(true);
  });

  it('excludes sensors and contacts disabled by the contact modifier', () => {
    const sensorWorld = createWorld();
    const sensorBody = impact(sensorWorld);
    sensorBody.colliders[0]!.isSensor = true;
    const sensorEvents = observe(sensorWorld);
    sensorWorld.step(DT);
    expect(sensorEvents).toEqual([]);

    const disabledWorld = createWorld();
    impact(disabledWorld);

    disabledWorld.contactModifier = context => {
      context.enabled = false;
    };

    const disabledEvents = observe(disabledWorld);
    disabledWorld.step(DT);
    expect(disabledEvents).toEqual([]);
  });

  it('excludes sleeping contacts that did not participate in the solve', () => {
    const world = createWorld({ enableSleeping: true });
    const body = impact(world);
    body.linearVelocityY = 0;
    world.step(DT);
    body._setSleeping(true);
    const events = observe(world);
    world.step(DT);
    expect(body.isSleeping).toBe(true);
    expect(events).toEqual([]);
  });

  it('does not present a CCD-only impact as a solved discrete manifold', () => {
    const world = createWorld();
    world.add(new PhysicsBody({ type: 'static', position: { x: 50, y: 0 }, colliders: [{ shape: new BoxShape(4, 100) }] }));
    const body = world.add(new PhysicsBody({ type: 'dynamic', isBullet: true, colliders: [{ shape: new CircleShape(2) }] }));
    body.linearVelocityX = 6000;
    const events = observe(world);
    world.step(DT);
    expect(body.x).toBeLessThan(50);
    expect(body.linearVelocityX).toBeCloseTo(0);
    expect(events).toEqual([]);
  });

  it('drops cached impulses when the interval changes while retaining the manifold', () => {
    const world = createWorld({ subStepCount: 1 });
    impact(world);
    const events = observe(world);

    world.step(DT);
    const contact = world.backend.contactGraph.solidContacts[0]!;
    expect(contact.normalImpulse[0]).toBeGreaterThan(0);

    const observed = vi.fn();

    world.contactModifier = () => {
      observed(contact.normalImpulse[0]);
      expect(() => world.step(DT)).toThrow(/during simulation/);
      expect(() => world.destroy()).toThrow(/during simulation/);
    };

    world.step(DT / 2);
    expect(observed).toHaveBeenCalledExactlyOnceWith(0);
    expect(events[1]!.began).toBe(false);
    expect(events[1]!.step).toBe(DT / 2);
  });

  it('captures every completed fixed step in a catch-up frame', () => {
    const world = createWorld();
    impact(world);
    const events = observe(world);

    for (let i = 0; i < 3; i++) {
      world.step(DT);
    }

    expect(events).toHaveLength(3);
    expect(events.map(event => event.began)).toEqual([true, false, false]);
    expect(events.every(event => event.step === DT)).toBe(true);
  });

  it('does not allocate snapshots when no solved observer was present at capture time', () => {
    const world = createWorld();
    impact(world);
    const capture = vi.spyOn(world.backend, 'captureSolvedContacts');
    const lateEvents: ContactSolvedEvent[] = [];
    world.onCollisionStart.add(() => world.onContactSolved.add(event => lateEvents.push(event)));
    world.step(DT);
    expect(capture).not.toHaveBeenCalled();
    expect(lateEvents).toEqual([]);
    world.step(DT);
    expect(capture).toHaveBeenCalledTimes(1);
    expect(lateEvents).toHaveLength(1);
    world.onContactSolved.clear();
    world.step(DT);
    expect(capture).toHaveBeenCalledTimes(1);
  });

  it('uses native Signal membership when delivering already captured snapshots', () => {
    const world = createWorld();
    impact(world);
    const order: string[] = [];
    world.onContactSolved.add(() => order.push('early'));
    world.onCollisionStart.add(() => world.onContactSolved.add(() => order.push('late')));

    world.step(DT);

    expect(order).toEqual(['early', 'late']);
  });

  it.each([
    ['collision', 'manual'],
    ['collision', 'host'],
    ['solved', 'manual'],
    ['solved', 'host'],
  ] as const)('rejects nested %s callback advancement on the %s clock without losing outer events', (phase, clock) => {
    const world = createWorld();

    if (clock === 'host') {
      new SystemRegistry().add(world);
    }

    const tick = (dt: number) => (clock === 'manual' ? world.step(dt) : world.fixedUpdate(Time.seconds(dt)));
    const first = impact(world);
    const second = world.add(new PhysicsBody({ type: 'dynamic', position: { x: 30, y: 5.1 }, colliders: [{ shape: new CircleShape(5) }] }));
    second.linearVelocityY = 120;
    const events = observe(world);
    const signal = phase === 'collision' ? world.onCollisionStart : world.onContactSolved;
    let checked = false;

    signal.add(() => {
      if (checked) {
        return;
      }

      checked = true;
      const remaining = world._stepEpoch;
      const position = second.position.y;
      const advance = () => tick(DT * 1.25);

      expect(advance).toThrow('PhysicsWorld: cannot advance during event dispatch.');
      expect(world._stepEpoch).toBe(remaining);
      expect(second.position.y).toBe(position);
      world.destroyBody(first);
      expect(first.destroyed).toBe(false);
    });

    tick(DT * 1.5);

    expect(checked).toBe(true);
    expect(events.map(event => event.bodyB)).toEqual([first, second]);
    expect(first.destroyed).toBe(true);
    expect(world._stepEpoch).toBe(1);
    expect(() => tick(DT)).not.toThrow();
    expect(events).toHaveLength(3);
  });

  it('captures outgoing velocities before callbacks can change the bodies', () => {
    const world = createWorld({ subStepCount: 1 });
    const body = impact(world);
    world.onCollisionStart.add(() => {
      body.linearVelocityY = 999;
    });
    const events = observe(world);
    world.step(DT);
    expect(body.linearVelocityY).toBe(999);
    expect(events[0]!.points[0]!.outgoingNormalVelocity).toBeCloseTo(0, 10);
  });

  it('defers removal requested by solved observers and emits the existing end next step', () => {
    const world = createWorld();
    const body = impact(world);
    const end = vi.fn();
    world.onCollisionEnd.add(end);
    world.onContactSolved.add(() => world.destroyBody(body));
    const events = observe(world);
    world.step(DT);
    expect(body.destroyed).toBe(true);
    expect(events).toHaveLength(1);
    world.step(DT);
    expect(events).toHaveLength(1);
    expect(end).toHaveBeenCalledTimes(1);
  });

  it('stops remaining solved callbacks when the world is destroyed', () => {
    const world = createWorld();
    impact(world);
    world.onContactSolved.add(() => world.destroy());
    const afterDestroy = vi.fn();
    world.onContactSolved.add(afterDestroy);
    expect(() => world.step(DT)).not.toThrow();
    expect(afterDestroy).not.toHaveBeenCalled();
    expect(world.onContactSolved.count).toBe(0);
  });

  it('releases the dispatch guard when a solved listener throws', () => {
    const world = createWorld();
    impact(world);
    const error = new Error('observer failed');

    const listener = (): never => {
      throw error;
    };

    world.onContactSolved.add(listener);
    expect(() => world.step(DT)).toThrow(error);
    world.onContactSolved.remove(listener);
    const body = world.add(new PhysicsBody({ type: 'static', position: { x: 500, y: 0 }, colliders: [{ shape: new BoxShape(5, 5) }] }));
    expect(world.bodies).toContain(body);
    expect(() => world.step(DT)).not.toThrow();
  });

  it('leaves the numerical simulation identical with and without observation', () => {
    const run = (subscribed: boolean): number[] => {
      const world = createWorld({ gravity: { x: 0, y: 600 } });
      const body = impact(world, 0.4);
      body.linearVelocityX = 20;
      body.angularVelocity = 3;

      if (subscribed) {
        observe(world);
      }

      for (let i = 0; i < 120; i++) {
        world.step(DT);
      }

      return [body.x, body.y, body.angle, body.linearVelocityX, body.linearVelocityY, body.angularVelocity];
    };

    expect(run(true)).toEqual(run(false));
  });
});
