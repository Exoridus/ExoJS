import type { QuaternionLike } from '#math/Quaternion';
import type { Vector3Like as V } from '#math/Vector3';

import { computeConvexDistance } from './convexDistance';
import { ConvexDistanceScratch, DistanceAlgorithm, DistanceStatus, type SupportShapeDesc, SupportShapeKind } from './convexSupport';

/** Explicit outcome status for linear and rotational conservative advancement queries. */
export const ToiStatus = {
  /** Mathematically certified collision-free over [0, tLimit] under valid motion bounds. */
  separated: 0,
  /** Exact zero-gap contact bracketed in [bracketMin, bracketMax] (analytical root or verified touching). */
  hit: 1,
  /** Already overlapping at t = 0. */
  initialOverlap: 2,
  /** Unresolved due to invalid bounds, uncertified distance, distance failure, or stagnation. */
  uncertain: 3,
  /** Unresolved due to iteration budget exhaustion (never reported as collision-free). */
  maxIterations: 4,
  /** Separated pair approached within impactTolerance; collision-free on [0, safeLowerBound], contact not proven. */
  proximity: 5,
} as const;
export type ToiStatus = (typeof ToiStatus)[keyof typeof ToiStatus];

/** Explicit semantic classification distinguishing exact brackets, proximity triggers, and unresolved intervals. */
export const ToiResultKind = {
  certifiedSeparated: 0,
  exactImpact: 1,
  toleranceProximity: 2,
  initialOverlap: 3,
  unresolved: 4,
} as const;
export type ToiResultKind = (typeof ToiResultKind)[keyof typeof ToiResultKind];

/** Explicit reason when conservative advancement requires a fallback (e.g. substepping or bisection). */
export const ToiFallbackReason = {
  none: 0,
  distanceQueryFailed: 1,
  iterationBudgetExhausted: 2,
  nearZeroProgress: 3,
  invalidMotionBounds: 4,
  uncertifiedDistanceBound: 5,
} as const;
export type ToiFallbackReason = (typeof ToiFallbackReason)[keyof typeof ToiFallbackReason];

/** Custom rigid-body pose sampler for non-constant rotational/linear trajectories (e.g. DLML / gyroscopic integrators). */
export type BodyPoseSampler = (
  t: number,
  outPos: { x: number; y: number; z: number },
  outRot: { x: number; y: number; z: number; w: number },
) => void;

/**
 * Rigid-body and optional compound-child motion descriptor over `[0, dt]`.
 *
 * Separates exact trajectory evaluation (constant velocity + exponential map by default, or caller
 * `sampleBodyPose`) from conservative motion upper bounds (`maxAngularSpeed`, `extraLinearSpeedBound`,
 * `integrationErrorBound`) required to preserve soundness under changing angular velocity, kinematic motion,
 * numerical integration error, and externally applied impulses.
 */
export interface SweepMotion {
  /** Body center-of-mass world position at t = 0. */
  readonly position: V;
  /** Body world orientation unit quaternion at t = 0. */
  readonly rotation: QuaternionLike;
  /** Body linear velocity (m/s). */
  readonly linearVelocity: V;
  /** Body world-space angular velocity (rad/s) at t = 0. */
  readonly angularVelocity: V;
  /** Optional compound-child local translation offset from body CoM. */
  readonly localOffset?: V | null;
  /** Optional compound-child local unit orientation relative to body frame. */
  readonly localRotation?: QuaternionLike | null;
  /**
   * Conservative upper bound on ||omega(tau)|| over [0, dt] (rad/s).
   * Must be >= ||angularVelocity||; inconsistent values invalidate all certificates immediately.
   */
  readonly maxAngularSpeed?: number;
  /**
   * Conservative upper bound on ||v(tau) - linearVelocity|| over [0, dt] (m/s)
   * when linear velocity is not constant (e.g. acceleration, kinematic paths, forces).
   */
  readonly extraLinearSpeedBound?: number;
  /**
   * Conservative spatial deviation bound (meters, >= 0) covering numerical integration error
   * (e.g. DLML / adaptive rotational subdivision truncation mismatch vs fractional stepping).
   * Subtracted directly from certified lower distance bounds before any advancement or skip certificate.
   */
  readonly integrationErrorBound?: number;
  /**
   * Explicit bound-validity flag (default true). Set false whenever external impulses, teleports,
   * or solver velocity jumps invalidate precomputed motion bounds before recomputation.
   */
  readonly boundsValid?: boolean;
  /** Optional exact body trajectory evaluator at tau in [0, dt]. */
  readonly sampleBodyPose?: BodyPoseSampler;
}

export interface ConservativeAdvancementOptions {
  readonly dt: number;
  readonly tMax?: number;
  readonly impactTolerance?: number;
  readonly targetSeparation?: number;
  readonly maxIterations?: number;
  readonly minProgressFraction?: number;
  readonly stagnationLimit?: number;
  readonly useAnalyticalFastPaths?: boolean;
  readonly distanceRelTol?: number;
  readonly distanceMaxIterations?: number;
}

const DEFAULT_IMPACT_TOLERANCE = 1e-5;
const DEFAULT_MAX_ITERATIONS = 64;
const DEFAULT_MIN_PROGRESS_FRACTION = 1e-6;
const DEFAULT_STAGNATION_LIMIT = 6;
const QUAT_NORM_TOL = 1e-3;
const BOUND_VERIFY_EPS = 1e-9;

