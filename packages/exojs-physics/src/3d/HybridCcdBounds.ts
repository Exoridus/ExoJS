import type { Body } from './Body';
import type { Child, ColliderHandle } from './Collider3D';
import type { Collision } from './Collision';
import type { ShapeConditioning } from './CollisionStrategy';
import { type Aabb3D, type Hull, overlaps } from './geometry';
import type { Joint } from './Joint3D';
import { dot, Vec, zero } from './math';
import type { ContactScratch, Pair } from './Pair';
import type { FrozenRotation } from './Rotation';
import { ShapeCast, type ShapeHit3D } from './ShapeCast';
import type { SurfaceScan } from './Surface3D';
import type { Tree } from './Tree';

/** Internal diagnostics exposed to qualification harnesses (never part of public API). */
export interface HybridCcdDiagnostics {
  substepsSwept: number;
  strategySkips: number;
  strategyDiscrete: number;
  strategySpeculative: number;
  strategySweptToi: number;
  toiQueries: number;
  toiIterations: number;
  verifiedImpacts: number;
  proximityProbes: number;
  unresolvedFallbacks: number;
  heldStalls: number;
  frozenTrajectories: number;
  guardedProjections: number;
}

export interface HybridWorldHost {
  readonly live: readonly Body[];
  readonly dynamicTree: Tree;
  readonly fixedTree: Tree;
  readonly collision: Collision;
  readonly contactScratch: ContactScratch;
  readonly restitutionThreshold: number;
  hasSurface: boolean;
  hasThinOrSurface: boolean;
  minSolidThickness: number;
  minStaticThickness: number;
  minNormalStaticThickness: number;
  minDynamicThickness: number;
  readonly thinStaticMin: Vec;
  readonly thinStaticMax: Vec;
  readonly thinStaticBounds: Aabb3D;
  eligible(a: Body, b: Body, x: Body | Child, y: Body | Child): boolean;
  link(a: Body, b: Body, x: Body | Child, y: Body | Child): Pair;
  wake(b: Body): void;
  prepareImpactJoint(joint: Joint, h: number): void;
}

export interface StaticSphereScratch {
  readonly cast: ShapeCast;
  readonly displacement: Vec;
  readonly axis: Vec;
  readonly hits: number[];
  hit?: ShapeHit3D;
}

export const createStaticSphereScratch = (): StaticSphereScratch => ({
  cast: new ShapeCast(),
  displacement: new Vec(),
  axis: new Vec(),
  hits: [],
});

/** Exact translational sphere CCD against static geometry (preserves `ccd: 'static'` contract). */
export const advanceStaticSphere = (host: HybridWorldHost, scratch: StaticSphereScratch, b: Body, h: number): void => {
  const cast = scratch.cast;
  const hits = scratch.hits;
  let remaining = h;

  for (let i = 0; i < 8 && remaining > 0; i++) {
    const d = scratch.displacement.copy(b.linearVelocity).add(b.push).scale(remaining);

    if (dot(d, d) < 1e-20) {
      b.integrate(remaining, false);

      return;
    }

    cast.begin(b, d, scratch.hit, true);
    const size = host.fixedTree.query(cast.bounds, hits, 0);

    for (let k = 0; k < size; k++) {
      const fixed = host.live[hits[k]!]!;
      const children = fixed.compound?.children;

      for (let j = -1; j < (children?.length ?? 0); j++) {
        const c = j < 0 ? fixed : children![j]!;

        if (!c.sensor && host.eligible(b, fixed, b, c)) {
          cast.test(b, fixed, c, true);
        }
      }
    }

    const hit = cast.take();

    if (!hit) {
      b.integrate(remaining, false);

      return;
    }

    scratch.hit = hit;
    const dt = remaining * hit.fraction;
    b.integrate(dt, false);
    remaining -= dt;

    if (hit.depth === 0) {
      const center = b.centerOfMass;
      const scale = Math.max(Math.abs(center.x), Math.abs(center.y), Math.abs(center.z));
      b.position.add(hit.normal, -Math.min(b.radius * 0.003, 1.1e-9 + 4 * Number.EPSILON * scale));
      b.refreshPosition();
    }

    const target = hit.body as Body;
    const c = hit.collider === target.collider ? target : (hit.collider as ColliderHandle).child!;
    const p = b.id < target.id ? host.link(b, target, b, c) : host.link(target, b, c, b);
    const m = host.collision;
    m.count = 0;
    m.normal.copy(hit.normal).scale(p.a === b ? -1 : 1);
    m.point(0).copy(b.centerOfMass).add(hit.normal, -b.radius);
    p.invalidate();
    p.capture(m);
    p.prepare(h, host.restitutionThreshold, host.contactScratch);
    p.solve(false);
  }

  b.push.copy(zero);
  b.turn.copy(zero);
  b.split = false;
};

