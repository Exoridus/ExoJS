import type { Body } from './Body';
import { Child } from './Collider3D';
import { computeConvexDistance } from './ConvexDistance';
import { ConvexDistanceScratch, createSupportShapeDesc, DistanceAlgorithm, DistanceStatus, fillSupportFromHull } from './ConvexSupport';
import type { Aabb3D } from './geometry';
import { Manifold } from './Manifold';
import { dot, squared, Vec } from './math';
import { type ContactScratch, Pair } from './Pair';

// Strict intra-step contact transport validity bounds relative to original capture reference.
// Static-dynamic pairs tolerate ~0.05 deg; dynamic-dynamic pairs require near-stationary orientation
// (~0.0016 deg) because frozen world normals on tilting stacks induce lateral creep.
const MAX_QUAT_DELTA_STATIC = 1e-7;
const MAX_QUAT_DELTA_DYNAMIC = 1e-10;
const MAX_TANGENTIAL_DRIFT = 0.004;
const MAX_NORMAL_DRIFT = 0.002;
const MAX_DEPTH_JUMP = 0.002;
const MAX_REUSE_DEPTH = 0.005;

export interface ContactRefreshDiagnostics {
  intraStepReuses: number;
  targetedRegenerations: number;
  speculativeEmitted: number;
  speculativeQueries: number;
  fullRefreshes: number;
}

const lookupPair = (a: Body, b: Body, x: Body | Child, y: Body | Child): Pair | undefined => {
  if (x instanceof Child) {
    return x.links.get(y);
  }

  if (y instanceof Child) {
    return y.links.get(x);
  }

  return a.links.get(b);
};

const bodySubstepTravel = (b: Body, h: number): number => {
  const vx = b.linearVelocity.x + b.push.x;
  const vy = b.linearVelocity.y + b.push.y;
  const vz = b.linearVelocity.z + b.push.z;
  const lin = Math.hypot(vx, vy, vz) * h;
  const wx = b.angularVelocity.x + b.turn.x;
  const wy = b.angularVelocity.y + b.turn.y;
  const wz = b.angularVelocity.z + b.turn.z;
  const rot = b.reach * Math.min(2, Math.hypot(wx, wy, wz) * h);

  return lin + rot;
};

/**
 * Production intra-step reduced collision refresh & transient speculative contact manager (Stage IV-B).
 *
 * Keeps speculative contacts strictly pooled and separate from confirmed contact patches:
 * - Positive separation `g > 0` enforces `vn >= -g / H` only (zero penetration bias, zero split,
 *   zero restitution, zero friction/torsional friction, zero confirmed events, zero sleep edges,
 *   zero warm-start state).
 * - Only emits speculative constraints for inelastic pairs (`restitution === 0`) so elastic
 *   impacts preserve exact restitution through discrete/swept TOI handling.
 * - Reuses confirmed intra-step contacts on substeps `1..N-1` ONLY when cumulative rotation,
 *   tangential witness drift, normal drift, speed, and post-transport depths satisfy strict
 *   validity bounds against the original capture reference; otherwise triggers immediate targeted
 *   narrowphase regeneration.
 */
export class ContactRefresh {
  public first = true;
  public interval = 0;
  public enabled = true;
  public readonly diagnostics: ContactRefreshDiagnostics = {
    intraStepReuses: 0,
    targetedRegenerations: 0,
    speculativeEmitted: 0,
    speculativeQueries: 0,
    fullRefreshes: 0,
  };

  private readonly _bounds = { min: new Vec(), max: new Vec() };
  private readonly _m = new Manifold();
  private readonly _delta = new Vec();
  private readonly _relPosB = new Vec();
  private readonly _specPool: Pair[] = [];
  private _specUsed = 0;
  private _dist?: ConvexDistanceScratch;
  private _shapeA?: ReturnType<typeof createSupportShapeDesc>;
  private _shapeB?: ReturnType<typeof createSupportShapeDesc>;

  public resetDiagnostics(): void {
    const d = this.diagnostics;
    d.intraStepReuses = 0;
    d.targetedRegenerations = 0;
    d.speculativeEmitted = 0;
    d.speculativeQueries = 0;
    d.fullRefreshes = 0;
  }

  public beginSubstep(first: boolean, interval: number): void {
    this.first = first;
    this.interval = interval;
    this._specUsed = 0;
  }

  public clear(): void {
    this._specPool.length = 0;
    this._specUsed = 0;
  }

