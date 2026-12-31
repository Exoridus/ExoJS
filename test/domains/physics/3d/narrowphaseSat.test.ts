import { createConvexHull3D, createHeightfield3D, createTriangleMesh3D, PhysicsBody3D, PhysicsWorld3D } from '@codexo/exojs/physics/3d';
import { describe, expect, it } from 'vitest';

import { convexMetadata } from '../../../../src/physics/3d/ConvexHull3D';
import { buildConvexManifold, collideConvexHulls, collideConvexMetaPair } from '../../../../src/physics/3d/ConvexManifold';
import type { CookedConvexMeta } from '../../../../src/physics/3d/ConvexMetadata';
import {
  ConvexPairCache,
  ConvexPairCacheStore,
  ConvexSatScratch,
  createSatCounters,
  evaluateConvexSat,
  fillBoxMeta,
  SatAxisKind,
  type SatOptions,
  supportMaxLinear,
  supportMinHillClimb,
  supportMinLinear,
} from '../../../../src/physics/3d/ConvexSat';
import { collideConvexTriangleLocal } from '../../../../src/physics/3d/ConvexTriangle';
import { Hull } from '../../../../src/physics/3d/geometry';
import { Manifold } from '../../../../src/physics/3d/Manifold';
import { PolyContact } from '../../../../src/physics/3d/Polyhedron';
import { box, floor, sphere, step, turnZ, v } from './fixtures';

