import type { Body } from './Body';
import type { Child, ColliderHandle } from './Collider3D';
import type { Collision } from './Collision';
import type { ShapeConditioning } from './CollisionStrategy';
import type { Hull } from './geometry';
import { dot, Vec, zero } from './math';
import type { ContactScratch, Pair } from './Pair';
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
  hasThinOrSurface: boolean;
  minDynamicThickness: number;
  eligible(a: Body, b: Body, x: Body | Child, y: Body | Child): boolean;
  link(a: Body, b: Body, x: Body | Child, y: Body | Child): Pair;
  wake(b: Body): void;
}

export interface StaticSphereScratch {
  readonly cast: ShapeCast;
  readonly displacement: Vec;
  readonly hits: number[];
  hit?: ShapeHit3D;
}

export const createStaticSphereScratch = (): StaticSphereScratch => ({
  cast: new ShapeCast(),
  displacement: new Vec(),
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
      b.refresh();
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

const sweepColliderAgainstFixed = (host: HybridWorldHost, scratch: StaticSphereScratch, b: Body, x: Body | Child): number => {
  const cast = scratch.cast;
  const hits = scratch.hits;
  cast.begin(x, scratch.displacement, undefined, true);
  const count = host.fixedTree.query(cast.bounds, hits, 0);

  for (let k = 0; k < count; k++) {
    const fixed = host.live[hits[k]!]!;

    if (fixed === b) {
      continue;
    }

    const right = fixed.compound?.children;

    for (let j = -1; j < (right?.length ?? 0); j++) {
      const y = j < 0 ? fixed : right![j]!;

      if (!y.sensor && host.eligible(b, fixed, x, y)) {
        cast.test(x, fixed, y, true);
      }
    }
  }

  return cast.take()?.fraction ?? 1;
};

/** Sweep-guarded translational displacement for `projectPivot` and terminal kinematic target snaps. */
export const applyGuardedDisplacement = (
  host: HybridWorldHost,
  scratch: StaticSphereScratch,
  b: Body,
  dx: number,
  dy: number,
  dz: number,
  diag: HybridCcdDiagnostics,
): void => {
  const distSq = dx * dx + dy * dy + dz * dz;

  if (distSq <= 1e-12 || !host.hasThinOrSurface) {
    b.position.x += dx;
    b.position.y += dy;
    b.position.z += dz;
    b.refresh();
    b.invalidateMotion();

    return;
  }

  scratch.displacement.set(dx, dy, dz);
  const left = b.compound?.children;
  let bestFrac = 1;

  for (let ci = -1; ci < (left?.length ?? 0); ci++) {
    const frac = sweepColliderAgainstFixed(host, scratch, b, ci < 0 ? b : left![ci]!);

    if (frac < bestFrac) {
      bestFrac = frac;
    }
  }

  const frac = bestFrac < 1 ? Math.max(0, bestFrac - 1e-4) : 1;

  if (frac < 1) {
    diag.guardedProjections++;
  }

  b.position.x += dx * frac;
  b.position.y += dy * frac;
  b.position.z += dz * frac;
  b.refresh();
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

export const updateWorldConditioning = (live: readonly Body[], host: HybridWorldHost): void => {
  let hasThin = false;
  let minDyn = Infinity;

  for (let i = 0; i < live.length; i++) {
    const b = live[i]!;

    if (!b.active) {
      continue;
    }

    if (b.surface !== null || b.minBodyThickness < 0.12) {
      hasThin = true;
    }

    if (b.invMass && b.minBodyThickness < minDyn) {
      minDyn = b.minBodyThickness;
    }
  }

  host.hasThinOrSurface = hasThin;
  host.minDynamicThickness = minDyn;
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
    const twiceT = i.x * wx * wx + i.y * wy * wy + i.z * wz * wz;

    return Math.sqrt(twiceT * Math.max(inv.x, inv.y, inv.z)) + tSpeed;
  }

  return Math.sqrt(wSq) + tSpeed;
};

export const needsSweptCheck = (b: Body, h: number, hasThinOrSurface: boolean, minDynT: number): boolean => {
  if (b.ccd === 'static') {
    return false;
  }

  const vx = b.linearVelocity.x + b.push.x;
  const vy = b.linearVelocity.y + b.push.y;
  const vz = b.linearVelocity.z + b.push.z;
  const vSq = vx * vx + vy * vy + vz * vz;
  const minT = Math.max(b.minBodyThickness, 1e-6);
  let limit = 0.12 * minT;

  if (b.maxBodyAspect >= 8) {
    limit = Math.min(limit, 0.04 * minT);
  }

  if (hasThinOrSurface) {
    limit = Math.min(limit, Math.min(0.015, 0.08 * minT));
  }

  if (b.type === 'kinematic') {
    limit = Math.min(limit, 0.12 * Math.max(minDynT, 1e-4));
  }

  // Fast squared-norm reject for ordinary slow/resting bodies (avoids Math.sqrt and triaxial inertia math).
  const w = b.angularVelocity;
  const turn = b.turn;
  const wx = w.x + turn.x;
  const wy = w.y + turn.y;
  const wz = w.z + turn.z;
  const wSq = wx * wx + wy * wy + wz * wz;
  const h2 = h * h;

  if (vSq * h2 <= 1e-8 && wSq * b.reach * b.reach * h2 <= 1e-8) {
    return false;
  }

  // Cheap upper bound on non-triaxial + triaxial rotational speed (bounded by sqrt(max(I)/min(I)) * ||w||).
  const linTravel = Math.sqrt(vSq) * h;

  if (linTravel > limit) {
    return true;
  }

  if (wSq === 0) {
    return false;
  }

  const omegaMax = estimateMaxAngularSpeed(b);
  const rotTravel = omegaMax > 0 ? b.reach * Math.min(2, omegaMax * h) : 0;

  return linTravel + rotTravel > Math.max(1e-4, limit);
};

export const needsSubstepSweep = (active: readonly Body[], h: number, hasThinOrSurface: boolean, minDynT: number): boolean => {
  for (let i = 0; i < active.length; i++) {
    if (needsSweptCheck(active[i]!, h, hasThinOrSurface, minDynT)) {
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

export const colliderConditioning = (c: Hull): ShapeConditioning => ({
  minThickness: c.minThickness,
  outerRadius: c.reach,
  aspectRatio: c.aspectRatio,
  isOpenSurface: c.surface !== null,
});