/**
 * Caller-owned, zero-global-state scratch and result container for conservative advancement TOI queries.
 *
 * Float buffer `f` layout:
 *  [0] toi, [1] fraction, [2] safeLowerBound/bracketMin, [3] bracketMax (NaN for proximity/separated),
 *  [4] remainingGap, [5..7] normalWorld (A->B), [8..10] witnessA, [11..13] witnessB,
 *  [14] rotArmA, [15] rotArmB, [16] maxRotSpeedBound, [17] certifiedGap,
 *  [18] maxOmegaA, [19] maxOmegaB, [20] extraLinA, [21] extraLinB, [22] intErrA, [23] intErrB
 *
 * Int buffer `i` layout:
 *  [0] status, [1] iterations, [2] distanceQueries, [3] fallbackRequired, [4] fallbackReason,
 *  [5] usedAnalyticalFastPath, [6] resultKind, [7] certifiedCollisionFree, [8] bracketValid, [9] hasExactImpactBracket
 */
export class ConservativeAdvancementScratch {
  public readonly dist = new ConvexDistanceScratch();
  public readonly f: Float64Array<ArrayBuffer> = new Float64Array(24);
  public readonly i: Int32Array<ArrayBuffer> = new Int32Array(12);

  public readonly bodyPosA = { x: 0, y: 0, z: 0 };
  public readonly bodyRotA = { x: 0, y: 0, z: 0, w: 1 };
  public readonly bodyPosB = { x: 0, y: 0, z: 0 };
  public readonly bodyRotB = { x: 0, y: 0, z: 0, w: 1 };
  public readonly prevBodyPosA = { x: 0, y: 0, z: 0 };
  public readonly prevBodyRotA = { x: 0, y: 0, z: 0, w: 1 };
  public readonly prevBodyPosB = { x: 0, y: 0, z: 0 };
  public readonly prevBodyRotB = { x: 0, y: 0, z: 0, w: 1 };
  public readonly colPosA = { x: 0, y: 0, z: 0 };
  public readonly colRotA = { x: 0, y: 0, z: 0, w: 1 };
  public readonly colPosB = { x: 0, y: 0, z: 0 };
  public readonly colRotB = { x: 0, y: 0, z: 0, w: 1 };
  public readonly warmDir = { x: 1, y: 0, z: 0 };
  public readonly cfg = {
    valid: false,
    dt: 0,
    tLimit: 0,
    impactTol: DEFAULT_IMPACT_TOLERANCE,
    targetSep: 0,
    maxIterations: DEFAULT_MAX_ITERATIONS,
    minProgress: 0,
    stagnationLimit: DEFAULT_STAGNATION_LIMIT,
    distRelTol: 1e-13,
    distMaxIter: DEFAULT_MAX_ITERATIONS,
  };
  public readonly distOpts: {
    algorithm: DistanceAlgorithm;
    warmStartDir: V | null;
    hintA: number;
    hintB: number;
    relTol: number;
    maxIterations: number;
  } = {
    algorithm: DistanceAlgorithm.auto,
    warmStartDir: null,
    hintA: 0,
    hintB: 0,
    relTol: 1e-13,
    maxIterations: DEFAULT_MAX_ITERATIONS,
  };

  public get status(): ToiStatus {
    return this.i[0] as ToiStatus;
  }

  public get resultKind(): ToiResultKind {
    return this.i[6] as ToiResultKind;
  }

  public get certifiedCollisionFree(): boolean {
    return this.i[7] === 1;
  }

  public get bracketValid(): boolean {
    return this.i[8] === 1;
  }

  public get hasExactImpactBracket(): boolean {
    return this.i[9] === 1;
  }

  public get iterations(): number {
    return this.i[1]!;
  }

  public get distanceQueries(): number {
    return this.i[2]!;
  }

  public get fallbackRequired(): boolean {
    return this.i[3] === 1;
  }

  public get fallbackReason(): ToiFallbackReason {
    return this.i[4] as ToiFallbackReason;
  }

  public get usedAnalyticalFastPath(): boolean {
    return this.i[5] === 1;
  }

  public get toi(): number {
    return this.f[0]!;
  }

  public get fraction(): number {
    return this.f[1]!;
  }

  public get safeLowerBound(): number {
    return this.f[2]!;
  }

  public get bracketMin(): number {
    return this.f[2]!;
  }

  public get bracketMax(): number {
    return this.f[3]!;
  }

  public get remainingGap(): number {
    return this.f[4]!;
  }

  public get certifiedGap(): number {
    return this.f[17]!;
  }

  public get normalWorldX(): number {
    return this.f[5]!;
  }

  public get normalWorldY(): number {
    return this.f[6]!;
  }

  public get normalWorldZ(): number {
    return this.f[7]!;
  }

  public get witnessAx(): number {
    return this.f[8]!;
  }

  public get witnessAy(): number {
    return this.f[9]!;
  }

  public get witnessAz(): number {
    return this.f[10]!;
  }

  public get witnessBx(): number {
    return this.f[11]!;
  }

  public get witnessBy(): number {
    return this.f[12]!;
  }

  public get witnessBz(): number {
    return this.f[13]!;
  }

  public get rotationalArmA(): number {
    return this.f[14]!;
  }

  public get rotationalArmB(): number {
    return this.f[15]!;
  }

  public get maxRotationalSpeedBound(): number {
    return this.f[16]!;
  }
}

const isFiniteVec = (v: V): boolean => Number.isFinite(v.x) && Number.isFinite(v.y) && Number.isFinite(v.z);