const mulberry32 = (seed: number) => {
  let state = seed >>> 0;

  return () => {
    state = (state + 0x6d2b79f5) | 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;

    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
};

const makeBoxPoints = (hx: number, hy: number, hz: number) => [
  { x: -hx, y: -hy, z: -hz },
  { x: hx, y: -hy, z: -hz },
  { x: -hx, y: hy, z: -hz },
  { x: hx, y: hy, z: -hz },
  { x: -hx, y: -hy, z: hz },
  { x: hx, y: -hy, z: hz },
  { x: -hx, y: hy, z: hz },
  { x: hx, y: hy, z: hz },
];

const makeGeodesicHullPoints = (vertexCount: number, radius: number, seed: number) => {
  const rng = mulberry32(seed);
  const golden = Math.PI * (3 - Math.sqrt(5));
  const points: Array<{ x: number; y: number; z: number }> = [];

  for (let i = 0; i < vertexCount; i++) {
    const y = 1 - (i / Math.max(1, vertexCount - 1)) * 2;
    const r = Math.sqrt(Math.max(0, 1 - y * y));
    const theta = golden * i;
    const jitter = 0.92 + 0.16 * rng();
    points.push({
      x: Math.cos(theta) * r * radius * jitter,
      y: y * radius * jitter,
      z: Math.sin(theta) * r * radius * jitter,
    });
  }

  return points;
};

const randQuat = (rng: () => number) => {
  const x = rng() - 0.5;
  const y = rng() - 0.5;
  const z = rng() - 0.5;
  const w = rng() - 0.5;
  const inv = 1 / Math.hypot(x, y, z, w);

  return { x: x * inv, y: y * inv, z: z * inv, w: w * inv };
};

/** Independent legacy PolyContact oracle (reads full world hulls and runs exhaustive Polyhedron SAT + clipping). */
const runLegacyOracle = (poly: PolyContact, hullA: Hull, hullB: Hull, m: Manifold): { gap: number; colliding: boolean } => {
  m.count = 0;
  const origin = hullA.colliderPosition;
  poly.a.read(hullA, origin);
  poly.b.read(hullB, origin);
  const gap = poly.separate(false);

  if (gap <= 0) {
    poly.contacts(origin, m);
  }

  return { gap, colliding: gap <= 0 };
};

/** Signed half-space violation of a world point against a convex polyhedron (<= 0 means inside). */
const maxFaceViolationWorld = (meta: CookedConvexMeta, hull: Hull, worldPoint: { x: number; y: number; z: number }): number => {
  // Pull (worldPoint - pos) into hull local frame via conjugate of colliderRotation
  const q = hull.colliderRotation;
  const dx = worldPoint.x - hull.colliderPosition.x;
  const dy = worldPoint.y - hull.colliderPosition.y;
  const dz = worldPoint.z - hull.colliderPosition.z;
  const ix = -q.x;
  const iy = -q.y;
  const iz = -q.z;
  const iw = q.w;
  const cx = 2 * (iy * dz - iz * dy);
  const cy = 2 * (iz * dx - ix * dz);
  const cz = 2 * (ix * dy - iy * dx);
  const lx = dx + iw * cx + iy * cz - iz * cy;
  const ly = dy + iw * cy + iz * cx - ix * cz;
  const lz = dz + iw * cz + ix * cy - iy * cx;

  let maxV = -Infinity;

  for (let f = 0; f < meta.faceCount; f++) {
    const v = meta.fnx[f]! * lx + meta.fny[f]! * ly + meta.fnz[f]! * lz - meta.fd[f]!;

    if (v > maxV) {
      maxV = v;
    }
  }

  return maxV;
};

describe('production local convex SAT narrowphase', () => {
  const rawHulls = {
    box: createConvexHull3D(makeBoxPoints(0.5, 0.5, 0.5)),
    sliver: createConvexHull3D(makeBoxPoints(2.5, 0.04, 0.08)),
    hull12: createConvexHull3D(makeGeodesicHullPoints(12, 0.5, 11)),
    hull32: createConvexHull3D(makeGeodesicHullPoints(32, 0.5, 33)),
    hull64: createConvexHull3D(makeGeodesicHullPoints(64, 0.5, 44)),
  };

  const metas = {
    box: convexMetadata(rawHulls.box),
    sliver: convexMetadata(rawHulls.sliver),
    hull12: convexMetadata(rawHulls.hull12),
    hull32: convexMetadata(rawHulls.hull32),
    hull64: convexMetadata(rawHulls.hull64),
  };

  it('passes the 1,400-case differential suite with zero mismatches and valid production manifolds', () => {
    const rng = mulberry32(202604);
    const shapeKeys = ['box', 'sliver', 'hull12', 'hull32', 'hull64'] as const;

    interface Sample {
      keyA: keyof typeof metas;
      keyB: keyof typeof metas;
      pa: { x: number; y: number; z: number };
      pb: { x: number; y: number; z: number };
      qa: { x: number; y: number; z: number; w: number };
      qb: { x: number; y: number; z: number; w: number };
      margin: number;
    }

    const samples: Sample[] = [];

    for (let i = 0; i < 1200; i++) {
      const keyA = shapeKeys[i % shapeKeys.length]!;
      const keyB = shapeKeys[Math.floor(i / shapeKeys.length) % shapeKeys.length]!;
      const qa = randQuat(rng);
      const qb = randQuat(rng);
      const mode = i % 4;
      const dist =
        mode === 0 ? 0.05 + rng() * 0.4 : mode === 1 ? 0.75 + rng() * 0.35 : mode === 2 ? 1.1 + rng() * 1.2 : 0.9999 + (rng() - 0.5) * 2e-4;
      const dirX = rng() - 0.5;
      const dirY = rng() - 0.5;
      const dirZ = rng() - 0.5;
      const invD = dist / Math.hypot(dirX, dirY, dirZ);
      const largeOffset = i % 15 === 0 ? 1e5 : 0;
      const pa = { x: largeOffset, y: largeOffset * 0.5, z: -largeOffset * 0.25 };
      const pb = { x: pa.x + dirX * invD, y: pa.y + dirY * invD, z: pa.z + dirZ * invD };
      samples.push({ keyA, keyB, pa, pb, qa, qb, margin: i % 10 === 0 ? 0.05 : 0 });
    }

    for (let i = 0; i < 200; i++) {
      const eps = 1e-6 * 10 ** (i % 6);
      const qa = { x: 0, y: 0, z: 0, w: 1 };
      const qbRaw = { x: eps, y: Math.sin(0.001 * i), z: eps * 0.5, w: Math.cos(0.001 * i) };
      const qInv = 1 / Math.hypot(qbRaw.x, qbRaw.y, qbRaw.z, qbRaw.w);
      const qb = { x: qbRaw.x * qInv, y: qbRaw.y * qInv, z: qbRaw.z * qInv, w: qbRaw.w * qInv };
      const pa = { x: 0, y: 0, z: 0 };
      const pb = { x: (rng() - 0.5) * 0.2, y: 0.06 + (rng() - 0.5) * 0.06, z: (rng() - 0.5) * 0.2 };
      samples.push({ keyA: 'sliver', keyB: 'sliver', pa, pb, qa, qb, margin: 0 });
    }

    expect(samples).toHaveLength(1400);

    const refScratch = new ConvexSatScratch();
    const candScratch = new ConvexSatScratch();
    const prodManifold = new Manifold();
    const oracleManifold = new Manifold();
    const legacyPoly = new PolyContact();
    const hullA = new Hull();
    const hullB = new Hull();

    const refCfg: SatOptions = {
      useInscribedSphereCulling: false,
      useGaussMapPruning: false,
      useHillClimbing: false,
      useCachedAxis: false,
    };
    const variants: Array<{ name: string; cfg: SatOptions }> = [
      {
        name: 'inscribed-only',
        cfg: { useInscribedSphereCulling: true, useGaussMapPruning: false, useHillClimbing: false, useCachedAxis: false },
      },
      {
        name: 'gauss-only',
        cfg: { useInscribedSphereCulling: false, useGaussMapPruning: true, useHillClimbing: false, useCachedAxis: false },
      },
      {
        name: 'combined',
        cfg: {
          useInscribedSphereCulling: true,
          useGaussMapPruning: true,
          useHillClimbing: true,
          hillClimbThreshold: 32,
          useCachedAxis: false,
        },
      },
    ];

    // Precompute reference exhaustive SAT results
    const refResults = samples.map(s => {
      const colliding = evaluateConvexSat(metas[s.keyA], s.pa, s.qa, metas[s.keyB], s.pb, s.qb, refScratch, {
        ...refCfg,
        earlyExitMargin: s.margin,
      });

      return {
        colliding,
        separation: refScratch.separation,
        nx: refScratch.normalWorldX,
        ny: refScratch.normalWorldY,
        nz: refScratch.normalWorldZ,
      };
    });

    for (const variant of variants) {
      const counters = createSatCounters();
      let mismatches = 0;
      let maxSepDiff = 0;
      let checkedManifolds = 0;

      for (let i = 0; i < samples.length; i++) {
        const s = samples[i]!;
        const ref = refResults[i]!;
        const mA = metas[s.keyA];
        const mB = metas[s.keyB];
        prodManifold.count = 0;

        const colliding = evaluateConvexSat(mA, s.pa, s.qa, mB, s.pb, s.qb, candScratch, {
          ...variant.cfg,
          earlyExitMargin: s.margin,
          counters,
        });

        if (colliding !== ref.colliding && Math.abs(ref.separation - s.margin) > 1e-8) {
          mismatches++;
        }

        if (colliding && ref.colliding) {
          maxSepDiff = Math.max(maxSepDiff, Math.abs(candScratch.separation - ref.separation));

          // For the combined production configuration, validate full production clipping and witnesses.
          if (variant.name === 'combined') {
            buildConvexManifold(mA, s.pa, mB, s.pb, candScratch, prodManifold, s.margin, counters);
            expect(prodManifold.count).toBeGreaterThanOrEqual(1);
            expect(prodManifold.count).toBeLessThanOrEqual(4);
            expect(Math.hypot(prodManifold.normal.x, prodManifold.normal.y, prodManifold.normal.z)).toBeCloseTo(1, 10);

            // Max witness depth must agree with -separation (exact penetration or speculative depth).
            let maxDepth = -Infinity;

            for (let k = 0; k < prodManifold.count; k++) {
              const d = prodManifold.depths[k]!;
              expect(Number.isFinite(d)).toBe(true);

              if (d > maxDepth) {
                maxDepth = d;
              }

              const pt = prodManifold.points[k]!;
              expect(Number.isFinite(pt.x + pt.y + pt.z)).toBe(true);
            }

            if (s.margin === 0) {
              expect(maxDepth).toBeGreaterThanOrEqual(0);
              expect(maxDepth).toBeLessThanOrEqual(Math.max(0, -candScratch.separation) + 1e-6);

              // Spot-check full manifold parity against legacy PolyContact oracle on every 4th colliding discrete pair
              if (checkedManifolds % 4 === 0) {
                hullA.configure(rawHulls[s.keyA]);
                hullB.configure(rawHulls[s.keyB]);
                hullA.update(s.pa, s.qa);
                hullB.update(s.pb, s.qb);
                const oracle = runLegacyOracle(legacyPoly, hullA, hullB, oracleManifold);

                if (Math.abs(oracle.gap) > 1e-7) {
                  expect(oracle.colliding).toBe(true);
                  expect(Math.abs(candScratch.separation - oracle.gap)).toBeLessThan(1e-7);

                  let oracleMaxDepth = 0;

                  for (let k = 0; k < oracleManifold.count; k++) {
                    oracleMaxDepth = Math.max(oracleMaxDepth, oracleManifold.depths[k]!);
                  }

                  expect(Math.abs(maxDepth - oracleMaxDepth)).toBeLessThan(6e-4);

                  // Check each witness midpoint lies on/inside both hulls (tolerance scales with world coord magnitude)
                  const coordScale = 1 + Math.hypot(s.pa.x, s.pa.y, s.pa.z) * 1e-12;

                  for (let k = 0; k < prodManifold.count; k++) {
                    const p = prodManifold.points[k]!;
                    const d = prodManifold.depths[k]!;
                    const vA = maxFaceViolationWorld(mA, hullA, p);
                    const vB = maxFaceViolationWorld(mB, hullB, p);
                    // Witness is midpoint shifted by 0.5*depth along normal, so violation <= 0.5*depth + eps
                    expect(vA).toBeLessThanOrEqual(0.5 * d + 1e-4 * coordScale);
                    expect(vB).toBeLessThanOrEqual(0.5 * d + 1e-4 * coordScale);
                  }
                }
              }
            } else {
              // Speculative contact: separation in (-Infinity, margin] -> maxDepth in [-margin, -sep + eps]
              expect(maxDepth).toBeGreaterThanOrEqual(-s.margin - 1e-6);
              expect(maxDepth).toBeLessThanOrEqual(-candScratch.separation + 1e-6);
            }

            checkedManifolds++;
          }
        }
      }

      expect(mismatches).toBe(0);
      expect(maxSepDiff).toBeLessThan(1e-11);

      if (variant.name === 'combined') {
        expect(checkedManifolds).toBeGreaterThan(300);
        expect(counters.faceTestsEliminated).toBeGreaterThan(0);
        expect(counters.edgePairsEliminatedGauss).toBeGreaterThan(0);
      }
    }
  });

  it('preserves symmetry, opposite normals, and separation under swapped shape order for convex-convex and convex-box', () => {
    const rng = mulberry32(777123);
    const poly = new PolyContact();
    const mAB = new Manifold();
    const mBA = new Manifold();
    const hA = new Hull();
    const hB = new Hull();

    const shapes = [rawHulls.hull12, rawHulls.hull32, rawHulls.sliver, box(0.45, 0.3, 0.6)] as const;

    for (let i = 0; i < 200; i++) {
      const sA = shapes[i % shapes.length]!;
      const sB = shapes[(i * 3 + 1) % shapes.length]!;

      if (sA.type === 'box' && sB.type === 'box') {
        continue;
      }

      const pa = { x: (rng() - 0.5) * 2, y: (rng() - 0.5) * 2, z: (rng() - 0.5) * 2 };
      const dir = { x: rng() - 0.5, y: rng() - 0.5, z: rng() - 0.5 };
      const dist = i % 3 === 0 ? 0.35 : i % 3 === 1 ? 0.72 : 1.35;
      const inv = dist / Math.hypot(dir.x, dir.y, dir.z);
      const pb = { x: pa.x + dir.x * inv, y: pa.y + dir.y * inv, z: pa.z + dir.z * inv };
      const qa = randQuat(rng);
      const qb = randQuat(rng);

      hA.configure(sA);
      hB.configure(sB);
      hA.update(pa, qa);
      hB.update(pb, qb);

      mAB.count = 0;
      poly.collide(hA, hB, mAB);
      const gapAB = poly.gap;
      const hitAB = mAB.count > 0;

      mBA.count = 0;
      poly.collide(hB, hA, mBA);
      const gapBA = poly.gap;
      const hitBA = mBA.count > 0;

      if (Math.abs(gapAB) > 1e-8) {
        expect(hitAB).toBe(hitBA);
      }

      if (hitAB && hitBA) {
        expect(Math.abs(gapAB - gapBA)).toBeLessThan(1e-9);
        // Normals point A->B vs B->A (anti-parallel when axis is unique)
        const align = mAB.normal.x * mBA.normal.x + mAB.normal.y * mBA.normal.y + mAB.normal.z * mBA.normal.z;
        expect(align).toBeLessThan(-0.99);
      }
    }
  });

  it('handles deep penetration with coincident centers accurately without axis-sign inversion', () => {
    const scratch = new ConvexSatScratch();
    const refScratch = new ConvexSatScratch();
    const manifold = new Manifold();
    const rng = mulberry32(424242);

    for (const key of ['box', 'sliver', 'hull12', 'hull32', 'hull64'] as const) {
      const m = metas[key];

      for (let i = 0; i < 40; i++) {
        const qa = randQuat(rng);
        const qb = randQuat(rng);
        const p = { x: 1000, y: -500, z: 250 };

        const refHit = evaluateConvexSat(m, p, qa, m, p, qb, refScratch, {
          useInscribedSphereCulling: false,
          useGaussMapPruning: false,
          useHillClimbing: false,
        });
        manifold.count = 0;
        const optHit = collideConvexMetaPair(m, p, qa, m, p, qb, scratch, manifold);

        expect(refHit).toBe(true);
        expect(optHit).toBe(true);
        expect(Math.abs(scratch.separation - refScratch.separation)).toBeLessThan(1e-10);
        expect(manifold.count).toBeGreaterThanOrEqual(1);
        expect(manifold.count).toBeLessThanOrEqual(4);
        expect(Math.hypot(manifold.normal.x, manifold.normal.y, manifold.normal.z)).toBeCloseTo(1, 10);
      }
    }
  });

  it('handles large world coordinates (1e7 m) without precision loss in SAT or clipping', () => {
    const far = 1e7;
    const hA = new Hull();
    const hB = new Hull();
    const poly = new PolyContact();
    const mNear = new Manifold();
    const mFar = new Manifold();
    const qa = { x: 0, y: 0, z: 0, w: 1 };
    const qb = turnZ(0.05);

    hA.configure(rawHulls.box);
    hB.configure(rawHulls.hull32);

    hA.update({ x: 0, y: 0, z: 0 }, qa);
    hB.update({ x: 0, y: 0.92, z: 0 }, qb);
    poly.collide(hA, hB, mNear);

    hA.update({ x: far, y: -far * 0.5, z: far * 0.25 }, qa);
    hB.update({ x: far, y: -far * 0.5 + 0.92, z: far * 0.25 }, qb);
    poly.collide(hA, hB, mFar);

    expect(mFar.count).toBe(mNear.count);
    expect(mFar.count).toBeGreaterThanOrEqual(1);
    expect(mFar.normal.x).toBeCloseTo(mNear.normal.x, 9);
    expect(mFar.normal.y).toBeCloseTo(mNear.normal.y, 9);
    expect(mFar.normal.z).toBeCloseTo(mNear.normal.z, 9);

    for (let k = 0; k < mNear.count; k++) {
      expect(mFar.depths[k]).toBeCloseTo(mNear.depths[k]!, 8);
      expect(mFar.points[k]!.x - far).toBeCloseTo(mNear.points[k]!.x, 7);
      expect(mFar.points[k]!.y + far * 0.5).toBeCloseTo(mNear.points[k]!.y, 7);
      expect(mFar.points[k]!.z - far * 0.25).toBeCloseTo(mNear.points[k]!.z, 7);
    }
  });

  it('guarantees adaptive hill-climbing support equals linear scan including flat face plateaus', () => {
    const scratch = new ConvexSatScratch();
    const counters = createSatCounters();
    const rng = mulberry32(9911);

    for (const meta of [metas.box, metas.hull32, metas.hull64]) {
      // 1. Test every face normal (exact plateau directions where multiple face vertices tie!)
      for (let f = 0; f < meta.faceCount; f++) {
        const dx = meta.fnx[f]!;
        const dy = meta.fny[f]!;
        const dz = meta.fnz[f]!;
        const linMin = supportMinLinear(meta, dx, dy, dz);
        const hcMin = supportMinHillClimb(meta, dx, dy, dz, f % meta.vertexCount, scratch, counters);
        expect(Math.abs(hcMin - linMin)).toBeLessThan(1e-13);

        const linNeg = supportMinLinear(meta, -dx, -dy, -dz);
        const hcNeg = supportMinHillClimb(meta, -dx, -dy, -dz, (f + 3) % meta.vertexCount, scratch, counters);
        expect(Math.abs(hcNeg - linNeg)).toBeLessThan(1e-13);
      }

      // 2. Test 200 random unit directions from varied hints
      let hint = 0;

      for (let i = 0; i < 200; i++) {
        const rx = rng() - 0.5;
        const ry = rng() - 0.5;
        const rz = rng() - 0.5;
        const inv = 1 / Math.hypot(rx, ry, rz);
        const dx = rx * inv;
        const dy = ry * inv;
        const dz = rz * inv;
        const lin = supportMinLinear(meta, dx, dy, dz);
        const hc = supportMinHillClimb(meta, dx, dy, dz, hint, scratch, counters);
        hint = scratch.i[6]!;
        expect(Math.abs(hc - lin)).toBeLessThan(1e-13);
        expect(supportMaxLinear(meta, -dx, -dy, -dz)).toBeCloseTo(-lin, 13);
      }
    }

    expect(counters.hillClimbQueries).toBeGreaterThan(500);
    // Flat box faces must trigger plateau fallback
    expect(counters.hillClimbFallbacks).toBeGreaterThan(0);
  });

  it('enforces persistent pair cache correctness, invalidation, margin retesting, and store lifecycle', () => {
    const scratch = new ConvexSatScratch();
    const store = new ConvexPairCacheStore();
    const colA = { id: 'A' };
    const colB = { id: 'B' };
    const colC = { id: 'C' };

    const mA = metas.hull32;
    const mB = metas.hull32;
    const qa = { x: 0, y: 0, z: 0, w: 1 };
    const qb = turnZ(0.2);

    // 1. Separated coherent pair: cold miss then warm cache hit
    const cacheAB = store.acquire(colA, colB, 1);
    const coldCounters = createSatCounters();
    const hit1 = evaluateConvexSat(mA, v(0, 0, 0), qa, mB, v(1.4, 0, 0), qb, scratch, { counters: coldCounters }, cacheAB);
    expect(hit1).toBe(false);
    expect(coldCounters.cacheHits).toBe(0);
    expect(cacheAB.kind).not.toBe(SatAxisKind.none);

    const warmCounters = createSatCounters();
    const hit2 = evaluateConvexSat(mA, v(0, 0, 0), qa, mB, v(1.38, 0.01, 0), qb, scratch, { counters: warmCounters }, cacheAB);
    expect(hit2).toBe(false);
    expect(warmCounters.cacheHits).toBe(1);
    expect(warmCounters.supportQueries).toBeLessThanOrEqual(2);

    // 2. Speculative margin retesting: query true separation first, then test below and above trueSep!
    const standalone = new ConvexPairCache();
    const specWide = evaluateConvexSat(mA, v(0, 0, 0), qa, mB, v(1.38, 0.01, 0), qb, scratch, { earlyExitMargin: 10 }, standalone);
    expect(specWide).toBe(true);
    const trueSep = scratch.separation;
    expect(trueSep).toBeGreaterThan(0.1);

    const specMiss = evaluateConvexSat(mA, v(0, 0, 0), qa, mB, v(1.38, 0.01, 0), qb, scratch, { earlyExitMargin: trueSep - 0.01 }, cacheAB);
    expect(specMiss).toBe(false);

    const specHit = evaluateConvexSat(mA, v(0, 0, 0), qa, mB, v(1.38, 0.01, 0), qb, scratch, { earlyExitMargin: trueSep + 0.01 }, cacheAB);
    expect(specHit).toBe(true);
    expect(Math.abs(scratch.separation - trueSep)).toBeLessThan(1e-12);

    // 3. Cached overlap NEVER proves contact: drive pair into overlap, then pull apart -> must separate!
    const ovl = evaluateConvexSat(mA, v(0, 0, 0), qa, mB, v(0.4, 0, 0), qb, scratch, undefined, cacheAB);
    expect(ovl).toBe(true);
    const sepAfterOvl = evaluateConvexSat(mA, v(0, 0, 0), qa, mB, v(2.5, 0, 0), qb, scratch, undefined, cacheAB);
    expect(sepAfterOvl).toBe(false);
    expect(scratch.separation).toBeGreaterThan(1);

    // 4. Token mismatch automatically resets stale feature indices and vertex hints (e.g. hull64 -> box)
    const bigCache = store.acquire(colA, colC, 1);
    evaluateConvexSat(metas.hull64, v(0, 0, 0), qa, metas.hull64, v(0.4, 0, 0), qb, scratch, undefined, bigCache);
    bigCache.idxA = 100;
    bigCache.hintA = 55;
    const validAfterSwap = bigCache.validateOrReset(metas.box, metas.box, metas.box, metas.box);
    expect(validAfterSwap).toBe(false);
    expect(bigCache.kind).toBe(SatAxisKind.none);
    expect(bigCache.hintA).toBe(0);

    // 5. Store lifecycle: invalidateCollider cleans both outgoing and incoming pairs and pools entries
    store.acquire(colB, colC, 2);
    expect(store.size).toBe(3);
    const removed = store.invalidateCollider(colB);
    expect(removed).toBe(2); // (A, B) and (B, C)
    expect(store.size).toBe(1);
    expect(store.get(colA, colB)).toBeUndefined();
    expect(store.get(colB, colC)).toBeUndefined();
    expect(store.get(colA, colC)).toBeDefined();
    expect(store.pooledCount).toBe(2);

    // 6. Stale-stamp pruning evicts unseen entries
    const pruned = store.pruneStale(2);
    expect(pruned).toBe(1); // (A, C) had stamp 1 < 2
    expect(store.size).toBe(0);

    // Re-acquiring reuses pooled instances
    const reused = store.acquire(colA, colB, 3);
    expect(reused.stamp).toBe(3);
    expect(store.size).toBe(1);
    store.clear();
    expect(store.size).toBe(0);
    expect(store.pooledCount).toBe(0);
  });

  it('matches legacy PolyContact on open mesh triangles and never applies closed-solid assumptions to triangles', () => {
    const scratch = new ConvexSatScratch();
    const localM = new Manifold();
    const legacyM = new Manifold();
    const legacyPoly = new PolyContact();
    const hull = new Hull();
    hull.configure(rawHulls.hull32);
    const meta = metas.hull32;
    const rng = mulberry32(314159);

    for (let i = 0; i < 120; i++) {
      const pos = v((rng() - 0.5) * 4, (rng() - 0.5) * 4, (rng() - 0.5) * 4);
      const rot = randQuat(rng);
      hull.update(pos, rot);

      // Build an open triangle near or slicing through the hull
      const base = v((rng() - 0.5) * 0.9, (rng() - 0.5) * 0.9, (rng() - 0.5) * 0.9);
      const t0 = v(base.x - 0.6, base.y, base.z - 0.4);
      const t1 = v(base.x + 0.7, base.y + (rng() - 0.5) * 0.4, base.z - 0.3);
      const t2 = v(base.x + 0.1, base.y + (rng() - 0.5) * 0.4, base.z + 0.8);

      localM.count = 0;
      const localHit = collideConvexTriangleLocal(meta, pos, rot, t0, t1, t2, 0, scratch, localM, false);

      legacyM.count = 0;
      legacyPoly.a.read(hull, pos);
      legacyPoly.b.triangle({ a: t0, b: t1, c: t2 });
      const legacyGap = legacyPoly.separate(false);
      const legacyHit = legacyGap <= 0;

      if (legacyHit) {
        legacyPoly.contacts(pos, legacyM);
      }

      if (Math.abs(legacyGap) > 1e-7) {
        expect(localHit).toBe(legacyHit);

        if (localHit && legacyHit) {
          expect(localM.count).toBeGreaterThanOrEqual(1);
          expect(localM.count).toBeLessThanOrEqual(4);
          expect(Math.hypot(localM.normal.x, localM.normal.y, localM.normal.z)).toBeCloseTo(1, 10);

          let maxLocalDepth = 0;
          let maxLegacyDepth = 0;

          for (let k = 0; k < localM.count; k++) {
            maxLocalDepth = Math.max(maxLocalDepth, localM.depths[k]!);
          }

          for (let k = 0; k < legacyM.count; k++) {
            maxLegacyDepth = Math.max(maxLegacyDepth, legacyM.depths[k]!);
          }

          expect(Math.abs(maxLocalDepth - maxLegacyDepth)).toBeLessThan(1e-6);
        }
      }
    }
  });

  it('preserves surface triangle identity, mesh seams, heightfields, casts, and resting convex stacks', () => {
    // 1. Resting 4-high convex prism stack matches primitive box stack and settles without collapse
    const world = new PhysicsWorld3D({ iterations: 10 });
    const refWorld = new PhysicsWorld3D({ iterations: 10 });
    floor(world);
    floor(refWorld);
    const brickHull = createConvexHull3D(makeBoxPoints(0.5, 0.25, 0.5));
    const brickBox = box(0.5, 0.25, 0.5);
    const stack: PhysicsBody3D[] = [];
    const refStack: PhysicsBody3D[] = [];

    for (let i = 0; i < 4; i++) {
      stack.push(world.add(new PhysicsBody3D({ shape: brickHull, position: v(0, 0.25 + i * 0.501, 0), friction: 0.6 })));
      refStack.push(refWorld.add(new PhysicsBody3D({ shape: brickBox, position: v(0, 0.25 + i * 0.501, 0), friction: 0.6 })));
    }

    step(world, 300);
    step(refWorld, 300);

    for (let i = 0; i < 4; i++) {
      expect(stack[i]!.position.y).toBeCloseTo(refStack[i]!.position.y, 2);
      expect(stack[i]!.position.y).toBeCloseTo(0.25 + i * 0.5, 1);
      expect(Math.hypot(stack[i]!.position.x, stack[i]!.position.z)).toBeLessThan(0.02);
    }

    world.destroy();
    refWorld.destroy();

    // 2. Convex hull sliding smoothly across flat heightfield and mesh seams without lateral kick
    const mesh = createTriangleMesh3D({
      vertices: [-4, 0, -3, 4, 0, -3, -4, 0, 3, 4, 0, 3],
      indices: [0, 2, 1, 1, 2, 3],
    });
    const grid = createHeightfield3D({ columns: 9, rows: 7, heights: new Float32Array(63) });

    for (const surface of [mesh, grid]) {
      const sw = new PhysicsWorld3D();
      sw.add(new PhysicsBody3D({ type: 'static', shape: surface, position: surface.type === 'mesh' ? v() : v(-4, 0, -3), friction: 0 }));
      const slider = sw.add(new PhysicsBody3D({ shape: brickHull, position: v(-2.5, 0.25, 0.1), linearVelocity: v(2.5), friction: 0 }));
      step(sw, 90);
      expect(slider.position.x).toBeCloseTo(1.25, 2);
      expect(slider.position.y).toBeCloseTo(0.25, 2);
      expect(slider.position.z).toBeCloseTo(0.1, 2);
      expect(slider.linearVelocity.x).toBeCloseTo(2.5, 2);

      // Shape cast of convex hull onto surface hits cleanly
      const hit = sw.castShape({ shape: rawHulls.hull12, position: v(0, 3, 0) }, v(0, -6, 0));
      expect(hit).not.toBeNull();
      expect(hit!.normal.y).toBeCloseTo(1, 5);
      expect(hit!.point.y).toBeCloseTo(0, 5);
      sw.destroy();
    }

    // 3. Static CCD sphere against convex hull obstacle does not tunnel
    const ccdWorld = new PhysicsWorld3D({ gravity: v() });
    const wallHull = createConvexHull3D(makeBoxPoints(0.05, 2, 2));
    ccdWorld.add(new PhysicsBody3D({ type: 'static', shape: wallHull, position: v(2, 0, 0) }));
    const bullet = ccdWorld.add(
      new PhysicsBody3D({
        shape: sphere(0.15),
        position: v(0, 0, 0),
        linearVelocity: v(200, 0, 0),
        ccd: 'static',
        restitution: 0.8,
      }),
    );
    step(ccdWorld, 5);
    expect(bullet.position.x).toBeLessThan(2);
    expect(bullet.linearVelocity.x).toBeLessThan(0);
    ccdWorld.destroy();
  });

  it('keeps per-instance scratch completely isolated across interleaved worlds and box-hull collisions', () => {
    const scratchA = new ConvexSatScratch();
    const scratchB = new ConvexSatScratch();
    const mA = new Manifold();
    const mB = new Manifold();
    const hBox = new Hull();
    const hHull = new Hull();
    hBox.configure(box(0.5, 0.5, 0.5));
    hHull.configure(rawHulls.hull32);
    hBox.update(v(0, 0, 0), { x: 0, y: 0, z: 0, w: 1 });
    hHull.update(v(0, 0.85, 0), turnZ(0.3));

    const boxMeta = fillBoxMeta(scratchA.boxMetaA, 0.5, 0.5, 0.5);
    const hitA = collideConvexHulls(boxMeta, hBox, metas.hull32, hHull, scratchA, mA);
    expect(hitA).toBe(true);

    // Run an unrelated separated collision on scratchB
    hHull.update(v(5, 5, 5), turnZ(0.3));
    const hitB = collideConvexHulls(metas.hull12, hHull, metas.hull64, hHull, scratchB, mB);
    expect(hitB).toBe(true);
    expect(scratchA.separation).toBeLessThan(0);
    expect(scratchA.normalWorldY).toBeCloseTo(1, 5);
  });
});
