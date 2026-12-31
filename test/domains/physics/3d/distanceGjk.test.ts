import { createConvexHull3D } from '@codexo/exojs/physics/3d';
import { describe, expect, it } from 'vitest';

import { ConvexSatScratch } from '../../../../src/physics/3d/ConvexCache';
import { computeConvexDistance } from '../../../../src/physics/3d/ConvexDistance';
import { convexMetadata } from '../../../../src/physics/3d/ConvexHull3D';
import type { CookedConvexMeta } from '../../../../src/physics/3d/ConvexMetadata';
import { evaluateConvexSat } from '../../../../src/physics/3d/ConvexSat';
import { reduceSimplexSignedVolume, reduceSimplexVoronoi } from '../../../../src/physics/3d/ConvexSimplex';
import {
  ConvexDistanceScratch,
  createSupportShapeDesc,
  DistanceAlgorithm,
  DistanceStatus,
  evalFullSupportLocal,
  fillSupportBox,
  fillSupportCapsule,
  fillSupportConvex,
  fillSupportSphere,
  fillSupportTriangle,
  type SupportShapeDesc,
  supportVertexHillClimb,
  supportVertexLinear,
} from '../../../../src/physics/3d/ConvexSupport';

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

  return {
    x: r1 * Math.sin(u2),
    y: r1 * Math.cos(u2),
    z: r2 * Math.sin(u3),
    w: r2 * Math.cos(u3),
  };
};

const randUnitVec = (rng: () => number): Vec3 => {
  const z = rng() * 2 - 1;
  const phi = rng() * Math.PI * 2;
  const r = Math.sqrt(Math.max(0, 1 - z * z));

  return { x: r * Math.cos(phi), y: r * Math.sin(phi), z };
};

const rotateVec = (q: Quat, p: Vec3): Vec3 => {
  const x2 = q.x + q.x;
  const y2 = q.y + q.y;
  const z2 = q.z + q.z;
  const xx = q.x * x2;
  const xy = q.x * y2;
  const xz = q.x * z2;
  const yy = q.y * y2;
  const yz = q.y * z2;
  const zz = q.z * z2;
  const wx = q.w * x2;
  const wy = q.w * y2;
  const wz = q.w * z2;

  return {
    x: (1 - (yy + zz)) * p.x + (xy - wz) * p.y + (xz + wy) * p.z,
    y: (xy + wz) * p.x + (1 - (xx + zz)) * p.y + (yz - wx) * p.z,
    z: (xz - wy) * p.x + (yz + wx) * p.y + (1 - (xx + yy)) * p.z,
  };
};

const invRotateVec = (q: Quat, p: Vec3): Vec3 => rotateVec({ x: -q.x, y: -q.y, z: -q.z, w: q.w }, p);

const makeRandomHullMeta = (seed: number, vertexCount: number, sx = 1, sy = 1, sz = 1): CookedConvexMeta => {
  const rng = makeRng(seed);
  const pts: Vec3[] = [];

  for (let i = 0; i < vertexCount; i++) {
    const dir = randUnitVec(rng);
    const rad = 0.65 + 0.35 * rng();
    pts.push({ x: dir.x * rad * sx, y: dir.y * rad * sy, z: dir.z * rad * sz });
  }

  return convexMetadata(createConvexHull3D(pts));
};

/** Exact world-space support dot product max_{x in shape} (dir . x) for KKT optimality certification. */
const worldSupportDot = (shape: SupportShapeDesc, pos: Vec3, rot: Quat, worldDir: Vec3): number => {
  const localDir = invRotateVec(rot, worldDir);
  const buf = new Float64Array(3);
  evalFullSupportLocal(shape, localDir.x, localDir.y, localDir.z, 0, false, buf, 0);
  const worldPt = rotateVec(rot, { x: buf[0]!, y: buf[1]!, z: buf[2]! });

  return (pos.x + worldPt.x) * worldDir.x + (pos.y + worldPt.y) * worldDir.y + (pos.z + worldPt.z) * worldDir.z;
};

