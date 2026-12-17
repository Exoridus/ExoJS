import type { QuaternionLike, Vector3Like as V } from '@codexo/exojs/spatial';

import type { Body } from './Body';
import type { Child } from './Collider3D';
import { CollisionStage, createStrategyDecision, selectCollisionStrategy } from './CollisionStrategy';
import {
  computeConservativeToi,
  computeRotationalArmRadius,
  ConservativeAdvancementScratch,
  type SweepMotion,
  ToiFallbackReason,
  ToiStatus,
} from './ConservativeAdvancement';
import { computeConvexDistance } from './ConvexDistance';
import {
  createSupportShapeDesc,
  DistanceAlgorithm,
  DistanceStatus,
  fillSupportFromHull,
  fillSupportTriangle,
  type SupportShapeDesc,
} from './ConvexSupport';
import { type Aabb3D, overlaps } from './geometry';
import {
  advanceStaticSphere,
  applyGuardedDisplacement,
  colliderConditioning,
  createHybridDiagnostics,
  createStaticSphereScratch,
  fillSweptAabb,
  type HybridCcdDiagnostics,
  type HybridWorldHost,
  isSurfaceSeam,
  needsSubstepSweep,
  needsSweptCheck,
  resetHybridDiagnostics,
  type StaticSphereScratch,
} from './HybridCcdBounds';
import type { Joint } from './Joint3D';
import { Rot, Vec, zero } from './math';
import { FrozenBodyMotion } from './Rotation';
import { SurfaceScan } from './Surface3D';

const MAX_TOI_EVENTS = 16;
const IMPACT_TOLERANCE = 1e-5;
const IDENTITY_ROT: QuaternionLike = { x: 0, y: 0, z: 0, w: 1 };

export type { HybridCcdDiagnostics, HybridWorldHost } from './HybridCcdBounds';
export { updateWorldConditioning } from './HybridCcdBounds';

interface SweptBodyEntry {
  body: Body;
  frozen: FrozenBodyMotion;
  readonly sweptMin: Vec;
  readonly sweptMax: Vec;
  readonly bounds: Aabb3D;
  escalated: boolean;
  impacted: boolean;
}

interface PendingImpact {
  valid: boolean;
  tEvent: number;
  tContact: number;
  a: Body | null;
  b: Body | null;
  x: Body | Child | null;
  y: Body | Child | null;
  triIndex: number;
  sensor: boolean;
  nx: number;
  ny: number;
  nz: number;
  wx: number;
  wy: number;
  wz: number;
}

/**
 * World-owned automatic hybrid CCD orchestrator (Stage IV-A).
 *
 * Uses a fast zero-allocation eligibility gate so slow/resting worlds take the ordinary
 * integration path, and escalates automatically to shared Contract A `FrozenBodyMotion`
 * curves + `CollisionStrategy` + `ConservativeAdvancement` with coherent fractional TOI
 * advancement whenever linear/angular motion or thin/open geometry requires swept safety.
 */
export class HybridCcd {
  public readonly diagnostics: HybridCcdDiagnostics = createHybridDiagnostics();
  private readonly _pool: SweptBodyEntry[] = [];
  private readonly _activeMap = new Map<Body, SweptBodyEntry>();
  private readonly _hits: number[] = [];
  private readonly _seenPairs = new Set<string>();
  private readonly _zeroResolved = new Set<string>();
  private readonly _sensorsTriggered = new Set<string>();
  private readonly _islandJoints: Joint[] = [];
  private readonly _islandBodies: Body[] = [];
  private readonly _islandSeen = new Set<Body>();
  private readonly _ca = new ConservativeAdvancementScratch();
  private readonly _decision = createStrategyDecision();
  private readonly _shapeA = createSupportShapeDesc();
  private readonly _shapeB = createSupportShapeDesc();
  private readonly _offA = new Vec();
  private readonly _offB = new Vec();
  private readonly _scan = new SurfaceScan();
  private readonly _tmpPosA = new Vec();
  private readonly _tmpPosB = new Vec();
  private readonly _tmpRotA = new Rot();
  private readonly _tmpRotB = new Rot();
  private readonly _tmpSpinA = new Vec();
  private readonly _tmpSpinB = new Vec();
  private readonly _tmpColPosA = new Vec();
  private readonly _tmpColPosB = new Vec();
  private readonly _tmpColRotA = new Rot();
  private readonly _tmpColRotB = new Rot();
  private readonly _tmpRel = new Vec();
  private _sphereScratch?: StaticSphereScratch;
  private readonly _staticMotion = {
    position: new Vec(),
    rotation: new Rot(),
    linearVelocity: zero,
    angularVelocity: zero,
    localOffset: new Vec(),
    localRotation: new Rot(),
    maxAngularSpeed: 0,
    extraLinearSpeedBound: 0,
    integrationErrorBound: 0,
    boundsValid: true,
  };
  private readonly _triMotion = {
    position: new Vec(),
    rotation: IDENTITY_ROT,
    linearVelocity: zero,
    angularVelocity: zero,
    localOffset: null,
    localRotation: null,
    maxAngularSpeed: 0,
    extraLinearSpeedBound: 0,
    integrationErrorBound: 0,
    boundsValid: true,
  };
  private readonly _best: PendingImpact = {
    valid: false,
    tEvent: Infinity,
    tContact: Infinity,
    a: null,
    b: null,
    x: null,
    y: null,
    triIndex: -1,
    sensor: false,
    nx: 0,
    ny: 0,
    nz: 0,
    wx: 0,
    wy: 0,
    wz: 0,
  };