const len3 = (x: number, y: number, z: number): number => {
  const s = x * x + y * y + z * z;

  return s < 1e150 ? Math.sqrt(s) : Math.hypot(x, y, z);
};

export const separatedDuringTranslation = (x: Hull, y: Hull, n: Vec, d: Vec): boolean => {
  // Hull.project only gives full support for boxes, capsules and spheres.
  if (x.meta || y.meta || x.surface || y.surface) {
    return false;
  }

  const a = x.colliderPosition;
  const b = y.colliderPosition;
  n.sub(b, a);
  const length = Math.sqrt(dot(n, n));

  if (!(length > 0)) {
    return false;
  }

  n.scale(1 / length);
  const scale =
    1 +
    x.reach +
    y.reach +
    Math.abs(a.x) +
    Math.abs(a.y) +
    Math.abs(a.z) +
    Math.abs(b.x) +
    Math.abs(b.y) +
    Math.abs(b.z) +
    Math.abs(d.x) +
    Math.abs(d.y) +
    Math.abs(d.z);
  const margin = 1e-7 + 128 * Number.EPSILON * scale;

  // The axes stay fixed for a single pivot translation, so the worst
  // projected gap occurs at one endpoint. Never reuse it after a move.
  return length > x.project(n) + y.project(n) + Math.max(0, dot(n, d)) + margin;
};

const testTreeCandidates = (host: HybridWorldHost, scratch: StaticSphereScratch, b: Body, x: Body | Child, count: number): boolean => {
  const cast = scratch.cast;
  const hits = scratch.hits;

  for (let k = 0; k < count; k++) {
    const fixed = host.live[hits[k]!]!;

    if (fixed === b) {
      continue;
    }

    const right = fixed.compound?.children;

    for (let j = -1; j < (right?.length ?? 0); j++) {
      const y = j < 0 ? fixed : right![j]!;

      if (!y.sensor && overlaps(cast.bounds, y === fixed ? fixed.primaryBounds : y.bounds) && host.eligible(b, fixed, x, y)) {
        if (separatedDuringTranslation(x, y, scratch.axis, scratch.displacement)) {
          continue;
        }

        cast.test(x, fixed, y, true);

        if (cast.hit !== null && cast.hit.fraction === 0) {
          return true;
        }
      }
    }
  }

  return false;
};

const sweepCorrection = (host: HybridWorldHost, scratch: StaticSphereScratch, b: Body, x: Body | Child): number => {
  if (x.sensor) {
    return 1;
  }

  const cast = scratch.cast;
  const hits = scratch.hits;
  cast.begin(x, scratch.displacement, scratch.hit, false);

  const fixedCount = host.fixedTree.query(cast.bounds, hits, 0);

  if (!testTreeCandidates(host, scratch, b, x, fixedCount)) {
    const dynCount = host.dynamicTree.query(cast.bounds, hits, 0);
    testTreeCandidates(host, scratch, b, x, dynCount);
  }

  const hit = cast.take();

  if (hit) {
    scratch.hit = hit;

    return hit.fraction;
  }

  return 1;
};