const isNonNegFinite = (v: number | undefined): boolean => v === undefined || (Number.isFinite(v) && v >= 0);

const isUnitQuat = (q: QuaternionLike): boolean =>
  Number.isFinite(q.x) &&
  Number.isFinite(q.y) &&
  Number.isFinite(q.z) &&
  Number.isFinite(q.w) &&
  Math.abs(Math.hypot(q.x, q.y, q.z, q.w) - 1) <= QUAT_NORM_TOL;

const isMotionValid = (shape: SupportShapeDesc, m: SweepMotion): boolean => {
  if (m.boundsValid === false || !Number.isFinite(shape.outerRadius) || shape.outerRadius < 0) {
    return false;
  }

  if (!isFiniteVec(m.position) || !isUnitQuat(m.rotation) || !isFiniteVec(m.linearVelocity) || !isFiniteVec(m.angularVelocity)) {
    return false;
  }

  if ((m.localOffset && !isFiniteVec(m.localOffset)) || (m.localRotation && !isUnitQuat(m.localRotation))) {
    return false;
  }

  if (!isNonNegFinite(m.maxAngularSpeed) || !isNonNegFinite(m.extraLinearSpeedBound) || !isNonNegFinite(m.integrationErrorBound)) {
    return false;
  }

  const w0 = Math.hypot(m.angularVelocity.x, m.angularVelocity.y, m.angularVelocity.z);

  return m.maxAngularSpeed === undefined || m.maxAngularSpeed + 1e-12 >= w0;
};

/**
 * Compute the conservative rotational sweep arm around the body CoM.
 *
 * A centered sphere is rotationally invariant (effective sweep arm = 0). Any other shape or offset
 * compound child uses `||localOffset|| + outerRadius` (never conflating `inRadius` with thickness).
 */
export const computeRotationalArmRadius = (shape: SupportShapeDesc, localOffset?: V | null): number => {
  const offsetDist = localOffset ? Math.hypot(localOffset.x, localOffset.y, localOffset.z) : 0;

  return shape.kind === SupportShapeKind.sphere && offsetDist === 0 ? 0 : offsetDist + shape.outerRadius;
};

/** Exact SO(3) exponential-map quaternion integration matching ExoJS world-space angular velocity convention. */
export const integrateQuaternionExact = (
  q0: QuaternionLike,
  omega: V,
  t: number,
  out: { x: number; y: number; z: number; w: number },
): void => {
  const wx = omega.x;
  const wy = omega.y;
  const wz = omega.z;
  const speed = Math.hypot(wx, wy, wz);

  if (speed === 0 || t === 0) {
    out.x = q0.x;
    out.y = q0.y;
    out.z = q0.z;
    out.w = q0.w;

    return;
  }

  const half = 0.5 * speed * t;
  const k = Math.abs(half) > 1e-6 ? Math.sin(half) / speed : 0.5 * t * (1 - (half * half) / 6);
  const c = Math.cos(half);
  const rx = c * q0.x + k * (q0.w * wx + wy * q0.z - wz * q0.y);
  const ry = c * q0.y + k * (q0.w * wy + wz * q0.x - wx * q0.z);
  const rz = c * q0.z + k * (q0.w * wz + wx * q0.y - wy * q0.x);
  const rw = c * q0.w - k * (q0.x * wx + q0.y * wy + q0.z * wz);
  const inv = 1 / Math.hypot(rx, ry, rz, rw);
  out.x = rx * inv;
  out.y = ry * inv;
  out.z = rz * inv;
  out.w = rw * inv;
};

const composeColliderPoseRelative = (
  motion: SweepMotion,
  origin: V,
  t: number,
  bodyPos: { x: number; y: number; z: number },
  bodyRot: { x: number; y: number; z: number; w: number },
  colPos: { x: number; y: number; z: number },
  colRot: { x: number; y: number; z: number; w: number },
): boolean => {
  if (motion.sampleBodyPose) {
    motion.sampleBodyPose(t, bodyPos, bodyRot);

    if (motion.boundsValid === false || !isFiniteVec(bodyPos) || !isUnitQuat(bodyRot)) {
      return false;
    }

    bodyPos.x -= origin.x;
    bodyPos.y -= origin.y;
    bodyPos.z -= origin.z;
  } else {
    bodyPos.x = motion.position.x - origin.x + motion.linearVelocity.x * t;
    bodyPos.y = motion.position.y - origin.y + motion.linearVelocity.y * t;
    bodyPos.z = motion.position.z - origin.z + motion.linearVelocity.z * t;
    integrateQuaternionExact(motion.rotation, motion.angularVelocity, t, bodyRot);
  }

  const off = motion.localOffset;

  if (off && (off.x !== 0 || off.y !== 0 || off.z !== 0)) {
    const qx = bodyRot.x;
    const qy = bodyRot.y;
    const qz = bodyRot.z;
    const qw = bodyRot.w;
    const tx = 2 * (qy * off.z - qz * off.y);
    const ty = 2 * (qz * off.x - qx * off.z);
    const tz = 2 * (qx * off.y - qy * off.x);
    colPos.x = bodyPos.x + off.x + qw * tx + qy * tz - qz * ty;
    colPos.y = bodyPos.y + off.y + qw * ty + qz * tx - qx * tz;
    colPos.z = bodyPos.z + off.z + qw * tz + qx * ty - qy * tx;
  } else {
    colPos.x = bodyPos.x;
    colPos.y = bodyPos.y;
    colPos.z = bodyPos.z;
  }

  const lq = motion.localRotation;

  if (lq && (lq.x !== 0 || lq.y !== 0 || lq.z !== 0 || lq.w !== 1)) {
    colRot.x = bodyRot.w * lq.x + bodyRot.x * lq.w + bodyRot.y * lq.z - bodyRot.z * lq.y;
    colRot.y = bodyRot.w * lq.y + bodyRot.y * lq.w + bodyRot.z * lq.x - bodyRot.x * lq.z;
    colRot.z = bodyRot.w * lq.z + bodyRot.z * lq.w + bodyRot.x * lq.y - bodyRot.y * lq.x;
    colRot.w = bodyRot.w * lq.w - (bodyRot.x * lq.x + bodyRot.y * lq.y + bodyRot.z * lq.z);
  } else {
    colRot.x = bodyRot.x;
    colRot.y = bodyRot.y;
    colRot.z = bodyRot.z;
    colRot.w = bodyRot.w;
  }

  return true;
};

