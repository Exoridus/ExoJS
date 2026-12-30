import type { Body } from './Body';
import { Child } from './Collider3D';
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

// Preserve a positive gap when rounding a speculative velocity cap.
const clearance = (a: Body, b: Body): number => {
  const x = a.centerOfMass,
    y = b.centerOfMass;

  return Math.max(
    1e-11,
    16 * Number.EPSILON * Math.max(Math.abs(x.x), Math.abs(x.y), Math.abs(x.z), Math.abs(y.x), Math.abs(y.y), Math.abs(y.z)),
  );
};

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

const len3 = (x: number, y: number, z: number): number => {
  const s = x * x + y * y + z * z;

  return s < 1e150 ? Math.sqrt(s) : Math.hypot(x, y, z);
};

const bodySubstepTravel = (b: Body, h: number): number => {
  const vx = b.linearVelocity.x + b.push.x;
  const vy = b.linearVelocity.y + b.push.y;
  const vz = b.linearVelocity.z + b.push.z;
  const lin = len3(vx, vy, vz) * h;
  const wx = b.angularVelocity.x + b.turn.x;
  const wy = b.angularVelocity.y + b.turn.y;
  const wz = b.angularVelocity.z + b.turn.z;
  const rot = b.reach * Math.min(2, len3(wx, wy, wz) * h);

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
    if (!this.enabled || !b.invMass || b.sensor || b.restitution > 0 || b.ccd === 'static' || b.compound) {
      return b.bounds;
    }

    const isSphere = b.shape.type === 'sphere';

    if (!isSphere && (!b.box || dot(b.angularVelocity, b.angularVelocity) !== 0 || (b.joints?.length ?? 0) > 0)) {
      return b.bounds;
    }

    const h = this.interval;
    const vx = b.linearVelocity.x * h;
    const vy = b.linearVelocity.y * h;
    const vz = b.linearVelocity.z * h;

    if (vx * vx + vy * vy + vz * vz <= 1e-8) {
      return b.bounds;
    }

    const { min, max } = b.bounds;
    this._bounds.min.set(min.x + Math.min(0, vx), min.y + Math.min(0, vy), min.z + Math.min(0, vz));
    this._bounds.max.set(max.x + Math.max(0, vx), max.y + Math.max(0, vy), max.z + Math.max(0, vz));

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

    const h = this.interval;
    const minT = Math.max(Math.min(x.minThickness, y.minThickness), 1e-4);

    // Reject fast-moving or fast-rotating pairs so fresh clipped features are generated immediately.
    if (bodySubstepTravel(a, h) > 0.05 * minT || bodySubstepTravel(b, h) > 0.05 * minT) {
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

    if (a.compound || b.compound || (a.type !== 'static' && b.type !== 'static')) {
      return;
    }

    this._predictTranslation(a, b, contacts);
  }

  private _predictTranslation(a: Body, b: Body, contacts: Pair[]): void {
    if (a.shape.type === 'sphere' && b.shape.type === 'sphere') {
      this._predictStaticSphere(a, b, contacts);

      return;
    }

    // A single axial row is valid only when the contact patch can
    // support the resultant. Leave other impacts to the swept manifold.
    if (a.box && b.box) {
      this._predictBoxFace(a, b, contacts);
    }
  }

  private _predictStaticSphere(a: Body, b: Body, contacts: Pair[]): void {
    const m = this._m;
    const n = m.normal.sub(b.centerOfMass, a.centerOfMass);
    const length = Math.sqrt(dot(n, n));
    const gap = length - a.radius - b.radius;

    if (gap <= 10 * clearance(a, b) || length <= 1e-12) {
      return;
    }

    n.scale(1 / length);

    const velocity = a.invMass ? a.linearVelocity : b.linearVelocity;
    const transverse = this._relPosB.cross(velocity, n);

    if (
      dot(transverse, transverse) > 1e-24 * dot(velocity, velocity) ||
      (dot(a.linearVelocity, n) - dot(b.linearVelocity, n)) * this.interval <= gap
    ) {
      return;
    }

    m.count = 0;
    m.point(-gap + clearance(a, b))
      .copy(a.centerOfMass)
      .add(n, a.radius + gap * 0.5);
    this._emitSpeculative(a, b, a, b, m, contacts);
  }

  private _predictBoxFace(a: Body, b: Body, contacts: Pair[]): void {
    const mover = a.invMass ? a : b;
    const wall = mover === a ? b : a;
    const h = this.interval;
    const velocity = mover.linearVelocity;

    if (
      dot(mover.angularVelocity, mover.angularVelocity) ||
      (mover.joints?.length ?? 0) > 0 ||
      dot(velocity, velocity) * h * h <= Math.max(5e-3, 0.05 * Math.min(a.minThickness, b.minThickness)) ** 2
    ) {
      return;
    }

    this.diagnostics.speculativeQueries++;
    const offset = this._delta.sub(mover.centerOfMass, wall.colliderPosition);
    const m = this._m;

    for (let i = 0; i < 3; i++) {
      const n = wall.axes[i]!;
      const position = dot(n, offset);
      const sign = position < 0 ? -1 : 1;
      const speed = -sign * dot(n, velocity);

      if (speed <= 0) {
        continue;
      }

      for (let j = 0; j < 3; j++) {
        const axis = mover.axes[j]!;
        const cross = this._relPosB.cross(n, axis);

        if (dot(cross, cross) > 1e-24) {
          continue;
        }

        const radius = mover.extent[j]!;
        const gap = Math.abs(position) - wall.extent[i]! - radius;

        if (gap <= 10 * clearance(a, b) || speed * h <= gap) {
          continue;
        }

        // The entire translated face must fit both tangent slabs over
        // the interval. Convexity makes checking its endpoints sufficient.
        for (let k = 0; k < 3; k++) {
          if (k === i) {
            continue;
          }

          const tangent = wall.axes[k]!;
          const start = dot(offset, tangent);
          const end = start + h * dot(velocity, tangent);
          let span = 0;

          for (let l = 0; l < 3; l++) {
            span += Math.abs(dot(tangent, mover.axes[l]!)) * mover.extent[l]!;
          }

          if (Math.max(Math.abs(start), Math.abs(end)) + span > wall.extent[k]!) {
            return;
          }
        }

        m.count = 0;
        m.normal.copy(n).scale(mover === a ? -sign : sign);
        m.point(-gap + clearance(a, b))
          .copy(mover.centerOfMass)
          .add(n, -sign * radius);
        this._emitSpeculative(a, b, a, b, m, contacts);

        return;
      }
    }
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
