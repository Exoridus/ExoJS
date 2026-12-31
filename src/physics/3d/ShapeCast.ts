import type { QuaternionLike } from '#math/Quaternion';
import type { Vector3Like as V } from '#math/Vector3';

import type { Body } from './Body';
import type { Child, Collider3D } from './Collider3D';
import { ConvexSatScratch, fillBoxMeta } from './convexCache';
import { computeConvexDistance } from './convexDistance';
import { collideConvexHulls } from './convexManifold';
import {
  ConvexDistanceScratch,
  DistanceAlgorithm,
  DistanceStatus,
  fillSupportFromHull,
  fillSupportTriangle,
  SupportShapeKind,
} from './convexSupport';
import { collideConvexTriangleLocal } from './convexTriangle';
import type { Hull } from './geometry';
import { Manifold } from './Manifold';
import { dot, Vec } from './math';
import type { PhysicsBody3D } from './PhysicsBody3D';
import { PolyContact } from './Polyhedron';
import { SurfaceScan } from './surface3D';
import { seam } from './surfaceContact';

/** A caller-owned hit. The normal points out of the obstacle. Depth is nonzero only at an initial overlap. */
export interface ShapeHit3D {
  body: PhysicsBody3D;
  collider: Collider3D;
  normal: { x: number; y: number; z: number };
  point: { x: number; y: number; z: number };
  fraction: number;
  depth: number;
}

const IDENTITY_ROT: QuaternionLike = { x: 0, y: 0, z: 0, w: 1 };
const ZERO_POS: V = { x: 0, y: 0, z: 0 };
const MAX_CA_ITERATIONS = 48;

/** Discard lateral triangle witnesses supported only by a shared flat edge or interior vertex. */
const isTriangleSeam = (nx: number, ny: number, nz: number, scan: SurfaceScan, mask: number): boolean => {
  if (!mask) {
    return false;
  }

  const a = scan.a;
  const b = scan.b;
  const c = scan.c;
  const e0x = b.x - a.x;
  const e0y = b.y - a.y;
  const e0z = b.z - a.z;
  const e1x = c.x - a.x;
  const e1y = c.y - a.y;
  const e1z = c.z - a.z;
  const tnx = e0y * e1z - e0z * e1y;
  const tny = e0z * e1x - e0x * e1z;
  const tnz = e0x * e1y - e0y * e1x;
  const tnLenSq = tnx * tnx + tny * tny + tnz * tnz;

  if (tnLenSq > 1e-30) {
    const inv = 1 / Math.sqrt(tnLenSq);

    if (Math.abs((nx * tnx + ny * tny + nz * tnz) * inv) > 1 - 1e-10) {
      return false;
    }
  }

  const p0 = a.x * nx + a.y * ny + a.z * nz;
  const p1 = b.x * nx + b.y * ny + b.z * nz;
  const p2 = c.x * nx + c.y * ny + c.z * nz;

  for (let i = 0; i < 3; i++) {
    if (!(mask & (1 << i))) {
      continue;
    }

    let x = p0;
    let y = p1;
    let z = p2;

    if (i === 1) {
      x = p1;
      y = p2;
      z = p0;
    } else if (i === 2) {
      x = p2;
      y = p0;
      z = p1;
    }

    if (Math.abs(x - y) < 1e-9 && x < z - 1e-10) {
      return true;
    }

    if (mask & (1 << ((i + 1) % 3)) && y < x && y < z) {
      return true;
    }
  }

  return false;
};

