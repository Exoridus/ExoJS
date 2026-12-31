import { createConvexHull3D, createHeightfield3D, createTriangleMesh3D, PhysicsBody3D, PhysicsWorld3D } from '@codexo/exojs/physics/3d';
import { describe, expect, it } from 'vitest';

import { Body } from '../../../../src/physics/3d/Body';
import { computeConvexDistance } from '../../../../src/physics/3d/ConvexDistance';
import { convexMetadata } from '../../../../src/physics/3d/ConvexHull3D';
import {
  ConvexDistanceScratch,
  createSupportShapeDesc,
  DistanceStatus,
  fillSupportBox,
  fillSupportCapsule,
  fillSupportConvex,
  fillSupportSphere,
  type SupportShapeDesc,
} from '../../../../src/physics/3d/ConvexSupport';
import { separatedDuringTranslation } from '../../../../src/physics/3d/HybridCcdBounds';
import { Vec } from '../../../../src/physics/3d/math';
import { ShapeCast } from '../../../../src/physics/3d/ShapeCast';
import { box, capsule, sphere, turnZ, v } from './fixtures';

interface Vec3 {
  x: number;
  y: number;
  z: number;
}

interface Quat {
  x: number;
  y: number;
  z: number;
  w: number;
}

const IDENTITY_Q: Quat = { x: 0, y: 0, z: 0, w: 1 };

const makeRng = (seed: number) => {
  let state = seed >>> 0;

  return (): number => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;

    return state / 4294967296;
  };
};

const randQuat = (rng: () => number): Quat => {
  const u1 = rng();
  const u2 = rng() * Math.PI * 2;
  const u3 = rng() * Math.PI * 2;
  const r1 = Math.sqrt(1 - u1);
  const r2 = Math.sqrt(u1);

  return { x: r1 * Math.sin(u2), y: r1 * Math.cos(u2), z: r2 * Math.sin(u3), w: r2 * Math.cos(u3) };
};

const makeRandomHull = (seed: number, count: number, sx = 1, sy = 1, sz = 1) => {
  const rng = makeRng(seed);
  const pts: Vec3[] = [];

  for (let i = 0; i < count; i++) {
    const z = rng() * 2 - 1;
    const phi = rng() * Math.PI * 2;
    const r = Math.sqrt(Math.max(0, 1 - z * z));
    const rad = 0.65 + 0.35 * rng();
    pts.push({ x: r * Math.cos(phi) * rad * sx, y: r * Math.sin(phi) * rad * sy, z: z * rad * sz });
  }

  return createConvexHull3D(pts);
};

/**
 * Independent 1D convex distance minimization oracle for fixed-orientation translation.
 * Since d(t) is convex in t for two convex solids under pure translation, golden-section search
 * finds the unique global minimum on [0, 1], then bisection locates the exact first root.
 */
const oracleLinearToi = (
  a: SupportShapeDesc,
  pA0: Vec3,
  qA: Quat,
  delta: Vec3,
  b: SupportShapeDesc,
  pB: Vec3,
  qB: Quat,
  scratch: ConvexDistanceScratch,
): { hit: boolean; fraction: number; minDistance: number } => {
  const evalDist = (t: number): number => {
    const st = computeConvexDistance(a, { x: pA0.x + delta.x * t, y: pA0.y + delta.y * t, z: pA0.z + delta.z * t }, qA, b, pB, qB, scratch);

    return st === DistanceStatus.overlapping ? 0 : scratch.distance;
  };

  if (evalDist(0) <= 1e-12) {
    return { hit: true, fraction: 0, minDistance: 0 };
  }

  let lo = 0;
  let hi = 1;
  const invPhi = (Math.sqrt(5) - 1) * 0.5;
  let c = hi - invPhi * (hi - lo);
  let d = lo + invPhi * (hi - lo);
  let fc = evalDist(c);
  let fd = evalDist(d);

  for (let i = 0; i < 65; i++) {
    if (fc <= fd) {
      hi = d;
      d = c;
      fd = fc;
      c = hi - invPhi * (hi - lo);
      fc = evalDist(c);
    } else {
      lo = c;
      c = d;
      fc = fd;
      d = lo + invPhi * (hi - lo);
      fd = evalDist(d);
    }
  }

  const tMin = 0.5 * (lo + hi);
  const dMin = evalDist(tMin);

  if (dMin > 1e-10) {
    return { hit: false, fraction: 1, minDistance: dMin };
  }

  let bLo = 0;
  let bHi = tMin;

  for (let i = 0; i < 60; i++) {
    const mid = 0.5 * (bLo + bHi);

    if (evalDist(mid) > 1e-11) {
      bLo = mid;
    } else {
      bHi = mid;
    }
  }

  return { hit: true, fraction: bHi, minDistance: 0 };
};

