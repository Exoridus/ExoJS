import { PhysicsWorld3D } from '@codexo/exojs/physics/3d';
import { describe, expect, it } from 'vitest';

import { box, capsule, floor, sphere, step, turnZ, v } from './fixtures';

describe('3D world and body ownership', () => {
  it('does not retarget stale references across pool reuse or worlds', () => {
    const world = new PhysicsWorld3D();
    const other = new PhysicsWorld3D({ gravity: v() });
    const options = { shape: sphere() };
    const survivor = other.createBody(options);
    const stale = world.createBody(options);
    stale.destroy();

    // Cross a 16-bit generation wrap while keeping a reference to the first body.
    for (let i = 0; i < 65536; i++) {
      world.createBody(options).destroy();
    }

    const live = world.createBody(options);
    expect(stale.destroyed).toBe(true);
    expect(stale.id).not.toBe(live.id);
    expect(() => stale.applyImpulse(v(100))).toThrow();
    stale.destroy();
    expect(live.linearVelocity.x).toBe(0);
    expect(world.bodies).toEqual([live]);
    world.destroy();
    world.destroy();
    expect(world.destroyed).toBe(true);
    expect(live.destroyed).toBe(true);
    expect(() => world.createBody(options)).toThrow();
    expect(() => world.step()).toThrow();
    other.step();
    expect(survivor.destroyed).toBe(false);
    expect(survivor.position.y).toBe(0);
  });

  it('advances fixed frames and resets interpolation on teleport', () => {
    const world = new PhysicsWorld3D({ gravity: v(), fixedDelta: 0.02 });
    const body = world.createBody({ shape: sphere(), linearVelocity: v(10) });
    expect(world.advance(0.05)).toBe(2);
    expect(world.alpha).toBeCloseTo(0.5, 9);
    expect(body.position.x).toBeCloseTo(0.4, 10);
    expect(body.previousPosition.x).toBeCloseTo(0.2, 10);
    body.teleport(v(20), turnZ(1));
    expect(body.previousPosition.x).toBe(20);
    expect(body.previousRotation.z).toBeCloseTo(Math.sin(0.5), 10);
    body.setActive(false);
    step(world, 60);
    expect(body.position.x).toBe(20);
    expect(world.raycast(v(), v(1), 30)).toBeNull();
    body.setActive(true);
    expect(world.raycast(v(), v(1), 30)?.body).toBe(body);
  });

  it('validates input atomically before disturbing finite state', () => {
    for (const options of [{ substeps: 0 }, { fixedDelta: NaN }, { iterations: 1.5 }, { gravity: v(Infinity) }]) {
      expect(() => new PhysicsWorld3D(options)).toThrow();
    }

    const world = new PhysicsWorld3D({ gravity: v() });

    for (const shape of [sphere(0), sphere(Infinity), capsule(0.5, -1), box(1, NaN), box(0.5, 0.2, 0)]) {
      expect(() => world.createBody({ shape })).toThrow();
    }

    const shape = box();

    for (const options of [
      { mass: 0 },
      { rotation: { ...v(), w: 0 } },
      { linearVelocity: v(0, 0, Infinity) },
      { position: v(NaN) },
      { friction: -0.1 },
    ]) {
      expect(() => world.createBody({ shape, ...options })).toThrow();
    }

    expect(world.bodies).toHaveLength(0);
    const body = world.createBody({ shape });
    expect(() => body.teleport(v(12), { ...v(), w: 0 })).toThrow();
    expect(() => body.setVelocity(v(3), v(Infinity))).toThrow();
    expect(() => body.applyForce(v(1), v(NaN))).toThrow();
    expect(() => body.applyImpulse(v(1), v(NaN))).toThrow();
    expect(() => body.applyAngularImpulse(v(NaN))).toThrow();
    expect(() => body.applyTorque(v(NaN))).toThrow();
    world.step();
    expect(body.position.x).toBe(0);
    expect(body.linearVelocity.x).toBe(0);
    expect(body.rotation.w).toBe(1);
  });

  it('owns shape data and integrates an offset body about the collider center of mass', () => {
    const world = new PhysicsWorld3D({ gravity: v() });
    const extents = v(0.5, 0.5, 0.5);
    const offset = v(1);
    const body = world.createBody({ shape: { type: 'box', halfExtents: extents }, offset, angularVelocity: v(0, 0, Math.PI) });
    extents.x = 5;
    offset.x = 3;
    step(world, 30);
    expect(body.colliderPosition.x).toBeCloseTo(1, 8);
    expect(body.colliderPosition.y).toBeCloseTo(0, 8);
    expect(body.position.x).toBeCloseTo(1, 5);
    expect(body.position.y).toBeCloseTo(-1, 5);
    expect(body.bounds.max.x).toBeCloseTo(1.5, 5);
  });
});