/** Fixed-orientation translation using analytical fast paths and local-space conservative advancement. */
export class ShapeCast {
  public readonly bounds = { min: new Vec(), max: new Vec() };
  private readonly _dist = new ConvexDistanceScratch();
  private _sat?: ConvexSatScratch;
  private _poly?: PolyContact;
  private readonly _m = new Manifold();
  private readonly _scan = new SurfaceScan();
  private readonly _delta = new Vec();
  private readonly _pA = new Vec();
  private readonly _pB = new Vec();
  private readonly _warm = new Vec();
  private readonly _distOpts: {
    algorithm: DistanceAlgorithm;
    warmStartDir: V | null;
    hintA: number;
    hintB: number;
  } = {
    algorithm: DistanceAlgorithm.auto,
    warmStartDir: null,
    hintA: 0,
    hintB: 0,
  };
  private _best = Infinity;
  private _continuous = false;
  private _departing = false;
  public hit: ShapeHit3D | null = null;
  private _out: ShapeHit3D | undefined;

  public begin(probe: Hull, d: V, out?: ShapeHit3D, continuous = false, departing = false): void {
    this._departing = departing;
    this._continuous = continuous;
    const { min, max } = probe.bounds;
    this.bounds.min.set(min.x + Math.min(0, d.x), min.y + Math.min(0, d.y), min.z + Math.min(0, d.z));
    this.bounds.max.set(max.x + Math.max(0, d.x), max.y + Math.max(0, d.y), max.z + Math.max(0, d.z));
    this._delta.copy(d);
    this.hit = null;
    this._best = Infinity;
    this._out = out;
  }

  public take(): ShapeHit3D | null {
    const hit = this.hit;
    this._best = Infinity;
    this.hit = null;
    this._out = undefined;

    return hit;
  }

  public test(probe: Hull, b: Body, c: Body | Child, skipLeaving: boolean): void {
    const origin = probe.colliderPosition;

    if (c.surface) {
      fillSupportFromHull(probe, this._dist.shapeA);
      const scan = this._scan;

      for (const i of scan.candidates(c, this.bounds)) {
        scan.triangle(c, i, origin);
        fillSupportTriangle(scan.a, scan.b, scan.c, this._dist.shapeB);
        this._advanceLocal(probe, b, c, ZERO_POS, IDENTITY_ROT, c.surface.inactive[i]!, skipLeaving, true);
      }

      return;
    }

    // Specialized O(1) analytical sphere-vs-sphere sweep.
    if (!probe.meta && !probe.box && probe.half === 0 && !c.meta && !c.box && c.half === 0) {
      this._advanceSphereSphere(probe, b, c, skipLeaving);

      return;
    }

    fillSupportFromHull(probe, this._dist.shapeA);
    fillSupportFromHull(c, this._dist.shapeB);
    this._pB.sub(c.colliderPosition, origin);
    this._advanceLocal(probe, b, c, this._pB, c.colliderRotation, 0, skipLeaving, false);
  }

  private _isImpactGap(gap: number, speed: number, dSq: number): boolean {
    return gap <= 1e-9 && (!this._continuous || gap <= 1e-15 || speed * speed > 1e-5 * dSq);
  }

  private _shouldSkip(
    fraction: number,
    gap: number,
    speed: number,
    nx: number,
    ny: number,
    nz: number,
    mask: number,
    skipLeaving: boolean,
  ): boolean {
    // A penetrating substep start already has a discrete normal and split correction.
    if (this._continuous && fraction === 0 && gap < -1e-8) {
      return true;
    }

    if (this._continuous && speed * speed <= 1e-14 * dot(this._delta, this._delta)) {
      return true;
    }

    if (this._departing && fraction === 0 && gap < 0 && speed <= 0) {
      return true;
    }

    if (skipLeaving && speed <= 1e-10 && (gap >= -1e-7 || this._continuous)) {
      return true;
    }

    if (mask !== 0 && isTriangleSeam(nx, ny, nz, this._scan, mask)) {
      return true;
    }

    return false;
  }