  /**
   * Expand broadphase query bounds only for awake, moving, inelastic, non-sensor bodies so
   * ordinary slow/resting/elastic scenes pay zero extra broadphase candidates.
   */
  public bounds(b: Body): Aabb3D {
    if (!this.enabled || !b.invMass || b.sensor || b.restitution > 0 || b.ccd === 'static') {
      return b.bounds;
    }

    const h = this.interval;
    const vx = b.linearVelocity.x * h;
    const vy = b.linearVelocity.y * h;
    const vz = b.linearVelocity.z * h;
    const wSq = dot(b.angularVelocity, b.angularVelocity);
    const angular = wSq > 0 ? b.reach * Math.min(2, h * Math.sqrt(wSq)) : 0;

    if (vx * vx + vy * vy + vz * vz + angular * angular <= 1e-8) {
      return b.bounds;
    }

    const { min, max } = b.bounds;
    this._bounds.min.set(min.x + Math.min(0, vx) - angular, min.y + Math.min(0, vy) - angular, min.z + Math.min(0, vz) - angular);
    this._bounds.max.set(max.x + Math.max(0, vx) + angular, max.y + Math.max(0, vy) + angular, max.z + Math.max(0, vz) + angular);

    return this._bounds;
  }

  public reuse(a: Body, b: Body, x: Body | Child, y: Body | Child, stamp: number, scratch: ContactScratch, contacts: Pair[]): boolean {
    if (!this.enabled || this.first) {
      this.diagnostics.fullRefreshes++;

      return false;
    }

    if (x.surface || y.surface || x.sensor || y.sensor || a.ccd === 'static' || b.ccd === 'static') {
      this.diagnostics.targetedRegenerations++;

      return false;
    }

    const p = lookupPair(a, b, x, y);

    if (!p || p.sensor || p.count === 0 || p.stamp !== stamp - 1 || p.impact) {
      this.diagnostics.targetedRegenerations++;

      return false;
    }

    if (!this._canReusePair(a, b, x, y, p, scratch)) {
      this.diagnostics.targetedRegenerations++;

      return false;
    }

    p.updateAnchors(scratch);

    if (!this._anchorsValid(p)) {
      this.diagnostics.targetedRegenerations++;

      return false;
    }

    p.stamp = stamp;
    contacts.push(p);
    this.diagnostics.intraStepReuses++;

    return true;
  }

  private _canReusePair(a: Body, b: Body, x: Body | Child, y: Body | Child, p: Pair, scratch: ContactScratch): boolean {
    // Incomplete polygonal patches (< 4 points) can acquire a newly touching corner on the next substep.
    if ((x.box || x.convex) && (y.box || y.convex) && p.count < 4) {
      return false;
    }

    const h = this.interval;
    const minT = Math.max(Math.min(x.minThickness, y.minThickness), 1e-4);

    // Reject fast-moving or fast-rotating pairs so fresh clipped features are generated immediately.
    if (bodySubstepTravel(a, h) > 0.05 * minT || bodySubstepTravel(b, h) > 0.05 * minT) {
      return false;
    }

    const qDotA = Math.abs(
      a.rotation.x * p.rotationA.x + a.rotation.y * p.rotationA.y + a.rotation.z * p.rotationA.z + a.rotation.w * p.rotationA.w,
    );
    const qDotB = Math.abs(
      b.rotation.x * p.rotationB.x + b.rotation.y * p.rotationB.y + b.rotation.z * p.rotationB.z + b.rotation.w * p.rotationB.w,
    );

    const maxQuat = a.invMass && b.invMass ? MAX_QUAT_DELTA_DYNAMIC : MAX_QUAT_DELTA_STATIC;

    if (1 - qDotA > maxQuat || 1 - qDotB > maxQuat) {
      return false;
    }

    const disp = this._delta.sub(a.centerOfMass, p.originA);
    disp.add(scratch.axis.sub(b.centerOfMass, p.originB), -1);
    const dispSq = dot(disp, disp);

    if (dispSq === 0) {
      return true;
    }

    if (this._axialSpheres(a, b, x, y, p, disp)) {
      return true;
    }

    const dn = dot(disp, p.n);
    const dtSq = Math.max(0, dispSq - dn * dn);
    const minReach = Math.min(x.reach, y.reach);
    const maxTan = Math.min(MAX_TANGENTIAL_DRIFT, 0.03 * minReach);
    const maxNorm = Math.min(MAX_NORMAL_DRIFT, 0.02 * minT);

    return dtSq <= maxTan * maxTan && Math.abs(dn) <= maxNorm;
  }