  public resetDiagnostics(): void {
    resetHybridDiagnostics(this.diagnostics);
  }

  public clear(): void {
    this._pool.length = 0;
    this._activeMap.clear();
    this._seenPairs.clear();
    this._zeroResolved.clear();
    this._sensorsTriggered.clear();
    delete this._sphereScratch?.hit;
  }

  public invalidateBody(body: Body): void {
    if (this._sphereScratch?.hit?.body === body) {
      delete this._sphereScratch.hit;
    }
  }

  public invalidateCollider(child: Child): void {
    if (this._sphereScratch?.hit?.collider === child.collider) {
      delete this._sphereScratch.hit;
    }
  }

  public advanceSphere(host: HybridWorldHost, b: Body, h: number): void {
    advanceStaticSphere(host, (this._sphereScratch ??= createStaticSphereScratch()), b, h);
  }

  /** Returns true if hybrid swept advancement handled the substep integration, false to take the fast discrete path. */
  public tryIntegrateSubstep(host: HybridWorldHost, active: readonly Body[], h: number, last: boolean): boolean {
    if (!needsSubstepSweep(active, h, host.hasThinOrSurface, host.minDynamicThickness)) {
      return false;
    }

    this.diagnostics.substepsSwept++;
    this._runFractionalSubstep(host, active, h, last);

    return true;
  }

  /**
   * Sweep-guarded displacement for `projectPivot` and terminal kinematic target snaps.
   * Prevents positional projections from teleporting a body across thin static geometry.
   */
  public applyGuardedDisplacement(host: HybridWorldHost, b: Body, dx: number, dy: number, dz: number): void {
    applyGuardedDisplacement(host, (this._sphereScratch ??= createStaticSphereScratch()), b, dx, dy, dz, this.diagnostics);
  }

  private _takeEntry(index: number, body: Body): SweptBodyEntry {
    let entry = this._pool[index];

    if (!entry) {
      const sweptMin = new Vec();
      const sweptMax = new Vec();
      entry = {
        body,
        frozen: new FrozenBodyMotion(),
        sweptMin,
        sweptMax,
        bounds: { min: sweptMin, max: sweptMax },
        escalated: false,
        impacted: false,
      };
      this._pool[index] = entry;
    }

    entry.body = body;
    entry.escalated = false;
    entry.impacted = false;

    return entry;
  }

  private _enrollBody(entries: SweptBodyEntry[], body: Body, impacted: boolean): SweptBodyEntry {
    let entry = this._activeMap.get(body);

    if (!entry) {
      entry = this._takeEntry(entries.length, body);
      entries.push(entry);
      this._activeMap.set(body, entry);
      body.boundsValid = false;
    }

    if (impacted) {
      entry.impacted = true;
    }

    return entry;
  }

  private _runFractionalSubstep(host: HybridWorldHost, active: readonly Body[], h: number, last: boolean): void {
    const entries: SweptBodyEntry[] = [];
    this._activeMap.clear();

    for (let i = 0; i < active.length; i++) {
      const b = active[i]!;

      if (b.ccd === 'static') {
        this.advanceSphere(host, b, h);
        continue;
      }

      this._enrollBody(entries, b, false);
    }

    let remaining = h;
    let lastZeroElapsed = -1;
    this._zeroResolved.clear();
    this._sensorsTriggered.clear();

    for (let eventIdx = 0; eventIdx < MAX_TOI_EVENTS && remaining > 1e-12; eventIdx++) {
      if (h - remaining !== lastZeroElapsed) {
        this._zeroResolved.clear();
        lastZeroElapsed = h - remaining;
      }

      if (this._freezeAndBoundEntries(entries, remaining, host.hasThinOrSurface, host.minDynamicThickness) === 0) {
        this._commitAll(entries, remaining, last);
        remaining = 0;
        break;
      }

      const safeLimit = this._findEarliestEvent(host, entries, remaining);
      const best = this._best;

      if (!best.valid && safeLimit >= remaining - 1e-12) {
        this._commitAll(entries, remaining, last);
        remaining = 0;
        break;
      }

      const advanceDt = best.valid ? Math.min(best.tEvent, safeLimit) : safeLimit;

      if (remaining - advanceDt <= 1e-12 && (!best.valid || best.tEvent >= remaining - 1e-12)) {
        this._commitAll(entries, remaining, last);
        remaining = 0;
        break;
      }

      if (advanceDt > 1e-12) {
        this._commitAll(entries, advanceDt, false);
        remaining = Math.max(0, remaining - advanceDt);
      }

      if (best.valid && best.tEvent <= safeLimit + 1e-12) {
        if (advanceDt <= 1e-12) {
          this._zeroResolved.add(`${best.x!.id}:${best.y!.id}:${best.triIndex}`);
        }

        this._resolveImpact(host, entries, best, h, remaining);
      } else if (advanceDt <= 1e-12) {
        this.diagnostics.heldStalls++;
        this._holdEscalated(entries);
        remaining = 0;
        break;
      }
    }

    if (remaining > 1e-12) {
      this.diagnostics.heldStalls++;
      this._holdEscalated(entries);
    }

    this._finalizeEntries(host, entries, last);
    this._activeMap.clear();
  }