  private _commitHit(
    b: Body,
    c: Body | Child,
    fraction: number,
    gap: number,
    nx: number,
    ny: number,
    nz: number,
    px: number,
    py: number,
    pz: number,
  ): void {
    if (fraction === this._best && this.hit) {
      const depth = fraction === 0 ? Math.max(0, -gap) : 0;
      const previous = this.hit;

      if (
        previous.depth > depth ||
        (previous.depth === depth && (this._continuous || previous.body.id < b.id || (previous.body === b && previous.collider.id <= c.id)))
      ) {
        return;
      }
    }

    this._best = fraction;
    const hit = (this._out ??= { body: b, collider: c.collider, fraction, normal: new Vec(), point: new Vec(), depth: 0 });
    hit.body = b;
    hit.collider = c.collider;
    hit.fraction = fraction;
    hit.normal.x = -nx;
    hit.normal.y = -ny;
    hit.normal.z = -nz;
    hit.depth = fraction === 0 ? Math.max(0, -gap) : 0;
    hit.point.x = px;
    hit.point.y = py;
    hit.point.z = pz;
    this.hit = hit;
  }

  private _advanceSphereSphere(probe: Hull, b: Body, c: Body | Child, skipLeaving: boolean): void {
    const origin = probe.colliderPosition;
    const d = this._delta;
    const rx = c.colliderPosition.x - origin.x;
    const ry = c.colliderPosition.y - origin.y;
    const rz = c.colliderPosition.z - origin.z;
    const rSum = probe.radius + c.radius;
    const dist0Sq = rx * rx + ry * ry + rz * rz;
    const rSumSq = rSum * rSum;

    if (dist0Sq <= rSumSq) {
      const dist0 = Math.sqrt(dist0Sq);
      const gap = dist0 - rSum;
      let nx = 1;
      let ny = 0;
      let nz = 0;

      if (dist0 > 1e-15) {
        const inv = 1 / dist0;
        nx = rx * inv;
        ny = ry * inv;
        nz = rz * inv;
      }

      const speed = nx * d.x + ny * d.y + nz * d.z;

      if (this._shouldSkip(0, gap, speed, nx, ny, nz, 0, skipLeaving)) {
        return;
      }

      const wx = origin.x + rx - c.radius * nx;
      const wy = origin.y + ry - c.radius * ny;
      const wz = origin.z + rz - c.radius * nz;
      this._commitHit(b, c, 0, gap, nx, ny, nz, wx, wy, wz);

      return;
    }

    const dSq = d.x * d.x + d.y * d.y + d.z * d.z;
    const proj = d.x * rx + d.y * ry + d.z * rz;

    if (dSq <= 1e-30 || proj <= 0) {
      return;
    }

    const cVal = dist0Sq - rSumSq;
    const disc = proj * proj - dSq * cVal;

    if (disc < 0) {
      return;
    }

    // Numerically stable smaller root avoiding cancellation for small radii / long travels.
    const tRaw = cVal / (proj + Math.sqrt(disc));

    if (tRaw > 1 + 1e-12 || tRaw > this._best) {
      return;
    }

    const t = Math.min(1, Math.max(0, tRaw));
    const dx = rx - t * d.x;
    const dy = ry - t * d.y;
    const dz = rz - t * d.z;
    const dLenSq = dx * dx + dy * dy + dz * dz;
    const dLen = dLenSq < 1e150 ? Math.sqrt(dLenSq) : Math.hypot(dx, dy, dz);
    const inv = dLen > 1e-15 ? 1 / dLen : 1;
    const nx = dx * inv;
    const ny = dy * inv;
    const nz = dz * inv;
    const speed = nx * d.x + ny * d.y + nz * d.z;

    if (this._shouldSkip(t, 0, speed, nx, ny, nz, 0, skipLeaving)) {
      return;
    }

    const wx = origin.x + rx - c.radius * nx;
    const wy = origin.y + ry - c.radius * ny;
    const wz = origin.z + rz - c.radius * nz;
    this._commitHit(b, c, t, 0, nx, ny, nz, wx, wy, wz);
  }