  private _anchorsValid(p: Pair): boolean {
    if (p.count === 0) {
      return false;
    }

    // Regenerate immediately if ANY witness lifted off (depth < 0, contact topology change)
    // or compressed sharply, so warm-start impulses are never replayed on separated corners.
    for (let i = 0; i < p.count; i++) {
      const c = p.points[i]!;

      if (c.depth < 0 || c.depth > MAX_REUSE_DEPTH || c.depth > c.referenceDepth + MAX_DEPTH_JUMP) {
        return false;
      }
    }

    return true;
  }

  private _axialSpheres(a: Body, b: Body, x: Body | Child, y: Body | Child, p: Pair, displacement: Vec): boolean {
    if (x !== a || y !== b || a.shape.type !== 'sphere' || b.shape.type !== 'sphere') {
      return false;
    }

    if (
      squared(a.rotation, p.rotationA) ||
      squared(b.rotation, p.rotationB) ||
      a.rotation.w !== p.rotationA.w ||
      b.rotation.w !== p.rotationB.w
    ) {
      return false;
    }

    const distance = dot(p.n, b.centerOfMass) - dot(p.n, a.centerOfMass);

    if (distance <= 0 || distance > a.radius + b.radius) {
      return false;
    }

    const residual = this._relPosB.copy(displacement).add(p.n, -dot(p.n, displacement));

    return dot(residual, residual) === 0;
  }

  /**
   * Emit a pooled transient speculative constraint (`vn >= -g / H`) for inelastic, non-sensor,
   * closing convex solid pairs without linking, emitting events, warm-starting, or applying friction.
   */
  public predict(a: Body, b: Body, x: Body | Child, y: Body | Child, contacts: Pair[]): void {
    if (!this.enabled || x.surface || y.surface || x.sensor || y.sensor) {
      return;
    }

    if (a.restitution > 0 || b.restitution > 0 || a.ccd === 'static' || b.ccd === 'static') {
      return;
    }

    const awakeA = a.invMass > 0 && a.slot >= 0;
    const awakeB = b.invMass > 0 && b.slot >= 0;

    if (!awakeA && !awakeB) {
      return;
    }

    // Fast analytical path for sphere-vs-sphere against static (also covers exact ContactRefresh test contract).
    if (x === a && y === b && a.shape.type === 'sphere' && b.shape.type === 'sphere' && (!a.invMass || !b.invMass)) {
      this._predictStaticSphere(a, b, contacts);

      return;
    }

    this._predictGeneralConvex(a, b, x, y, contacts);
  }

  private _predictStaticSphere(a: Body, b: Body, contacts: Pair[]): void {
    const m = this._m;
    const n = m.normal.sub(b.centerOfMass, a.centerOfMass);
    const length = Math.sqrt(dot(n, n));
    const gap = length - a.radius - b.radius;

    if (gap <= 0 || length <= 1e-12) {
      return;
    }

    n.scale(1 / length);

    if ((dot(a.linearVelocity, n) - dot(b.linearVelocity, n)) * this.interval < gap) {
      return;
    }

    m.count = 0;
    m.point(-gap)
      .copy(a.centerOfMass)
      .add(n, a.radius + gap * 0.5);
    this._emitSpeculative(a, b, a, b, m, contacts);
  }

