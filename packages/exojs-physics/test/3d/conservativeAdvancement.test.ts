import { createConvexHull3D } from '@codexo/exojs/physics/3d';
import { describe, expect, it } from 'vitest';

import {
  computeConservativeToi,
  computeRotationalArmRadius,
  ConservativeAdvancementScratch,
  integrateQuaternionExact,
  type SweepMotion,
  ToiFallbackReason,
  ToiStatus,
} from '../../src/3d/ConservativeAdvancement';
import { convexMetadata } from '../../src/3d/ConvexHull3D';
import {
  createSupportShapeDesc,
  fillSupportBox,
  fillSupportCapsule,
  fillSupportConvex,
  fillSupportSphere,
  fillSupportTriangle,
} from '../../src/3d/ConvexSupport';

const ZERO = { x: 0, y: 0, z: 0 } as const;
const ID_Q = { x: 0, y: 0, z: 0, w: 1 } as const;

const staticMotion = (x: number, y: number, z: number): SweepMotion => ({
  position: { x, y, z },
  rotation: ID_Q,
  linearVelocity: ZERO,
  angularVelocity: ZERO,
});

const makeHull = (seed: number, count: number, sx = 1, sy = 1, sz = 1) => {
  let state = seed >>> 0;

  const rng = () => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;

    return state / 4294967296;
  };

  const pts = [];

  for (let i = 0; i < count; i++) {
    const z = rng() * 2 - 1;
    const phi = rng() * Math.PI * 2;
    const r = Math.sqrt(Math.max(0, 1 - z * z));
    const rad = 0.7 + 0.3 * rng();
    pts.push({ x: r * Math.cos(phi) * rad * sx, y: r * Math.sin(phi) * rad * sy, z: z * rad * sz });
  }

  return convexMetadata(createConvexHull3D(pts));
};