  private _advanceLocal(
    probe: Hull,
    b: Body,
    c: Body | Child,
    relPosB: V,
    qB: QuaternionLike,
    mask: number,
    skipLeaving: boolean,
    isTriangle: boolean,
  ): void {
    const origin = probe.colliderPosition;
    const d = this._delta;
    const dSq = d.x * d.x + d.y * d.y + d.z * d.z;
    const dist = this._dist;
    const pA = this._pA;
    const warm = this._warm;
    const qA = probe.colliderRotation;

    let fraction = 0;
    let lastStep = 0;
    let hasWarm = false;
    let hintA = 0;
    let hintB = 0;
    let lastNx = 1;
    let lastNy = 0;
    let lastNz = 0;
    let lastBx = 0;
    let lastBy = 0;
    let lastBz = 0;

    const distOpts = this._distOpts;

    for (let iteration = 0; iteration < MAX_CA_ITERATIONS; iteration++) {
      pA.set(d.x * fraction, d.y * fraction, d.z * fraction);
      distOpts.warmStartDir = hasWarm ? warm : null;
      distOpts.hintA = hintA;
      distOpts.hintB = hintB;
      const status = computeConvexDistance(dist.shapeA, pA, qA, dist.shapeB, relPosB, qB, dist, distOpts);

      if (status === DistanceStatus.maxIterations || status === DistanceStatus.degenerate) {
        this._advanceLegacy(probe, b, c, mask, skipLeaving, isTriangle, fraction);

        return;
      }

      if (status === DistanceStatus.overlapping) {
        if (iteration === 0) {
          this._handleInitialOverlap(probe, b, c, mask, skipLeaving, isTriangle);

          return;
        }

        this._handleAdvancementOverlap(
          probe,
          b,
          c,
          relPosB,
          qB,
          mask,
          skipLeaving,
          isTriangle,
          fraction,
          lastStep,
          hintA,
          hintB,
          lastNx,
          lastNy,
          lastNz,
          lastBx,
          lastBy,
          lastBz,
        );

        return;
      }

      const primalGap = dist.distance;
      const certifiedGap = dist.distanceLowerBound;
      let nx = dist.normalWorldX;
      let ny = dist.normalWorldY;
      let nz = dist.normalWorldZ;

      // Below ~1e-10 m, normalizing (wB - wA) loses angular precision to Float64 cancellation; keep the prior well-conditioned normal.
      if (hasWarm && (primalGap < 1e-10 || certifiedGap <= 0)) {
        nx = lastNx;
        ny = lastNy;
        nz = lastNz;
      }

      const speed = nx * d.x + ny * d.y + nz * d.z;

      if (this._isImpactGap(primalGap, speed, dSq)) {
        if (!this._shouldSkip(fraction, primalGap, speed, nx, ny, nz, mask, skipLeaving)) {
          this._commitHit(
            b,
            c,
            fraction,
            primalGap,
            nx,
            ny,
            nz,
            origin.x + dist.witnessBx,
            origin.y + dist.witnessBy,
            origin.z + dist.witnessBz,
          );
        }

        return;
      }

      // Never certify a miss on `speed <= 0` without a strictly positive certified separating-plane lower bound.
      if (speed <= 0 && certifiedGap > 0) {
        return;
      }

      // Never advance on an uncertified primal distance; hand off to exact SAT from the last certified fraction.
      if (certifiedGap <= 0 || speed <= 0) {
        this._advanceLegacy(probe, b, c, mask, skipLeaving, isTriangle, fraction);

        return;
      }

      const step = certifiedGap / speed;
      fraction += step;

      if (fraction > 1 + 1e-12 || fraction > this._best) {
        return;
      }

      fraction = Math.min(1, fraction);
      lastStep = step;
      warm.set(nx, ny, nz);
      hasWarm = true;
      hintA = dist.hintA;
      hintB = dist.hintB;
      lastNx = nx;
      lastNy = ny;
      lastNz = nz;
      lastBx = dist.witnessBx;
      lastBy = dist.witnessBy;
      lastBz = dist.witnessBz;
    }

    // Never silently drop an exhausted sweep; continue exact SAT refinement from the last certified fraction.
    if (fraction <= 1 && fraction <= this._best) {
      this._advanceLegacy(probe, b, c, mask, skipLeaving, isTriangle, fraction);
    }
  }