  private _finalizeEntries(host: HybridWorldHost, entries: readonly SweptBodyEntry[], last: boolean): void {
    for (let i = 0; i < entries.length; i++) {
      const b = entries[i]!.body;

      if (last && b.targetPending) {
        const dx = b.target.x - b.position.x;
        const dy = b.target.y - b.position.y;
        const dz = b.target.z - b.position.z;

        if (dx * dx + dy * dy + dz * dz > 1e-10) {
          this.applyGuardedDisplacement(host, b, dx, dy, dz);
        } else {
          b.position.copy(b.target);
        }

        b.rotation.copy(b.targetRotation);
        b.refresh();
      }

      b.push.copy(zero);
      b.turn.copy(zero);
      b.split = false;
      b.boundsValid = false;
    }
  }

  private _freezeAndBoundEntries(entries: readonly SweptBodyEntry[], remaining: number, hasThin: boolean, minDyn: number): number {
    let escalatedCount = 0;

    for (let i = 0; i < entries.length; i++) {
      const e = entries[i]!;
      const b = e.body;
      e.frozen.freeze(b, remaining);
      b.boundsValid = true;
      this.diagnostics.frozenTrajectories++;
      fillSweptAabb(b, e.frozen.maxAngularSpeed, remaining, e.sweptMin, e.sweptMax);
      e.escalated = needsSweptCheck(b, remaining, hasThin, minDyn) || e.impacted;

      if (e.escalated) {
        escalatedCount++;
      }
    }

    return escalatedCount;
  }

  private _commitAll(entries: readonly SweptBodyEntry[], dt: number, last: boolean): void {
    for (let i = 0; i < entries.length; i++) {
      const e = entries[i]!;
      const b = e.body;

      if (last && b.targetPending && !e.impacted) {
        b.position.copy(b.target);
        b.rotation.copy(b.targetRotation);
        b.refresh();
      } else {
        e.frozen.commit(b, dt);
      }

      b.invalidateMotion();
    }
  }

  private _holdEscalated(entries: readonly SweptBodyEntry[]): void {
    for (let i = 0; i < entries.length; i++) {
      const e = entries[i]!;

      if (e.escalated && e.body.invMass) {
        e.body.linearVelocity.copy(zero);
        e.body.angularVelocity.copy(zero);
        e.body.invalidateMotion();
      }
    }
  }

  private _findEarliestEvent(host: HybridWorldHost, entries: readonly SweptBodyEntry[], remaining: number): number {
    const best = this._best;
    best.valid = false;
    best.tEvent = remaining;
    best.tContact = remaining;
    let safeLimit = remaining;
    this._seenPairs.clear();

    for (let i = 0; i < entries.length; i++) {
      const eA = entries[i]!;

      if (!eA.escalated) {
        continue;
      }

      const fixedCount = host.fixedTree.query(eA.bounds, this._hits, 0);

      for (let k = 0; k < fixedCount; k++) {
        safeLimit = this._evaluateBodyPair(host, eA, null, host.live[this._hits[k]!]!, remaining, safeLimit);
      }

      const dynCount = host.dynamicTree.query(eA.bounds, this._hits, 0);

      for (let k = 0; k < dynCount; k++) {
        const b = host.live[this._hits[k]!]!;

        if (b !== eA.body) {
          safeLimit = this._evaluateBodyPair(host, eA, this._activeMap.get(b) ?? null, b, remaining, safeLimit);
        }
      }

      for (let j = i + 1; j < entries.length; j++) {
        const eB = entries[j]!;

        if (overlaps(eA.bounds, eB.bounds)) {
          safeLimit = this._evaluateBodyPair(host, eA, eB, eB.body, remaining, safeLimit);
        }
      }
    }

    return safeLimit;
  }

