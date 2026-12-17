import type { QuaternionLike, Vector3Like as V } from '@codexo/exojs/spatial';

import { computeConvexDistance } from './ConvexDistance';
import { ConvexDistanceScratch, DistanceAlgorithm, DistanceStatus, type SupportShapeDesc, SupportShapeKind } from './ConvexSupport';

/** Explicit outcome status for linear and rotational conservative advancement queries. */
export const ToiStatus = {
  separated: 0,
  hit: 1,
  initialOverlap: 2,
  uncertain: 3,
  maxIterations: 4,
} as const;
export type ToiStatus = (typeof ToiStatus)[keyof typeof ToiStatus];

/** Explicit reason when conservative advancement requires a fallback (e.g. substepping or bisection). */
export const ToiFallbackReason = {
  none: 0,
  distanceQueryFailed: 1,
  iterationBudgetExhausted: 2,
  nearZeroProgress: 3,
  invalidMotionBounds: 4,
} as const;
export type ToiFallbackReason = (typeof ToiFallbackReason)[keyof typeof ToiFallbackReason];

/** Custom rigid-body pose sampler for non-constant rotational/linear trajectories (e.g. gyroscopic integrators). */
export type BodyPoseSampler = (
  t: number,
  outPos: { x: number; y: number; z: number },
  outRot: { x: number; y: number; z: number; w: number },
) => void;

/**
 * Rigid-body and optional compound-child motion descriptor over `[0, dt]`.
 *
 * Separates exact trajectory evaluation (constant velocity + exponential map by default, or caller
 * `sampleBodyPose`) from conservative motion upper bounds (`maxAngularSpeed`, `extraLinearSpeedBound`)
 * required to preserve soundness under changing angular or linear velocity.
 */
export interface SweepMotion {
  /** Body center-of-mass world position at t = 0. */
  readonly position: V;
  /** Body world orientation quaternion at t = 0. */
  readonly rotation: QuaternionLike;
  /** Body linear velocity (m/s). */
  readonly linearVelocity: V;
  /** Body world-space angular velocity (rad/s) at t = 0. */
  readonly angularVelocity: V;
  /** Optional compound-child local translation offset from body CoM. */
  readonly localOffset?: V | null;
  /** Optional compound-child local orientation relative to body frame. */
  readonly localRotation?: QuaternionLike | null;
  /**
   * Conservative upper bound on ||omega(tau)|| over [0, dt] (rad/s).
   * Required whenever angular velocity changes during the interval (e.g. gyroscopic precession or torques).
   */
  readonly maxAngularSpeed?: number;
  /**
   * Optional conservative upper bound on ||v(tau) - linearVelocity|| over [0, dt] (m/s)
   * when linear velocity is not constant during the interval.
   */
  readonly extraLinearSpeedBound?: number;
  /** Optional exact body trajectory evaluator at tau in [0, dt]. */
  readonly sampleBodyPose?: BodyPoseSampler;
}

export interface ConservativeAdvancementOptions {
  /** Total sweep interval duration (seconds, >= 0). */
  readonly dt: number;
  /** Optional upper time clamp <= dt (e.g. earliest impact already found against another collider). */
  readonly tMax?: number;
  /** Distance threshold below which an approaching pair is certified as `hit` (meters, default 1e-5). */
  readonly impactTolerance?: number;
  /** Optional target separation margin (< impactTolerance, default 0). */
  readonly targetSeparation?: number;
  /** Maximum conservative advancement iterations (default 64). */
  readonly maxIterations?: number;
  /** Fractional step progress threshold for stagnation detection (default 1e-6). */
  readonly minProgressFraction?: number;
  /** Consecutive near-zero progress iterations before reporting `uncertain` (default 6). */
  readonly stagnationLimit?: number;
  /** Enable analytical O(1) fast paths for pure-translation spheres (default true). */
  readonly useAnalyticalFastPaths?: boolean;
}

const DEFAULT_IMPACT_TOLERANCE = 1e-5;
const DEFAULT_MAX_ITERATIONS = 64;
const DEFAULT_MIN_PROGRESS_FRACTION = 1e-6;
const DEFAULT_STAGNATION_LIMIT = 6;