const verifyBodyStepWithinBounds = (
  motion: SweepMotion,
  prevPos: V,
  prevRot: QuaternionLike,
  curPos: V,
  curRot: QuaternionLike,
  stepDt: number,
  maxOmega: number,
  extraLin: number,
  integrationErr: number,
): boolean => {
  if (!motion.sampleBodyPose || stepDt <= 0) {
    return true;
  }

  const ex = curPos.x - prevPos.x - motion.linearVelocity.x * stepDt;
  const ey = curPos.y - prevPos.y - motion.linearVelocity.y * stepDt;
  const ez = curPos.z - prevPos.z - motion.linearVelocity.z * stepDt;
  const linDrift = Math.hypot(ex, ey, ez);
  const vMag = Math.hypot(motion.linearVelocity.x, motion.linearVelocity.y, motion.linearVelocity.z);
  const posScale = Math.max(
    1,
    Math.hypot(motion.position.x, motion.position.y, motion.position.z),
    Math.hypot(curPos.x, curPos.y, curPos.z) + vMag * stepDt,
  );

  if (linDrift > extraLin * stepDt + 2 * integrationErr + BOUND_VERIFY_EPS + 64 * Number.EPSILON * posScale) {
    return false;
  }

  // acos(dot) loses all significant digits for the last small CA steps.
  // The shorter quaternion chord is 2 sin(theta/4), invariant to q -> -q.
  const sign = prevRot.x * curRot.x + prevRot.y * curRot.y + prevRot.z * curRot.z + prevRot.w * curRot.w < 0 ? -1 : 1;
  const qdx = prevRot.x - sign * curRot.x;
  const qdy = prevRot.y - sign * curRot.y;
  const qdz = prevRot.z - sign * curRot.z;
  const qdw = prevRot.w - sign * curRot.w;
  const chord = Math.sqrt(qdx * qdx + qdy * qdy + qdz * qdz + qdw * qdw);

  return 4 * Math.asin(Math.min(1, 0.5 * chord)) <= maxOmega * stepDt + BOUND_VERIFY_EPS + 64 * Number.EPSILON;
};

const writeWitness = (
  scratch: ConservativeAdvancementScratch,
  nx: number,
  ny: number,
  nz: number,
  ax: number,
  ay: number,
  az: number,
  bx: number,
  by: number,
  bz: number,
): void => {
  const f = scratch.f;
  f[5] = nx;
  f[6] = ny;
  f[7] = nz;
  f[8] = ax;
  f[9] = ay;
  f[10] = az;
  f[11] = bx;
  f[12] = by;
  f[13] = bz;
};

const writeOutcome = (
  scratch: ConservativeAdvancementScratch,
  status: ToiStatus,
  resultKind: ToiResultKind,
  certifiedCollisionFree: boolean,
  bracketValid: boolean,
  hasExactImpactBracket: boolean,
  toi: number,
  dt: number,
  safeLowerBound: number,
  bracketMax: number,
  remainingGap: number,
  certifiedGap: number,
  fallbackReason: ToiFallbackReason = ToiFallbackReason.none,
): ToiStatus => {
  const f = scratch.f;
  const si = scratch.i;
  f[0] = toi;
  f[1] = dt > 0 ? toi / dt : 0;
  f[2] = safeLowerBound;
  f[3] = bracketMax;
  f[4] = remainingGap;
  f[17] = certifiedGap;
  si[0] = status;
  si[3] = fallbackReason !== ToiFallbackReason.none ? 1 : 0;
  si[4] = fallbackReason;
  si[6] = resultKind;
  si[7] = certifiedCollisionFree ? 1 : 0;
  si[8] = bracketValid ? 1 : 0;
  si[9] = hasExactImpactBracket ? 1 : 0;

  return status;
};

const invalidateMotionCertificate = (scratch: ConservativeAdvancementScratch, dt: number, tLimit: number): ToiStatus => {
  writeWitness(scratch, 0, 0, 0, 0, 0, 0, 0, 0, 0);

  return writeOutcome(
    scratch,
    ToiStatus.uncertain,
    ToiResultKind.unresolved,
    false,
    false,
    false,
    0,
    dt,
    0,
    tLimit,
    0,
    0,
    ToiFallbackReason.invalidMotionBounds,
  );
};