describe('3D overlap lifetimes', () => {
  it('delivers one enter and one exit across sleep, wake and deactivation', () => {
    const world = new PhysicsWorld3D();
    floor(world);
    const events: string[] = [];
    const off = world.onEvent(e => events.push(e.type));
    world.createBody({ shape: box(2, 2, 2), type: 'static', sensor: true, position: v(0, 2.1) });
    const body = world.createBody({ shape: box(), position: v(0, 0.5) });
    step(world, 180);
    expect(body.sleeping).toBe(true);
    expect(events.slice().sort()).toEqual(['collisionenter', 'triggerenter']);
    body.wake();
    step(world, 60);
    expect(events).toHaveLength(2);
    body.setActive(false);
    world.step();
    expect(events.slice(2).sort()).toEqual(['collisionexit', 'triggerexit']);
    off();
    body.setActive(true);
    world.step();
    expect(events).toHaveLength(4);
  });

  it('requires both layer masks to agree and keeps sensors non-physical', () => {
    const world = new PhysicsWorld3D({ gravity: v() });
    const seen: number[] = [];
    const mover = world.createBody({ shape: sphere(), layer: 1, mask: 6, linearVelocity: v(1) });
    world.onEvent(e => seen.push(e.a === mover ? e.b.id : e.a.id));
    world.createBody({ type: 'static', shape: sphere(), layer: 2, mask: 2 });
    world.createBody({ type: 'static', shape: sphere(), layer: 8, mask: 1 });
    const valid = world.createBody({ type: 'static', shape: sphere(), layer: 4, mask: 1, sensor: true });
    step(world, 15);
    expect(seen).toEqual([valid.id]);
    expect(mover.position.x).toBeCloseTo(0.25, 10);
  });

  it('handles destruction from a listener and forbids recursive simulation', () => {
    const world = new PhysicsWorld3D({ gravity: v() });
    const events: string[] = [];
    const body = world.createBody({ shape: sphere() });
    world.createBody({ type: 'static', shape: sphere(), sensor: true });
    world.onEvent(e => {
      events.push(e.type);

      if (e.type === 'triggerenter') {
        expect(() => world.step()).toThrow();
        body.destroy();
      }
    });
    step(world, 2);
    expect(body.destroyed).toBe(true);
    expect(events).toEqual(['triggerenter', 'triggerexit']);
    expect(world.bodies).toHaveLength(1);
  });

  it('detects new overlaps with moved static sensors and detects separation', () => {
    const world = new PhysicsWorld3D({ gravity: v() });
    const body = world.createBody({ shape: box() });
    const sensor = world.createBody({ type: 'static', shape: sphere(), sensor: true, position: v(4) });
    const events: string[] = [];
    world.onEvent(e => events.push(e.type));
    step(world, 90);
    expect(body.sleeping).toBe(true);
    sensor.teleport(v());
    world.step();
    sensor.teleport(v(4));
    world.step();
    expect(events).toEqual(['triggerenter', 'triggerexit']);
  });
});

it('matches pair starts and ends against all pairs when sensor proxies move', () => {
  const world = new PhysicsWorld3D({ gravity: v() });
  const bodies = Array.from({ length: 96 }, (_, i) =>
    world.createBody({
      shape: sphere(0.45),
      position: v((i % 8) * 0.78, (Math.floor(i / 8) % 4) * 0.83, Math.floor(i / 32) * 0.86),
      sensor: true,
    }),
  );
  const live = new Set<string>();
  const key = (a: number, b: number) => (a < b ? `${a}/${b}` : `${b}/${a}`);
  world.onEvent(({ type, a, b }) => {
    const pair = key(a.id, b.id);

    if (type === 'triggerenter') {
      expect(live.has(pair)).toBe(false);
      live.add(pair);
    } else {
      expect(type).toBe('triggerexit');
      expect(live.delete(pair)).toBe(true);
    }
  });

  for (let f = 0; f < 10; f++) {
    world.step();
    const expected = new Set<string>();

    for (let i = 0; i < bodies.length; i++) {
      const a = bodies[i];

      for (let j = 0; j < i; j++) {
        const b = bodies[j];
        const p = a.position,
          q = b.position;

        if (Math.hypot(p.x - q.x, p.y - q.y, p.z - q.z) < 0.9) {
          expected.add(key(a.id, b.id));
        }
      }
    }

    expect(live).toEqual(expected);

    for (let i = f; i < bodies.length; i += 7) {
      const body = bodies[i];
      const p = body.position;
      body.teleport(v(p.x + 0.27, p.y - 0.05, p.z + 0.09));
    }
  }
});