describe('Production local-space ShapeCast qualification', () => {
  it('only skips full casts when the current primitive supports exclude the entire translation', () => {
    const rng = makeRng(2439);
    const cast = new ShapeCast();
    const n = new Vec();
    const shapes = [sphere(), capsule(), box(0.08, 0.8, 0.2)];
    let skips = 0;

    for (let i = 0; i < 600; i++) {
      const base = i % 2 ? 1e6 : 0;
      const a = new Body({ shape: shapes[i % 3]!, position: v(base), rotation: randQuat(rng) });
      const b = new Body({
        shape: shapes[Math.floor(i / 3) % 3]!,
        position: v(base + rng() * 1.5, rng() - 0.5, rng() - 0.5),
        rotation: randQuat(rng),
      });
      const d = new Vec(rng() - 0.5, rng() - 0.5, rng() - 0.5);

      if (separatedDuringTranslation(a, b, n, d)) {
        skips++;
        cast.begin(a, d);
        cast.test(a, b, b, true);
        expect(cast.take()).toBeNull();
      }
    }

    expect(skips).toBeGreaterThan(50);
    const a = new Body({ shape: sphere() });
    const b = new Body({ shape: sphere(), position: v(1) });
    expect(separatedDuringTranslation(a, b, n, new Vec(-0.001))).toBe(false);
    expect(separatedDuringTranslation(a, b, n, new Vec(0.001))).toBe(false);
    b.teleport(v(1.0001));
    expect(separatedDuringTranslation(a, b, n, new Vec(0.001))).toBe(false);
    expect(separatedDuringTranslation(a, b, n, new Vec(-0.001))).toBe(true);
  });

  const hull16 = makeRandomHull(1337, 16, 0.7, 0.5, 0.6);
  const hull32 = makeRandomHull(4242, 32, 0.6, 0.8, 0.5);
  const thinPlate = makeRandomHull(777, 12, 2, 0.001, 2);

  it('agrees with an independent convex-distance bisection oracle across 160 randomized solid casts', () => {
    const rng = makeRng(20260501);
    const scratch = new ConvexDistanceScratch();
    const shapes = [
      { shape: sphere(0.4), fill: (dst: SupportShapeDesc) => fillSupportSphere(0.4, dst) },
      { shape: capsule(0.25, 0.55), fill: (dst: SupportShapeDesc) => fillSupportCapsule(0.25, 0.55, dst) },
      { shape: box(0.6, 0.35, 0.45), fill: (dst: SupportShapeDesc) => fillSupportBox(0.6, 0.35, 0.45, dst) },
      { shape: hull16, fill: (dst: SupportShapeDesc) => fillSupportConvex(convexMetadata(hull16), dst) },
      { shape: hull32, fill: (dst: SupportShapeDesc) => fillSupportConvex(convexMetadata(hull32), dst) },
    ];

    let hits = 0;
    let misses = 0;

    for (let trial = 0; trial < 160; trial++) {
      const aSpec = shapes[trial % shapes.length]!;
      const bSpec = shapes[(trial * 3 + 2) % shapes.length]!;
      const qA = randQuat(rng);
      const qB = randQuat(rng);
      const pB = v((rng() - 0.5) * 2, (rng() - 0.5) * 2, (rng() - 0.5) * 2);
      const aimOffset = v((rng() - 0.5) * 2.2, (rng() - 0.5) * 2.2, (rng() - 0.5) * 2.2);
      const startOffset = v((rng() - 0.5) * 6, (rng() - 0.5) * 6, (rng() - 0.5) * 6);
      const pA0 = v(pB.x + startOffset.x, pB.y + startOffset.y, pB.z + startOffset.z);
      const delta = v(pB.x + aimOffset.x - pA0.x, pB.y + aimOffset.y - pA0.y, pB.z + aimOffset.z - pA0.z);

      const world = new PhysicsWorld3D();
      world.add(new PhysicsBody3D({ type: 'static', shape: bSpec.shape, position: pB, rotation: qB }));
      const actual = world.castShape({ shape: aSpec.shape, position: pA0, rotation: qA }, delta);

      const descA = aSpec.fill(createSupportShapeDesc());
      const descB = bSpec.fill(createSupportShapeDesc());
      const oracle = oracleLinearToi(descA, pA0, qA, delta, descB, pB, qB, scratch);

      // Ignore razor-thin near-grazing band (within 1e-5 m of tangency) where discrete tolerances differ.
      if (!oracle.hit && oracle.minDistance < 1e-4) {
        continue;
      }

      expect(actual !== null, `trial=${trial} minDist=${oracle.minDistance}`).toBe(oracle.hit);

      if (actual && oracle.hit) {
        hits++;
        expect(Math.abs(actual.fraction - oracle.fraction), `trial=${trial}`).toBeLessThanOrEqual(2e-5);
        expect(Math.hypot(actual.normal.x, actual.normal.y, actual.normal.z)).toBeCloseTo(1, 7);

        if (actual.fraction > 0) {
          expect(actual.depth).toBe(0);
          expect(actual.normal.x * delta.x + actual.normal.y * delta.y + actual.normal.z * delta.z).toBeLessThanOrEqual(1e-6);
        } else {
          expect(actual.depth).toBeGreaterThanOrEqual(0);
        }
      } else {
        misses++;
      }
    }

    expect(hits).toBeGreaterThan(70);
    expect(misses).toBeGreaterThan(20);
  });

  it('preserves precision at 1e8 m world translations, thin plates, initial overlap, and determinism', () => {
    const far = 1e8;
    const world = new PhysicsWorld3D();
    world.add(new PhysicsBody3D({ type: 'static', shape: thinPlate, position: v(far, far, far) }));

    const query = { shape: hull32, position: v(far, far + 3, far), rotation: turnZ(0.35) };
    const delta = v(0, -6, 0);
    const h1 = world.castShape(query, delta)!;
    const h2 = world.castShape(query, delta)!;
    expect(h1).not.toBeNull();
    expect(h1.fraction).toBe(h2.fraction);
    expect(h1.normal).toEqual(h2.normal);
    expect(h1.point).toEqual(h2.point);
    expect(h1.normal.y).toBeCloseTo(1, 6);

    // Compare against the exact same configuration at the origin
    const originWorld = new PhysicsWorld3D();
    originWorld.add(new PhysicsBody3D({ type: 'static', shape: thinPlate, position: v(0, 0, 0) }));
    const hOrigin = originWorld.castShape({ shape: hull32, position: v(0, 3, 0), rotation: turnZ(0.35) }, delta)!;
    expect(Math.abs(h1.fraction - hOrigin.fraction)).toBeLessThanOrEqual(1e-7);

    // Initial convex-convex overlap reports fraction 0 and positive depth; ignoreSeparating skips leaving start.
    const ovWorld = new PhysicsWorld3D();
    ovWorld.add(new PhysicsBody3D({ type: 'static', shape: hull16, position: v(0, 0, 0) }));
    const ov = ovWorld.castShape({ shape: hull32, position: v(0.2, 0, 0) }, v(-1, 0, 0))!;
    expect(ov.fraction).toBe(0);
    expect(ov.depth).toBeGreaterThan(0);

    // Touching start moving away with ignoreSeparating returns null
    const touchWorld = new PhysicsWorld3D();
    touchWorld.add(new PhysicsBody3D({ type: 'static', shape: box(1, 1, 1), position: v(0, 0, 0) }));
    expect(touchWorld.castShape({ shape: box(1, 1, 1), position: v(2, 0, 0) }, v(1, 0, 0), { ignoreSeparating: true })).toBeNull();
    expect(touchWorld.castShape({ shape: box(1, 1, 1), position: v(2, 0, 0) }, v(-1, 0, 0), { ignoreSeparating: true })?.fraction).toBe(0);
  });

  it('handles convex casts against multi-triangle meshes, heightfields, and compound colliders without seam catches', () => {
    const world = new PhysicsWorld3D();
    const mesh = createTriangleMesh3D({
      vertices: [-4, 0, -4, 0, 0, -4, 4, 0, -4, -4, 0, 4, 0, 0, 4, 4, 0, 4],
      indices: [0, 3, 1, 1, 3, 4, 1, 4, 2, 2, 4, 5],
    });
    const hf = createHeightfield3D({
      columns: 5,
      rows: 5,
      heights: new Float64Array(25).fill(0),
    });
    const meshBody = world.add(new PhysicsBody3D({ type: 'static', shape: mesh }));
    const hfBody = world.add(new PhysicsBody3D({ type: 'static', shape: hf, position: v(10, 0, -2) }));
    const compound = world.add(new PhysicsBody3D({ type: 'static', shape: box(0.5, 0.5, 0.5), position: v(-10, 0, 0) }));
    const child = compound.addCollider({ shape: hull16, offset: v(0, 2, 0) });

    // Convex hull sweeping vertically onto internal mesh seam (x = 0)
    const hitMesh = world.castShape({ shape: hull32, position: v(0, 3, 0), rotation: IDENTITY_Q }, v(0, -6, 0))!;
    expect(hitMesh.body).toBe(meshBody);
    expect(hitMesh.normal.y).toBeCloseTo(1, 6);
    expect(hitMesh.point.y).toBeCloseTo(0, 5);

    // Grazing horizontal sweep right above the internal mesh seam must not snag on the seam edge
    const hoverY = Math.abs(hitMesh.fraction * 6 - 3) + 0.05;
    expect(world.castShape({ shape: hull32, position: v(-2, hoverY, 0) }, v(4, 0, 0))).toBeNull();

    // Convex hull sweeping onto heightfield
    const hitHf = world.castShape({ shape: hull16, position: v(12, 3, 0) }, v(0, -6, 0))!;
    expect(hitHf.body).toBe(hfBody);
    expect(hitHf.normal.y).toBeCloseTo(1, 6);

    // Compound child collider identity
    const hitChild = world.castShape({ shape: sphere(0.25), position: v(-10, 5, 0) }, v(0, -5, 0))!;
    expect(hitChild.body).toBe(compound);
    expect(hitChild.collider).toBe(child);
  });

  it('recovers exact impacts on extreme oblique grazing convex sweeps without silently dropping hits', () => {
    const world = new PhysicsWorld3D();
    // Long thin ramp grazed at a shallow angle by a 32-vertex hull (stresses CA step count & lower-bound certification).
    world.add(new PhysicsBody3D({ type: 'static', shape: box(20, 0.01, 4), position: v(0, 0, 0), rotation: turnZ(0.02) }));
    const query = { shape: hull32, position: v(-12, 1.5, 0), rotation: turnZ(-0.01) };
    const delta = v(24, -1.6, 0);
    const hit = world.castShape(query, delta)!;

    expect(hit).not.toBeNull();
    expect(hit.fraction).toBeGreaterThan(0);
    expect(hit.fraction).toBeLessThan(1);
    expect(Math.hypot(hit.normal.x, hit.normal.y, hit.normal.z)).toBeCloseTo(1, 7);

    // Cross-check against independent exact distance bisection oracle
    const scratch = new ConvexDistanceScratch();
    const oracle = oracleLinearToi(
      fillSupportConvex(convexMetadata(hull32), createSupportShapeDesc()),
      query.position,
      query.rotation,
      delta,
      fillSupportBox(20, 0.01, 4, createSupportShapeDesc()),
      v(0, 0, 0),
      turnZ(0.02),
      scratch,
    );
    expect(oracle.hit).toBe(true);
    expect(Math.abs(hit.fraction - oracle.fraction)).toBeLessThanOrEqual(2e-5);
  });
});