  private _evaluateBodyPair(
    host: HybridWorldHost,
    eFirst: SweptBodyEntry,
    eSecond: SweptBodyEntry | null,
    other: Body,
    remaining: number,
    safeLimit: number,
  ): number {
    const firstBody = eFirst.body;
    const swap = other.id < firstBody.id;
    const a = swap ? other : firstBody;
    const b = swap ? firstBody : other;
    const key = `${a.id}:${b.id}`;

    if (this._seenPairs.has(key)) {
      return safeLimit;
    }

    this._seenPairs.add(key);
    const entryA = swap ? eSecond : eFirst;
    const entryB = swap ? eFirst : eSecond;

    if (!a.compound && !b.compound) {
      return host.eligible(a, b, a, b) ? this._evaluateColliderPair(host, a, b, a, b, entryA, entryB, remaining, safeLimit) : safeLimit;
    }

    const left = a.compound?.children;
    const right = b.compound?.children;
    let limit = safeLimit;

    for (let i = -1; i < (left?.length ?? 0); i++) {
      const x = i < 0 ? a : left![i]!;

      for (let j = -1; j < (right?.length ?? 0); j++) {
        const y = j < 0 ? b : right![j]!;

        if (host.eligible(a, b, x, y)) {
          limit = this._evaluateColliderPair(host, a, b, x, y, entryA, entryB, remaining, limit);
        }
      }
    }

    return limit;
  }

  private _classifyPairStrategy(
    a: Body,
    b: Body,
    x: Body | Child,
    y: Body | Child,
    entryA: SweptBodyEntry | null,
    entryB: SweptBodyEntry | null,
    shapeA: SupportShapeDesc,
    motionA: SweepMotion,
    shapeB: SupportShapeDesc,
    motionB: SweepMotion,
    remaining: number,
  ): CollisionStage {
    const relVx = motionA.linearVelocity.x - motionB.linearVelocity.x;
    const relVy = motionA.linearVelocity.y - motionB.linearVelocity.y;
    const relVz = motionA.linearVelocity.z - motionB.linearVelocity.z;
    const relLinTravel = Math.hypot(relVx, relVy, relVz) * remaining;
    const angTravelA = (motionA.maxAngularSpeed ?? 0) * computeRotationalArmRadius(shapeA, motionA.localOffset) * remaining;
    const angTravelB = (motionB.maxAngularSpeed ?? 0) * computeRotationalArmRadius(shapeB, motionB.localOffset) * remaining;
    const boundsValidA = entryA === null || entryA.frozen.valid;
    const boundsValidB = entryB === null || entryB.frozen.valid;
    const external = entryA?.impacted === true || entryB?.impacted === true || a.type === 'kinematic' || b.type === 'kinematic';
    const coupled = (a.joints?.length ?? 0) > 0 || (b.joints?.length ?? 0) > 0;

    const decision = selectCollisionStrategy(
      {
        dt: remaining,
        sweptBoundsOverlap: overlaps(entryA ? entryA.bounds : x.bounds, entryB ? entryB.bounds : y.bounds),
        relativeLinearTravel: relLinTravel,
        angularTravelA: angTravelA,
        angularTravelB: angTravelB,
        currentSeparation: null,
        hasCachedSeparatingAxis: false,
        shapeA: colliderConditioning(x),
        shapeB: colliderConditioning(y),
        motionUncertainty: 0,
        integrationErrorBound: 0,
        boundsValid: boundsValidA && boundsValidB,
        hasExternalImpulseOrKinematicOverride: external,
        constraintCoupled: coupled,
      },
      this._decision,
    );

    if (decision.stage === CollisionStage.skip && !decision.certifiedCollisionFree) {
      return CollisionStage.sweptToi;
    }

    return decision.stage;
  }

  private _evaluateColliderPair(
    host: HybridWorldHost,
    a: Body,
    b: Body,
    x: Body | Child,
    y: Body | Child,
    entryA: SweptBodyEntry | null,
    entryB: SweptBodyEntry | null,
    remaining: number,
    safeLimit: number,
  ): number {
    if (x.surface || y.surface) {
      return this._evaluateSurfacePair(host, a, b, x, y, entryA, entryB, remaining, safeLimit);
    }

    const shapeA = fillSupportFromHull(x, this._shapeA);
    const shapeB = fillSupportFromHull(y, this._shapeB);
    const motionA = this._buildMotion(a, x, entryA, this._offA);
    const motionB = this._buildMotion(b, y, entryB, this._offB);
    const stage = this._classifyPairStrategy(a, b, x, y, entryA, entryB, shapeA, motionA, shapeB, motionB, remaining);

    if (stage === CollisionStage.skip) {
      this.diagnostics.strategySkips++;

      return safeLimit;
    }

    if (stage === CollisionStage.discrete) {
      this.diagnostics.strategyDiscrete++;

      return safeLimit;
    }

    if (stage === CollisionStage.speculative) {
      this.diagnostics.strategySpeculative++;
    } else {
      this.diagnostics.strategySweptToi++;
    }

    const tLimit = Math.min(safeLimit, this._best.tEvent);

    return this._runToiQuery(host, a, b, x, y, entryA, entryB, shapeA, motionA, shapeB, motionB, -1, 0, remaining, tLimit, safeLimit);
  }

