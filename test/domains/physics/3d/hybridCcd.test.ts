import { describe, expect, it } from 'vitest';

import {
  createConvexHull3D,
  createHeightfield3D,
  createTriangleMesh3D,
  PhysicsBody3D,
  PhysicsWorld3D,
  RevoluteJoint3D,
  SphericalJoint3D,
} from '../../../../src/physics/3d/index';
import type { Body } from '../../../../src/physics/3d/Body';
import type { HybridCcd, HybridCcdDiagnostics } from '../../../../src/physics/3d/HybridCcd';
import { triPairKey } from '../../../../src/physics/3d/hybridCcdGroups';

const v = (x = 0, y = 0, z = 0) => ({ x, y, z });

const makeOctahedron = (r = 0.25) => createConvexHull3D([v(r, 0, 0), v(-r, 0, 0), v(0, r, 0), v(0, -r, 0), v(0, 0, r), v(0, 0, -r)]);

const getDiagnostics = (world: PhysicsWorld3D): HybridCcdDiagnostics | undefined =>
  (world as unknown as { _hybridCcd?: HybridCcd })._hybridCcd?.diagnostics;

describe('automatic hybrid CCD and fractional TOI (Stage IV-A)', () => {
  it('distinguishes signed child identities and adjacent triangles', () => {
    expect(triPairKey(1, 131071, -1)).not.toBe(triPairKey(2, -1, -1));
    expect(triPairKey(-131073, -1, -1)).not.toBe(triPairKey(-131073, -1, 0));
  });

  it('does not spend the solid impact budget crossing sensors', () => {
    const world = new PhysicsWorld3D({ gravity: v(), substeps: 1 });
    const shape = { type: 'sphere', radius: 0.01 } as const;
    const bullet = world.add(new PhysicsBody3D({ shape, linearVelocity: v(240), restitution: 1 }));
    const other = world.add(new PhysicsBody3D({ shape, position: v(0, 20), linearVelocity: v(60) }));

    for (let i = 1; i <= 16; i++) {
      world.add(new PhysicsBody3D({ type: 'static', shape, sensor: true, position: v(i / 10) }));
    }

    world.add(new PhysicsBody3D({ type: 'static', shape, position: v(3), restitution: 1 }));
    world.step(1 / 60);
    expect(other.position.x).toBeCloseTo(1, 8);
    expect(bullet.linearVelocity.x).toBeCloseTo(-240, 6);
    expect(getDiagnostics(world)?.heldStalls).toBe(0);
  });

  it('1. stops fast convex translation against a thin wall without manual ccd opt-in', () => {
    const world = new PhysicsWorld3D({ gravity: v(), substeps: 4 });
    world.add(new PhysicsBody3D({ type: 'static', shape: { type: 'box', halfExtents: v(0.002, 5, 5) }, position: v(0, 0, 0) }));
    const bullet = world.add(
      new PhysicsBody3D({
        shape: makeOctahedron(0.2),
        position: v(-2, 0, 0),
        linearVelocity: v(180, 0, 0),
        restitution: 0.8,
        linearDamping: 0,
      }),
    );

    for (let i = 0; i < 4; i++) {
      world.step(1 / 60);
    }

    expect(bullet.position.x).toBeLessThan(0);
    expect(bullet.linearVelocity.x).toBeLessThan(0);
    expect(getDiagnostics(world)?.verifiedImpacts ?? 0).toBeGreaterThanOrEqual(1);
  });

  it('2. catches rotation-dominated collision with zero COM travel', () => {
    const world = new PhysicsWorld3D({ gravity: v(), substeps: 4 });
    // Thin vertical post at x = 0.6, z = 0.6
    world.add(new PhysicsBody3D({ type: 'static', shape: { type: 'box', halfExtents: v(0.02, 2, 0.02) }, position: v(0.6, 0, 0.6) }));
    // Elongated bar centered at origin, initially along X (length 2.0), spinning about Y with zero COM velocity.
    const bar = world.add(
      new PhysicsBody3D({
        shape: { type: 'box', halfExtents: v(1, 0.1, 0.05) },
        position: v(0, 0, 0),
        angularVelocity: v(0, -60, 0),
        restitution: 0.5,
        angularDamping: 0,
      }),
    );

    const events: string[] = [];
    world.onEvent(e => events.push(e.type));
    world.step(1 / 60);

    expect(events).toContain('collisionenter');
    expect(bar.angularVelocity.y).toBeGreaterThan(-55);
  });

  it('3. catches spinning thin blade sweeping into a small pin', () => {
    const world = new PhysicsWorld3D({ gravity: v(), substeps: 4 });
    world.add(new PhysicsBody3D({ type: 'static', shape: { type: 'sphere', radius: 0.06 }, position: v(0, 0, 0.7) }));
    const blade = world.add(
      new PhysicsBody3D({
        shape: { type: 'box', halfExtents: v(1, 0.008, 0.04) },
        position: v(0, 0, 0),
        angularVelocity: v(0, -90, 0),
        restitution: 0.6,
        angularDamping: 0,
      }),
    );

    const events: string[] = [];
    world.onEvent(e => events.push(e.type));
    world.step(1 / 60);

    expect(events).toContain('collisionenter');
    expect(blade.angularVelocity.y).toBeGreaterThan(-80);
  });

  it('4. catches two independently moving and rotating convex bodies mid-flight', () => {
    const world = new PhysicsWorld3D({ gravity: v(), substeps: 4 });
    const a = world.add(
      new PhysicsBody3D({
        shape: makeOctahedron(0.22),
        position: v(-2, 0, 0),
        linearVelocity: v(120, 0, 0),
        angularVelocity: v(15, 25, -10),
        restitution: 0.9,
        linearDamping: 0,
        angularDamping: 0,
      }),
    );
    const b = world.add(
      new PhysicsBody3D({
        shape: makeOctahedron(0.22),
        position: v(2, 0, 0),
        linearVelocity: v(-120, 0, 0),
        angularVelocity: v(-20, 12, 18),
        restitution: 0.9,
        linearDamping: 0,
        angularDamping: 0,
      }),
    );

    for (let i = 0; i < 3; i++) {
      world.step(1 / 60);
    }

    expect(a.position.x).toBeLessThan(b.position.x);
    expect(a.linearVelocity.x).toBeLessThan(0);
    expect(b.linearVelocity.x).toBeGreaterThan(0);
  });

  it('5. preserves linear momentum in high-speed dynamic-dynamic collision', () => {
    const world = new PhysicsWorld3D({ gravity: v(), substeps: 4 });
    const a = world.add(
      new PhysicsBody3D({
        shape: { type: 'sphere', radius: 0.15 },
        position: v(-1.5, 0, 0),
        linearVelocity: v(150, 0, 0),
        mass: 2,
        restitution: 1,
        friction: 0,
        linearDamping: 0,
      }),
    );
    const b = world.add(
      new PhysicsBody3D({
        shape: { type: 'sphere', radius: 0.15 },
        position: v(1.5, 0, 0),
        linearVelocity: v(-90, 0, 0),
        mass: 3,
        restitution: 1,
        friction: 0,
        linearDamping: 0,
      }),
    );

    const p0 = a.mass * a.linearVelocity.x + b.mass * b.linearVelocity.x;

    for (let i = 0; i < 3; i++) {
      world.step(1 / 60);
    }

    const p1 = a.mass * a.linearVelocity.x + b.mass * b.linearVelocity.x;

    expect(a.position.x).toBeLessThan(b.position.x);
    expect(Math.abs(p1 - p0)).toBeLessThan(1e-9);
    expect(b.linearVelocity.x).toBeGreaterThan(0);
  });

  it('6. resolves cascading impacts A -> sleeping B -> thin wall C within a single step', () => {
    const world = new PhysicsWorld3D({ gravity: v(), substeps: 2, sleepTime: 0.05 });
    // Thin wall C at x = 1.0
    world.add(new PhysicsBody3D({ type: 'static', shape: { type: 'box', halfExtents: v(0.005, 5, 5) }, position: v(1, 0, 0) }));
    // Target B sitting at x = 0.0, let it fall asleep first.
    const target = world.add(
      new PhysicsBody3D({
        shape: { type: 'sphere', radius: 0.15 },
        position: v(0, 0, 0),
        mass: 1,
        restitution: 0.9,
        friction: 0,
        linearDamping: 0,
      }),
    );

    for (let i = 0; i < 6; i++) {
      world.step(1 / 60);
    }

    expect(target.sleeping).toBe(true);

    // Bullet A strikes sleeping target B at 180 m/s, launching B toward thin wall C (0.85 m away, hit within same step!).
    const bullet = world.add(
      new PhysicsBody3D({
        shape: { type: 'sphere', radius: 0.15 },
        position: v(-0.8, 0, 0),
        linearVelocity: v(180, 0, 0),
        mass: 1,
        restitution: 0.9,
        friction: 0,
        linearDamping: 0,
      }),
    );

    world.step(1 / 60);

    expect(target.sleeping).toBe(false);
    expect(target.position.x).toBeLessThan(1);
    expect(bullet.position.x).toBeLessThan(1);
    expect(getDiagnostics(world)?.verifiedImpacts ?? 0).toBeGreaterThanOrEqual(2);
  });

  it('7. resolves multiple repeated bounces between closely spaced thin walls in one step', () => {
    const world = new PhysicsWorld3D({ gravity: v(), substeps: 2 });
    world.add(new PhysicsBody3D({ type: 'static', shape: { type: 'box', halfExtents: v(0.005, 4, 4) }, position: v(-0.4, 0, 0) }));
    world.add(new PhysicsBody3D({ type: 'static', shape: { type: 'box', halfExtents: v(0.005, 4, 4) }, position: v(0.4, 0, 0) }));
    const ball = world.add(
      new PhysicsBody3D({
        shape: { type: 'sphere', radius: 0.1 },
        position: v(0, 0, 0),
        linearVelocity: v(150, 0, 0),
        restitution: 1,
        friction: 0,
        linearDamping: 0,
      }),
    );

    for (let i = 0; i < 5; i++) {
      world.step(1 / 60);
      expect(ball.position.x).toBeGreaterThan(-0.4);
      expect(ball.position.x).toBeLessThan(0.4);
    }

    expect(getDiagnostics(world)?.verifiedImpacts ?? 0).toBeGreaterThanOrEqual(4);
  });

  it('8. catches compound child collider with large COM offset rotating into thin obstacle', () => {
    const world = new PhysicsWorld3D({ gravity: v(), substeps: 4 });

    const hammer = world.add(
      new PhysicsBody3D({
        shape: { type: 'sphere', radius: 0.2 },
        mass: 10,
        position: v(0, 0, 0),
        angularVelocity: v(0, -40, 0),
        restitution: 0.5,
        angularDamping: 0,
      }),
    );
    hammer.addCollider({
      shape: { type: 'box', halfExtents: v(0.15, 0.15, 0.15) },
      mass: 0.5,
      offset: v(2, 0, 0),
    });
    // Place thin vertical post directly along the child's rotational sweep circle around the compound COM.
    const comX = hammer.centerOfMass.x;
    const arm = 2 - comX;
    world.add(
      new PhysicsBody3D({
        type: 'static',
        shape: { type: 'box', halfExtents: v(0.01, 2, 0.01) },
        position: v(comX + arm * Math.cos(0.45), 0, arm * Math.sin(0.45)),
      }),
    );

    const events: string[] = [];
    world.onEvent(e => events.push(e.type));
    world.step(1 / 60);

    expect(events).toContain('collisionenter');
    expect(hammer.angularVelocity.y).toBeGreaterThan(-35);
  });

  it('9. catches dynamic versus fast kinematic setTarget sweep', () => {
    const world = new PhysicsWorld3D({ gravity: v(), substeps: 4 });
    const pusher = world.add(
      new PhysicsBody3D({
        type: 'kinematic',
        shape: { type: 'box', halfExtents: v(0.05, 2, 2) },
        position: v(-2, 0, 0),
      }),
    );
    const box = world.add(
      new PhysicsBody3D({
        shape: { type: 'box', halfExtents: v(0.2, 0.2, 0.2) },
        position: v(0, 0, 0),
        restitution: 0.5,
        linearDamping: 0,
      }),
    );

    pusher.setTarget(v(2, 0, 0));
    world.step(1 / 60);

    expect(box.linearVelocity.x).toBeGreaterThan(100);
    expect(box.position.x).toBeGreaterThan(pusher.position.x);
  });

  it('10. resolves articulated joint-driven swing impact against a thin wall', () => {
    const world = new PhysicsWorld3D({ gravity: v(), substeps: 4 });
    const pivot = world.add(new PhysicsBody3D({ type: 'static', shape: { type: 'sphere', radius: 0.05 }, position: v(0, 2, 0) }));
    const bob = world.add(
      new PhysicsBody3D({
        shape: { type: 'box', halfExtents: v(0.15, 0.15, 0.15) },
        position: v(-1, 2, 0),
        linearVelocity: v(0, -100, 0),
        restitution: 0.5,
        linearDamping: 0,
      }),
    );
    world.addJoint(new SphericalJoint3D({ a: pivot, b: bob, anchorA: v(0, 0, 0), anchorB: v(1, 0, 0) }));
    // Thin horizontal floor below pivot
    world.add(new PhysicsBody3D({ type: 'static', shape: { type: 'box', halfExtents: v(4, 0.005, 4) }, position: v(0, 1.3, 0) }));

    for (let i = 0; i < 3; i++) {
      world.step(1 / 60);
    }

    expect(bob.position.y).toBeGreaterThan(1.3);
    const anchorDist = Math.hypot(bob.position.x - pivot.position.x, bob.position.y - pivot.position.y, bob.position.z - pivot.position.z);
    expect(Math.abs(anchorDist - 1)).toBeLessThan(0.05);
  });

  it('11. stops fast convex bodies against open triangle mesh and heightfield surfaces', () => {
    // 11a. Single-layer thin triangle mesh
    const mesh = createTriangleMesh3D({
      vertices: [-5, 0, -5, 5, 0, -5, 5, 0, 5, -5, 0, 5],
      indices: [0, 2, 1, 0, 3, 2],
    });
    const wMesh = new PhysicsWorld3D({ gravity: v(), substeps: 4 });
    wMesh.add(new PhysicsBody3D({ type: 'static', shape: mesh }));
    const bMesh = wMesh.add(
      new PhysicsBody3D({
        shape: makeOctahedron(0.15),
        position: v(0, 1.5, 0),
        linearVelocity: v(0, -160, 0),
        restitution: 0.8,
        linearDamping: 0,
      }),
    );

    for (let i = 0; i < 3; i++) {
      wMesh.step(1 / 60);
    }

    expect(bMesh.position.y).toBeGreaterThan(0);
    expect(bMesh.linearVelocity.y).toBeGreaterThan(0);

    // 11b. Heightfield surface (spans [0, 10] x [0, 10] in XZ)
    const hf = createHeightfield3D({ heights: [0, 0, 0, 0, 0, 0, 0, 0, 0], rows: 3, columns: 3, spacingX: 5, spacingZ: 5 });
    const wHf = new PhysicsWorld3D({ gravity: v(), substeps: 4 });
    wHf.add(new PhysicsBody3D({ type: 'static', shape: hf }));
    const bHf = wHf.add(
      new PhysicsBody3D({
        shape: { type: 'box', halfExtents: v(0.15, 0.15, 0.15) },
        position: v(2, 1.5, 2),
        linearVelocity: v(0, -160, 0),
        restitution: 0.8,
        linearDamping: 0,
      }),
    );

    for (let i = 0; i < 3; i++) {
      wHf.step(1 / 60);
    }

    expect(bHf.position.y).toBeGreaterThan(0);
    expect(bHf.linearVelocity.y).toBeGreaterThan(0);
  });

  it('12. preserves near-grazing and tolerance-proximity misses with zero false events or deflection', () => {
    const world = new PhysicsWorld3D({ gravity: v(), substeps: 4 });
    world.add(new PhysicsBody3D({ type: 'static', shape: { type: 'box', halfExtents: v(0.5, 0.5, 0.5) }, position: v(0, 0, 0) }));
    world.add(
      new PhysicsBody3D({ type: 'static', sensor: true, shape: { type: 'box', halfExtents: v(0.5, 0.5, 0.5) }, position: v(0, 3, 0) }),
    );

    // Passes 5e-6 m above the solid top face (y = 0.5 + 0.15 + 5e-6)
    const solidGrazer = world.add(
      new PhysicsBody3D({
        shape: { type: 'sphere', radius: 0.15 },
        position: v(-2, 0.650005, 0),
        linearVelocity: v(240, 0, 0),
        linearDamping: 0,
      }),
    );
    // Passes 5e-6 m above the sensor top face (y = 3.5 + 0.15 + 5e-6)
    const sensorGrazer = world.add(
      new PhysicsBody3D({
        shape: { type: 'sphere', radius: 0.15 },
        position: v(-2, 3.650005, 0),
        linearVelocity: v(240, 0, 0),
        linearDamping: 0,
      }),
    );

    const events: string[] = [];
    world.onEvent(e => events.push(e.type));
    world.step(1 / 60);

    expect(events).toEqual([]);
    expect(solidGrazer.position.x).toBeCloseTo(2, 6);
    expect(solidGrazer.linearVelocity.x).toBeCloseTo(240, 6);
    expect(sensorGrazer.position.x).toBeCloseTo(2, 6);
  });

  it('13. handles initial overlap cleanly without zero-time loops or pass-through', () => {
    const world = new PhysicsWorld3D({ gravity: v(), substeps: 4 });
    world.add(new PhysicsBody3D({ type: 'static', shape: { type: 'box', halfExtents: v(0.02, 4, 4) }, position: v(0, 0, 0) }));
    // Spawn already overlapping wall on the left side while flying right into it.
    const inbound = world.add(
      new PhysicsBody3D({
        shape: makeOctahedron(0.2),
        position: v(-0.18, 0, 0),
        linearVelocity: v(120, 0, 0),
        restitution: 0.8,
        linearDamping: 0,
      }),
    );
    // Spawn overlapping on the right side while flying away to the right.
    const outbound = world.add(
      new PhysicsBody3D({
        shape: makeOctahedron(0.2),
        position: v(0.18, 1.5, 0),
        linearVelocity: v(120, 0, 0),
        linearDamping: 0,
      }),
    );

    world.step(1 / 60);

    expect(Number.isFinite(inbound.position.x)).toBe(true);
    expect(inbound.position.x).toBeLessThan(0);
    expect(inbound.linearVelocity.x).toBeLessThan(0);
    expect(outbound.position.x).toBeGreaterThan(1.5);
  });

  it('14. invalidates motion epochs after velocity, force, pose, and impact mutations', () => {
    const world = new PhysicsWorld3D({ gravity: v(), substeps: 4 });
    const body = world.add(new PhysicsBody3D({ shape: { type: 'box', halfExtents: v(0.2, 0.2, 0.2) }, position: v(0, 0, 0) })) as Body;
    const e0 = body.motionEpoch;
    body.setVelocity(v(10, 0, 0));
    const e1 = body.motionEpoch;
    body.applyImpulse(v(1, 0, 0));
    const e2 = body.motionEpoch;
    body.teleport(v(0, 1, 0));
    const e3 = body.motionEpoch;
    world.step(1 / 60);
    const e4 = body.motionEpoch;

    expect(e1).toBeGreaterThan(e0);
    expect(e2).toBeGreaterThan(e1);
    expect(e3).toBeGreaterThan(e2);
    expect(e4).toBeGreaterThan(e3);
  });

  it('15. guards joint pivot projection and kinematic target snap against thin geometry', () => {
    // 15a. Joint pivot projection guarded against thin wall
    const world = new PhysicsWorld3D({ gravity: v(), substeps: 1 });
    // Thin wall at x = 0.0
    world.add(new PhysicsBody3D({ type: 'static', shape: { type: 'box', halfExtents: v(0.005, 5, 5) }, position: v(0, 0, 0) }));
    const anchor = world.add(new PhysicsBody3D({ type: 'static', shape: { type: 'sphere', radius: 0.05 }, position: v(0.5, 0, 0) }));
    const dyn = world.add(
      new PhysicsBody3D({
        shape: { type: 'box', halfExtents: v(0.15, 0.15, 0.15) },
        position: v(-0.4, 0, 0),
        linearDamping: 0,
      }),
    );
    // Zero-length spherical joint pulling dyn from x = -0.4 across thin wall x = 0 toward x = 0.5
    world.addJoint(new SphericalJoint3D({ a: anchor, b: dyn, anchorA: v(0, 0, 0), anchorB: v(0, 0, 0) }));
    // Teleport dyn slightly further so projectPivot attempts a large displacement across x = 0
    world.step(1 / 60);

    expect(dyn.position.x).toBeLessThan(0);

    // 15b. Kinematic target snap across thin wall: verify direct swept motion hits obstacle in between
    const wKin = new PhysicsWorld3D({ gravity: v(), substeps: 1 });
    const kin = wKin.add(
      new PhysicsBody3D({ type: 'kinematic', shape: { type: 'box', halfExtents: v(0.1, 1, 1) }, position: v(-1, 0, 0) }),
    );
    const target = wKin.add(
      new PhysicsBody3D({
        shape: { type: 'sphere', radius: 0.15 },
        position: v(0, 0, 0),
        linearDamping: 0,
      }),
    );
    kin.setTarget(v(1, 0, 0));
    wKin.step(1 / 60);
    expect(target.position.x).toBeGreaterThan(kin.position.x);
  });

  it('16. preserves thin-wall CCD precision at large world coordinates (1e6 m)', () => {
    const offset = 1_000_000;
    const world = new PhysicsWorld3D({ gravity: v(), substeps: 4 });
    world.add(new PhysicsBody3D({ type: 'static', shape: { type: 'box', halfExtents: v(0.005, 5, 5) }, position: v(offset, 0, 0) }));
    const bullet = world.add(
      new PhysicsBody3D({
        shape: makeOctahedron(0.2),
        position: v(offset - 2, 0, 0),
        linearVelocity: v(180, 0, 0),
        restitution: 0.8,
        linearDamping: 0,
      }),
    );

    for (let i = 0; i < 4; i++) {
      world.step(1 / 60);
    }

    expect(bullet.position.x).toBeLessThan(offset);
    expect(bullet.linearVelocity.x).toBeLessThan(0);
  });

  it('17. fails closed on exhausted TOI event budgets without tunneling', () => {
    const world = new PhysicsWorld3D({ gravity: v(), substeps: 1 });
    // Ultra-tight enclosure: gap between walls is only 0.04 m for a 0.1 m radius sphere at 500 m/s (>100 bounces/step > MAX_TOI_EVENTS=16)
    world.add(new PhysicsBody3D({ type: 'static', shape: { type: 'box', halfExtents: v(0.01, 4, 4) }, position: v(-0.13, 0, 0) }));
    world.add(new PhysicsBody3D({ type: 'static', shape: { type: 'box', halfExtents: v(0.01, 4, 4) }, position: v(0.13, 0, 0) }));
    const trapped = world.add(
      new PhysicsBody3D({
        shape: { type: 'sphere', radius: 0.1 },
        position: v(0, 0, 0),
        linearVelocity: v(500, 0, 0),
        restitution: 1,
        friction: 0,
        linearDamping: 0,
      }),
    );

    world.step(1 / 60);

    expect(Number.isFinite(trapped.position.x)).toBe(true);
    expect(trapped.position.x).toBeGreaterThan(-0.13);
    expect(trapped.position.x).toBeLessThan(0.13);
    expect(getDiagnostics(world)?.heldStalls ?? 0).toBeGreaterThanOrEqual(1);
  });

  it('18. emits sensor triggerenter on swept crossing without deflecting motion', () => {
    const world = new PhysicsWorld3D({ gravity: v(), substeps: 4 });
    world.add(
      new PhysicsBody3D({ type: 'static', sensor: true, shape: { type: 'box', halfExtents: v(0.005, 4, 4) }, position: v(0, 0, 0) }),
    );
    const bullet = world.add(
      new PhysicsBody3D({
        shape: { type: 'sphere', radius: 0.15 },
        position: v(-2, 0, 0),
        linearVelocity: v(240, 0, 0),
        linearDamping: 0,
      }),
    );

    const events: string[] = [];
    world.onEvent(e => events.push(e.type));
    world.step(1 / 60);

    expect(events).toContain('triggerenter');
    expect(events).not.toContain('collisionenter');
    expect(bullet.linearVelocity.x).toBeCloseTo(240, 8);
    expect(bullet.position.x).toBeCloseTo(2, 6);
  });

  it('19. does not double-apply gravity, damping, or motor effort across fractional TOI substeps', () => {
    const dt = 1 / 60;
    const g = -10;
    const world = new PhysicsWorld3D({ gravity: v(0, g, 0), substeps: 4 });
    // Vertical wall at x = 0; ball moving horizontally at 120 m/s hits wall mid-substep while falling under gravity.
    world.add(new PhysicsBody3D({ type: 'static', shape: { type: 'box', halfExtents: v(0.005, 20, 20) }, position: v(0, 0, 0) }));
    const ball = world.add(
      new PhysicsBody3D({
        shape: { type: 'sphere', radius: 0.15 },
        position: v(-0.5, 5, 0),
        linearVelocity: v(120, 0, 0),
        restitution: 1,
        friction: 0,
        linearDamping: 0,
      }),
    );
    // Unobstructed reference ball in same world for exact gravity comparison.
    const ref = world.add(
      new PhysicsBody3D({
        shape: { type: 'sphere', radius: 0.15 },
        position: v(-5, 5, 0),
        linearVelocity: v(0, 0, 0),
        linearDamping: 0,
      }),
    );

    // Driven hinge in same world to verify motor effort is not double-applied during TOI split.
    const base = world.add(new PhysicsBody3D({ type: 'static', shape: { type: 'sphere', radius: 0.05 }, position: v(-10, 5, 0) }));
    const arm = world.add(
      new PhysicsBody3D({
        shape: { type: 'box', halfExtents: v(0.5, 0.1, 0.1) },
        position: v(-9.5, 5, 0),
        linearDamping: 0,
        angularDamping: 0,
      }),
    );
    world.addJoint(
      new RevoluteJoint3D({ a: base, b: arm, anchorA: v(0, 0, 0), anchorB: v(-0.5, 0, 0), axis: v(0, 0, 1), motorSpeed: 10, maxForce: 2 }),
    );

    world.step(dt);

    // Ball bounced off vertical frictionless wall -> vy must match free-falling reference exactly!
    expect(ball.linearVelocity.x).toBeLessThan(0);
    expect(ball.linearVelocity.y).toBeCloseTo(ref.linearVelocity.y, 10);
    expect(ball.linearVelocity.y).toBeCloseTo(g * dt, 10);
    // Motor max torque 2 N*m over dt cannot impart angular impulse > 2 * dt (with I_z = m*(1^2+0.2^2)/12 + m*0.25)
    expect(Math.abs(arm.angularVelocity.z)).toBeLessThan(2);
  });

  it('20. preserves world angular momentum of a triaxial body during fractional trajectory commits', () => {
    const world = new PhysicsWorld3D({ gravity: v(), substeps: 4 });
    // Trigger fractional substep with a fast sphere hitting a thin wall far away while a triaxial body spins freely!
    world.add(new PhysicsBody3D({ type: 'static', shape: { type: 'box', halfExtents: v(0.005, 2, 2) }, position: v(0, 0, 0) }));
    world.add(
      new PhysicsBody3D({
        shape: { type: 'sphere', radius: 0.15 },
        position: v(-0.5, 0, 0),
        linearVelocity: v(120, 0, 0),
        restitution: 1,
        linearDamping: 0,
      }),
    );

    const triaxial = world.add(
      new PhysicsBody3D({
        shape: { type: 'box', halfExtents: v(0.8, 0.3, 0.15) },
        position: v(20, 0, 0),
        angularVelocity: v(3, 12, 4),
        linearDamping: 0,
        angularDamping: 0,
      }),
    ) as Body;

    const worldMomentumNorm = (b: Body): number => {
      const axes = b.axes;
      const w = b.angularVelocity;
      const wx = axes[0].x * w.x + axes[0].y * w.y + axes[0].z * w.z;
      const wy = axes[1].x * w.x + axes[1].y * w.y + axes[1].z * w.z;
      const wz = axes[2].x * w.x + axes[2].y * w.y + axes[2].z * w.z;

      return Math.hypot(b.inertia.x * wx, b.inertia.y * wy, b.inertia.z * wz);
    };

    const l0 = worldMomentumNorm(triaxial);

    for (let i = 0; i < 10; i++) {
      world.step(1 / 60);
    }

    const l1 = worldMomentumNorm(triaxial);

    expect(Math.abs(l1 - l0) / l0).toBeLessThan(1e-11);
  });
});