  private _predictGeneralConvex(a: Body, b: Body, x: Body | Child, y: Body | Child, contacts: Pair[]): void {
    const h = this.interval;
    const rvx = a.linearVelocity.x - b.linearVelocity.x;
    const rvy = a.linearVelocity.y - b.linearVelocity.y;
    const rvz = a.linearVelocity.z - b.linearVelocity.z;
    const linTravel = Math.hypot(rvx, rvy, rvz) * h;
    const minT = Math.max(Math.min(x.minThickness, y.minThickness), 1e-4);

    // Only emit 1-point GJK speculative contacts for fast approach where discrete steps risk overshoot;
    // slow flat-face landings use full multi-point clipped SAT manifolds without corner-torque bias.
    if (linTravel <= Math.max(5e-3, 0.05 * minT)) {
      return;
    }

    // Leave fast rotation-dominated pairs to HybridCcd swept TOI (a single plane cannot bound curved sweep).
    const rotA = x.reach * Math.hypot(a.angularVelocity.x, a.angularVelocity.y, a.angularVelocity.z) * h;
    const rotB = y.reach * Math.hypot(b.angularVelocity.x, b.angularVelocity.y, b.angularVelocity.z) * h;

    if (rotA + rotB > 0.1 * minT) {
      return;
    }

    // Quick separating-center rejection before invoking GJK distance.
    const cx = y.colliderPosition.x - x.colliderPosition.x;
    const cy = y.colliderPosition.y - x.colliderPosition.y;
    const cz = y.colliderPosition.z - x.colliderPosition.z;

    if (rvx * cx + rvy * cy + rvz * cz <= 0) {
      return;
    }

    this.diagnostics.speculativeQueries++;
    const dist = (this._dist ??= new ConvexDistanceScratch());
    const shapeA = fillSupportFromHull(x, (this._shapeA ??= createSupportShapeDesc()));
    const shapeB = fillSupportFromHull(y, (this._shapeB ??= createSupportShapeDesc()));
    const relB = this._relPosB.sub(y.colliderPosition, x.colliderPosition);

    const status = computeConvexDistance(shapeA, ZERO_VEC, x.colliderRotation, shapeB, relB, y.colliderRotation, dist, {
      algorithm: DistanceAlgorithm.auto,
    });

    if (status !== DistanceStatus.separated || dist.distance <= 0) {
      return;
    }

    const gap = dist.distance;
    const nx = dist.normalWorldX;
    const ny = dist.normalWorldY;
    const nz = dist.normalWorldZ;
    const ox = x.colliderPosition.x;
    const oy = x.colliderPosition.y;
    const oz = x.colliderPosition.z;
    const wx = ox + 0.5 * (dist.witnessAx + dist.witnessBx);
    const wy = oy + 0.5 * (dist.witnessAy + dist.witnessBy);
    const wz = oz + 0.5 * (dist.witnessAz + dist.witnessBz);

    const rax = wx - a.centerOfMass.x,
      ray = wy - a.centerOfMass.y,
      raz = wz - a.centerOfMass.z;
    const rbx = wx - b.centerOfMass.x,
      rby = wy - b.centerOfMass.y,
      rbz = wz - b.centerOfMass.z;
    const vAx = a.linearVelocity.x + (a.angularVelocity.y * raz - a.angularVelocity.z * ray);
    const vAy = a.linearVelocity.y + (a.angularVelocity.z * rax - a.angularVelocity.x * raz);
    const vAz = a.linearVelocity.z + (a.angularVelocity.x * ray - a.angularVelocity.y * rax);
    const vBx = b.linearVelocity.x + (b.angularVelocity.y * rbz - b.angularVelocity.z * rby);
    const vBy = b.linearVelocity.y + (b.angularVelocity.z * rbx - b.angularVelocity.x * rbz);
    const vBz = b.linearVelocity.z + (b.angularVelocity.x * rby - b.angularVelocity.y * rbx);
    const closing = (vAx - vBx) * nx + (vAy - vBy) * ny + (vAz - vBz) * nz;

    if (closing * h < gap) {
      return;
    }

    const m = this._m;
    m.count = 0;
    m.normal.set(nx, ny, nz);
    // Avoid injecting arbitrary GJK-corner torque on purely translating flat-face approaches against static walls.
    let px = wx,
      py = wy,
      pz = wz;

    if (rotA === 0 && rotB === 0) {
      if (a.invMass && !b.invMass) {
        const proj = (wx - a.centerOfMass.x) * nx + (wy - a.centerOfMass.y) * ny + (wz - a.centerOfMass.z) * nz;
        px = a.centerOfMass.x + proj * nx;
        py = a.centerOfMass.y + proj * ny;
        pz = a.centerOfMass.z + proj * nz;
      } else if (b.invMass && !a.invMass) {
        const proj = (wx - b.centerOfMass.x) * nx + (wy - b.centerOfMass.y) * ny + (wz - b.centerOfMass.z) * nz;
        px = b.centerOfMass.x + proj * nx;
        py = b.centerOfMass.y + proj * ny;
        pz = b.centerOfMass.z + proj * nz;
      }
    }

    m.point(-gap).set(px, py, pz);
    this._emitSpeculative(a, b, x, y, m, contacts);
  }

  private _emitSpeculative(a: Body, b: Body, x: Body | Child, y: Body | Child, m: Manifold, contacts: Pair[]): void {
    let p = this._specPool[this._specUsed];

    if (!p) {
      p = new Pair(a, b, x, y);
      this._specPool[this._specUsed] = p;
    }

    this._specUsed++;
    p.rebindSpeculative(a, b, x, y);
    p.capture(m);
    contacts.push(p);
    this.diagnostics.speculativeEmitted++;
  }
}

const ZERO_VEC = new Vec();
