import type { Body } from './Body';
import { Child } from './Collider3D';
import { dot, Vec } from './math';
import type { ContactScratch, Pair } from './Pair';

// Strict cumulative validity envelopes measured against the ORIGINAL narrowphase capture reference
// (never chained from previously recycled frames, preventing accumulated geometric drift).
const MAX_QUAT_DELTA_STATIC = 1e-8;
const MAX_QUAT_DELTA_DYNAMIC = 1e-10;
const MAX_TANGENTIAL_ESCAPE = 0.002;
const MAX_NORMAL_DRIFT = 0.001;
const MAX_RECYCLED_DEPTH = 0.004;
const MAX_DEPTH_CHANGE = 0.0015;
const DEFAULT_MAX_RECYCLED_TICKS = 4;

export interface ContactRecyclingDiagnostics {
  crossStepAttempts: number;
  crossStepHits: number;
  crossStepMisses: number;
  expiredByHorizon: number;
  invalidatedByMotion: number;
  invalidatedByTopology: number;
  invalidatedByRevision: number;
}

interface RecycleCertificate {
  captureOuterStamp: number;
  recycledSteps: number;
  epochA: number;
  epochB: number;
  layerA: number;
  maskA: number;
  layerB: number;
  maskB: number;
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

/**
 * Qualified cross-step contact recycling manager (Stage IV-C).
 *
 * Strictly separated from intra-step anchor transport (`ContactRefresh`), SAT separating-axis
 * hints (`ConvexPairCacheStore`), GJK hints, impulse warm-start state, speculative contacts,
 * and world-level motion certificates.
 *
 * Every recycled tick validates cumulative translation, cumulative rotation, tangential witness
 * escape, patch topology, geometry/mass/teleport epochs, collision filter masks, motion reversal,
 * and bounded tick horizon against the ORIGINAL narrowphase capture transforms on `Pair`.
 */
export class ContactRecycling {
  /**
   * Default disabled in production: integrated benchmarks (Stage IV-C) showed intra-step refresh
   * already captures the primary narrowphase savings while cross-step recycling regresses dynamic
   * pile/ragdoll latency and delays 10-box stack sleeping. May be enabled selectively for evaluation.
   */
  public enabled = false;
  public maxRecycledTicks = DEFAULT_MAX_RECYCLED_TICKS;
  public readonly diagnostics: ContactRecyclingDiagnostics = {
    crossStepAttempts: 0,
    crossStepHits: 0,
    crossStepMisses: 0,
    expiredByHorizon: 0,
    invalidatedByMotion: 0,
    invalidatedByTopology: 0,
    invalidatedByRevision: 0,
  };

  private readonly _certs = new Map<Pair, RecycleCertificate>();
  private readonly _delta = new Vec();

  public resetDiagnostics(): void {
    const d = this.diagnostics;
    d.crossStepAttempts = 0;
    d.crossStepHits = 0;
    d.crossStepMisses = 0;
    d.expiredByHorizon = 0;
    d.invalidatedByMotion = 0;
    d.invalidatedByTopology = 0;
    d.invalidatedByRevision = 0;
  }

  public clear(): void {
    this._certs.clear();
  }

  public drop(p: Pair): void {
    this._certs.delete(p);
  }

  /** Record fresh exact narrowphase capture metadata; never called on recycled ticks. */
  public recordCapture(p: Pair, outerStamp: number, pointCount: number): void {
    if (p.sensor || p.x.surface || p.y.surface || pointCount === 0) {
      this._certs.delete(p);

      return;
    }

    let cert = this._certs.get(p);

    if (!cert) {
      cert = {
        captureOuterStamp: outerStamp,
        recycledSteps: 0,
        epochA: p.a.geometryEpoch,
        epochB: p.b.geometryEpoch,
        layerA: p.x.layer,
        maskA: p.x.mask,
        layerB: p.y.layer,
        maskB: p.y.mask,
      };
      this._certs.set(p, cert);

      return;
    }

    cert.captureOuterStamp = outerStamp;
    cert.recycledSteps = 0;
    cert.epochA = p.a.geometryEpoch;
    cert.epochB = p.b.geometryEpoch;
    cert.layerA = p.x.layer;
    cert.maskA = p.x.mask;
    cert.layerB = p.y.layer;
    cert.maskB = p.y.mask;
  }