/**
 * Caller-owned, zero-global-state scratch and result container for conservative advancement TOI queries.
 *
 * Float buffer `f` layout:
 *  [0]     toi (certified time of impact in [0, dt], or tLimit when separated)
 *  [1]     fraction (toi / dt in [0, 1], or 0 if dt === 0)
 *  [2]     bracketMin (certified collision-free lower bound on first impact time)
 *  [3]     bracketMax (upper bound on impact bracket, or tLimit if unresolved)
 *  [4]     remainingGap (Euclidean separation at toi)
 *  [5..7]  normalWorld (unit separating direction A -> B at impact)
 *  [8..10] witnessA (world closest point on A at impact)
 *  [11..13] witnessB (world closest point on B at impact)
 *  [14]    rotationalArmA
 *  [15]    rotationalArmB
 *  [16]    maxRotationalSpeedBound
 *
 * Int buffer `i` layout:
 *  [0] status (ToiStatus)
 *  [1] iterations
 *  [2] distanceQueries
 *  [3] fallbackRequired (0 or 1)
 *  [4] fallbackReason (ToiFallbackReason)
 *  [5] usedAnalyticalFastPath (0 or 1)
 */
export class ConservativeAdvancementScratch {
  public readonly dist = new ConvexDistanceScratch();
  public readonly f: Float64Array<ArrayBuffer> = new Float64Array(20);
  public readonly i: Int32Array<ArrayBuffer> = new Int32Array(8);

  // Reusable pose workspaces (no heap allocations per iteration).
  public readonly bodyPosA = { x: 0, y: 0, z: 0 };
  public readonly bodyRotA = { x: 0, y: 0, z: 0, w: 1 };
  public readonly bodyPosB = { x: 0, y: 0, z: 0 };
  public readonly bodyRotB = { x: 0, y: 0, z: 0, w: 1 };
  public readonly colPosA = { x: 0, y: 0, z: 0 };
  public readonly colRotA = { x: 0, y: 0, z: 0, w: 1 };
  public readonly colPosB = { x: 0, y: 0, z: 0 };
  public readonly colRotB = { x: 0, y: 0, z: 0, w: 1 };
  public readonly warmDir = { x: 1, y: 0, z: 0 };

