import type { QuaternionLike } from '@codexo/exojs/spatial';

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
import { createSupportShapeDesc, DistanceStatus, fillSupportFromHull, fillSupportTriangle, type SupportShapeDesc } from './ConvexSupport';
import { type Aabb3D, overlaps } from './geometry';
import {
  advanceStaticSphere,
  applyGuardedDisplacement,
  certifiedBoxPrefix,
  createHybridDiagnostics,
  createLocalSweepScratch,
  createStaticSphereScratch,
  fillColliderConditioning,
  fillSweptAabb,
  type HybridCcdDiagnostics,
  type HybridWorldHost,
  isSurfaceSeam,
  type MutableShapeConditioning,
  needsBodyLocalSweep,
  needsSubstepSweep,
  resetHybridDiagnostics,
  type StaticSphereScratch,
} from './HybridCcdBounds';
import {
  collectImpactIslandJoints,
  createPendingImpact,
  len3,
  pairKey,
  type PendingImpact,
  type SweptGroupPartition,
  triPairKey,
} from './HybridCcdGroups';
import type { Joint } from './Joint3D';
import { dot, Rot, Vec, zero } from './math';
import type { Pair } from './Pair';
import { FrozenBodyMotion, FrozenRotation } from './Rotation';
import { SurfaceScan } from './Surface3D';

const MAX_TOI_EVENTS = 16;
const GROUP_ISOLATION_THRESHOLD = 8;
const IMPACT_TOLERANCE = 1e-7;
const IDENTITY_ROT: QuaternionLike = { x: 0, y: 0, z: 0, w: 1 };

export type { HybridCcdDiagnostics, HybridWorldHost } from './HybridCcdBounds';
export { createHybridWorldHost, updateWorldConditioning } from './HybridCcdBounds';

interface SweptBodyEntry {
  body: Body;
  frozen: FrozenBodyMotion;
  readonly sweptMin: Vec;
  readonly sweptMax: Vec;
  readonly bounds: Aabb3D;
  escalated: boolean;
  impacted: boolean;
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
  private readonly _admission = new FrozenRotation();
  private readonly _localScratch = createLocalSweepScratch();
  private readonly _groups: SweptGroupPartition | undefined;
  private readonly _groupBodies: Body[] = [];
  private readonly _pulledBodies: Body[] = [];
  private readonly _pool: SweptBodyEntry[] = [];
  private readonly _entries: SweptBodyEntry[] = [];
  private readonly _activeMap = new Map<Body, SweptBodyEntry>();
  private readonly _hits: number[] = [];
  private _invalidMotion = false;
  private readonly _impactPairs: Pair[] = [];
  private readonly _tiePool: PendingImpact[] = [];
  private _tieCount = 0;
  private readonly _seenPairs = new Set<number | string>();
  private readonly _zeroResolved = new Set<number | string>();
  private readonly _sensorsTriggered = new Set<number | string>();
  private readonly _islandJoints: Joint[] = [];
  private readonly _islandBodies: Body[] = [];
  private readonly _islandSeen = new Set<Body>();
  private readonly _ca = new ConservativeAdvancementScratch();
  private readonly _caOptions = { dt: 0, tMax: 0, impactTolerance: IMPACT_TOLERANCE, minProgressFraction: 1e-13 };
  private readonly _condA: MutableShapeConditioning = { minThickness: 1, outerRadius: 1, aspectRatio: 1, isOpenSurface: false };
  private readonly _condB: MutableShapeConditioning = { minThickness: 1, outerRadius: 1, aspectRatio: 1, isOpenSurface: false };
  private readonly _strategyInput = {
    dt: 0,
    sweptBoundsOverlap: false,
    relativeLinearTravel: 0,
    angularTravelA: 0,
    angularTravelB: 0,
    currentSeparation: null as number | null,
    hasCachedSeparatingAxis: false,
    shapeA: null as unknown as MutableShapeConditioning,
    shapeB: null as unknown as MutableShapeConditioning,
    motionUncertainty: 0,
    integrationErrorBound: 0,
    boundsValid: true,
    hasExternalImpulseOrKinematicOverride: false,
    constraintCoupled: false,
  };
  private readonly _decision = createStrategyDecision();
  private readonly _shapeA = createSupportShapeDesc();
  private readonly _shapeB = createSupportShapeDesc();
  private readonly _offA = new Vec();
  private readonly _offB = new Vec();
  private readonly _scan = new SurfaceScan();
  private readonly _surfaceOffset = new Vec();
  private readonly _tmpPosA = new Vec();
  private readonly _tmpPosB = new Vec();
  private readonly _tmpRotA = new Rot();
  private readonly _tmpRotB = new Rot();
  private readonly _tmpSpinA = new Vec();
  private readonly _tmpSpinB = new Vec();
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
  private readonly _best: PendingImpact = createPendingImpact();