const canUseAnalyticalSphereSweep = (
  a: SupportShapeDesc,
  motionA: SweepMotion,
  b: SupportShapeDesc,
  motionB: SweepMotion,
  scratch: ConservativeAdvancementScratch,
): boolean =>
  a.kind === SupportShapeKind.sphere &&
  b.kind === SupportShapeKind.sphere &&
  scratch.rotationalArmA === 0 &&
  scratch.rotationalArmB === 0 &&
  !motionA.sampleBodyPose &&
  !motionB.sampleBodyPose &&
  scratch.f[20] === 0 &&
  scratch.f[21] === 0 &&
  scratch.f[22] === 0 &&
  scratch.f[23] === 0;

const tryAnalyticalSphereSweep = (
  a: SupportShapeDesc,
  motionA: SweepMotion,
  b: SupportShapeDesc,
  motionB: SweepMotion,
  dt: number,
  tLimit: number,
  targetSeparation: number,
  scratch: ConservativeAdvancementScratch,
): ToiStatus | null => {
  if (!canUseAnalyticalSphereSweep(a, motionA, b, motionB, scratch)) {
    return null;
  }

  scratch.i[5] = 1;
  const rx = motionB.position.x - motionA.position.x;
  const ry = motionB.position.y - motionA.position.y;
  const rz = motionB.position.z - motionA.position.z;
  const rSum = a.radius + b.radius + targetSeparation;
  const dist0Sq = rx * rx + ry * ry + rz * rz;
  const rSumSq = rSum * rSum;

  if (dist0Sq <= rSumSq) {
    const dist0 = Math.sqrt(dist0Sq);
    const inv = dist0 > 1e-15 ? 1 / dist0 : 1;
    const nx = dist0 > 1e-15 ? rx * inv : 1;
    const ny = dist0 > 1e-15 ? ry * inv : 0;
    const nz = dist0 > 1e-15 ? rz * inv : 0;
    writeWitness(
      scratch,
      nx,
      ny,
      nz,
      motionA.position.x + a.radius * nx,
      motionA.position.y + a.radius * ny,
      motionA.position.z + a.radius * nz,
      motionB.position.x - b.radius * nx,
      motionB.position.y - b.radius * ny,
      motionB.position.z - b.radius * nz,
    );

    return writeOutcome(scratch, ToiStatus.initialOverlap, ToiResultKind.initialOverlap, false, true, true, 0, dt, 0, 0, 0, 0);
  }

  const vx = motionA.linearVelocity.x - motionB.linearVelocity.x;
  const vy = motionA.linearVelocity.y - motionB.linearVelocity.y;
  const vz = motionA.linearVelocity.z - motionB.linearVelocity.z;
  const vSq = vx * vx + vy * vy + vz * vz;
  const proj = vx * rx + vy * ry + vz * rz;
  const gap0 = Math.sqrt(dist0Sq) - rSum;
  const cVal = dist0Sq - rSumSq;
  const disc = proj * proj - vSq * cVal;

  if (vSq <= 1e-30 || proj <= 0 || disc < 0) {
    writeWitness(scratch, 0, 0, 0, 0, 0, 0, 0, 0, 0);

    return writeOutcome(
      scratch,
      ToiStatus.separated,
      ToiResultKind.certifiedSeparated,
      true,
      true,
      false,
      tLimit,
      dt,
      tLimit,
      Number.NaN,
      gap0,
      gap0,
    );
  }

  const toi = cVal / (proj + Math.sqrt(disc));

  if (toi > tLimit) {
    writeWitness(scratch, 0, 0, 0, 0, 0, 0, 0, 0, 0);

    return writeOutcome(
      scratch,
      ToiStatus.separated,
      ToiResultKind.certifiedSeparated,
      true,
      true,
      false,
      tLimit,
      dt,
      tLimit,
      Number.NaN,
      gap0,
      gap0,
    );
  }

  const pAx = motionA.position.x + motionA.linearVelocity.x * toi;
  const pAy = motionA.position.y + motionA.linearVelocity.y * toi;
  const pAz = motionA.position.z + motionA.linearVelocity.z * toi;
  const pBx = motionB.position.x + motionB.linearVelocity.x * toi;
  const pBy = motionB.position.y + motionB.linearVelocity.y * toi;
  const pBz = motionB.position.z + motionB.linearVelocity.z * toi;
  const dx = pBx - pAx;
  const dy = pBy - pAy;
  const dz = pBz - pAz;
  const dLen = Math.hypot(dx, dy, dz);
  const inv = dLen > 1e-15 ? 1 / dLen : 1;
  const nx = dx * inv;
  const ny = dy * inv;
  const nz = dz * inv;
  writeWitness(
    scratch,
    nx,
    ny,
    nz,
    pAx + a.radius * nx,
    pAy + a.radius * ny,
    pAz + a.radius * nz,
    pBx - b.radius * nx,
    pBy - b.radius * ny,
    pBz - b.radius * nz,
  );

  return writeOutcome(
    scratch,
    ToiStatus.hit,
    ToiResultKind.exactImpact,
    false,
    true,
    true,
    toi,
    dt,
    toi,
    toi,
    Math.max(0, dLen - (a.radius + b.radius)),
    0,
  );
};