  private _evaluateSurfacePair(
    host: HybridWorldHost,
    a: Body,
    b: Body,
    x: Body | Child,
    y: Body | Child,
    entryA: SweptBodyEntry | null,
    entryB: SweptBodyEntry | null,
    remaining: number,
    safeLimit: number,
  ): number {
    const surfIsA = x.surface !== null;
    const surfCollider = surfIsA ? x : y;
    const solidBody = surfIsA ? b : a;
    const solidCollider = surfIsA ? y : x;
    const solidEntry = surfIsA ? entryB : entryA;

    if (!solidEntry) {
      return safeLimit;
    }

    const solidShape = fillSupportFromHull(solidCollider, this._shapeA);
    const solidMotion = this._buildMotion(solidBody, solidCollider, solidEntry, this._offA);
    const origin = solidMotion.position;
    this._triMotion.position.copy(origin);

    const tris = this._scan.candidates(surfCollider, solidEntry.bounds);
    const inactive = surfCollider.surface!.inactive;
    let limit = safeLimit;

    for (let i = 0; i < tris.length; i++) {
      const triIdx = tris[i]!;
      this._scan.triangle(surfCollider, triIdx, origin);
      const triShape = fillSupportTriangle(this._scan.a, this._scan.b, this._scan.c, this._shapeB);
      this.diagnostics.strategySweptToi++;
      const tLimit = Math.min(limit, this._best.tEvent);

      limit = surfIsA
        ? this._runToiQuery(
            host,
            a,
            b,
            x,
            y,
            null,
            solidEntry,
            triShape,
            this._triMotion,
            solidShape,
            solidMotion,
            triIdx,
            inactive[triIdx]!,
            remaining,
            tLimit,
            limit,
          )
        : this._runToiQuery(
            host,
            a,
            b,
            x,
            y,
            solidEntry,
            null,
            solidShape,
            solidMotion,
            triShape,
            this._triMotion,
            triIdx,
            inactive[triIdx]!,
            remaining,
            tLimit,
            limit,
          );
    }

    return limit;
  }

  private _buildMotion(body: Body, collider: Body | Child, entry: SweptBodyEntry | null, offOut: Vec): SweepMotion {
    if (entry) {
      return entry.frozen.toSweepMotion(collider, offOut);
    }

    const m = this._staticMotion;
    m.position.copy(body.centerOfMass);
    m.rotation.copy(body.rotation);
    const localCom = body.compound ? body.compound.offset : body.offset;
    offOut.sub(collider.offset, localCom);
    m.localOffset.copy(offOut);
    m.localRotation.copy(collider.localRotation);

    return m;
  }

  private _runToiQuery(
    host: HybridWorldHost,
    a: Body,
    b: Body,
    x: Body | Child,
    y: Body | Child,
    entryA: SweptBodyEntry | null,
    entryB: SweptBodyEntry | null,
    shapeA: SupportShapeDesc,
    motionA: SweepMotion,
    shapeB: SupportShapeDesc,
    motionB: SweepMotion,
    triIdx: number,
    seamMask: number,
    remaining: number,
    tLimit: number,
    safeLimit: number,
  ): number {
    if ((x.sensor || y.sensor) && this._sensorsTriggered.has(`${x.id}:${y.id}:${triIdx}`)) {
      return safeLimit;
    }

    this.diagnostics.toiQueries++;
    const status = computeConservativeToi(
      shapeA,
      motionA,
      shapeB,
      motionB,
      { dt: remaining, tMax: tLimit, impactTolerance: IMPACT_TOLERANCE },
      this._ca,
    );
    const ca = this._ca;
    this.diagnostics.toiIterations += ca.iterations;

    if (status === ToiStatus.separated && ca.certifiedCollisionFree && ca.bracketValid) {
      return safeLimit;
    }

    if (status === ToiStatus.uncertain || status === ToiStatus.maxIterations) {
      this.diagnostics.unresolvedFallbacks++;

      return !ca.bracketValid || ca.fallbackReason === ToiFallbackReason.invalidMotionBounds ? 0 : Math.min(safeLimit, ca.safeLowerBound);
    }

    if (status === ToiStatus.initialOverlap) {
      return this._handleInitialOverlap(host, a, b, x, y, entryA, entryB, triIdx, seamMask, safeLimit);
    }

    const flip = x.surface ? -1 : 1;

    if (seamMask !== 0 && isSurfaceSeam(flip * ca.normalWorldX, flip * ca.normalWorldY, flip * ca.normalWorldZ, this._scan, seamMask)) {
      return safeLimit;
    }

    if (status === ToiStatus.hit) {
      return this._handleExactHit(a, b, x, y, triIdx, safeLimit);
    }

    return status === ToiStatus.proximity && ca.bracketValid
      ? this._verifyProximityContact(a, b, x, y, entryA, entryB, shapeA, motionA, shapeB, triIdx, remaining, safeLimit)
      : safeLimit;
  }