  // Only experiments supply a partition. Deferred enrollment needs a shared
  // frozen trajectory and a complete joint closure before it can own time.
  public constructor(groups?: SweptGroupPartition) {
    this._groups = groups;
  }

  public resetDiagnostics(): void {
    resetHybridDiagnostics(this.diagnostics);
  }

  public clear(): void {
    this._pool.length = 0;
    this._entries.length = 0;
    this._groupBodies.length = 0;
    this._pulledBodies.length = 0;
    this._activeMap.clear();
    this._seenPairs.clear();
    this._tiePool.length = 0;
    this._tieCount = 0;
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
  public tryIntegrateSubstep(host: HybridWorldHost, active: readonly Body[], h: number, last = false): boolean {
    if (!needsSubstepSweep(host, active, h, this._admission, this._localScratch)) {
      return false;
    }

    this.diagnostics.substepsSwept++;
    this._runFractionalSubstep(host, active, h, last);

    return true;
  }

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

  private _enrollInitialEntries(
    host: HybridWorldHost,
    active: readonly Body[],
    entries: SweptBodyEntry[],
    h: number,
    initialCount: number,
    groups: SweptGroupPartition | undefined,
  ): void {
    if (groups) {
      groups.build(host, active, h, this._admission, this._localScratch, b => this.advanceSphere(host, b, h), this._groupBodies);

      for (let i = 0; i < this._groupBodies.length; i++) {
        this._enrollBody(entries, this._groupBodies[i]!, false);
      }

      return;
    }

    for (let i = 0; i < initialCount; i++) {
      const b = active[i]!;

      if (b.ccd === 'static') {
        this.advanceSphere(host, b, h);
        continue;
      }

      this._enrollBody(entries, b, false);
    }
  }

  private _runFractionalSubstep(host: HybridWorldHost, active: readonly Body[], h: number, last: boolean): void {
    const entries = this._entries;
    entries.length = 0;
    this._activeMap.clear();
    const initialCount = active.length;
    const groups = initialCount > GROUP_ISOLATION_THRESHOLD ? this._groups : undefined;
    this._enrollInitialEntries(host, active, entries, h, initialCount, groups);

    let remaining = h;
    let elapsed = 0;
    this._zeroResolved.clear();
    this._sensorsTriggered.clear();

    let impacts = 0,
      prefixes = 0;

    while (impacts < MAX_TOI_EVENTS && prefixes < MAX_TOI_EVENTS && remaining > 0) {
      if (this._freezeAndBoundEntries(host, active, entries, remaining, elapsed, initialCount, groups) === 0) {
        this._commitAll(entries, remaining);
        remaining = 0;
        break;
      }

      const safeLimit = this._findEarliestEvent(host, entries, remaining);
      const best = this._best;

      const advanceDt = this._invalidMotion ? 0 : Math.min(best.tEvent, safeLimit);

      if (advanceDt > 0) {
        this._zeroResolved.clear();
        this._commitAll(entries, advanceDt);
        elapsed += advanceDt;
        remaining = Math.max(0, remaining - advanceDt);
      }

      // An impact is a velocity jump even when its right-hand interval
      // is empty. A shorter certified prefix never authorizes that jump.
      if (!this._invalidMotion && best.valid && best.tEvent <= safeLimit) {
        impacts++;
        this._resolveImpacts(host, entries, best, h);
      } else if (advanceDt) {
        prefixes++;
      } else {
        this.diagnostics.heldStalls++;
        this._holdEscalated(entries);
        remaining = 0;
        break;
      }
    }

    if (remaining > 0) {
      this.diagnostics.heldStalls++;
      this._holdEscalated(entries);
    }

    this._finalizeEntries(entries);
    entries.length = 0;
    this._activeMap.clear();

    if (groups && groups.deferredCount > 0) {
      const states = groups.states;

      for (let i = 0; i < initialCount; i++) {
        if (states[i] === 0) {
          active[i]!.integrate(h, last);
        }
      }
    }
  }

  private _finalizeEntries(entries: readonly SweptBodyEntry[]): void {
    for (let i = 0; i < entries.length; i++) {
      const b = entries[i]!.body;

      b.push.copy(zero);
      b.turn.copy(zero);
      b.split = false;
      b.boundsValid = false;
    }
  }

  private _freezeAndBoundEntries(
    host: HybridWorldHost,
    active: readonly Body[],
    entries: SweptBodyEntry[],
    remaining: number,
    elapsed: number,
    initialCount: number,
    groups: SweptGroupPartition | undefined,
  ): number {
    let escalatedCount = 0;
    const pulled = this._pulledBodies;

    for (let i = 0; i < entries.length; i++) {
      const e = entries[i]!;
      const b = e.body;
      e.frozen.freeze(b, remaining);
      b.boundsValid = true;
      this.diagnostics.frozenTrajectories++;
      fillSweptAabb(b, e.frozen.maxAngularSpeed, remaining, e.sweptMin, e.sweptMax);
      e.escalated ||= e.impacted || needsBodyLocalSweep(host, b, active, remaining, this._localScratch, e.frozen.maxAngularSpeed);

      if (e.escalated) {
        escalatedCount++;
      }

      if (groups && groups.deferredCount > 0) {
        pulled.length = 0;
        groups.pullOverlappingDeferred(active, initialCount, e.bounds, pulled);

        for (let k = 0; k < pulled.length; k++) {
          const other = pulled[k]!;
          const otherEntry = this._enrollBody(entries, other, true);

          if (elapsed > 0) {
            otherEntry.frozen.freeze(other, elapsed);
            otherEntry.frozen.commit(other, elapsed);
            other.invalidateMotion();
          }
        }
      }
    }

    return escalatedCount;
  }

  private _commitAll(entries: readonly SweptBodyEntry[], dt: number): void {
    for (let i = 0; i < entries.length; i++) {
      const e = entries[i]!;
      const b = e.body;

      e.frozen.commit(b, dt);
      b.invalidateMotion();
    }
  }

  private _holdEscalated(entries: readonly SweptBodyEntry[]): void {
    for (let i = 0; i < entries.length; i++) {
      const e = entries[i]!;

      // No residual position or rotation snap may override a failed sweep.
      if (e.body.targetPending) {
        e.body.targetPending = false;
        e.body.linearVelocity.copy(zero);
        e.body.angularVelocity.copy(zero);
        e.body.invalidateMotion();
      }

      if (e.escalated && e.body.invMass) {
        e.body.linearVelocity.copy(zero);
        e.body.angularVelocity.copy(zero);
        e.body.invalidateMotion();
      }
    }
  }

  private _findEarliestEvent(host: HybridWorldHost, entries: readonly SweptBodyEntry[], remaining: number): number {
    const best = this._best;
    this._invalidMotion = false;
    best.valid = false;
    best.tEvent = remaining;
    let safeLimit = remaining;
    this._seenPairs.clear();
    this._tieCount = 0;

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

      for (let j = 0; j < entries.length; j++) {
        const eB = entries[j]!;

        if (j !== i && overlaps(eA.bounds, eB.bounds)) {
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
    const key = pairKey(a.id, b.id);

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
    const input = this._strategyInput;
    input.dt = remaining;
    input.sweptBoundsOverlap = overlaps(entryA ? entryA.bounds : x.bounds, entryB ? entryB.bounds : y.bounds);
    input.relativeLinearTravel = len3(relVx, relVy, relVz) * remaining;
    input.angularTravelA = (motionA.maxAngularSpeed ?? 0) * computeRotationalArmRadius(shapeA, motionA.localOffset) * remaining;
    input.angularTravelB = (motionB.maxAngularSpeed ?? 0) * computeRotationalArmRadius(shapeB, motionB.localOffset) * remaining;
    input.shapeA = fillColliderConditioning(x, this._condA);
    input.shapeB = fillColliderConditioning(y, this._condB);
    input.boundsValid = (entryA === null || entryA.frozen.valid) && (entryB === null || entryB.frozen.valid);
    input.hasExternalImpulseOrKinematicOverride =
      entryA?.impacted === true || entryB?.impacted === true || a.type === 'kinematic' || b.type === 'kinematic';
    input.constraintCoupled = (a.joints?.length ?? 0) > 0 || (b.joints?.length ?? 0) > 0;

    const decision = selectCollisionStrategy(input, this._decision);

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
    } else if (stage === CollisionStage.speculative) {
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
      return entry.frozen.borrowSweepMotion(collider);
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
    if ((x.sensor || y.sensor) && this._sensorsTriggered.has(triPairKey(x.id, y.id, triIdx))) {
      return safeLimit;
    }

    this.diagnostics.toiQueries++;
    const scale = Math.max(
      1,
      Math.abs(motionA.position.x),
      Math.abs(motionA.position.y),
      Math.abs(motionA.position.z),
      Math.abs(motionB.position.x),
      Math.abs(motionB.position.y),
      Math.abs(motionB.position.z),
    );
    const caOpts = this._caOptions;
    caOpts.dt = remaining;
    caOpts.tMax = tLimit;
    caOpts.impactTolerance = IMPACT_TOLERANCE + 32 * Number.EPSILON * scale;
    const status = computeConservativeToi(shapeA, motionA, shapeB, motionB, caOpts, this._ca);
    const ca = this._ca;
    this.diagnostics.toiIterations += ca.iterations;

    if (status === ToiStatus.separated && ca.certifiedCollisionFree && ca.bracketValid) {
      return safeLimit;
    }

    if (!ca.bracketValid || ca.fallbackReason === ToiFallbackReason.invalidMotionBounds) {
      this._invalidMotion = true;
      this.diagnostics.unresolvedFallbacks++;

      return 0;
    }

    if (status === ToiStatus.uncertain || status === ToiStatus.maxIterations) {
      this.diagnostics.unresolvedFallbacks++;

      return this._refineBoxPrefix(entryA, entryB, triIdx, tLimit, safeLimit, scale);
    }

    if (status === ToiStatus.initialOverlap) {
      return this._handleInitialOverlap(host, a, b, x, y, triIdx, seamMask, safeLimit);
    }

    const flip = x.surface ? -1 : 1;

    if (seamMask !== 0 && isSurfaceSeam(flip * ca.normalWorldX, flip * ca.normalWorldY, flip * ca.normalWorldZ, this._scan, seamMask)) {
      // An inactive edge may suppress a response, never certify travel.
      return Math.min(safeLimit, ca.safeLowerBound);
    }

    if (status === ToiStatus.hit) {
      return this._handleExactHit(a, b, x, y, triIdx, safeLimit);
    }

    return status === ToiStatus.proximity
      ? this._verifyProximityContact(host, a, b, x, y, entryA, entryB, motionA, motionB, triIdx, tLimit, safeLimit, scale)
      : 0;
  }

  private _refineBoxPrefix(
    entryA: SweptBodyEntry | null,
    entryB: SweptBodyEntry | null,
    triIdx: number,
    limit: number,
    safeLimit: number,
    scale: number,
  ): number {
    const fallback = Math.min(safeLimit, this._ca.safeLowerBound);
    const first = entryA ?? entryB;
    const second = entryA && entryB;

    if (!first || (!second && triIdx < 0) || limit <= fallback) {
      return fallback;
    }

    const x = first.body;
    const y = second?.body;

    // Only constant physical spin composed with constant split turn has
    // the acceleration bound used below. Each box must rotate about its center.
    if (!x.box || x.compound || x.inertiaClass !== 'isotropic' || (y && (!y.box || y.compound || y.inertiaClass !== 'isotropic'))) {
      return fallback;
    }

    const n = this._surfaceOffset;
    let distance: number;

    if (y) {
      n.set(this._ca.normalWorldX, this._ca.normalWorldY, this._ca.normalWorldZ).normalize();
      distance = dot(n, this._tmpPosA.sub(y.centerOfMass, x.centerOfMass));
    } else {
      // The scan vertices are relative to the moving center. Use all
      // three projections even when the computed normal is slightly tilted.
      const { a, b, c } = this._scan;
      n.cross(this._tmpPosA.sub(b, a), this._tmpPosB.sub(c, a)).normalize();

      if (dot(n, a) < 0) {
        n.scale(-1);
      }

      distance = Math.min(dot(n, a), dot(n, b), dot(n, c));
    }

    const acceleration =
      first.frozen.maxAngularSpeed ** 2 * x.reach + (second ? second.frozen.maxAngularSpeed ** 2 * second.body.reach : 0);
    const prefix = certifiedBoxPrefix(x, y, n, distance, acceleration, scale, this._shapeB.outerRadius, limit, this._localScratch);

    return prefix === limit ? safeLimit : Math.max(fallback, prefix);
  }

  private _handleExactHit(a: Body, b: Body, x: Body | Child, y: Body | Child, triIdx: number, safeLimit: number): number {
    const ca = this._ca;

    if (!ca.hasExactImpactBracket) {
      return Math.min(safeLimit, ca.safeLowerBound);
    }

    if (!this._best.valid || ca.bracketMax <= this._best.tEvent) {
      this._recordImpact(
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
    triIdx: number,
    seamMask: number,
    safeLimit: number,
  ): number {
    // A clipped patch can be empty on a shared edge. A support plane
    // moving strictly away from every point cannot be crossed again.
    if (!host.collision.test(x, y)) {
      return triIdx >= 0 && this._leavingTriangle(x.surface ? b : a) ? safeLimit : 0;
    }

    const patch = triIdx >= 0 ? host.collision.surface?.patches[0] : host.collision;

    if (!patch || patch.count === 0) {
      return 0;
    }

    const nx = patch.normal.x;
    const ny = patch.normal.y;
    const nz = patch.normal.z;

    const sign = x.surface ? -1 : 1;

    if (seamMask !== 0 && isSurfaceSeam(sign * nx, sign * ny, sign * nz, this._scan, seamMask)) {
      return this._leavingTriangle(x.surface ? b : a) ? safeLimit : 0;
    }

    const n = patch.normal;
    const closing = dot(a.linearVelocity, n) + dot(a.push, n) - dot(b.linearVelocity, n) - dot(b.push, n);

    if (!this._zeroResolved.has(triPairKey(x.id, y.id, triIdx))) {
      for (let i = 0; i < patch.count; i++) {
        const point = patch.points[i]!;

        if (closing + this._normalSpin(a, point, n) - this._normalSpin(b, point, n) > 1e-6) {
          this._recordImpact(0, a, b, x, y, triIdx, nx, ny, nz, point.x, point.y, point.z);

          return safeLimit;
        }
      }
    }

    // Existing contact has no positive separation certificate. Bound
    // additional intrusion along its support plane before refreshing.
    const speed = closing + this._ca.maxRotationalSpeedBound;
    const thickness = Math.min(x.surface ? Infinity : x.minThickness, y.surface ? Infinity : y.minThickness);

    return speed > 0 ? Math.min(safeLimit, (0.12 * thickness) / speed) : safeLimit;
  }

  private _normalSpin(body: Body, point: Vec, normal: Vec): number {
    const r = this._tmpPosA.sub(point, body.centerOfMass);
    const j = this._tmpPosB.cross(r, normal);

    return dot(body.angularVelocity, j) + dot(body.turn, j);
  }

  private _leavingTriangle(solid: Body): boolean {
    const { a, b, c } = this._scan;
    const n = this._surfaceOffset.cross(this._tmpPosA.sub(b, a), this._tmpPosB.sub(c, a));
    const side = dot(n, a);
    const velocity = dot(n, solid.linearVelocity) + dot(n, solid.push);

    return side * velocity < 0 && Math.abs(velocity) > this._ca.maxRotationalSpeedBound * Math.sqrt(dot(n, n));
  }

  private _verifyProximityContact(
    host: HybridWorldHost,
    a: Body,
    b: Body,
    x: Body | Child,
    y: Body | Child,
    entryA: SweptBodyEntry | null,
    entryB: SweptBodyEntry | null,
    motionA: SweepMotion,
    motionB: SweepMotion,
    triIdx: number,
    tLimit: number,
    safeLimit: number,
    scale: number,
  ): number {
    this.diagnostics.proximityProbes++;
    const ca = this._ca;
    const lo = ca.safeLowerBound;
    const va = motionA.linearVelocity,
      vb = motionB.linearVelocity;
    const speed = len3(va.x - vb.x, va.y - vb.y, va.z - vb.z) + ca.maxRotationalSpeedBound;
    // The entire uncertified interval must fit inside a spatial error
    // budget, even for grazing or rapidly reversing angular motion.
    const resolution = Math.max(5e-7, 64 * Number.EPSILON * scale);
    const thickness = Math.min(x.surface ? Infinity : x.minThickness, y.surface ? Infinity : y.minThickness);

    if (!(speed > 0) || 64 * Number.EPSILON * scale > 0.01 * thickness) {
      return Math.min(safeLimit, lo);
    }

    const width = Math.min(resolution, 0.01 * thickness);
    let hi = Math.min(tLimit, lo + width / speed);

    if (hi < lo || (hi - lo) * speed > width * 1.001) {
      return Math.min(safeLimit, lo);
    }

    if (!this._confirmedAt(host, a, b, x, y, entryA, entryB, hi)) {
      // Separation at hi says nothing about the open interval.
      return this._refineBoxPrefix(entryA, entryB, triIdx, tLimit, safeLimit, scale);
    }

    // Tighten only the verified upper endpoint. A missed probe never
    // moves the certified lower bound, even on a nonmonotone trajectory.
    for (let i = 0; i < 12 && (hi - lo) * speed > 1e-10; i++) {
      const mid = (lo + hi) * 0.5;

      if (!this._confirmedAt(host, a, b, x, y, entryA, entryB, mid)) {
        break;
      }

      hi = mid;
    }

    if (!this._best.valid || hi <= this._best.tEvent) {
      this._recordImpact(
        hi,
        a,
        b,
        x,
        y,
        triIdx,
        ca.normalWorldX,
        ca.normalWorldY,
        ca.normalWorldZ,
        (ca.witnessAx + ca.witnessBx) * 0.5,
        (ca.witnessAy + ca.witnessBy) * 0.5,
        (ca.witnessAz + ca.witnessBz) * 0.5,
      );
    }

    return safeLimit;
  }

  private _confirmedAt(
    host: HybridWorldHost,
    a: Body,
    b: Body,
    x: Body | Child,
    y: Body | Child,
    entryA: SweptBodyEntry | null,
    entryB: SweptBodyEntry | null,
    t: number,
  ): boolean {
    // Sample exactly the curve used for prediction. Body.integrate would
    // choose a new subdivision grid and consume pending split velocities.
    this._tmpPosA.copy(a.position);
    this._tmpRotA.copy(a.rotation);
    this._tmpSpinA.copy(a.angularVelocity);
    this._tmpPosB.copy(b.position);
    this._tmpRotB.copy(b.rotation);
    this._tmpSpinB.copy(b.angularVelocity);

    try {
      entryA?.frozen.commit(a, t);
      entryB?.frozen.commit(b, t);

      if (x.surface || y.surface) {
        // Verify this triangle in the same relative frame. A different
        // overlapping triangle cannot certify the candidate witness.
        const solid = x.surface ? y : x;
        const offset = this._surfaceOffset.sub(solid.colliderPosition, this._triMotion.position);

        return (
          computeConvexDistance(this._shapeA, offset, solid.colliderRotation, this._shapeB, zero, IDENTITY_ROT, this._ca.dist) ===
          DistanceStatus.overlapping
        );
      }

      return host.collision.test(x, y);
    } finally {
      if (entryA) {
        a.position.copy(this._tmpPosA);
        a.rotation.copy(this._tmpRotA);
        a.angularVelocity.copy(this._tmpSpinA);
        a.refresh();
      }

      if (entryB) {
        b.position.copy(this._tmpPosB);
        b.rotation.copy(this._tmpRotB);
        b.angularVelocity.copy(this._tmpSpinB);
        b.refresh();
      }
    }
  }

  private _recordImpact(
    tEvent: number,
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
    let best = this._best;

    if (best.valid && tEvent === best.tEvent) {
      if (best.x === x && best.y === y) {
        return;
      }

      best = this._tiePool[this._tieCount] ??= createPendingImpact();
      this._tieCount++;
    } else {
      this._tieCount = 0;
    }

    best.valid = true;
    best.tEvent = tEvent;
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

  private _buildImpactManifold(host: HybridWorldHost, hit: PendingImpact): void {
    const x = hit.x!,
      y = hit.y!;
    const m = host.collision;

    if (!x.surface && !y.surface && m.test(x, y) && m.count > 0) {
      for (let i = 0; i < m.count; i++) {
        m.depths[i] = 0;
      }

      return;
    }

    m.count = 0;
    m.normal.set(hit.nx, hit.ny, hit.nz);
    m.point(0, hit.triIndex).set(hit.wx, hit.wy, hit.wz);
  }

  private _resolveImpacts(host: HybridWorldHost, entries: SweptBodyEntry[], best: PendingImpact, h: number): void {
    // All simultaneous restitution targets must see the same incoming state.
    const pairs = this._impactPairs;
    this._prepareImpact(host, best, h);

    for (let i = 0; i < this._tieCount; i++) {
      this._prepareImpact(host, this._tiePool[i]!, h);
    }

    if (pairs.length === 0) {
      return;
    }

    const joints = collectImpactIslandJoints(pairs, this._islandJoints, this._islandBodies, this._islandSeen);
    const single = joints.length > 0 ? 8 : 4;
    const iters = pairs.length > 1 ? 24 : single;

    for (let i = 0; i < iters; i++) {
      for (const pair of pairs) {
        pair.solve(false);
      }

      for (const joint of joints) {
        joint.solveImpactReaction();
      }
    }

    this._invalidateAndEnrollIsland(host, entries, pairs);
    pairs.length = 0;
  }

  private _prepareImpact(host: HybridWorldHost, hit: PendingImpact, h: number): void {
    this.diagnostics.verifiedImpacts++;
    const a = hit.a!,
      b = hit.b!,
      x = hit.x!,
      y = hit.y!;
    const p = host.link(a, b, x, y);

    if (hit.sensor || p.sensor) {
      this._sensorsTriggered.add(triPairKey(x.id, y.id, hit.triIndex));

      return;
    }

    host.wake(a);
    host.wake(b);
    a.push.copy(zero);
    a.turn.copy(zero);
    b.push.copy(zero);
    b.turn.copy(zero);

    this._zeroResolved.add(triPairKey(x.id, y.id, hit.triIndex));

    if (this._impactPairs.includes(p)) {
      return;
    }

    this._buildImpactManifold(host, hit);

    p.invalidate();
    p.capture(host.collision);
    p.prepare(h, host.restitutionThreshold, host.contactScratch);
    p.zeroImpulses();

    p.impact = true;
    this._impactPairs.push(p);
  }

  private _invalidateAndEnrollIsland(host: HybridWorldHost, entries: SweptBodyEntry[], pairs: readonly Pair[]): void {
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

    for (const p of pairs) {
      if (!p.a.invMass) {
        mark(p.a);
      }

      if (!p.b.invMass) {
        mark(p.b);
      }
    }

    for (let i = 0; i < this._islandBodies.length; i++) {
      mark(this._islandBodies[i]!);
    }
  }
}