/** Clip pivot translation against all eligible bodies in the current pose. */
export const applyGuardedDisplacement = (
  host: HybridWorldHost,
  scratch: StaticSphereScratch,
  b: Body,
  dx: number,
  dy: number,
  dz: number,
  diag: HybridCcdDiagnostics,
): void => {
  if (dx === 0 && dy === 0 && dz === 0) {
    return;
  }

  // Even a submillimeter correction can penetrate a touching obstacle.
  scratch.displacement.set(dx, dy, dz);
  const left = b.compound?.children;
  let bestFrac = 1;

  for (let ci = -1; ci < (left?.length ?? 0) && bestFrac > 0; ci++) {
    bestFrac = Math.min(bestFrac, sweepCorrection(host, scratch, b, ci < 0 ? b : left![ci]!));
  }

  let frac = 1;

  if (bestFrac < 1) {
    frac = Math.max(0, bestFrac - 1e-4);
    diag.guardedProjections++;
  }

  b.position.x += dx * frac;
  b.position.y += dy * frac;
  b.position.z += dz * frac;
  b.refreshPosition();
  host.dynamicTree.move(b);
  b.invalidateMotion();
};

export const createHybridDiagnostics = (): HybridCcdDiagnostics => ({
  substepsSwept: 0,
  strategySkips: 0,
  strategyDiscrete: 0,
  strategySpeculative: 0,
  strategySweptToi: 0,
  toiQueries: 0,
  toiIterations: 0,
  verifiedImpacts: 0,
  proximityProbes: 0,
  unresolvedFallbacks: 0,
  heldStalls: 0,
  frozenTrajectories: 0,
  guardedProjections: 0,
});

export const resetHybridDiagnostics = (d: HybridCcdDiagnostics): void => {
  d.substepsSwept = 0;
  d.strategySkips = 0;
  d.strategyDiscrete = 0;
  d.strategySpeculative = 0;
  d.strategySweptToi = 0;
  d.toiQueries = 0;
  d.toiIterations = 0;
  d.verifiedImpacts = 0;
  d.proximityProbes = 0;
  d.unresolvedFallbacks = 0;
  d.heldStalls = 0;
  d.frozenTrajectories = 0;
  d.guardedProjections = 0;
};

export const createHybridWorldHost = (
  live: readonly Body[],
  dynamicTree: Tree,
  fixedTree: Tree,
  collision: Collision,
  contactScratch: ContactScratch,
  restitutionThreshold: number,
  eligible: HybridWorldHost['eligible'],
  link: HybridWorldHost['link'],
  wake: HybridWorldHost['wake'],
  prepareImpactJoint: HybridWorldHost['prepareImpactJoint'],
): HybridWorldHost => {
  const thinStaticMin = new Vec(Infinity, Infinity, Infinity);
  const thinStaticMax = new Vec(-Infinity, -Infinity, -Infinity);

  return {
    live,
    dynamicTree,
    fixedTree,
    collision,
    contactScratch,
    restitutionThreshold,
    hasSurface: false,
    hasThinOrSurface: false,
    minSolidThickness: Infinity,
    minStaticThickness: Infinity,
    minNormalStaticThickness: Infinity,
    minDynamicThickness: Infinity,
    thinStaticMin,
    thinStaticMax,
    thinStaticBounds: { min: thinStaticMin, max: thinStaticMax },
    eligible,
    link,
    wake,
    prepareImpactJoint,
  };
};