  private _handleExactHit(a: Body, b: Body, x: Body | Child, y: Body | Child, triIdx: number, safeLimit: number): number {
    const ca = this._ca;

    if (ca.bracketValid && ca.hasExactImpactBracket && ca.safeLowerBound < this._best.tEvent) {
      this._recordImpact(
        ca.safeLowerBound,
        ca.bracketMax,
        a,
        b,
        x,
        y,
        triIdx,
        ca.normalWorldX,
        ca.normalWorldY,
        ca.normalWorldZ,
        0.5 * (ca.witnessAx + ca.witnessBx),
        0.5 * (ca.witnessAy + ca.witnessBy),
        0.5 * (ca.witnessAz + ca.witnessBz),
      );
    }

    return safeLimit;
  }

  private _handleInitialOverlap(
    host: HybridWorldHost,
    a: Body,
    b: Body,
    x: Body | Child,
    y: Body | Child,
    entryA: SweptBodyEntry | null,
    entryB: SweptBodyEntry | null,
    triIdx: number,
    seamMask: number,
    safeLimit: number,
  ): number {
    if (this._zeroResolved.has(`${x.id}:${y.id}:${triIdx}`)) {
      return safeLimit;
    }

    // GJK stops on simplex enclosure without a penetration normal; always query exact SAT / primitive narrowphase.
    if (!host.collision.test(x, y)) {
      return safeLimit;
    }

    const patch = x.surface || y.surface ? host.collision.surface?.patches[0] : host.collision;

    if (!patch || patch.count === 0) {
      return safeLimit;
    }

    const nx = patch.normal.x;
    const ny = patch.normal.y;
    const nz = patch.normal.z;
    const pt = patch.points[0]!;
    const wx = pt.x;
    const wy = pt.y;
    const wz = pt.z;

    if (seamMask !== 0 && isSurfaceSeam(x.surface ? -nx : nx, x.surface ? -ny : ny, x.surface ? -nz : nz, this._scan, seamMask)) {
      return safeLimit;
    }

    if (this._witnessClosingSpeed(a, b, entryA, entryB, 0, nx, ny, nz, wx, wy, wz, wx, wy, wz) <= 1e-6) {
      return safeLimit;
    }

    this._recordImpact(0, 0, a, b, x, y, triIdx, nx, ny, nz, wx, wy, wz);

    return safeLimit;
  }

  private _verifyProximityContact(
    a: Body,
    b: Body,
    x: Body | Child,
    y: Body | Child,
    entryA: SweptBodyEntry | null,
    entryB: SweptBodyEntry | null,
    shapeA: SupportShapeDesc,
    motionA: SweepMotion,
    shapeB: SupportShapeDesc,
    triIdx: number,
    remaining: number,
    safeLimit: number,
  ): number {
    this.diagnostics.proximityProbes++;
    const tSafe = this._ca.safeLowerBound;
    const primalGap = this._ca.remainingGap;
    const nx = this._ca.normalWorldX;
    const ny = this._ca.normalWorldY;
    const nz = this._ca.normalWorldZ;
    const wxA = this._ca.witnessAx,
      wyA = this._ca.witnessAy,
      wzA = this._ca.witnessAz;
    const wxB = this._ca.witnessBx,
      wyB = this._ca.witnessBy,
      wzB = this._ca.witnessBz;

    const closing = this._witnessClosingSpeed(a, b, entryA, entryB, tSafe, nx, ny, nz, wxA, wyA, wzA, wxB, wyB, wzB);

    if (closing <= 1e-6) {
      return safeLimit;
    }

    const origin = motionA.position;
    const probeDelta1 = Math.max(1e-7, (primalGap + 4e-6) / closing);
    const tProbe1 = Math.min(remaining, tSafe + probeDelta1);

    if (tProbe1 <= tSafe) {
      return safeLimit;
    }

    if (this._probeOverlapsAt(a, b, x, y, entryA, entryB, shapeA, shapeB, origin, tProbe1)) {
      if (tSafe < this._best.tEvent) {
        this._recordImpact(tSafe, tProbe1, a, b, x, y, triIdx, nx, ny, nz, 0.5 * (wxA + wxB), 0.5 * (wyA + wyB), 0.5 * (wzA + wzB));
      }

      return safeLimit;
    }

    const minT = Math.min(x.minThickness > 0 ? x.minThickness : 1e-3, y.minThickness > 0 ? y.minThickness : 1e-3);
    const maxExtra = Math.min(4e-5, 0.25 * minT);
    const tProbe2 = Math.min(remaining, tSafe + Math.max(probeDelta1 * 2, (primalGap + maxExtra) / closing));

    if (tProbe2 > tProbe1 && this._probeOverlapsAt(a, b, x, y, entryA, entryB, shapeA, shapeB, origin, tProbe2)) {
      if (tSafe < this._best.tEvent) {
        this._recordImpact(tSafe, tProbe2, a, b, x, y, triIdx, nx, ny, nz, 0.5 * (wxA + wxB), 0.5 * (wyA + wyB), 0.5 * (wzA + wzB));
      }

      return safeLimit;
    }

    if (tSafe > 1e-9) {
      return Math.min(safeLimit, tSafe);
    }

    return this._ca.dist.distance > 0 ? Math.min(safeLimit, tProbe1) : safeLimit;
  }

