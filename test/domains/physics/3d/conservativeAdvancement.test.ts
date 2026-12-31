import { createConvexHull3D } from '@codexo/exojs/physics/3d';
import { describe, expect, it } from 'vitest';

import {
  computeConservativeToi,
  computeRotationalArmRadius,
  ConservativeAdvancementScratch,
  integrateQuaternionExact,
  type SweepMotion,
  ToiFallbackReason,
  ToiResultKind,
  ToiStatus,
} from '../../../../src/physics/3d/conservativeAdvancement';
import { convexMetadata } from '../../../../src/physics/3d/ConvexHull3D';
import {
  createSupportShapeDesc,
  fillSupportBox,
  fillSupportCapsule,
  fillSupportConvex,
  fillSupportSphere,
  fillSupportTriangle,
} from '../../../../src/physics/3d/convexSupport';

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

  it('distinguishes exact analytical impact brackets from tolerance-based iterative proximity', () => {
    const scratchFast = new ConservativeAdvancementScratch();
    const scratchIter = new ConservativeAdvancementScratch();
    const sA = fillSupportSphere(0.5, createSupportShapeDesc());
    const sB = fillSupportSphere(0.75, createSupportShapeDesc());

    const mA: SweepMotion = {
      position: { x: 0, y: 0.6, z: 0 },
      rotation: ID_Q,
      linearVelocity: { x: 20, y: 0, z: 0 },
      angularVelocity: { x: 0, y: 0, z: 100 },
    };
    const mB: SweepMotion = {
      position: { x: 5, y: 0, z: 0 },
      rotation: ID_Q,
      linearVelocity: { x: -5, y: 0, z: 0 },
      angularVelocity: { x: 40, y: -30, z: 10 },
    };

    const stFast = computeConservativeToi(sA, mA, sB, mB, { dt: 1, impactTolerance: 1e-6 }, scratchFast);
    const stIter = computeConservativeToi(sA, mA, sB, mB, { dt: 1, impactTolerance: 1e-6, useAnalyticalFastPaths: false }, scratchIter);

    const exactToi = (5 - Math.sqrt(1.25 * 1.25 - 0.36)) / 25;

    // Analytical root certifies an exact impact bracket.
    expect(stFast).toBe(ToiStatus.hit);
    expect(scratchFast.resultKind).toBe(ToiResultKind.exactImpact);
    expect(scratchFast.hasExactImpactBracket).toBe(true);
    expect(scratchFast.bracketValid).toBe(true);
    expect(scratchFast.usedAnalyticalFastPath).toBe(true);
    expect(scratchFast.rotationalArmA).toBe(0);
    expect(scratchFast.rotationalArmB).toBe(0);
    expect(scratchFast.toi).toBeCloseTo(exactToi, 12);
    expect(scratchFast.bracketMax).toBeCloseTo(exactToi, 12);

    // Iterative CA stopping at gap <= impactTolerance reports toleranceProximity (no false exact bracket).
    expect(stIter).toBe(ToiStatus.proximity);
    expect(scratchIter.resultKind).toBe(ToiResultKind.toleranceProximity);
    expect(scratchIter.hasExactImpactBracket).toBe(false);
    expect(Number.isNaN(scratchIter.bracketMax)).toBe(true);
    expect(scratchIter.safeLowerBound).toBeLessThanOrEqual(exactToi + 1e-12);
    expect(Math.abs(scratchIter.toi - exactToi)).toBeLessThanOrEqual(2e-5);
  });

  it('matches exact analytical TOI for a rotation-dominated spinning rod hitting a thin floor', () => {
    const scratch = new ConservativeAdvancementScratch();
    const rod = fillSupportCapsule(0.05, 2, createSupportShapeDesc());
    const plate = fillSupportBox(10, 0.005, 10, createSupportShapeDesc());
    const qHoriz = { x: 0, y: 0, z: Math.SQRT1_2, w: Math.SQRT1_2 };

    const mRod: SweepMotion = {
      position: { x: 0, y: 1.5, z: 0 },
      rotation: qHoriz,
      linearVelocity: ZERO,
      angularVelocity: { x: 0, y: 0, z: -2 },
    };

    const status = computeConservativeToi(rod, mRod, plate, staticMotion(0, 0, 0), { dt: 1, impactTolerance: 1e-5 }, scratch);
    const exactToi = Math.asin(1.445 / 2) / 2;

    expect(status === ToiStatus.proximity || status === ToiStatus.hit).toBe(true);
    expect(scratch.fallbackRequired).toBe(false);
    expect(scratch.bracketValid).toBe(true);
    expect(scratch.safeLowerBound).toBeLessThanOrEqual(exactToi + 1e-9);
    expect(Math.abs(scratch.toi - exactToi)).toBeLessThanOrEqual(2e-4);
    expect(scratch.normalWorldY).toBeCloseTo(-1, 3);
  });

  it('catches a fast spinning blade hitting a thin target that coarse uniform sampling misses', () => {
    const scratch = new ConservativeAdvancementScratch();
    const blade = fillSupportBox(2.5, 0.01, 0.1, createSupportShapeDesc());
    const post = fillSupportBox(0.0005, 0.0005, 2, createSupportShapeDesc());

    const mBlade: SweepMotion = {
      position: { x: 0, y: 3, z: 0 },
      rotation: ID_Q,
      linearVelocity: { x: 0, y: -120, z: 0 },
      angularVelocity: { x: 0, y: 0, z: 8 },
    };
    const mPost = staticMotion(1.2, 0, 0);

    const status = computeConservativeToi(blade, mBlade, post, mPost, { dt: 0.05, impactTolerance: 1e-5 }, scratch);
    expect(status === ToiStatus.proximity || status === ToiStatus.hit).toBe(true);
    expect(scratch.toi).toBeGreaterThan(0.01);
    expect(scratch.toi).toBeLessThan(0.04);
    expect(scratch.bracketValid).toBe(true);
  });

  it('advances strictly on certified lower distance bounds even under adversarial coarse GJK tolerances', () => {
    const exactScratch = new ConservativeAdvancementScratch();
    const coarseScratch = new ConservativeAdvancementScratch();
    const hA = fillSupportConvex(hull32, createSupportShapeDesc());
    const hB = fillSupportConvex(hull16, createSupportShapeDesc());
    const mA: SweepMotion = {
      position: { x: -3, y: 0.15, z: -0.1 },
      rotation: ID_Q,
      linearVelocity: { x: 10, y: 0, z: 0 },
      angularVelocity: { x: 0.5, y: 1.2, z: -0.8 },
    };
    const mB: SweepMotion = {
      position: { x: 2.5, y: -0.1, z: 0.2 },
      rotation: ID_Q,
      linearVelocity: { x: -4, y: 0.2, z: 0 },
      angularVelocity: { x: -0.6, y: 0.9, z: 0.4 },
    };

    const stExact = computeConservativeToi(hA, mA, hB, mB, { dt: 0.5, impactTolerance: 1e-6 }, exactScratch);
    // Deliberately coarse GJK tolerance (relTol: 0.4) that causes primal witness distance to overestimate true distance.
    const stCoarse = computeConservativeToi(
      hA,
      mA,
      hB,
      mB,
      { dt: 0.5, impactTolerance: 1e-6, distanceRelTol: 0.4, maxIterations: 128 },
      coarseScratch,
    );

    expect(stExact === ToiStatus.proximity || stExact === ToiStatus.hit).toBe(true);
    expect(stCoarse === ToiStatus.proximity || stCoarse === ToiStatus.hit || stCoarse === ToiStatus.uncertain).toBe(true);
    // Because CA advances strictly on certified lower bounds, safeLowerBound must NEVER overshoot the exact TOI!
    expect(coarseScratch.safeLowerBound).toBeLessThanOrEqual(exactScratch.toi + 1e-5);

    // When integrationErrorBound exceeds current separation (> impactTol), certifiedGap === 0 -> uncertifiedDistanceBound!
    const errScratch = new ConservativeAdvancementScratch();
    const stUncert = computeConservativeToi(
      fillSupportSphere(0.5, createSupportShapeDesc()),
      {
        position: { x: 0, y: 0, z: 0 },
        rotation: ID_Q,
        linearVelocity: { x: 1, y: 0, z: 0 },
        angularVelocity: ZERO,
        integrationErrorBound: 0.05, // larger than 0.01 m gap, both > impactTol (1e-5)
      },
      fillSupportSphere(0.5, createSupportShapeDesc()),
      staticMotion(1.01, 0, 0),
      { dt: 0.1, impactTolerance: 1e-5 },
      errScratch,
    );
    expect(stUncert).toBe(ToiStatus.uncertain);
    expect(errScratch.resultKind).toBe(ToiResultKind.unresolved);
    expect(errScratch.fallbackRequired).toBe(true);
    expect(errScratch.fallbackReason).toBe(ToiFallbackReason.uncertifiedDistanceBound);
    expect(errScratch.certifiedCollisionFree).toBe(false);
    expect(errScratch.toi).toBe(0);
  });

  it('invalidates ALL prior certificates and brackets whenever motion bounds are invalid or violated at runtime', () => {
    const scratch = new ConservativeAdvancementScratch();
    const rod = fillSupportCapsule(0.05, 2, createSupportShapeDesc());
    const floor = fillSupportBox(10, 0.005, 10, createSupportShapeDesc());
    const qHoriz = { x: 0, y: 0, z: Math.SQRT1_2, w: Math.SQRT1_2 };

    // 1. Inconsistent maxAngularSpeed < ||angularVelocity|| at t = 0 fails closed immediately.
    const stInconsistent = computeConservativeToi(
      rod,
      {
        position: { x: 0, y: 1.5, z: 0 },
        rotation: qHoriz,
        linearVelocity: ZERO,
        angularVelocity: { x: 0, y: 0, z: -5 },
        maxAngularSpeed: 1,
      },
      floor,
      staticMotion(0, 0, 0),
      { dt: 1 },
      scratch,
    );
    expect(stInconsistent).toBe(ToiStatus.uncertain);
    expect(scratch.fallbackReason).toBe(ToiFallbackReason.invalidMotionBounds);
    expect(scratch.bracketValid).toBe(false);
    expect(scratch.certifiedCollisionFree).toBe(false);
    expect(scratch.safeLowerBound).toBe(0);
    expect(scratch.bracketMax).toBe(1);

    // 2. Explicit boundsValid === false (e.g. post-impulse before recomputation) fails closed immediately.
    const stStale = computeConservativeToi(
      rod,
      { position: { x: 0, y: 10, z: 0 }, rotation: ID_Q, linearVelocity: ZERO, angularVelocity: ZERO, boundsValid: false },
      floor,
      staticMotion(0, 0, 0),
      { dt: 0.5 },
      scratch,
    );
    expect(stStale).toBe(ToiStatus.uncertain);
    expect(scratch.fallbackReason).toBe(ToiFallbackReason.invalidMotionBounds);
    expect(scratch.bracketValid).toBe(false);
    expect(scratch.safeLowerBound).toBe(0);

    // 3. Valid accelerating spin converges cleanly; underestimated maxAngularSpeed invalidates ALL prior brackets.
    const sampleAccelerating = (
      t: number,
      outPos: { x: number; y: number; z: number },
      outRot: { x: number; y: number; z: number; w: number },
    ) => {
      outPos.x = 0;
      outPos.y = 1.5;
      outPos.z = 0;
      integrateQuaternionExact(qHoriz, { x: 0, y: 0, z: -(t + 3 * t * t) }, 1, outRot);
    };

    const validMotion: SweepMotion = {
      position: { x: 0, y: 1.5, z: 0 },
      rotation: qHoriz,
      linearVelocity: ZERO,
      angularVelocity: { x: 0, y: 0, z: -1 },
      maxAngularSpeed: 7,
      sampleBodyPose: sampleAccelerating,
    };
    const stValid = computeConservativeToi(rod, validMotion, floor, staticMotion(0, 0, 0), { dt: 1, impactTolerance: 1e-5 }, scratch);
    const exactToi = (-1 + Math.sqrt(1 + 12 * Math.asin(1.445 / 2))) / 6;
    expect(stValid === ToiStatus.proximity || stValid === ToiStatus.hit).toBe(true);
    expect(scratch.bracketValid).toBe(true);
    expect(Math.abs(scratch.toi - exactToi)).toBeLessThanOrEqual(2e-4);

    const stBad = computeConservativeToi(
      rod,
      { ...validMotion, maxAngularSpeed: 1 },
      floor,
      staticMotion(0, 0, 0),
      { dt: 1, impactTolerance: 1e-5 },
      scratch,
    );
    expect(stBad).toBe(ToiStatus.uncertain);
    expect(scratch.fallbackReason).toBe(ToiFallbackReason.invalidMotionBounds);
    expect(scratch.bracketValid).toBe(false);
    expect(scratch.safeLowerBound).toBe(0); // Prior advancement brackets MUST be invalidated!
    expect(scratch.bracketMax).toBe(1);

    // 4. Adversarial mid-step tunneling speed spike: behaves cleanly on [0, 0.2], then teleports completely
    //    through a thin wall to emerge separated on the other side! Runtime pose verification MUST catch it
    //    and invalidate [0, dt] rather than falsely certifying `separated`!
    const ball = fillSupportSphere(0.2, createSupportShapeDesc());
    const wall = fillSupportBox(0.01, 5, 5, createSupportShapeDesc());
    const stTunnelSpike = computeConservativeToi(
      ball,
      {
        position: { x: -2, y: 0, z: 0 },
        rotation: ID_Q,
        linearVelocity: { x: 1, y: 0, z: 0 },
        angularVelocity: ZERO,
        extraLinearSpeedBound: 0,
        sampleBodyPose: (t, outPos, outRot) => {
          outRot.x = 0;
          outRot.y = 0;
          outRot.z = 0;
          outRot.w = 1;
          // Spikes forward by +10 m after t = 0.1, tunneling cleanly past wall at x = 0!
          outPos.x = t <= 0.1 ? -2 + t : 8 + t;
          outPos.y = 0;
          outPos.z = 0;
        },
      },
      wall,
      staticMotion(0, 0, 0),
      { dt: 0.5 },
      scratch,
    );
    expect(stTunnelSpike).toBe(ToiStatus.uncertain);
    expect(scratch.fallbackReason).toBe(ToiFallbackReason.invalidMotionBounds);
    expect(scratch.certifiedCollisionFree).toBe(false);
    expect(scratch.bracketValid).toBe(false);
    expect(scratch.safeLowerBound).toBe(0);
  });

  it('supports compound child offsets, open surface triangles, relative-motion symmetry, and 1e8 m coordinates', () => {
    const scratch1 = new ConservativeAdvancementScratch();
    const scratch2 = new ConservativeAdvancementScratch();

    const tipSphere = fillSupportSphere(0.1, createSupportShapeDesc());
    const wall = fillSupportBox(0.05, 5, 5, createSupportShapeDesc());
    expect(computeRotationalArmRadius(tipSphere, { x: 2, y: 0, z: 0 })).toBeCloseTo(2.1, 10);

    const mArm: SweepMotion = {
      position: { x: 0, y: 0, z: 0 },
      rotation: ID_Q,
      linearVelocity: ZERO,
      angularVelocity: { x: 0, y: 0, z: 2 },
      localOffset: { x: 0, y: -2, z: 0 },
    };
    const stArm = computeConservativeToi(tipSphere, mArm, wall, staticMotion(1.5, 0, 0), { dt: 1, impactTolerance: 1e-5 }, scratch1);
    const exactArmToi = Math.asin(1.35 / 2) / 2;
    expect(stArm === ToiStatus.proximity || stArm === ToiStatus.hit).toBe(true);
    expect(Math.abs(scratch1.toi - exactArmToi)).toBeLessThanOrEqual(2e-4);

    // Grazing non-colliding trajectory passing at 5e-6 m clearance with impactTolerance 1e-5 m reports proximity, NOT exactImpact!
    const stGrazeProx = computeConservativeToi(
      fillSupportSphere(0.5, createSupportShapeDesc()),
      { position: { x: -2, y: 1.000005, z: 0 }, rotation: ID_Q, linearVelocity: { x: 4, y: 0, z: 0 }, angularVelocity: ZERO },
      fillSupportSphere(0.5, createSupportShapeDesc()),
      staticMotion(0, 0, 0),
      { dt: 1, impactTolerance: 1e-5, useAnalyticalFastPaths: false },
      scratch1,
    );
    expect(stGrazeProx).toBe(ToiStatus.proximity);
    expect(scratch1.resultKind).toBe(ToiResultKind.toleranceProximity);
    expect(scratch1.hasExactImpactBracket).toBe(false);
    expect(Number.isNaN(scratch1.bracketMax)).toBe(true);

    // Rotating convex hull vs open triangle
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
    expect(stTri === ToiStatus.proximity || stTri === ToiStatus.hit).toBe(true);

    // Relative-motion symmetry (swap A <-> B) + Galilean invariance + 1e8 m coordinates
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
    expect(stAB).toBe(stBA);
    expect(Math.abs(scratch1.toi - scratch2.toi)).toBeLessThanOrEqual(5e-5);
    expect(scratch1.normalWorldX + scratch2.normalWorldX).toBeCloseTo(0, 2);

    const far = 1e8;
    const boost = { x: 50, y: -30, z: 20 };
    const stFar = computeConservativeToi(
      hA,
      {
        ...m1,
        position: { x: m1.position.x + far, y: m1.position.y - far, z: m1.position.z + far },
        linearVelocity: { x: m1.linearVelocity.x + boost.x, y: m1.linearVelocity.y + boost.y, z: m1.linearVelocity.z + boost.z },
      },
      hB,
      {
        ...m2,
        position: { x: m2.position.x + far, y: m2.position.y - far, z: m2.position.z + far },
        linearVelocity: { x: m2.linearVelocity.x + boost.x, y: m2.linearVelocity.y + boost.y, z: m2.linearVelocity.z + boost.z },
      },
      { dt: 0.5, impactTolerance: 1e-5 },
      scratch2,
    );
    expect(stFar).toBe(stAB);
    expect(Math.abs(scratch1.toi - scratch2.toi)).toBeLessThanOrEqual(5e-5);
  });

  it('never silently reports exhausted, stagnant, or initially overlapping sweeps as collision-free', () => {
    const scratch = new ConservativeAdvancementScratch();
    const rod = fillSupportCapsule(0.05, 2, createSupportShapeDesc());
    const floor = fillSupportBox(10, 0.005, 10, createSupportShapeDesc());
    const qHoriz = { x: 0, y: 0, z: Math.SQRT1_2, w: Math.SQRT1_2 };

    const stOverlap = computeConservativeToi(rod, staticMotion(0, 0.02, 0), floor, staticMotion(0, 0, 0), { dt: 0.1 }, scratch);
    expect(stOverlap).toBe(ToiStatus.initialOverlap);
    expect(scratch.resultKind).toBe(ToiResultKind.initialOverlap);
    expect(scratch.hasExactImpactBracket).toBe(true);
    expect(scratch.toi).toBe(0);

    const stMiss = computeConservativeToi(
      fillSupportSphere(0.5, createSupportShapeDesc()),
      { position: { x: 0, y: 1.05, z: 0 }, rotation: ID_Q, linearVelocity: { x: 20, y: 0, z: 0 }, angularVelocity: ZERO },
      fillSupportSphere(0.5, createSupportShapeDesc()),
      staticMotion(5, 0, 0),
      { dt: 1, useAnalyticalFastPaths: false },
      scratch,
    );
    expect(stMiss).toBe(ToiStatus.separated);
    expect(scratch.resultKind).toBe(ToiResultKind.certifiedSeparated);
    expect(scratch.certifiedCollisionFree).toBe(true);
    expect(scratch.fallbackRequired).toBe(false);

    const stExhausted = computeConservativeToi(
      rod,
      { position: { x: 0, y: 1.5, z: 0 }, rotation: qHoriz, linearVelocity: ZERO, angularVelocity: { x: 0, y: 0, z: -2 } },
      floor,
      staticMotion(0, 0, 0),
      { dt: 1, maxIterations: 2 },
      scratch,
    );
    expect(stExhausted).toBe(ToiStatus.maxIterations);
    expect(scratch.resultKind).toBe(ToiResultKind.unresolved);
    expect(scratch.certifiedCollisionFree).toBe(false);
    expect(scratch.fallbackRequired).toBe(true);
    expect(scratch.fallbackReason).toBe(ToiFallbackReason.iterationBudgetExhausted);
    expect(scratch.bracketValid).toBe(true);
    expect(scratch.safeLowerBound).toBeGreaterThan(0);
    expect(scratch.bracketMax).toBe(1);

    const stStagnant = computeConservativeToi(
      rod,
      { position: { x: 0, y: 2.06, z: 0 }, rotation: qHoriz, linearVelocity: ZERO, angularVelocity: { x: 0, y: 0, z: -20 } },
      floor,
      staticMotion(0, 0, 0),
      { dt: 1, minProgressFraction: 0.05, stagnationLimit: 2 },
      scratch,
    );
    expect(stStagnant).toBe(ToiStatus.uncertain);
    expect(scratch.resultKind).toBe(ToiResultKind.unresolved);
    expect(scratch.certifiedCollisionFree).toBe(false);
    expect(scratch.fallbackRequired).toBe(true);
    expect(scratch.fallbackReason).toBe(ToiFallbackReason.nearZeroProgress);
  });
});

it.each([5e-6, 0.1])('invalidates an unsampled final prefix at gap %s', gap => {
  const shape = fillSupportSphere(0.5, createSupportShapeDesc());
  const scratch = new ConservativeAdvancementScratch();
  const motion: SweepMotion = {
    ...staticMotion(0, 0, 0),
    linearVelocity: { x: 1, y: 0, z: 0 },
    sampleBodyPose(t, p, q) {
      Object.assign(p, { x: t > 0 ? 100 : 0, y: 0, z: 0 });
      Object.assign(q, ID_Q);
    },
  };
  computeConservativeToi(shape, motion, shape, staticMotion(1 + gap, 0, 0), { dt: 1, maxIterations: 1, impactTolerance: 1e-5 }, scratch);
  expect(scratch.fallbackReason).toBe(ToiFallbackReason.invalidMotionBounds);
  expect(scratch.bracketValid).toBe(false);
  expect(scratch.safeLowerBound).toBe(0);
});