  private _handleAdvancementOverlap(
    probe: Hull,
    b: Body,
    c: Body | Child,
    relPosB: V,
    qB: QuaternionLike,
    mask: number,
    skipLeaving: boolean,
    isTriangle: boolean,
    fraction: number,
    lastStep: number,
    hintA: number,
    hintB: number,
    lastNx: number,
    lastNy: number,
    lastNz: number,
    lastBx: number,
    lastBy: number,
    lastBz: number,
  ): void {
    // Guard against any unexpected non-rounding overshoot by retrying exact SAT from the last certified fraction.
    if (lastStep > 1e-6) {
      this._advanceLegacy(probe, b, c, mask, skipLeaving, isTriangle, Math.max(0, fraction - lastStep));

      return;
    }

    const dist = this._dist;
    const d = this._delta;
    const origin = probe.colliderPosition;
    let hitNx = lastNx;
    let hitNy = lastNy;
    let hitNz = lastNz;
    let hitBx = lastBx;
    let hitBy = lastBy;
    let hitBz = lastBz;

    if (dist.penetrationMargin > 0 && dist.coreDistance > 1e-12) {
      hitNx = dist.normalWorldX;
      hitNy = dist.normalWorldY;
      hitNz = dist.normalWorldZ;
      hitBx = dist.witnessBx;
      hitBy = dist.witnessBy;
      hitBz = dist.witnessBz;
    } else if (lastStep > 1e-10) {
      const back = Math.max(0, fraction - Math.min(lastStep * 0.5, 1e-9));
      this._pA.set(d.x * back, d.y * back, d.z * back);
      const backOpts = this._distOpts;
      backOpts.warmStartDir = this._warm;
      backOpts.hintA = hintA;
      backOpts.hintB = hintB;
      const backStatus = computeConvexDistance(dist.shapeA, this._pA, probe.colliderRotation, dist.shapeB, relPosB, qB, dist, backOpts);

      if (backStatus === DistanceStatus.separated) {
        hitNx = dist.normalWorldX;
        hitNy = dist.normalWorldY;
        hitNz = dist.normalWorldZ;
        hitBx = dist.witnessBx;
        hitBy = dist.witnessBy;
        hitBz = dist.witnessBz;
      }
    }

    const speed = hitNx * d.x + hitNy * d.y + hitNz * d.z;

    if (!this._shouldSkip(fraction, 0, speed, hitNx, hitNy, hitNz, mask, skipLeaving)) {
      this._commitHit(b, c, fraction, 0, hitNx, hitNy, hitNz, origin.x + hitBx, origin.y + hitBy, origin.z + hitBz);
    }
  }