it('observes stationary kinematic target poses on subsequent collision passes', () => {
  const world = new PhysicsWorld3D({ substeps: 1 });
  world.createBody({ shape: sphere(), sensor: true, type: 'static' });
  const moving = world.createBody({ shape: sphere(), position: v(3), type: 'kinematic' });
  const events: string[] = [];
  world.onEvent(e => events.push(e.type));
  world.step();
  moving.setTarget(v());
  step(world, 2);
  expect(events).toEqual(['triggerenter']);
  moving.setTarget(v(-3));
  step(world, 2);
  expect(events).toEqual(['triggerenter', 'triggerexit']);
});

it('interpolates a target once without replaying it on subsequent quiet ticks', () => {
  const world = new PhysicsWorld3D();
  const platform = world.createBody({ type: 'kinematic', shape: box() });
  platform.setTarget(v(2), turnZ(1));
  world.step();
  expect(platform.previousPosition.x).toBe(0);
  expect(platform.previousRotation.z).toBe(0);
  world.step();
  expect(platform.previousPosition.x).toBe(2);
  expect(platform.previousRotation.z).toBeCloseTo(Math.sin(0.5), 10);
});

it('can shut down from a callback without processing further fixed ticks', () => {
  const world = new PhysicsWorld3D();
  const body = world.createBody({ shape: sphere() });
  world.createBody({ shape: box(), sensor: true, type: 'static' });
  world.onEvent(() => world.destroy());
  expect(world.advance(0.1)).toBe(1);
  expect(world.destroyed).toBe(true);
  expect(body.destroyed).toBe(true);
  expect(world.bodies).toHaveLength(0);
  expect(world.activeCount).toBe(0);
});

describe('last integrated pose', () => {
  it.each([-1, 1])('reconciles an overlap crossing just before sleep (%i)', direction => {
    const w = new PhysicsWorld3D({ gravity: v(), substeps: 1, sleepTime: 0 });
    const events: string[] = [];
    w.onEvent(e => events.push(e.type));
    w.createBody({ type: 'static', shape: sphere(), sensor: true });
    const b = w.createBody({ shape: sphere(), position: v(1 - direction * 0.0001), linearVelocity: v(direction * 0.02) });
    step(w, 10);
    expect(b.sleeping).toBe(true);
    expect(events).toEqual(direction > 0 ? ['triggerenter', 'triggerexit'] : ['triggerenter']);
  });
  it('keeps unsupported free fall awake even under low acceleration', () => {
    const w = new PhysicsWorld3D({ gravity: v(0, -0.05) });
    const b = w.createBody({ shape: sphere() });
    step(w, 120);
    expect(b.sleeping).toBe(false);
    expect(b.linearVelocity.y).toBeCloseTo(-0.1, 10);
  });
  it('publishes the final solid contact without reactivating resting pairs each frame', () => {
    const w = new PhysicsWorld3D({ gravity: v(), substeps: 1, sleepTime: 0 });
    floor(w);
    const events: string[] = [];
    w.onEvent(e => events.push(e.type));
    const b = w.createBody({ shape: sphere(), position: v(0, 0.5001), linearVelocity: v(0, -0.03) });
    step(w, 20);
    expect(events).toEqual(['collisionenter']);
    expect(b.sleeping).toBe(true);
  });
});

it.each(['static', 'kinematic'] as const)('leaves sleeping islands alone on repeated %s pose submissions', type => {
  const w = new PhysicsWorld3D();
  const support = floor(w, type);
  const passenger = w.createBody({ shape: sphere(), position: v(0, 0.5) });
  step(w, 120);

  if (type === 'static') {
    support.teleport(support.position);
  } else {
    support.setTarget(support.position);
  }

  w.step();
  expect(passenger.sleeping).toBe(true);
  expect(w.activeCount).toBe(0);
});

it('bounds interpolation and catch-up even for a very long suspension', () => {
  const world = new PhysicsWorld3D({ fixedDelta: 1e-6 });
  expect(world.advance(197253366510.8971)).toBe(8);
  expect(world.alpha).toBeGreaterThanOrEqual(0);
  expect(world.alpha).toBeLessThan(1);
});