describe('ConvexSupport and ConvexDistance (GJK variants & fast paths)', () => {
  const meta12 = makeRandomHullMeta(101, 12);
  const meta32 = makeRandomHullMeta(202, 32);
  const meta64 = makeRandomHullMeta(303, 64);
  const meta128 = makeRandomHullMeta(404, 128);
  const thinMeta = makeRandomHullMeta(505, 16, 2, 0.002, 2);
  const needleMeta = makeRandomHullMeta(606, 20, 0.05, 3.5, 0.05);

  it('matches linear and hill-climbing support vertices across hull complexities', () => {
    const rng = makeRng(707);

    for (const meta of [meta12, meta32, meta64, meta128, thinMeta, needleMeta]) {
      let hint = 0;

      for (let i = 0; i < 120; i++) {
        const d = randUnitVec(rng);
        const linIdx = supportVertexLinear(meta, d.x, d.y, d.z);
        const hcIdx = supportVertexHillClimb(meta, d.x, d.y, d.z, hint);
        hint = hcIdx;

        const linDot = meta.vx[linIdx]! * d.x + meta.vy[linIdx]! * d.y + meta.vz[linIdx]! * d.z;
        const hcDot = meta.vx[hcIdx]! * d.x + meta.vy[hcIdx]! * d.y + meta.vz[hcIdx]! * d.z;
        expect(Math.abs(hcDot - linDot)).toBeLessThanOrEqual(1e-11 * (meta.outerRadius + 1));
      }
    }
  });

  it('matches analytical primitive distances across fast paths and all three GJK variants', () => {
    const scratch = new ConvexDistanceScratch();
    const a = createSupportShapeDesc();
    const b = createSupportShapeDesc();

    const cases: Array<{
      name: string;
      setup: () => void;
      pA: Vec3;
      qA: Quat;
      pB: Vec3;
      qB: Quat;
      expectedDist: number;
      expectedOverlap: boolean;
    }> = [
      {
        name: 'sphere-sphere separated',
        setup: () => {
          fillSupportSphere(0.5, a);
          fillSupportSphere(0.75, b);
        },
        pA: { x: 1, y: 2, z: -1 },
        qA: IDENTITY_Q,
        pB: { x: 4, y: 6, z: -1 },
        qB: IDENTITY_Q,
        expectedDist: 5 - 1.25,
        expectedOverlap: false,
      },
      {
        name: 'sphere-sphere overlapping',
        setup: () => {
          fillSupportSphere(1.2, a);
          fillSupportSphere(0.9, b);
        },
        pA: { x: 0, y: 0, z: 0 },
        qA: IDENTITY_Q,
        pB: { x: 1.5, y: 0, z: 0 },
        qB: IDENTITY_Q,
        expectedDist: 0,
        expectedOverlap: true,
      },
      {
        name: 'sphere-box corner distance',
        setup: () => {
          fillSupportSphere(0.3, a);
          fillSupportBox(1, 2, 0.5, b);
        },
        pA: { x: 4, y: 6, z: 0.5 },
        qA: IDENTITY_Q,
        pB: { x: 0, y: 0, z: 0 },
        qB: IDENTITY_Q,
        expectedDist: Math.hypot(3, 4, 0) - 0.3,
        expectedOverlap: false,
      },
      {
        name: 'sphere-capsule shaft distance',
        setup: () => {
          fillSupportSphere(0.25, a);
          fillSupportCapsule(0.35, 1.5, b);
        },
        pA: { x: 2, y: 0.5, z: 0 },
        qA: IDENTITY_Q,
        pB: { x: 0, y: 0, z: 0 },
        qB: IDENTITY_Q,
        expectedDist: 2 - 0.6,
        expectedOverlap: false,
      },
      {
        name: 'capsule-capsule nearly parallel tilted shafts',
        setup: () => {
          fillSupportCapsule(0.25, 4, a);
          fillSupportCapsule(0.25, 4, b);
        },
        pA: { x: 0, y: 0, z: 0 },
        qA: IDENTITY_Q,
        pB: { x: 0.50000002, y: 0, z: 0 },
        qB: { x: 0, y: 0, z: Math.sin(0.5e-8), w: Math.cos(0.5e-8) },
        expectedDist: 0,
        expectedOverlap: true,
      },
      {
        name: 'sphere-open-triangle face distance',
        setup: () => {
          fillSupportSphere(0.2, a);
          fillSupportTriangle({ x: -2, y: 0, z: -2 }, { x: 2, y: 0, z: -2 }, { x: 0, y: 0, z: 2 }, b);
        },
        pA: { x: 0, y: 1.2, z: 0 },
        qA: IDENTITY_Q,
        pB: { x: 0, y: 0, z: 0 },
        qB: IDENTITY_Q,
        expectedDist: 1,
        expectedOverlap: false,
      },
    ];

    for (const tc of cases) {
      tc.setup();

      for (const alg of [
        DistanceAlgorithm.auto,
        DistanceAlgorithm.conventional,
        DistanceAlgorithm.signedVolume,
        DistanceAlgorithm.accelerated,
      ]) {
        const status = computeConvexDistance(a, tc.pA, tc.qA, b, tc.pB, tc.qB, scratch, {
          algorithm: alg,
          useFastPaths: alg === DistanceAlgorithm.auto,
        });
        expect(status, `${tc.name} alg=${alg}`).toBe(tc.expectedOverlap ? DistanceStatus.overlapping : DistanceStatus.separated);
        expect(scratch.distance, `${tc.name} alg=${alg}`).toBeCloseTo(tc.expectedDist, 9);

        if (alg === DistanceAlgorithm.auto) {
          expect(scratch.usedFastPath).toBe(true);
        }
      }
    }
  });

  it('certifies KKT optimality and cross-algorithm agreement across 500 randomized convex pairs', () => {
    const rng = makeRng(20260417);
    const scratchConv = new ConvexDistanceScratch();
    const scratchSv = new ConvexDistanceScratch();
    const scratchAcc = new ConvexDistanceScratch();

    const pool: Array<() => SupportShapeDesc> = [
      () => fillSupportBox(0.4 + rng(), 0.3 + rng(), 0.2 + rng(), createSupportShapeDesc()),
      () => fillSupportSphere(0.25 + 0.5 * rng(), createSupportShapeDesc()),
      () => fillSupportCapsule(0.15 + 0.3 * rng(), 0.4 + rng(), createSupportShapeDesc()),
      () => fillSupportConvex(meta12, createSupportShapeDesc()),
      () => fillSupportConvex(meta32, createSupportShapeDesc()),
      () => fillSupportConvex(meta64, createSupportShapeDesc()),
      () => fillSupportConvex(thinMeta, createSupportShapeDesc()),
      () => fillSupportConvex(needleMeta, createSupportShapeDesc()),
      () =>
        fillSupportTriangle(
          { x: -1 - rng(), y: 0, z: -1 },
          { x: 1 + rng(), y: 0, z: -0.5 },
          { x: 0, y: 0.2 * (rng() - 0.5), z: 1.5 },
          createSupportShapeDesc(),
        ),
    ];

    let separatedCount = 0;
    let overlappingCount = 0;

    for (let trial = 0; trial < 500; trial++) {
      const a = pool[trial % pool.length]!();
      const b = pool[(trial * 7 + 3) % pool.length]!();
      const pA: Vec3 = { x: (rng() - 0.5) * 4, y: (rng() - 0.5) * 4, z: (rng() - 0.5) * 4 };
      const dir = randUnitVec(rng);
      // Mix overlapping, near-touching, and well-separated configurations.
      const sepScale = trial % 3 === 0 ? 0.4 * rng() : 0.9 + 3.5 * rng();
      const pB: Vec3 = { x: pA.x + dir.x * sepScale, y: pA.y + dir.y * sepScale, z: pA.z + dir.z * sepScale };
      const qA = randQuat(rng);
      const qB = randQuat(rng);

      const sConv = computeConvexDistance(a, pA, qA, b, pB, qB, scratchConv, {
        algorithm: DistanceAlgorithm.conventional,
        useFastPaths: false,
      });
      const sSv = computeConvexDistance(a, pA, qA, b, pB, qB, scratchSv, {
        algorithm: DistanceAlgorithm.signedVolume,
        useFastPaths: false,
      });
      const sAcc = computeConvexDistance(a, pA, qA, b, pB, qB, scratchAcc, {
        algorithm: DistanceAlgorithm.accelerated,
        useFastPaths: false,
      });

      expect(sConv).toBe(sSv);
      expect(sAcc).toBe(sSv);
      expect(sSv === DistanceStatus.separated || sSv === DistanceStatus.overlapping).toBe(true);
      expect(Math.abs(scratchSv.distance - scratchConv.distance)).toBeLessThanOrEqual(1e-8);
      expect(Math.abs(scratchAcc.distance - scratchSv.distance)).toBeLessThanOrEqual(1e-8);

      if (sSv === DistanceStatus.separated) {
        separatedCount++;
        const d = scratchSv.distance;
        const n: Vec3 = { x: scratchSv.normalWorldX, y: scratchSv.normalWorldY, z: scratchSv.normalWorldZ };
        const wA: Vec3 = { x: scratchSv.witnessAx, y: scratchSv.witnessAy, z: scratchSv.witnessAz };
        const wB: Vec3 = { x: scratchSv.witnessBx, y: scratchSv.witnessBy, z: scratchSv.witnessBz };

        expect(Math.hypot(n.x, n.y, n.z)).toBeCloseTo(1, 9);
        const gapDist = Math.hypot(wB.x - wA.x, wB.y - wA.y, wB.z - wA.z);
        expect(Math.abs(gapDist - d)).toBeLessThanOrEqual(1e-8 * (d + 1));

        // KKT optimality certificate: separating plane through wA/wB supports both shapes globally.
        const maxA = worldSupportDot(a, pA, qA, n);
        const wADot = wA.x * n.x + wA.y * n.y + wA.z * n.z;
        const minB = -worldSupportDot(b, pB, qB, { x: -n.x, y: -n.y, z: -n.z });
        const wBDot = wB.x * n.x + wB.y * n.y + wB.z * n.z;

        expect(maxA - wADot).toBeLessThanOrEqual(1e-7 * (d + 1));
        expect(wBDot - minB).toBeLessThanOrEqual(1e-7 * (d + 1));
        expect(Math.abs(wBDot - wADot - d)).toBeLessThanOrEqual(1e-7 * (d + 1));
        // Certified lower distance bound invariant: 0 <= lowerBound <= primal <= upperBound.
        expect(scratchSv.distanceLowerBound).toBeGreaterThanOrEqual(0);
        expect(scratchSv.distanceLowerBound).toBeLessThanOrEqual(d);
        expect(scratchSv.distanceUpperBound).toBeGreaterThanOrEqual(d);
        expect(scratchSv.fpMargin).toBeGreaterThan(0);
      } else {
        overlappingCount++;
        expect(scratchSv.distance).toBe(0);
      }
    }

    expect(separatedCount).toBeGreaterThan(200);
    expect(overlappingCount).toBeGreaterThan(80);
  });

  it('distinguishes Euclidean distance from SAT axis separation while preserving overlap equivalence', () => {
    const gjkScratch = new ConvexDistanceScratch();
    const satScratch = new ConvexSatScratch();

    // Explicit counterexample: two axis-aligned unit boxes offset diagonally by (3, 3, 3).
    // SAT max face/edge-axis separation is 1.0, whereas true Euclidean corner-corner distance is sqrt(3) ~ 1.73205.
    const boxA = createConvexHull3D([
      { x: -1, y: -1, z: -1 },
      { x: 1, y: -1, z: -1 },
      { x: -1, y: 1, z: -1 },
      { x: 1, y: 1, z: -1 },
      { x: -1, y: -1, z: 1 },
      { x: 1, y: -1, z: 1 },
      { x: -1, y: 1, z: 1 },
      { x: 1, y: 1, z: 1 },
    ]);
    const boxMeta = convexMetadata(boxA);
    const descA = fillSupportConvex(boxMeta, createSupportShapeDesc());
    const descB = fillSupportConvex(boxMeta, createSupportShapeDesc());
    const pA: Vec3 = { x: 0, y: 0, z: 0 };
    const pB: Vec3 = { x: 3, y: 3, z: 3 };

    const gjkStatus = computeConvexDistance(descA, pA, IDENTITY_Q, descB, pB, IDENTITY_Q, gjkScratch);
    const satColliding = evaluateConvexSat(boxMeta, pA, IDENTITY_Q, boxMeta, pB, IDENTITY_Q, satScratch);

    expect(gjkStatus).toBe(DistanceStatus.separated);
    expect(satColliding).toBe(false);
    expect(gjkScratch.distance).toBeCloseTo(Math.sqrt(3), 10);
    expect(satScratch.separation).toBeCloseTo(1, 10);
    expect(satScratch.separation).toBeLessThan(gjkScratch.distance - 0.7);

    // Statistical check across 200 randomized hull pairs: overlap agrees 100%, and SAT sep <= Euclidean distance.
    const rng = makeRng(909);
    const metas = [meta12, meta32, meta64, thinMeta, needleMeta];

    for (let i = 0; i < 200; i++) {
      const mA = metas[i % metas.length]!;
      const mB = metas[(i * 3 + 1) % metas.length]!;
      const sA = fillSupportConvex(mA, createSupportShapeDesc());
      const sB = fillSupportConvex(mB, createSupportShapeDesc());
      const posA: Vec3 = { x: 0, y: 0, z: 0 };
      const d = randUnitVec(rng);
      const dist = 0.2 + 3 * rng();
      const posB: Vec3 = { x: d.x * dist, y: d.y * dist, z: d.z * dist };
      const qA = randQuat(rng);
      const qB = randQuat(rng);

      const st = computeConvexDistance(sA, posA, qA, sB, posB, qB, gjkScratch);
      const satHit = evaluateConvexSat(mA, posA, qA, mB, posB, qB, satScratch);

      if (Math.abs(satScratch.separation) > 1e-7) {
        expect(st === DistanceStatus.overlapping).toBe(satHit);
      }

      if (st === DistanceStatus.separated) {
        expect(satScratch.separation).toBeLessThanOrEqual(gjkScratch.distance + 1e-8);
      }
    }
  });

  it('handles degenerate simplices cleanly with fallback recovery and zero NaN/Infinity', () => {
    const scratch = new ConvexDistanceScratch();

    // Collinear 3-simplex
    scratch.sWx.set([1, 2, 3, 0]);
    scratch.sWy.set([2, 2, 2, 0]);
    scratch.sWz.set([0, 0, 0, 0]);
    scratch.i[5] = 3;
    scratch.i[6] = 0;
    const c1 = reduceSimplexSignedVolume(scratch);
    expect(c1).toBe(false);
    expect(scratch.i[6]).toBe(1); // fallback activated
    expect(Math.hypot(scratch.f[55]!, scratch.f[56]!, scratch.f[57]!)).toBeCloseTo(Math.hypot(1, 2, 0), 10);

    // Coplanar 4-simplex (all vertices on z = 1 plane)
    scratch.sWx.set([-1, 1, 0, 0.5]);
    scratch.sWy.set([-1, -1, 1, 0]);
    scratch.sWz.set([1, 1, 1, 1]);
    scratch.i[5] = 4;
    scratch.i[6] = 0;
    const c2 = reduceSimplexSignedVolume(scratch);
    expect(c2).toBe(false);
    expect(scratch.i[6]).toBe(1);
    expect(Math.hypot(scratch.f[55]!, scratch.f[56]!, scratch.f[57]!)).toBeCloseTo(1, 10);

    // Same coplanar simplex via Voronoi must agree
    scratch.sWx.set([-1, 1, 0, 0.5]);
    scratch.sWy.set([-1, -1, 1, 0]);
    scratch.sWz.set([1, 1, 1, 1]);
    scratch.i[5] = 4;
    const c3 = reduceSimplexVoronoi(scratch);
    expect(c3).toBe(false);
    expect(Math.hypot(scratch.f[55]!, scratch.f[56]!, scratch.f[57]!)).toBeCloseTo(1, 10);
  });

  it('preserves precision at 1e8 m translations, A/B swap symmetry, warm starts, scratch isolation, and maxIterations status', () => {
    const scratch1 = new ConvexDistanceScratch();
    const scratch2 = new ConvexDistanceScratch();
    const sA = fillSupportConvex(meta32, createSupportShapeDesc());
    const sB = fillSupportConvex(meta64, createSupportShapeDesc());
    const qA = randQuat(makeRng(11));
    const qB = randQuat(makeRng(22));

    // Precision at 1e8 m world offset
    const far = 1e8;
    const pA0: Vec3 = { x: 0, y: 0, z: 0 };
    const pB0: Vec3 = { x: 2.35, y: -0.75, z: 1.1 };
    const pAFar: Vec3 = { x: far, y: -far, z: far };
    const pBFar: Vec3 = { x: far + 2.35, y: -far - 0.75, z: far + 1.1 };

    computeConvexDistance(sA, pA0, qA, sB, pB0, qB, scratch1);
    computeConvexDistance(sA, pAFar, qA, sB, pBFar, qB, scratch2);
    expect(Math.abs(scratch1.distance - scratch2.distance)).toBeLessThanOrEqual(1e-7);

    // Symmetry under swapping (A, B) -> (B, A)
    computeConvexDistance(sB, pB0, qB, sA, pA0, qA, scratch2);
    expect(Math.abs(scratch1.distance - scratch2.distance)).toBeLessThanOrEqual(1e-10);
    expect(scratch1.normalWorldX + scratch2.normalWorldX).toBeCloseTo(0, 8);
    expect(scratch1.normalWorldY + scratch2.normalWorldY).toBeCloseTo(0, 8);
    expect(scratch1.normalWorldZ + scratch2.normalWorldZ).toBeCloseTo(0, 8);
    expect(scratch1.witnessAx).toBeCloseTo(scratch2.witnessBx, 8);
    expect(scratch1.witnessBx).toBeCloseTo(scratch2.witnessAx, 8);

    // Warm start from converged direction & hints reduces support queries without changing result
    const warmNormal: Vec3 = { x: scratch1.normalWorldX, y: scratch1.normalWorldY, z: scratch1.normalWorldZ };
    const coldIters = scratch1.iterations;
    computeConvexDistance(sA, pA0, qA, sB, { x: 2.36, y: -0.75, z: 1.1 }, qB, scratch2, {
      warmStartDir: warmNormal,
      hintA: scratch1.hintA,
      hintB: scratch1.hintB,
    });
    expect(scratch2.status).toBe(DistanceStatus.separated);
    expect(scratch2.iterations).toBeLessThanOrEqual(coldIters);

    // Explicit maxIterations status reporting
    const trunc = computeConvexDistance(sA, pA0, qA, sB, pB0, qB, scratch2, { maxIterations: 1 });
    expect(trunc === DistanceStatus.maxIterations || trunc === DistanceStatus.separated).toBe(true);
    const s128 = fillSupportConvex(meta128, createSupportShapeDesc());
    const trunc128 = computeConvexDistance(s128, pA0, qA, sB, { x: 2.8, y: 1.2, z: -0.9 }, qB, scratch2, {
      maxIterations: 1,
      warmStartDir: { x: -1, y: 0, z: 0 }, // deliberately adversarial initial direction
    });
    expect(trunc128).toBe(DistanceStatus.maxIterations);

    // Adversarial coarse GJK tolerance: primal witness distance may overestimate exact distance,
    // but certified distanceLowerBound must NEVER exceed true Euclidean distance (even at 1e8 m).
    const exactScratch = new ConvexDistanceScratch();
    const coarseScratch = new ConvexDistanceScratch();
    computeConvexDistance(s128, pA0, qA, sB, { x: 2.35, y: 0.4, z: -0.6 }, qB, exactScratch, { relTol: 1e-14 });
    const exactDist = exactScratch.distance;
    computeConvexDistance(s128, pA0, qA, sB, { x: 2.35, y: 0.4, z: -0.6 }, qB, coarseScratch, {
      relTol: 0.5,
      warmStartDir: { x: 0, y: 1, z: 0 }, // deliberately oblique start
    });
    expect(coarseScratch.distanceLowerBound).toBeGreaterThanOrEqual(0);
    expect(coarseScratch.distanceLowerBound).toBeLessThanOrEqual(exactDist);

    // World-origin quantization margin at 1e8 m scales fpMargin above local-origin fpMargin.
    expect(scratch2.fpMargin).toBeGreaterThan(0);
    computeConvexDistance(sA, pAFar, qA, sB, pBFar, qB, scratch2);
    expect(scratch2.fpMargin).toBeGreaterThan(scratch1.fpMargin);
    expect(scratch2.distanceLowerBound).toBeLessThanOrEqual(scratch1.distance + 1e-12);
  });
});