const prepareSweepBounds = (
  a: SupportShapeDesc,
  motionA: SweepMotion,
  b: SupportShapeDesc,
  motionB: SweepMotion,
  scratch: ConservativeAdvancementScratch,
): number => {
  const armA = computeRotationalArmRadius(a, motionA.localOffset);
  const armB = computeRotationalArmRadius(b, motionB.localOffset);
  const maxOmegaA = motionA.maxAngularSpeed ?? Math.hypot(motionA.angularVelocity.x, motionA.angularVelocity.y, motionA.angularVelocity.z);
  const maxOmegaB = motionB.maxAngularSpeed ?? Math.hypot(motionB.angularVelocity.x, motionB.angularVelocity.y, motionB.angularVelocity.z);
  const extraLinA = motionA.extraLinearSpeedBound ?? 0;
  const extraLinB = motionB.extraLinearSpeedBound ?? 0;
  const rotSpeedBound = maxOmegaA * armA + maxOmegaB * armB;

  const f = scratch.f;
  f[14] = armA;
  f[15] = armB;
  f[16] = rotSpeedBound;
  f[18] = maxOmegaA;
  f[19] = maxOmegaB;
  f[20] = extraLinA;
  f[21] = extraLinB;
  f[22] = motionA.integrationErrorBound ?? 0;
  f[23] = motionB.integrationErrorBound ?? 0;

  return rotSpeedBound + extraLinA + extraLinB;
};

const handleDistanceNonSeparated = (
  dStatus: DistanceStatus,
  iter: number,
  t: number,
  lastStep: number,
  dt: number,
  tLimit: number,
  origin: V,
  scratch: ConservativeAdvancementScratch,
): ToiStatus => {
  const dist = scratch.dist;

  if (dStatus !== DistanceStatus.overlapping) {
    return writeOutcome(
      scratch,
      ToiStatus.uncertain,
      ToiResultKind.unresolved,
      false,
      true,
      false,
      t,
      dt,
      t,
      tLimit,
      dist.distance,
      dist.distanceLowerBound,
      ToiFallbackReason.distanceQueryFailed,
    );
  }

  if (iter === 0) {
    writeWitness(
      scratch,
      dist.normalWorldX,
      dist.normalWorldY,
      dist.normalWorldZ,
      origin.x + dist.witnessAx,
      origin.y + dist.witnessAy,
      origin.z + dist.witnessAz,
      origin.x + dist.witnessBx,
      origin.y + dist.witnessBy,
      origin.z + dist.witnessBz,
    );

    return writeOutcome(scratch, ToiStatus.initialOverlap, ToiResultKind.initialOverlap, false, true, true, 0, dt, 0, 0, 0, 0);
  }

  if (lastStep <= Math.max(1e-7 * dt, 1e-11)) {
    const tLo = Math.max(0, t - lastStep);

    return writeOutcome(scratch, ToiStatus.hit, ToiResultKind.exactImpact, false, true, true, tLo, dt, tLo, t, 0, 0);
  }

  return invalidateMotionCertificate(scratch, dt, tLimit);
};

const savePrevBodyPoses = (scratch: ConservativeAdvancementScratch): void => {
  scratch.prevBodyPosA.x = scratch.bodyPosA.x;
  scratch.prevBodyPosA.y = scratch.bodyPosA.y;
  scratch.prevBodyPosA.z = scratch.bodyPosA.z;
  scratch.prevBodyRotA.x = scratch.bodyRotA.x;
  scratch.prevBodyRotA.y = scratch.bodyRotA.y;
  scratch.prevBodyRotA.z = scratch.bodyRotA.z;
  scratch.prevBodyRotA.w = scratch.bodyRotA.w;
  scratch.prevBodyPosB.x = scratch.bodyPosB.x;
  scratch.prevBodyPosB.y = scratch.bodyPosB.y;
  scratch.prevBodyPosB.z = scratch.bodyPosB.z;
  scratch.prevBodyRotB.x = scratch.bodyRotB.x;
  scratch.prevBodyRotB.y = scratch.bodyRotB.y;
  scratch.prevBodyRotB.z = scratch.bodyRotB.z;
  scratch.prevBodyRotB.w = scratch.bodyRotB.w;
};

const verifyBothBodiesStep = (
  motionA: SweepMotion,
  motionB: SweepMotion,
  lastStep: number,
  scratch: ConservativeAdvancementScratch,
): boolean => {
  const f = scratch.f;

  return (
    verifyBodyStepWithinBounds(
      motionA,
      scratch.prevBodyPosA,
      scratch.prevBodyRotA,
      scratch.bodyPosA,
      scratch.bodyRotA,
      lastStep,
      f[18]!,
      f[20]!,
      f[22]!,
    ) &&
    verifyBodyStepWithinBounds(
      motionB,
      scratch.prevBodyPosB,
      scratch.prevBodyRotB,
      scratch.bodyPosB,
      scratch.bodyRotB,
      lastStep,
      f[19]!,
      f[21]!,
      f[23]!,
    )
  );
};

const verifyCustomEndpointBounds = (
  motionA: SweepMotion,
  motionB: SweepMotion,
  origin: V,
  t: number,
  tLimit: number,
  scratch: ConservativeAdvancementScratch,
): boolean => {
  if ((!motionA.sampleBodyPose && !motionB.sampleBodyPose) || tLimit <= t) {
    return true;
  }

  savePrevBodyPoses(scratch);

  if (
    !composeColliderPoseRelative(motionA, origin, tLimit, scratch.bodyPosA, scratch.bodyRotA, scratch.colPosA, scratch.colRotA) ||
    !composeColliderPoseRelative(motionB, origin, tLimit, scratch.bodyPosB, scratch.bodyRotB, scratch.colPosB, scratch.colRotB)
  ) {
    return false;
  }

  return verifyBothBodiesStep(motionA, motionB, tLimit - t, scratch);
};