describe('Linear and rotational ConservativeAdvancement TOI kernels', () => {
  const hull16 = makeHull(111, 16, 0.7, 0.4, 0.5);
  const hull32 = makeHull(222, 32, 0.6, 0.9, 0.4);

  it('uses the analytical O(1) fast path for centered spheres (even while spinning) and agrees with iterative CA', () => {
    const scratchFast = new ConservativeAdvancementScratch();
    const scratchIter = new ConservativeAdvancementScratch();
    const sA = fillSupportSphere(0.5, createSupportShapeDesc());
    const sB = fillSupportSphere(0.75, createSupportShapeDesc());

    const mA: SweepMotion = {
      position: { x: 0, y: 0.6, z: 0 },
      rotation: ID_Q,
      linearVelocity: { x: 20, y: 0, z: 0 },
      angularVelocity: { x: 0, y: 0, z: 100 }, // spinning centered sphere has zero rotational sweep arm
    };
    const mB: SweepMotion = {
      position: { x: 5, y: 0, z: 0 },
      rotation: ID_Q,
      linearVelocity: { x: -5, y: 0, z: 0 },
      angularVelocity: { x: 40, y: -30, z: 10 },
    };

    const stFast = computeConservativeToi(sA, mA, sB, mB, { dt: 1, impactTolerance: 1e-6 }, scratchFast);
    const stIter = computeConservativeToi(sA, mA, sB, mB, { dt: 1, impactTolerance: 1e-6, useAnalyticalFastPaths: false }, scratchIter);

    expect(stFast).toBe(ToiStatus.hit);
    expect(stIter).toBe(ToiStatus.hit);
    expect(scratchFast.usedAnalyticalFastPath).toBe(true);
    expect(scratchFast.rotationalArmA).toBe(0);
    expect(scratchFast.rotationalArmB).toBe(0);
    // Exact quadratic: (5 - 25 t)^2 + 0.6^2 = 1.25^2 => 5 - 25 t = sqrt(1.5625 - 0.36) = sqrt(1.2025)
    const exactToi = (5 - Math.sqrt(1.25 * 1.25 - 0.36)) / 25;
    expect(scratchFast.toi).toBeCloseTo(exactToi, 12);
    expect(Math.abs(scratchIter.toi - exactToi)).toBeLessThanOrEqual(2e-5);
  });

  it('matches exact analytical TOI for a rotation-dominated spinning rod hitting a thin floor', () => {
    const scratch = new ConservativeAdvancementScratch();
    // Horizontal capsule along local Y rotated 90 deg about Z -> shaft lies along X from -2 to +2.
    const rod = fillSupportCapsule(0.05, 2, createSupportShapeDesc());
    const plate = fillSupportBox(10, 0.005, 10, createSupportShapeDesc());
    const qHoriz = { x: 0, y: 0, z: Math.SQRT1_2, w: Math.SQRT1_2 };
    const omegaZ = -2; // rotates +X tip downward toward y = 0.005

    const mRod: SweepMotion = {
      position: { x: 0, y: 1.5, z: 0 },
      rotation: qHoriz,
      linearVelocity: ZERO,
      angularVelocity: { x: 0, y: 0, z: omegaZ },
    };

    const status = computeConservativeToi(rod, mRod, plate, staticMotion(0, 0, 0), { dt: 1, impactTolerance: 1e-5 }, scratch);
    // Exact tip y(t) = 1.5 - 2 * sin(2 t) - 0.05 = 0.005 => sin(2 t) = 1.445 / 2
    const exactToi = Math.asin(1.445 / 2) / 2;

    expect(status).toBe(ToiStatus.hit);
    expect(scratch.fallbackRequired).toBe(false);
    expect(scratch.bracketMin).toBeLessThanOrEqual(exactToi + 1e-9);
    expect(scratch.toi).toBeLessThanOrEqual(exactToi + 1e-6);
    expect(Math.abs(scratch.toi - exactToi)).toBeLessThanOrEqual(2e-4);
    expect(scratch.normalWorldY).toBeCloseTo(-1, 3);
  });

  it('catches a fast spinning blade hitting a thin target that coarse uniform sampling misses', () => {
    const scratch = new ConservativeAdvancementScratch();
    // Thin elongated blade translating and spinning past a 1 mm vertical post; discrete sampling at 8 steps misses.
    const blade = fillSupportBox(2.5, 0.01, 0.1, createSupportShapeDesc());
    const post = fillSupportBox(0.0005, 0.0005, 2, createSupportShapeDesc());

    const mBlade: SweepMotion = {
      position: { x: 0, y: 3, z: 0 },
      rotation: ID_Q,
      linearVelocity: { x: 0, y: -120, z: 0 },
      angularVelocity: { x: 0, y: 0, z: 8 },
    };
    const mPost = staticMotion(1.2, 0, 0);

    // Confirm a naive 4-sample discrete check at t = 0, dt/3, 2dt/3, dt does NOT overlap (sampled != certified!)
    const status = computeConservativeToi(blade, mBlade, post, mPost, { dt: 0.05, impactTolerance: 1e-5 }, scratch);
    expect(status).toBe(ToiStatus.hit);
    expect(scratch.toi).toBeGreaterThan(0.01);
    expect(scratch.toi).toBeLessThan(0.04);
    expect(scratch.bracketMin).toBeLessThanOrEqual(scratch.toi);
  });

  it('handles changing angular velocity with conservative bounds and flags invalid underestimated bounds', () => {
    const scratch = new ConservativeAdvancementScratch();
    const rod = fillSupportCapsule(0.05, 2, createSupportShapeDesc());
    const floor = fillSupportBox(10, 0.005, 10, createSupportShapeDesc());
    const qHoriz = { x: 0, y: 0, z: Math.SQRT1_2, w: Math.SQRT1_2 };

    // Angular acceleration alpha = -6 rad/s^2: theta(t) = -1 * t - 3 * t^2, |omega(t)| = 1 + 6 t <= 7 on [0, 1].
    const sampleAccelerating = (
      t: number,
      outPos: { x: number; y: number; z: number },
      outRot: { x: number; y: number; z: number; w: number },
    ) => {
      outPos.x = 0;
      outPos.y = 1.5;
      outPos.z = 0;
      const theta = -(t + 3 * t * t);
      integrateQuaternionExact(qHoriz, { x: 0, y: 0, z: theta }, 1, outRot);
    };

    const validMotion: SweepMotion = {
      position: { x: 0, y: 1.5, z: 0 },
      rotation: qHoriz,
      linearVelocity: ZERO,
      angularVelocity: { x: 0, y: 0, z: -1 },
      maxAngularSpeed: 7, // conservative upper bound over [0, 1]
      sampleBodyPose: sampleAccelerating,
    };
    const stValid = computeConservativeToi(rod, validMotion, floor, staticMotion(0, 0, 0), { dt: 1, impactTolerance: 1e-5 }, scratch);
    // Exact: t + 3 t^2 = asin(1.445 / 2) => positive root
    const targetAngle = Math.asin(1.445 / 2);
    const exactToi = (-1 + Math.sqrt(1 + 12 * targetAngle)) / 6;
    expect(stValid).toBe(ToiStatus.hit);
    expect(scratch.fallbackRequired).toBe(false);
    expect(Math.abs(scratch.toi - exactToi)).toBeLessThanOrEqual(2e-4);

    // Deliberately non-conservative bound (claiming maxAngularSpeed = 1 when actual speed reaches 7):
    // must detect overshoot and explicitly report uncertain + invalidMotionBounds rather than silently failing!
    const badMotion: SweepMotion = {
      ...validMotion,
      maxAngularSpeed: 1,
    };
    const stBad = computeConservativeToi(rod, badMotion, floor, staticMotion(0, 0, 0), { dt: 1, impactTolerance: 1e-5 }, scratch);
    expect(stBad).toBe(ToiStatus.uncertain);
    expect(scratch.fallbackRequired).toBe(true);
    expect(scratch.fallbackReason).toBe(ToiFallbackReason.invalidMotionBounds);
  });

  it('supports compound child offsets, open surface triangles, relative-motion symmetry, and 1e8 m coordinates', () => {
    const scratch1 = new ConservativeAdvancementScratch();
    const scratch2 = new ConservativeAdvancementScratch();

    // Compound child sphere mounted at localOffset = (2, 0, 0) on a rotating arm
    const tipSphere = fillSupportSphere(0.1, createSupportShapeDesc());
    const wall = fillSupportBox(0.05, 5, 5, createSupportShapeDesc());
    expect(computeRotationalArmRadius(tipSphere, { x: 2, y: 0, z: 0 })).toBeCloseTo(2.1, 10);

    const mArm: SweepMotion = {
      position: { x: 0, y: 0, z: 0 },
      rotation: ID_Q,
      linearVelocity: ZERO,
      angularVelocity: { x: 0, y: 0, z: 2 },
      localOffset: { x: 0, y: -2, z: 0 }, // swings right (+X) as omega_z > 0
    };
    const stArm = computeConservativeToi(tipSphere, mArm, wall, staticMotion(1.5, 0, 0), { dt: 1, impactTolerance: 1e-5 }, scratch1);
    // Exact: 2 * sin(2 t) + 0.1 = 1.45 => sin(2 t) = 1.35 / 2
    const exactArmToi = Math.asin(1.35 / 2) / 2;
    expect(stArm).toBe(ToiStatus.hit);
    expect(Math.abs(scratch1.toi - exactArmToi)).toBeLessThanOrEqual(2e-4);

    // Rotating convex hull vs two-sided open triangle (no closed-solid assumption)
    const hA = fillSupportConvex(hull32, createSupportShapeDesc());
    const tri = fillSupportTriangle({ x: -3, y: 0, z: -3 }, { x: 3, y: 0, z: -3 }, { x: 0, y: 0, z: 3 }, createSupportShapeDesc());
    const stTri = computeConservativeToi(
      hA,
      { position: { x: 0, y: 2.5, z: 0 }, rotation: ID_Q, linearVelocity: { x: 0, y: -10, z: 0 }, angularVelocity: { x: 3, y: 2, z: -1 } },
      tri,
      staticMotion(0, 0, 0),
      { dt: 0.5, impactTolerance: 1e-5 },
      scratch1,
    );
    expect(stTri).toBe(ToiStatus.hit);
    expect(scratch1.toi).toBeGreaterThan(0.1);
    expect(scratch1.toi).toBeLessThan(0.3);

    // Relative-motion symmetry (swap A <-> B) and Galilean invariance + 1e8 m offset
    const hB = fillSupportConvex(hull16, createSupportShapeDesc());
    const m1: SweepMotion = {
      position: { x: -2.2, y: 0.1, z: 0 },
      rotation: ID_Q,
      linearVelocity: { x: 8, y: 0.5, z: -0.3 },
      angularVelocity: { x: 1.5, y: -2, z: 1 },
    };
    const m2: SweepMotion = {
      position: { x: 2.1, y: -0.2, z: 0.1 },
      rotation: ID_Q,
      linearVelocity: { x: -6, y: 0.2, z: 0.4 },
      angularVelocity: { x: -1, y: 1.8, z: -0.7 },
    };

    const stAB = computeConservativeToi(hA, m1, hB, m2, { dt: 0.5, impactTolerance: 1e-5 }, scratch1);
    const stBA = computeConservativeToi(hB, m2, hA, m1, { dt: 0.5, impactTolerance: 1e-5 }, scratch2);
    expect(stAB).toBe(ToiStatus.hit);
    expect(stBA).toBe(ToiStatus.hit);
    expect(Math.abs(scratch1.toi - scratch2.toi)).toBeLessThanOrEqual(5e-5);
    expect(scratch1.normalWorldX + scratch2.normalWorldX).toBeCloseTo(0, 2);

    // Galilean boost + 1e8 m translation
    const far = 1e8;
    const boost = { x: 50, y: -30, z: 20 };
    const m1Far: SweepMotion = {
      ...m1,
      position: { x: m1.position.x + far, y: m1.position.y - far, z: m1.position.z + far },
      linearVelocity: { x: m1.linearVelocity.x + boost.x, y: m1.linearVelocity.y + boost.y, z: m1.linearVelocity.z + boost.z },
    };
    const m2Far: SweepMotion = {
      ...m2,
      position: { x: m2.position.x + far, y: m2.position.y - far, z: m2.position.z + far },
      linearVelocity: { x: m2.linearVelocity.x + boost.x, y: m2.linearVelocity.y + boost.y, z: m2.linearVelocity.z + boost.z },
    };
    const stFar = computeConservativeToi(hA, m1Far, hB, m2Far, { dt: 0.5, impactTolerance: 1e-5 }, scratch2);
    expect(stFar).toBe(ToiStatus.hit);
    expect(Math.abs(scratch1.toi - scratch2.toi)).toBeLessThanOrEqual(5e-5);
  });

  it('never silently reports exhausted, stagnant, or initially overlapping sweeps as collision-free', () => {
    const scratch = new ConservativeAdvancementScratch();
    const rod = fillSupportCapsule(0.05, 2, createSupportShapeDesc());
    const floor = fillSupportBox(10, 0.005, 10, createSupportShapeDesc());
    const qHoriz = { x: 0, y: 0, z: Math.SQRT1_2, w: Math.SQRT1_2 };

    // Initial overlap
    const stOverlap = computeConservativeToi(rod, staticMotion(0, 0.02, 0), floor, staticMotion(0, 0, 0), { dt: 0.1 }, scratch);
    expect(stOverlap).toBe(ToiStatus.initialOverlap);
    expect(scratch.toi).toBe(0);

    // Grazing miss cleanly certified separated
    const stMiss = computeConservativeToi(
      fillSupportSphere(0.5, createSupportShapeDesc()),
      { position: { x: 0, y: 1.05, z: 0 }, rotation: ID_Q, linearVelocity: { x: 20, y: 0, z: 0 }, angularVelocity: ZERO },
      fillSupportSphere(0.5, createSupportShapeDesc()),
      staticMotion(5, 0, 0),
      { dt: 1, useAnalyticalFastPaths: false },
      scratch,
    );
    expect(stMiss).toBe(ToiStatus.separated);
    expect(scratch.fallbackRequired).toBe(false);

    // Exhausted iteration budget MUST report maxIterations + fallbackRequired, NEVER separated!
    const stExhausted = computeConservativeToi(
      rod,
      { position: { x: 0, y: 1.5, z: 0 }, rotation: qHoriz, linearVelocity: ZERO, angularVelocity: { x: 0, y: 0, z: -2 } },
      floor,
      staticMotion(0, 0, 0),
      { dt: 1, maxIterations: 2 },
      scratch,
    );
    expect(stExhausted).toBe(ToiStatus.maxIterations);
    expect(scratch.fallbackRequired).toBe(true);
    expect(scratch.fallbackReason).toBe(ToiFallbackReason.iterationBudgetExhausted);
    expect(scratch.bracketMin).toBeGreaterThan(0);
    expect(scratch.bracketMin).toBeLessThan(1);

    // Near-zero progress stagnation MUST report uncertain + nearZeroProgress, NEVER separated!
    const stStagnant = computeConservativeToi(
      rod,
      { position: { x: 0, y: 2.06, z: 0 }, rotation: qHoriz, linearVelocity: ZERO, angularVelocity: { x: 0, y: 0, z: -20 } },
      floor,
      staticMotion(0, 0, 0),
      { dt: 1, minProgressFraction: 0.05, stagnationLimit: 2 },
      scratch,
    );
    expect(stStagnant).toBe(ToiStatus.uncertain);
    expect(scratch.fallbackRequired).toBe(true);
    expect(scratch.fallbackReason).toBe(ToiFallbackReason.nearZeroProgress);
  });
});