  /** Attempt qualified cross-step reuse on substep 0 of a new fixed tick. */
  public tryRecycle(
    a: Body,
    b: Body,
    x: Body | Child,
    y: Body | Child,
    stamp: number,
    h: number,
    scratch: ContactScratch,
    contacts: Pair[],
  ): boolean {
    if (!this.enabled || x.surface || y.surface || x.sensor || y.sensor || a.ccd === 'static' || b.ccd === 'static') {
      return false;
    }

    const p = lookupPair(a, b, x, y);

    if (!p || p.sensor || p.count === 0 || p.stamp !== stamp - 1 || p.impact) {
      return false;
    }

    const cert = this._certs.get(p);

    if (!cert) {
      return false;
    }

    this.diagnostics.crossStepAttempts++;

    if (!this._validateCertificate(a, b, x, y, p, cert, h, scratch)) {
      this.diagnostics.crossStepMisses++;

      return false;
    }

    p.updateAnchors(scratch);

    if (!this._validatePostTransport(p)) {
      this.diagnostics.invalidatedByTopology++;
      this.diagnostics.crossStepMisses++;

      return false;
    }

    cert.recycledSteps++;
    p.stamp = stamp;
    contacts.push(p);
    this.diagnostics.crossStepHits++;

    return true;
  }

  private _validateCertificate(
    a: Body,
    b: Body,
    x: Body | Child,
    y: Body | Child,
    p: Pair,
    cert: RecycleCertificate,
    h: number,
    scratch: ContactScratch,
  ): boolean {
    if (cert.recycledSteps >= this.maxRecycledTicks) {
      this.diagnostics.expiredByHorizon++;

      return false;
    }

    if (
      a.geometryEpoch !== cert.epochA ||
      b.geometryEpoch !== cert.epochB ||
      x.layer !== cert.layerA ||
      x.mask !== cert.maskA ||
      y.layer !== cert.layerB ||
      y.mask !== cert.maskB
    ) {
      this.diagnostics.invalidatedByRevision++;

      return false;
    }

    // Never recycle an incomplete polygonal support patch (< 4 points) across fixed steps.
    if ((x.box || x.convex) && (y.box || y.convex) && p.count < 4) {
      this.diagnostics.invalidatedByTopology++;

      return false;
    }

    // Reject separating or reversing normal velocity so contact exit is never delayed.
    const rvn =
      (b.linearVelocity.x - a.linearVelocity.x) * p.n.x +
      (b.linearVelocity.y - a.linearVelocity.y) * p.n.y +
      (b.linearVelocity.z - a.linearVelocity.z) * p.n.z;

    if (rvn > 1e-4) {
      this.diagnostics.invalidatedByMotion++;

      return false;
    }

    return this._validateCumulativeMotion(a, b, x, y, p, h, scratch);
  }

  private _validateCumulativeMotion(
    a: Body,
    b: Body,
    x: Body | Child,
    y: Body | Child,
    p: Pair,
    h: number,
    scratch: ContactScratch,
  ): boolean {
    const minT = Math.max(Math.min(x.minThickness, y.minThickness), 1e-4);
    const speedA =
      Math.hypot(a.linearVelocity.x, a.linearVelocity.y, a.linearVelocity.z) +
      a.reach * Math.hypot(a.angularVelocity.x, a.angularVelocity.y, a.angularVelocity.z);
    const speedB =
      Math.hypot(b.linearVelocity.x, b.linearVelocity.y, b.linearVelocity.z) +
      b.reach * Math.hypot(b.angularVelocity.x, b.angularVelocity.y, b.angularVelocity.z);

    if (speedA * h > 0.02 * minT || speedB * h > 0.02 * minT) {
      this.diagnostics.invalidatedByMotion++;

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
      this.diagnostics.invalidatedByMotion++;

      return false;
    }

    // Cumulative relative translation against ORIGINAL capture origins (prevents chained drift).
    const disp = this._delta.sub(a.centerOfMass, p.originA);
    disp.add(scratch.axis.sub(b.centerOfMass, p.originB), -1);
    const dispSq = dot(disp, disp);
    const dn = dot(disp, p.n);
    const dtSq = Math.max(0, dispSq - dn * dn);
    const maxTan = Math.min(MAX_TANGENTIAL_ESCAPE, 0.01 * Math.min(x.reach, y.reach));
    const maxNorm = Math.min(MAX_NORMAL_DRIFT, 0.01 * minT);

    if (dtSq > maxTan * maxTan || Math.abs(dn) > maxNorm) {
      this.diagnostics.invalidatedByMotion++;

      return false;
    }

    return true;
  }

  private _validatePostTransport(p: Pair): boolean {
    if (p.count === 0) {
      return false;
    }

    for (let i = 0; i < p.count; i++) {
      const c = p.points[i]!;

      if (c.depth < 0 || c.depth > MAX_RECYCLED_DEPTH || Math.abs(c.depth - c.referenceDepth) > MAX_DEPTH_CHANGE) {
        return false;
      }
    }

    return true;
  }
}