const writeSeparatedOrInvalidate = (
  motionA: SweepMotion,
  motionB: SweepMotion,
  origin: V,
  t: number,
  dt: number,
  tLimit: number,
  primalGap: number,
  certifiedGap: number,
  scratch: ConservativeAdvancementScratch,
): ToiStatus => {
  if (!verifyCustomEndpointBounds(motionA, motionB, origin, t, tLimit, scratch)) {
    return invalidateMotionCertificate(scratch, dt, tLimit);
  }

  return writeOutcome(
    scratch,
    ToiStatus.separated,
    ToiResultKind.certifiedSeparated,
    true,
    true,
    false,
    tLimit,
    dt,
    tLimit,
    Number.NaN,
    primalGap,
    certifiedGap,
  );
};

const writeProximityOrInvalidate = (
  motionA: SweepMotion,
  motionB: SweepMotion,
  origin: V,
  t: number,
  dt: number,
  tLimit: number,
  primalGap: number,
  certifiedGap: number,
  maxClosingSpeed: number,
  scratch: ConservativeAdvancementScratch,
): ToiStatus => {
  const safeT = maxClosingSpeed > 0 ? Math.min(tLimit, t + certifiedGap / maxClosingSpeed) : t;

  if (!verifyCustomEndpointBounds(motionA, motionB, origin, t, safeT, scratch)) {
    return invalidateMotionCertificate(scratch, dt, tLimit);
  }

  return writeOutcome(
    scratch,
    ToiStatus.proximity,
    ToiResultKind.toleranceProximity,
    false,
    true,
    false,
    t,
    dt,
    safeT,
    Number.NaN,
    primalGap,
    certifiedGap,
  );
};

const resolveCaOptions = (
  options: ConservativeAdvancementOptions,
  out: ConservativeAdvancementScratch['cfg'],
): ConservativeAdvancementScratch['cfg'] => {
  const valid =
    Number.isFinite(options.dt) &&
    options.dt >= 0 &&
    isNonNegFinite(options.tMax) &&
    isNonNegFinite(options.impactTolerance) &&
    isNonNegFinite(options.targetSeparation);
  const dt = valid ? options.dt : 0;
  const tLimit = valid && options.tMax !== undefined ? Math.min(dt, options.tMax) : dt;
  const impactTol = options.impactTolerance ?? DEFAULT_IMPACT_TOLERANCE;

  out.valid = valid;
  out.dt = dt;
  out.tLimit = tLimit;
  out.impactTol = impactTol;
  out.targetSep = Math.min(options.targetSeparation ?? 0, impactTol * 0.5);
  out.maxIterations = options.maxIterations ?? DEFAULT_MAX_ITERATIONS;
  out.minProgress = (options.minProgressFraction ?? DEFAULT_MIN_PROGRESS_FRACTION) * Math.max(dt, 1e-12);
  out.stagnationLimit = options.stagnationLimit ?? DEFAULT_STAGNATION_LIMIT;
  out.distRelTol = options.distanceRelTol ?? 1e-13;
  out.distMaxIter = options.distanceMaxIterations ?? DEFAULT_MAX_ITERATIONS;

  return out;
};

/**
 * Reusable linear and rotational conservative advancement (CA) time-of-impact kernel.
 *
 * Safety contracts enforced:
 * 1. Advances strictly on the certified dual lower distance bound (minus IEEE-754 FP margin and
 *    any `integrationErrorBound`), never on an unchecked primal GJK witness distance.
 * 2. Invalid or runtime-violated motion bounds immediately invalidate ALL prior collision-free
 *    certificates and brackets (`bracketValid = false`, `safeLowerBound = 0`, `certifiedCollisionFree = false`).
 * 3. Explicitly distinguishes exact impact brackets (`hit` / `exactImpact`), tolerance-based proximity
 *    triggers (`proximity` / `toleranceProximity`), certified separation (`separated` / `certifiedSeparated`),
 *    initial overlap (`initialOverlap`), and unresolved intervals (`uncertain` | `maxIterations` / `unresolved`).
 */
const sampleAndVerifyStepPoses = (
  motionA: SweepMotion,
  motionB: SweepMotion,
  origin: V,
  t: number,
  iter: number,
  lastStep: number,
  scratch: ConservativeAdvancementScratch,
): boolean =>
  composeColliderPoseRelative(motionA, origin, t, scratch.bodyPosA, scratch.bodyRotA, scratch.colPosA, scratch.colRotA) &&
  composeColliderPoseRelative(motionB, origin, t, scratch.bodyPosB, scratch.bodyRotB, scratch.colPosB, scratch.colRotB) &&
  (iter === 0 || verifyBothBodiesStep(motionA, motionB, lastStep, scratch));

const worldCoordMargin = (motionA: SweepMotion, motionB: SweepMotion): number => {
  if (!motionA.sampleBodyPose && !motionB.sampleBodyPose) {
    return 0;
  }

  const scale = Math.max(
    1,
    Math.abs(motionA.position.x),
    Math.abs(motionA.position.y),
    Math.abs(motionA.position.z),
    Math.abs(motionB.position.x),
    Math.abs(motionB.position.y),
    Math.abs(motionB.position.z),
  );

  return 16 * Number.EPSILON * scale;
};