  public get status(): ToiStatus {
    return this.i[0] as ToiStatus;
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

  public get bracketMin(): number {
    return this.f[2]!;
  }

  public get bracketMax(): number {
    return this.f[3]!;
  }

  public get remainingGap(): number {
    return this.f[4]!;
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

/**
 * Compute the conservative rotational sweep arm around the body CoM.
 *
 * A centered sphere is rotationally invariant (effective sweep arm = 0). Any other shape or offset
 * compound child uses `||localOffset|| + outerRadius` (never conflating `inRadius` with thickness).
 */
export const computeRotationalArmRadius = (shape: SupportShapeDesc, localOffset?: V | null): number => {
  const ox = localOffset ? localOffset.x : 0;
  const oy = localOffset ? localOffset.y : 0;
  const oz = localOffset ? localOffset.z : 0;
  const offsetDist = Math.hypot(ox, oy, oz);

  if (shape.kind === SupportShapeKind.sphere && offsetDist === 0) {
    return 0;
  }

  return offsetDist + shape.outerRadius;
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
): void => {
  if (motion.sampleBodyPose) {
    motion.sampleBodyPose(t, bodyPos, bodyRot);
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
};

const writeToiResult = (
  scratch: ConservativeAdvancementScratch,
  status: ToiStatus,
  toi: number,
  dt: number,
  bracketMin: number,
  bracketMax: number,
  remainingGap: number,
  nx: number,
  ny: number,
  nz: number,
  ax: number,
  ay: number,
  az: number,
  bx: number,
  by: number,
  bz: number,
  fallbackReason: ToiFallbackReason = ToiFallbackReason.none,
): ToiStatus => {
  const f = scratch.f;
  const si = scratch.i;
  f[0] = toi;
  f[1] = dt > 0 ? toi / dt : 0;
  f[2] = bracketMin;
  f[3] = bracketMax;
  f[4] = remainingGap;
  f[5] = nx;
  f[6] = ny;
  f[7] = nz;
  f[8] = ax;
  f[9] = ay;
  f[10] = az;
  f[11] = bx;
  f[12] = by;
  f[13] = bz;
  si[0] = status;
  si[3] = fallbackReason !== ToiFallbackReason.none ? 1 : 0;
  si[4] = fallbackReason;

  return status;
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
  (motionA.extraLinearSpeedBound ?? 0) === 0 &&
  (motionB.extraLinearSpeedBound ?? 0) === 0;

/** O(1) exact analytical TOI for two centered spheres under pure relative linear translation. */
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

    return writeToiResult(
      scratch,
      ToiStatus.initialOverlap,
      0,
      dt,
      0,
      0,
      0,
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
  }

  // Relative velocity of A with respect to B: vRel = vA - vB.
  const vx = motionA.linearVelocity.x - motionB.linearVelocity.x;
  const vy = motionA.linearVelocity.y - motionB.linearVelocity.y;
  const vz = motionA.linearVelocity.z - motionB.linearVelocity.z;
  const vSq = vx * vx + vy * vy + vz * vz;
  const proj = vx * rx + vy * ry + vz * rz;

  if (vSq <= 1e-30 || proj <= 0) {
    return writeToiResult(scratch, ToiStatus.separated, tLimit, dt, tLimit, tLimit, Math.sqrt(dist0Sq) - rSum, 0, 0, 0, 0, 0, 0, 0, 0, 0);
  }

  const cVal = dist0Sq - rSumSq;
  const disc = proj * proj - vSq * cVal;

  if (disc < 0) {
    return writeToiResult(scratch, ToiStatus.separated, tLimit, dt, tLimit, tLimit, Math.sqrt(dist0Sq) - rSum, 0, 0, 0, 0, 0, 0, 0, 0, 0);
  }

  const toi = cVal / (proj + Math.sqrt(disc));

  if (toi > tLimit) {
    return writeToiResult(scratch, ToiStatus.separated, tLimit, dt, tLimit, tLimit, Math.sqrt(dist0Sq) - rSum, 0, 0, 0, 0, 0, 0, 0, 0, 0);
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

  return writeToiResult(
    scratch,
    ToiStatus.hit,
    toi,
    dt,
    toi,
    toi,
    Math.max(0, dLen - (a.radius + b.radius)),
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
  const wA = Math.hypot(motionA.angularVelocity.x, motionA.angularVelocity.y, motionA.angularVelocity.z);
  const wB = Math.hypot(motionB.angularVelocity.x, motionB.angularVelocity.y, motionB.angularVelocity.z);
  const maxOmegaA = motionA.maxAngularSpeed !== undefined ? Math.max(wA, motionA.maxAngularSpeed) : wA;
  const maxOmegaB = motionB.maxAngularSpeed !== undefined ? Math.max(wB, motionB.maxAngularSpeed) : wB;
  const rotSpeedBound = maxOmegaA * armA + maxOmegaB * armB;
  const extraLinBound = Math.max(0, motionA.extraLinearSpeedBound ?? 0) + Math.max(0, motionB.extraLinearSpeedBound ?? 0);

  scratch.f[14] = armA;
  scratch.f[15] = armB;
  scratch.f[16] = rotSpeedBound;

  return rotSpeedBound + extraLinBound;
};

const handleDistanceNonSeparated = (
  dStatus: DistanceStatus,
  iter: number,
  t: number,
  lastStep: number,
  dt: number,
  tLimit: number,
  origin: V,
  lastNx: number,
  lastNy: number,
  lastNz: number,
  lastAx: number,
  lastAy: number,
  lastAz: number,
  lastBx: number,
  lastBy: number,
  lastBz: number,
  scratch: ConservativeAdvancementScratch,
): ToiStatus => {
  const dist = scratch.dist;

  if (dStatus !== DistanceStatus.overlapping) {
    return writeToiResult(
      scratch,
      ToiStatus.uncertain,
      t,
      dt,
      t,
      tLimit,
      dist.distance,
      lastNx,
      lastNy,
      lastNz,
      origin.x + lastAx,
      origin.y + lastAy,
      origin.z + lastAz,
      origin.x + lastBx,
      origin.y + lastBy,
      origin.z + lastBz,
      ToiFallbackReason.distanceQueryFailed,
    );
  }

  if (iter === 0) {
    return writeToiResult(
      scratch,
      ToiStatus.initialOverlap,
      0,
      dt,
      0,
      0,
      0,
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
  }

  if (lastStep <= Math.max(1e-7 * dt, 1e-11)) {
    return writeToiResult(
      scratch,
      ToiStatus.hit,
      t,
      dt,
      Math.max(0, t - lastStep),
      t,
      0,
      lastNx,
      lastNy,
      lastNz,
      origin.x + lastAx,
      origin.y + lastAy,
      origin.z + lastAz,
      origin.x + lastBx,
      origin.y + lastBy,
      origin.z + lastBz,
    );
  }

  // Unexpected overshoot indicates non-conservative motion bounds for a custom trajectory sampler.
  return writeToiResult(
    scratch,
    ToiStatus.uncertain,
    Math.max(0, t - lastStep),
    dt,
    Math.max(0, t - lastStep),
    t,
    0,
    lastNx,
    lastNy,
    lastNz,
    origin.x + lastAx,
    origin.y + lastAy,
    origin.z + lastAz,
    origin.x + lastBx,
    origin.y + lastBy,
    origin.z + lastBz,
    ToiFallbackReason.invalidMotionBounds,
  );
};

/**
 * Reusable linear and rotational conservative advancement (CA) time-of-impact kernel.
 *
 * Mathematically guarantees that `bracketMin` is a valid collision-free lower bound over `[0, dt]`
 * provided `maxAngularSpeed` and `extraLinearSpeedBound` bound the actual trajectories of A and B.
 * Never silently reports an exhausted, stagnant, or ill-conditioned sweep as collision-free.
 */
export const computeConservativeToi = (
  a: SupportShapeDesc,
  motionA: SweepMotion,
  b: SupportShapeDesc,
  motionB: SweepMotion,
  options: ConservativeAdvancementOptions,
  scratch: ConservativeAdvancementScratch,
): ToiStatus => {
  const dt = Math.max(0, options.dt);
  const tLimit = options.tMax !== undefined ? Math.max(0, Math.min(dt, options.tMax)) : dt;
  const impactTol = options.impactTolerance ?? DEFAULT_IMPACT_TOLERANCE;
  const targetSep = Math.max(0, Math.min(options.targetSeparation ?? 0, impactTol * 0.5));
  const maxIterations = options.maxIterations ?? DEFAULT_MAX_ITERATIONS;
  const minProgress = (options.minProgressFraction ?? DEFAULT_MIN_PROGRESS_FRACTION) * Math.max(dt, 1e-12);
  const stagnationLimit = options.stagnationLimit ?? DEFAULT_STAGNATION_LIMIT;

  scratch.i.fill(0);
  const nonLinSpeedBound = prepareSweepBounds(a, motionA, b, motionB, scratch);

  if (options.useAnalyticalFastPaths !== false) {
    const fast = tryAnalyticalSphereSweep(a, motionA, b, motionB, dt, tLimit, targetSep, scratch);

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
  let lastNx = 1;
  let lastNy = 0;
  let lastNz = 0;
  let lastAx = 0;
  let lastAy = 0;
  let lastAz = 0;
  let lastBx = 0;
  let lastBy = 0;
  let lastBz = 0;

  for (let iter = 0; iter < maxIterations; iter++) {
    scratch.i[1] = iter + 1;
    composeColliderPoseRelative(motionA, origin, t, scratch.bodyPosA, scratch.bodyRotA, scratch.colPosA, scratch.colRotA);
    composeColliderPoseRelative(motionB, origin, t, scratch.bodyPosB, scratch.bodyRotB, scratch.colPosB, scratch.colRotB);

    scratch.i[2] = scratch.i[2]! + 1;
    const dStatus = computeConvexDistance(a, scratch.colPosA, scratch.colRotA, b, scratch.colPosB, scratch.colRotB, dist, {
      algorithm: DistanceAlgorithm.auto,
      warmStartDir: hasWarm ? scratch.warmDir : null,
      hintA,
      hintB,
    });

    if (dStatus !== DistanceStatus.separated) {
      return handleDistanceNonSeparated(
        dStatus,
        iter,
        t,
        lastStep,
        dt,
        tLimit,
        origin,
        lastNx,
        lastNy,
        lastNz,
        lastAx,
        lastAy,
        lastAz,
        lastBx,
        lastBy,
        lastBz,
        scratch,
      );
    }

    const gap = dist.distance;
    const nx = dist.normalWorldX;
    const ny = dist.normalWorldY;
    const nz = dist.normalWorldZ;
    const ax = dist.witnessAx;
    const ay = dist.witnessAy;
    const az = dist.witnessAz;
    const bx = dist.witnessBx;
    const by = dist.witnessBy;
    const bz = dist.witnessBz;

    const maxClosingSpeed = relVx * nx + relVy * ny + relVz * nz + nonLinSpeedBound;

    if (maxClosingSpeed <= 0) {
      return writeToiResult(
        scratch,
        ToiStatus.separated,
        tLimit,
        dt,
        tLimit,
        tLimit,
        gap,
        nx,
        ny,
        nz,
        origin.x + ax,
        origin.y + ay,
        origin.z + az,
        origin.x + bx,
        origin.y + by,
        origin.z + bz,
      );
    }

    if (gap <= impactTol) {
      const upper = Math.min(tLimit, t + gap / maxClosingSpeed);

      return writeToiResult(
        scratch,
        ToiStatus.hit,
        t,
        dt,
        t,
        upper,
        gap,
        nx,
        ny,
        nz,
        origin.x + ax,
        origin.y + ay,
        origin.z + az,
        origin.x + bx,
        origin.y + by,
        origin.z + bz,
      );
    }

    const step = Math.max(0, gap - targetSep) / maxClosingSpeed;

    if (t >= tLimit || t + step > tLimit) {
      return writeToiResult(
        scratch,
        ToiStatus.separated,
        tLimit,
        dt,
        tLimit,
        tLimit,
        gap,
        nx,
        ny,
        nz,
        origin.x + ax,
        origin.y + ay,
        origin.z + az,
        origin.x + bx,
        origin.y + by,
        origin.z + bz,
      );
    }

    stagnantCount = step < minProgress ? stagnantCount + 1 : 0;

    if (stagnantCount >= stagnationLimit) {
      return writeToiResult(
        scratch,
        ToiStatus.uncertain,
        t,
        dt,
        t,
        tLimit,
        gap,
        nx,
        ny,
        nz,
        origin.x + ax,
        origin.y + ay,
        origin.z + az,
        origin.x + bx,
        origin.y + by,
        origin.z + bz,
        ToiFallbackReason.nearZeroProgress,
      );
    }

    t += step;
    lastStep = step;
    scratch.warmDir.x = nx;
    scratch.warmDir.y = ny;
    scratch.warmDir.z = nz;
    hasWarm = true;
    hintA = dist.hintA;
    hintB = dist.hintB;
    lastNx = nx;
    lastNy = ny;
    lastNz = nz;
    lastAx = ax;
    lastAy = ay;
    lastAz = az;
    lastBx = bx;
    lastBy = by;
    lastBz = bz;
  }

  return writeToiResult(
    scratch,
    ToiStatus.maxIterations,
    t,
    dt,
    t,
    tLimit,
    dist.distance,
    lastNx,
    lastNy,
    lastNz,
    origin.x + lastAx,
    origin.y + lastAy,
    origin.z + lastAz,
    origin.x + lastBx,
    origin.y + lastBy,
    origin.z + lastBz,
    ToiFallbackReason.iterationBudgetExhausted,
  );
};