  private _probeOverlapsAt(
    a: Body,
    b: Body,
    x: Body | Child,
    y: Body | Child,
    entryA: SweptBodyEntry | null,
    entryB: SweptBodyEntry | null,
    shapeA: SupportShapeDesc,
    shapeB: SupportShapeDesc,
    origin: V,
    t: number,
  ): boolean {
    this._sampleColliderAt(a, x, entryA, origin, t, this._tmpColPosA, this._tmpColRotA);
    this._sampleColliderAt(b, y, entryB, origin, t, this._tmpColPosB, this._tmpColRotB);

    return (
      computeConvexDistance(shapeA, this._tmpColPosA, this._tmpColRotA, shapeB, this._tmpColPosB, this._tmpColRotB, this._ca.dist, {
        algorithm: DistanceAlgorithm.auto,
      }) === DistanceStatus.overlapping
    );
  }

  private _sampleColliderAt(
    body: Body,
    collider: Body | Child,
    entry: SweptBodyEntry | null,
    origin: V,
    t: number,
    outPos: Vec,
    outRot: Rot,
  ): void {
    if (collider.surface) {
      outPos.set(0, 0, 0);
      outRot.copy(IDENTITY_ROT);

      return;
    }

    const pos = this._tmpPosA;
    const rot = this._tmpRotA;

    if (entry) {
      entry.frozen.sampleState(t, pos, rot, this._tmpSpinA);
    } else {
      pos.copy(body.centerOfMass);
      rot.copy(body.rotation);
    }

    const localCom = body.compound ? body.compound.offset : body.offset;
    this._tmpRel.sub(collider.offset, localCom);

    if (this._tmpRel.x || this._tmpRel.y || this._tmpRel.z) {
      outPos.rotate(this._tmpRel, rot).add(pos).add(origin, -1);
    } else {
      outPos.sub(pos, origin);
    }

    outRot.mul(rot, collider.localRotation);
  }

  private _witnessClosingSpeed(
    a: Body,
    b: Body,
    entryA: SweptBodyEntry | null,
    entryB: SweptBodyEntry | null,
    t: number,
    nx: number,
    ny: number,
    nz: number,
    wxA: number,
    wyA: number,
    wzA: number,
    wxB: number,
    wyB: number,
    wzB: number,
  ): number {
    let vAx = 0,
      vAy = 0,
      vAz = 0;

    if (entryA) {
      entryA.frozen.sampleState(t, this._tmpPosA, this._tmpRotA, this._tmpSpinA);
      const rx = wxA - this._tmpPosA.x,
        ry = wyA - this._tmpPosA.y,
        rz = wzA - this._tmpPosA.z;
      const wa = this._tmpSpinA;
      vAx = a.linearVelocity.x + a.push.x + (wa.y * rz - wa.z * ry);
      vAy = a.linearVelocity.y + a.push.y + (wa.z * rx - wa.x * rz);
      vAz = a.linearVelocity.z + a.push.z + (wa.x * ry - wa.y * rx);
    }

    let vBx = 0,
      vBy = 0,
      vBz = 0;

    if (entryB) {
      entryB.frozen.sampleState(t, this._tmpPosB, this._tmpRotB, this._tmpSpinB);
      const rx = wxB - this._tmpPosB.x,
        ry = wyB - this._tmpPosB.y,
        rz = wzB - this._tmpPosB.z;
      const wb = this._tmpSpinB;
      vBx = b.linearVelocity.x + b.push.x + (wb.y * rz - wb.z * ry);
      vBy = b.linearVelocity.y + b.push.y + (wb.z * rx - wb.x * rz);
      vBz = b.linearVelocity.z + b.push.z + (wb.x * ry - wb.y * rx);
    }

    return (vAx - vBx) * nx + (vAy - vBy) * ny + (vAz - vBz) * nz;
  }

  private _recordImpact(
    tEvent: number,
    tContact: number,
    a: Body,
    b: Body,
    x: Body | Child,
    y: Body | Child,
    triIndex: number,
    nx: number,
    ny: number,
    nz: number,
    wx: number,
    wy: number,
    wz: number,
  ): void {
    const best = this._best;
    best.valid = true;
    best.tEvent = tEvent;
    best.tContact = tContact;
    best.a = a;
    best.b = b;
    best.x = x;
    best.y = y;
    best.triIndex = triIndex;
    best.sensor = x.sensor || y.sensor;
    best.nx = nx;
    best.ny = ny;
    best.nz = nz;
    best.wx = wx;
    best.wy = wy;
    best.wz = wz;
  }