export const computeConservativeToi = (
  a: SupportShapeDesc,
  motionA: SweepMotion,
  b: SupportShapeDesc,
  motionB: SweepMotion,
  options: ConservativeAdvancementOptions,
  scratch: ConservativeAdvancementScratch,
): ToiStatus => {
  scratch.i.fill(0);
  scratch.f.fill(0);

  const cfg = resolveCaOptions(options, scratch.cfg);

  if (!cfg.valid || !isMotionValid(a, motionA) || !isMotionValid(b, motionB)) {
    return invalidateMotionCertificate(scratch, cfg.dt, cfg.tLimit);
  }

  const nonLinSpeedBound = prepareSweepBounds(a, motionA, b, motionB, scratch);
  const totalIntegrationErr = scratch.f[22]! + scratch.f[23]! + worldCoordMargin(motionA, motionB);

  if (options.useAnalyticalFastPaths !== false) {
    const fast = tryAnalyticalSphereSweep(a, motionA, b, motionB, cfg.dt, cfg.tLimit, cfg.targetSep, scratch);

    if (fast !== null) {
      return fast;
    }
  }

  const origin = motionA.position;
  const relVx = motionA.linearVelocity.x - motionB.linearVelocity.x;
  const relVy = motionA.linearVelocity.y - motionB.linearVelocity.y;
  const relVz = motionA.linearVelocity.z - motionB.linearVelocity.z;
  const dist = scratch.dist;

  let t = 0;
  let lastStep = 0;
  let hasWarm = false;
  let hintA = 0;
  let hintB = 0;
  let stagnantCount = 0;

  const distOpts = scratch.distOpts;
  distOpts.relTol = cfg.distRelTol;
  distOpts.maxIterations = cfg.distMaxIter;

  for (let iter = 0; iter < cfg.maxIterations; iter++) {
    scratch.i[1] = iter + 1;

    if (!sampleAndVerifyStepPoses(motionA, motionB, origin, t, iter, lastStep, scratch)) {
      return invalidateMotionCertificate(scratch, cfg.dt, cfg.tLimit);
    }

    scratch.i[2] = scratch.i[2]! + 1;
    distOpts.warmStartDir = hasWarm ? scratch.warmDir : null;
    distOpts.hintA = hintA;
    distOpts.hintB = hintB;
    const dStatus = computeConvexDistance(a, scratch.colPosA, scratch.colRotA, b, scratch.colPosB, scratch.colRotB, dist, distOpts);

    if (dStatus !== DistanceStatus.separated) {
      return handleDistanceNonSeparated(dStatus, iter, t, lastStep, cfg.dt, cfg.tLimit, origin, scratch);
    }

    const primalGap = dist.distance;
    const certifiedGap = Math.max(0, dist.distanceLowerBound - totalIntegrationErr);
    const nx = dist.normalWorldX;
    const ny = dist.normalWorldY;
    const nz = dist.normalWorldZ;
    writeWitness(
      scratch,
      nx,
      ny,
      nz,
      origin.x + dist.witnessAx,
      origin.y + dist.witnessAy,
      origin.z + dist.witnessAz,
      origin.x + dist.witnessBx,
      origin.y + dist.witnessBy,
      origin.z + dist.witnessBz,
    );

    const maxClosingSpeed = relVx * nx + relVy * ny + relVz * nz + nonLinSpeedBound;

    if (maxClosingSpeed <= 0 && certifiedGap > 0) {
      return writeSeparatedOrInvalidate(motionA, motionB, origin, t, cfg.dt, cfg.tLimit, primalGap, certifiedGap, scratch);
    }

    if (primalGap <= cfg.impactTol) {
      return writeProximityOrInvalidate(motionA, motionB, origin, t, cfg.dt, cfg.tLimit, primalGap, certifiedGap, maxClosingSpeed, scratch);
    }

    if (certifiedGap <= 0 || maxClosingSpeed <= 0) {
      return writeOutcome(
        scratch,
        ToiStatus.uncertain,
        ToiResultKind.unresolved,
        false,
        true,
        false,
        t,
        cfg.dt,
        t,
        cfg.tLimit,
        primalGap,
        certifiedGap,
        ToiFallbackReason.uncertifiedDistanceBound,
      );
    }

    const step = Math.max(0, certifiedGap - cfg.targetSep) / maxClosingSpeed;

    if (t >= cfg.tLimit || t + step > cfg.tLimit) {
      return writeSeparatedOrInvalidate(motionA, motionB, origin, t, cfg.dt, cfg.tLimit, primalGap, certifiedGap, scratch);
    }

    stagnantCount = step < cfg.minProgress ? stagnantCount + 1 : 0;

    if (stagnantCount >= cfg.stagnationLimit) {
      return writeOutcome(
        scratch,
        ToiStatus.uncertain,
        ToiResultKind.unresolved,
        false,
        true,
        false,
        t,
        cfg.dt,
        t,
        cfg.tLimit,
        primalGap,
        certifiedGap,
        ToiFallbackReason.nearZeroProgress,
      );
    }

    savePrevBodyPoses(scratch);
    t += step;
    lastStep = step;
    scratch.warmDir.x = nx;
    scratch.warmDir.y = ny;
    scratch.warmDir.z = nz;
    hasWarm = true;
    hintA = dist.hintA;
    hintB = dist.hintB;
  }

  if (!verifyCustomEndpointBounds(motionA, motionB, origin, t - lastStep, t, scratch)) {
    return invalidateMotionCertificate(scratch, cfg.dt, cfg.tLimit);
  }

  return writeOutcome(
    scratch,
    ToiStatus.maxIterations,
    ToiResultKind.unresolved,
    false,
    true,
    false,
    t,
    cfg.dt,
    t,
    cfg.tLimit,
    dist.distance,
    Math.max(0, dist.distanceLowerBound - totalIntegrationErr),
    ToiFallbackReason.iterationBudgetExhausted,
  );
};