export const updateWorldConditioning = (live: readonly Body[], host: HybridWorldHost): void => {
  let hasSurface = false;
  let hasThin = false;
  let minSolid = Infinity;
  let minStatic = Infinity;
  let minNormalStatic = Infinity;
  let minDynamic = Infinity;
  const tMin = host.thinStaticMin.set(Infinity, Infinity, Infinity);
  const tMax = host.thinStaticMax.set(-Infinity, -Infinity, -Infinity);

  for (let i = 0; i < live.length; i++) {
    const b = live[i]!;

    if (!b.active) {
      continue;
    }

    const isStatic = b.type === 'static';
    const isSurface = b.surface !== null;
    const isThin = !isSurface && b.minBodyThickness < 0.12;

    if (isSurface) {
      hasSurface = true;
      hasThin = true;
    } else {
      hasThin ||= isThin;
      minSolid = Math.min(minSolid, b.minBodyThickness);

      if (isStatic) {
        minStatic = Math.min(minStatic, b.minBodyThickness);

        if (!isThin) {
          minNormalStatic = Math.min(minNormalStatic, b.minBodyThickness);
        }
      } else {
        minDynamic = Math.min(minDynamic, b.minBodyThickness);
      }
    }

    if (isStatic && (isSurface || isThin)) {
      const { min, max } = b.bounds;
      tMin.set(Math.min(tMin.x, min.x), Math.min(tMin.y, min.y), Math.min(tMin.z, min.z));
      tMax.set(Math.max(tMax.x, max.x), Math.max(tMax.y, max.y), Math.max(tMax.z, max.z));
    }
  }

  host.hasSurface = hasSurface;
  host.hasThinOrSurface = hasThin;
  host.minSolidThickness = minSolid;
  host.minStaticThickness = minStatic;
  host.minNormalStaticThickness = minNormalStatic;
  host.minDynamicThickness = minDynamic;
};