  private _buildImpactManifold(host: HybridWorldHost, hit: PendingImpact, remaining: number): void {
    const a = hit.a!,
      b = hit.b!,
      x = hit.x!,
      y = hit.y!;
    const m = host.collision;
    const probeDt = Math.min(remaining, Math.max(0, hit.tContact - hit.tEvent));

    if (!x.surface && !y.surface && probeDt > 0 && (x.box || x.convex || y.box || y.convex)) {
      const eA = this._activeMap.get(a);
      const eB = this._activeMap.get(b);
      this._tmpPosA.copy(a.position);
      this._tmpRotA.copy(a.rotation);
      this._tmpSpinA.copy(a.angularVelocity);
      this._tmpPosB.copy(b.position);
      this._tmpRotB.copy(b.rotation);
      this._tmpSpinB.copy(b.angularVelocity);

      if (eA) {
        a.integrate(probeDt, false);
      }

      if (eB) {
        b.integrate(probeDt, false);
      }

      const ok = m.test(x, y);
      const aligned = ok && m.normal.x * hit.nx + m.normal.y * hit.ny + m.normal.z * hit.nz > 0.7;

      a.position.copy(this._tmpPosA);
      a.rotation.copy(this._tmpRotA);
      a.angularVelocity.copy(this._tmpSpinA);
      a.refresh();
      b.position.copy(this._tmpPosB);
      b.rotation.copy(this._tmpRotB);
      b.angularVelocity.copy(this._tmpSpinB);
      b.refresh();

      if (aligned && m.count > 0) {
        for (let i = 0; i < m.count; i++) {
          m.depths[i] = 0;
        }

        return;
      }
    }

    m.count = 0;
    m.normal.set(hit.nx, hit.ny, hit.nz);
    m.point(0, hit.triIndex).set(hit.wx, hit.wy, hit.wz);
  }

  private _resolveImpact(host: HybridWorldHost, entries: SweptBodyEntry[], hit: PendingImpact, h: number, remaining: number): void {
    this.diagnostics.verifiedImpacts++;
    const a = hit.a!,
      b = hit.b!,
      x = hit.x!,
      y = hit.y!;
    const p = host.link(a, b, x, y);

    if (hit.sensor || p.sensor) {
      this._sensorsTriggered.add(`${x.id}:${y.id}:${hit.triIndex}`);

      return;
    }

    host.wake(a);
    host.wake(b);
    a.push.copy(zero);
    a.turn.copy(zero);
    b.push.copy(zero);
    b.turn.copy(zero);

    this._buildImpactManifold(host, hit, remaining);

    p.invalidate();
    p.capture(host.collision);
    p.prepare(Math.max(h, 1e-6), host.restitutionThreshold, host.contactScratch);
    p.zeroImpulses();

    const joints = this._collectConnectedJoints(a, b);
    const iters = joints.length > 0 ? 8 : 4;

    for (let i = 0; i < iters; i++) {
      p.solve(false);

      for (let j = 0; j < joints.length; j++) {
        joints[j]!.solveImpactReaction();
      }
    }

    p.impact = true;
    this._invalidateAndEnrollIsland(host, entries, a, b);
  }

  private _collectConnectedJoints(a: Body, b: Body): Joint[] {
    const joints = this._islandJoints;
    const bodies = this._islandBodies;
    const seen = this._islandSeen;
    joints.length = 0;
    bodies.length = 0;
    seen.clear();

    if ((a.joints?.length ?? 0) === 0 && (b.joints?.length ?? 0) === 0) {
      return joints;
    }

    const pushBody = (body: Body): void => {
      if (body.invMass && !seen.has(body)) {
        seen.add(body);
        bodies.push(body);
      }
    };

    pushBody(a);
    pushBody(b);

    for (let i = 0; i < bodies.length; i++) {
      const cur = bodies[i]!;
      const list = cur.joints;

      if (!list) {
        continue;
      }

      for (let k = 0; k < list.length; k++) {
        const j = list[k]!;
        const other = j.other(cur);

        if (!other.active) {
          continue;
        }

        if (!joints.includes(j)) {
          j.refreshImpactPose();
          joints.push(j);
        }

        pushBody(other);
      }
    }

    return joints;
  }

  private _invalidateAndEnrollIsland(host: HybridWorldHost, entries: SweptBodyEntry[], a: Body, b: Body): void {
    const mark = (body: Body): void => {
      body.invalidateMotion();

      if (body.invMass) {
        host.wake(body);
        this._enrollBody(entries, body, true);
      } else {
        const entry = this._activeMap.get(body);

        if (entry) {
          entry.impacted = true;
        }
      }
    };

    mark(a);
    mark(b);

    for (let i = 0; i < this._islandBodies.length; i++) {
      mark(this._islandBodies[i]!);
    }
  }
}