  private _handleInitialOverlap(probe: Hull, b: Body, c: Body | Child, mask: number, skipLeaving: boolean, isTriangle: boolean): void {
    const dist = this._dist;
    const origin = probe.colliderPosition;
    const d = this._delta;

    // Fast path: sphere/capsule with separated cores already provides exact penetration depth, normal, and witness.
    if (dist.penetrationMargin > 0 && dist.coreDistance > 1e-12) {
      const gap = -dist.penetrationMargin;
      const nx = dist.normalWorldX;
      const ny = dist.normalWorldY;
      const nz = dist.normalWorldZ;
      const speed = nx * d.x + ny * d.y + nz * d.z;

      if (!this._shouldSkip(0, gap, speed, nx, ny, nz, mask, skipLeaving)) {
        const wx = origin.x + 0.5 * (dist.witnessAx + dist.witnessBx);
        const wy = origin.y + 0.5 * (dist.witnessAy + dist.witnessBy);
        const wz = origin.z + 0.5 * (dist.witnessAz + dist.witnessBz);
        this._commitHit(b, c, 0, gap, nx, ny, nz, wx, wy, wz);
      }

      return;
    }

    // Local-space SAT discrete overlap for convex/box pairs and convex/box vs triangle.
    const isPolyA = dist.shapeA.kind === SupportShapeKind.convex || dist.shapeA.kind === SupportShapeKind.box;
    const isPolyB = dist.shapeB.kind === SupportShapeKind.convex || dist.shapeB.kind === SupportShapeKind.box;

    if (isPolyA && (isPolyB || isTriangle)) {
      const sat = (this._sat ??= new ConvexSatScratch());
      const metaA = probe.meta ?? fillBoxMeta(sat.boxMetaA, probe.extent[0]!, probe.extent[1]!, probe.extent[2]!);
      const m = this._m;
      m.count = 0;

      const hit = isTriangle
        ? collideConvexTriangleLocal(metaA, origin, probe.colliderRotation, this._scan.a, this._scan.b, this._scan.c, mask, sat, m)
        : collideConvexHulls(metaA, probe, c.meta ?? fillBoxMeta(sat.boxMetaB, c.extent[0]!, c.extent[1]!, c.extent[2]!), c, sat, m);

      if (hit && m.count > 0) {
        const gap = sat.separation;
        const nx = m.normal.x;
        const ny = m.normal.y;
        const nz = m.normal.z;
        const speed = nx * d.x + ny * d.y + nz * d.z;

        if (!this._shouldSkip(0, gap, speed, nx, ny, nz, 0, skipLeaving)) {
          const p = m.points[0]!;
          this._commitHit(b, c, 0, gap, nx, ny, nz, p.x, p.y, p.z);
        }
      }

      return;
    }

    // Deep core overlap involving sphere/capsule inside a solid or triangle: use exact legacy solver once at t=0.
    this._advanceLegacy(probe, b, c, mask, skipLeaving, isTriangle);
  }

  private _advanceLegacy(
    probe: Hull,
    b: Body,
    c: Body | Child,
    mask: number,
    skipLeaving: boolean,
    isTriangle: boolean,
    startFraction = 0,
  ): void {
    const poly = (this._poly ??= new PolyContact());
    const d = this._delta;
    const origin = probe.colliderPosition;

    if (isTriangle) {
      poly.b.triangle(this._scan);
    } else {
      poly.b.read(c, origin);
    }

    poly.a.read(probe, origin);
    let fraction = startFraction;

    if (fraction > 0) {
      poly.a.center.add(d, fraction);

      for (let i = 0; i < poly.a.count; i++) {
        poly.a.vertices[i]!.add(d, fraction);
      }
    }

    for (let iteration = 0; iteration < MAX_CA_ITERATIONS; iteration++) {
      const gap = poly.separate();
      const speed = dot(poly.normal, d);

      if (gap <= 1e-9 && (!this._continuous || gap <= 1e-15 || speed * speed > 1e-5 * dot(d, d))) {
        if (this._shouldSkip(fraction, gap, speed, poly.normal.x, poly.normal.y, poly.normal.z, 0, skipLeaving) || seam(poly, mask)) {
          return;
        }

        const m = this._m;
        m.count = 0;
        poly.contacts(origin, m);
        const p = m.points[0]!;
        this._commitHit(b, c, fraction, gap, m.normal.x, m.normal.y, m.normal.z, p.x, p.y, p.z);

        return;
      }

      if (speed <= 0) {
        return;
      }

      const step = gap / speed;
      fraction += step;

      if (fraction > 1 + 1e-12 || fraction > this._best) {
        return;
      }

      fraction = Math.min(1, fraction);
      poly.a.center.add(d, step);

      for (let i = 0; i < poly.a.count; i++) {
        poly.a.vertices[i]!.add(d, step);
      }
    }
  }
}