export const isSurfaceSeam = (nx: number, ny: number, nz: number, scan: SurfaceScan, mask: number): boolean => {
  if (!mask) {
    return false;
  }

  const a = scan.a,
    b = scan.b,
    c = scan.c;
  const e0x = b.x - a.x,
    e0y = b.y - a.y,
    e0z = b.z - a.z;
  const e1x = c.x - a.x,
    e1y = c.y - a.y,
    e1z = c.z - a.z;
  const tnx = e0y * e1z - e0z * e1y;
  const tny = e0z * e1x - e0x * e1z;
  const tnz = e0x * e1y - e0y * e1x;
  const lenSq = tnx * tnx + tny * tny + tnz * tnz;

  if (lenSq > 1e-30 && Math.abs((nx * tnx + ny * tny + nz * tnz) / Math.sqrt(lenSq)) > 0.999) {
    return false;
  }

  const p0 = a.x * nx + a.y * ny + a.z * nz;
  const p1 = b.x * nx + b.y * ny + b.z * nz;
  const p2 = c.x * nx + c.y * ny + c.z * nz;

  for (let i = 0; i < 3; i++) {
    if (!(mask & (1 << i))) {
      continue;
    }

    let x = p2;
    let y = p0;
    let z = p1;

    if (i === 0) {
      x = p0;
      y = p1;
      z = p2;
    } else if (i === 1) {
      x = p1;
      y = p2;
      z = p0;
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

export const estimateMaxAngularSpeed = (b: Body): number => {
  const w = b.angularVelocity;
  const turn = b.turn;
  const wSq = w.x * w.x + w.y * w.y + w.z * w.z;
  const tSq = turn.x * turn.x + turn.y * turn.y + turn.z * turn.z;
  const tSpeed = tSq > 0 ? Math.sqrt(tSq) : 0;

  if (wSq === 0) {
    return tSpeed;
  }

  if (b.inertiaClass === 'triaxial') {
    const axes = b.compound?.axes ?? b.axes;
    const i = b.inertia;
    const inv = b.inverseMoments;
    const wx = dot(axes[0], w);
    const wy = dot(axes[1], w);
    const wz = dot(axes[2], w);
    // Each axis flows for a total of h with rate <= |L| / I_axis.
    // The geodesic between split nodes cannot exceed that path length.
    const momentum = len3(i.x * wx, i.y * wy, i.z * wz);

    return Math.max(Math.sqrt(wSq), momentum * (inv.x + inv.y + inv.z)) + tSpeed;
  }

  return Math.sqrt(wSq) + tSpeed;
};

export const needsSweptCheck = (b: Body, h: number, hasThinOrSurface: boolean, minSolidT: number, frozenSpeed?: number): boolean => {
  if (b.ccd === 'static') {
    return false;
  }

  const vx = b.linearVelocity.x + b.push.x;
  const vy = b.linearVelocity.y + b.push.y;
  const vz = b.linearVelocity.z + b.push.z;
  const vSq = vx * vx + vy * vy + vz * vz;
  const minT = b.minBodyThickness;
  let limit = 0.12 * minT;

  if (b.maxBodyAspect >= 8) {
    limit = Math.min(limit, 0.04 * minT);
  }

  if (hasThinOrSurface) {
    limit = Math.min(limit, 0.015, 0.08 * minT);
  }

  // Split and physical turns compose. Opposite instantaneous spins
  // need not cancel along a precessing or subdivided trajectory.
  limit = Math.min(limit, 0.12 * minSolidT);
  const w = b.angularVelocity;
  const turn = b.turn;

  if (!w.x && !w.y && !w.z && !turn.x && !turn.y && !turn.z) {
    return !(vSq * h * h <= limit * limit);
  }

  const omegaMax = frozenSpeed ?? estimateMaxAngularSpeed(b);

  return !(Math.sqrt(vSq) * h + b.reach * Math.min(2, omegaMax * h) <= limit);
};

export interface LocalSweepScratch {
  readonly min: Vec;
  readonly max: Vec;
  readonly bounds: Aabb3D;
  readonly otherMin: Vec;
  readonly otherMax: Vec;
  readonly otherBounds: Aabb3D;
  readonly hits: number[];
}

export const createLocalSweepScratch = (): LocalSweepScratch => {
  const min = new Vec();
  const max = new Vec();
  const otherMin = new Vec();
  const otherMax = new Vec();

  return { min, max, bounds: { min, max }, otherMin, otherMax, otherBounds: { min: otherMin, max: otherMax }, hits: [] };
};

/** Lower bound on collision-free time for centered boxes under constant physical and split spins. */
export const certifiedBoxPrefix = (
  x: Body,
  y: Body | undefined,
  n: Vec,
  distance: number,
  acceleration: number,
  scale: number,
  otherRadius: number,
  limit: number,
  scratch: LocalSweepScratch,
): number => {
  const vx = scratch.min.copy(x.linearVelocity).add(x.push);
  const vy = y ? scratch.max.copy(y.linearVelocity).add(y.push) : zero;
  const closing = dot(n, vx) - dot(n, vy);
  const travel = limit * (len3(vx.x, vx.y, vx.z) + len3(vy.x, vy.y, vy.z));
  const margin =
    256 * Number.EPSILON * (Math.max(scale, travel) + x.reach + otherRadius + limit * Math.abs(closing) + acceleration * limit * limit);
  const gap = distance - margin;

  if (!(gap > x.project(n) + (y ? y.project(n) : 0))) {
    return 0;
  }

  const j = scratch.otherMin.copy(x.angularVelocity).add(x.turn);
  j.cross(n, j);
  const k = scratch.otherMax;

  if (y) {
    k.copy(y.angularVelocity).add(y.turn);
    k.cross(n, k);
  }

  // Each vertex projects to (n + t n x spin) dot r up to R (|w| + |turn|)^2 t^2 / 2.
  // Support is convex in t, so positive lower gaps at both ends certify
  // every intermediate pose. A failed bound never establishes an impact.
  let lo = 0;
  let hi = limit;

  for (let i = 0; i < 48; i++) {
    const t = i === 0 ? limit : (lo + hi) * 0.5;
    const radius = x.project(scratch.min.copy(n).add(j, t)) + (y ? y.project(scratch.max.copy(n).add(k, t)) : 0);

    if (gap > radius + t * (closing + 0.5 * acceleration * t)) {
      if (t === limit) {
        return limit;
      }

      lo = t;
    } else {
      hi = t;
    }
  }

  return lo;
};

const pairTravelLimit = (intrinsicLimit: number, minT: number, otherThickness: number): number =>
  Math.min(intrinsicLimit, otherThickness < 0.12 ? Math.min(0.015, 0.08 * minT) : Infinity, 0.12 * otherThickness);

const overlapsStaticThinOrSurface = (
  host: HybridWorldHost,
  minT: number,
  travel: number,
  intrinsicLimit: number,
  scratch: LocalSweepScratch,
): boolean => {
  if (!host.hasSurface && travel <= pairTravelLimit(intrinsicLimit, minT, host.minStaticThickness)) {
    return false;
  }

  if (travel <= 0.12 * host.minNormalStaticThickness && !overlaps(scratch.bounds, host.thinStaticBounds)) {
    return false;
  }

  const hits = scratch.hits;
  const fixedCount = host.fixedTree.query(scratch.bounds, hits, 0);

  for (let k = 0; k < fixedCount; k++) {
    const other = host.live[hits[k]!]!;

    if (
      other.active &&
      overlaps(scratch.bounds, other.bounds) &&
      (other.surface !== null || !(travel <= pairTravelLimit(intrinsicLimit, minT, other.minBodyThickness)))
    ) {
      return true;
    }
  }

  return false;
};

const overlapsDynamicThin = (
  host: HybridWorldHost,
  b: Body,
  active: readonly Body[],
  h: number,
  travel: number,
  intrinsicLimit: number,
  scratch: LocalSweepScratch,
): boolean => {
  const minT = b.minBodyThickness;

  if (travel <= pairTravelLimit(intrinsicLimit, minT, host.minDynamicThickness)) {
    return false;
  }

  const hits = scratch.hits;
  const dynCount = host.dynamicTree.query(scratch.bounds, hits, 0);

  for (let k = 0; k < dynCount; k++) {
    const other = host.live[hits[k]!]!;

    if (
      other !== b &&
      other.active &&
      other.slot < 0 &&
      overlaps(scratch.bounds, other.bounds) &&
      !(travel <= pairTravelLimit(intrinsicLimit, minT, other.minBodyThickness))
    ) {
      return true;
    }
  }

  for (let i = 0; i < active.length; i++) {
    const other = active[i]!;

    if (other === b || !other.active || travel <= pairTravelLimit(intrinsicLimit, minT, other.minBodyThickness)) {
      continue;
    }

    fillSweptAabb(other, estimateMaxAngularSpeed(other), h, scratch.otherMin, scratch.otherMax);

    if (overlaps(scratch.bounds, scratch.otherBounds)) {
      return true;
    }
  }

  return false;
};

const overlapsThinOrSurfaceLocally = (
  host: HybridWorldHost,
  b: Body,
  active: readonly Body[],
  h: number,
  travel: number,
  intrinsicLimit: number,
  omegaMax: number,
  scratch: LocalSweepScratch,
): boolean => {
  fillSweptAabb(b, omegaMax, h, scratch.min, scratch.max);

  return (
    overlapsStaticThinOrSurface(host, b.minBodyThickness, travel, intrinsicLimit, scratch) ||
    overlapsDynamicThin(host, b, active, h, travel, intrinsicLimit, scratch)
  );
};

export const needsBodyLocalSweep = (
  host: HybridWorldHost,
  b: Body,
  active: readonly Body[],
  h: number,
  scratch: LocalSweepScratch,
  frozenSpeed?: number,
): boolean => {
  if (b.ccd === 'static') {
    return false;
  }

  const vx = b.linearVelocity.x + b.push.x;
  const vy = b.linearVelocity.y + b.push.y;
  const vz = b.linearVelocity.z + b.push.z;
  const vSq = vx * vx + vy * vy + vz * vz;
  const minT = b.minBodyThickness;
  const intrinsicLimit = b.maxBodyAspect >= 8 ? 0.04 * minT : 0.12 * minT;
  const tightLimit = Math.min(
    intrinsicLimit,
    host.hasThinOrSurface ? Math.min(0.015, 0.08 * minT) : Infinity,
    0.12 * host.minSolidThickness,
  );
  const w = b.angularVelocity;
  const turn = b.turn;

  let travel: number;
  let omegaMax = 0;

  if (!w.x && !w.y && !w.z && !turn.x && !turn.y && !turn.z) {
    const dSq = vSq * h * h;

    if (dSq <= tightLimit * tightLimit) {
      return false;
    }

    if (!(dSq <= intrinsicLimit * intrinsicLimit)) {
      return true;
    }

    travel = Math.sqrt(dSq);
  } else {
    omegaMax = frozenSpeed ?? estimateMaxAngularSpeed(b);
    travel = Math.sqrt(vSq) * h + b.reach * Math.min(2, omegaMax * h);

    if (travel <= tightLimit) {
      return false;
    }

    if (!(travel <= intrinsicLimit)) {
      return true;
    }
  }

  return overlapsThinOrSurfaceLocally(host, b, active, h, travel, intrinsicLimit, omegaMax, scratch);
};

export const needsSubstepSweep = (
  host: HybridWorldHost,
  active: readonly Body[],
  h: number,
  rotation: FrozenRotation,
  scratch: LocalSweepScratch,
): boolean => {
  for (let i = 0; i < active.length; i++) {
    const b = active[i]!;

    if (!needsBodyLocalSweep(host, b, active, h, scratch)) {
      continue;
    }

    if (b.inertiaClass !== 'triaxial') {
      return true;
    }

    // The sum of principal arc lengths can greatly overstate the actual
    // geodesic rate. Use the same curve as the eventual sweep at the gate.
    rotation.freeze(b, h);
    const turn = b.turn;
    const rate = rotation.maxAngularSpeed + len3(turn.x, turn.y, turn.z);

    if (needsBodyLocalSweep(host, b, active, h, scratch, rate)) {
      return true;
    }
  }

  return false;
};

export const fillSweptAabb = (b: Body, maxOmega: number, dt: number, outMin: Vec, outMax: Vec): void => {
  const dx = (b.linearVelocity.x + b.push.x) * dt;
  const dy = (b.linearVelocity.y + b.push.y) * dt;
  const dz = (b.linearVelocity.z + b.push.z) * dt;
  const rotExpand = maxOmega > 0 ? b.reach * Math.min(2, maxOmega * dt) : 0;
  const { min, max } = b.bounds;
  const com = b.centerOfMass;
  const scale = Math.max(1, Math.abs(com.x), Math.abs(com.y), Math.abs(com.z), b.reach);
  const pad = 1e-8 + 16 * Number.EPSILON * scale;

  const min1x = min.x + Math.min(0, dx) - rotExpand;
  const min1y = min.y + Math.min(0, dy) - rotExpand;
  const min1z = min.z + Math.min(0, dz) - rotExpand;
  const max1x = max.x + Math.max(0, dx) + rotExpand;
  const max1y = max.y + Math.max(0, dy) + rotExpand;
  const max1z = max.z + Math.max(0, dz) + rotExpand;

  const r = b.reach;
  const min2x = com.x + Math.min(0, dx) - r;
  const min2y = com.y + Math.min(0, dy) - r;
  const min2z = com.z + Math.min(0, dz) - r;
  const max2x = com.x + Math.max(0, dx) + r;
  const max2y = com.y + Math.max(0, dy) + r;
  const max2z = com.z + Math.max(0, dz) + r;

  outMin.set(Math.max(min1x, min2x) - pad, Math.max(min1y, min2y) - pad, Math.max(min1z, min2z) - pad);
  outMax.set(Math.min(max1x, max2x) + pad, Math.min(max1y, max2y) + pad, Math.min(max1z, max2z) + pad);
};

export interface MutableShapeConditioning {
  minThickness: number;
  outerRadius: number;
  aspectRatio: number;
  isOpenSurface: boolean;
}

export const fillColliderConditioning = (c: Hull, out: MutableShapeConditioning): ShapeConditioning => {
  out.minThickness = c.minThickness;
  out.outerRadius = c.reach;
  out.aspectRatio = c.aspectRatio;
  out.isOpenSurface = c.surface !== null;

  return out;
};

export const colliderConditioning = (c: Hull): ShapeConditioning => ({
  minThickness: c.minThickness,
  outerRadius: c.reach,
  aspectRatio: c.aspectRatio,
  isOpenSurface: c.surface !== null,
});
