import type { Vector3Like as V } from '@codexo/exojs/spatial';

import { computeRotationalArmRadius } from './ConservativeAdvancement';
import { type SupportShapeDesc, SupportShapeKind } from './ConvexSupport';

/** Automatic collision-processing stage selected for a candidate pair over `[0, dt]`. */
export const CollisionStage = {
  /** Provably non-interacting over [0, dt] given valid swept bounds or cached separating plane. */
  skip: 0,
  /** Standard end-of-substep discrete narrowphase. */
  discrete: 1,
  /** Speculative contact generation with a bounded speculative margin. */
  speculative: 2,
  /** Escalated to conservative advancement / swept Time of Impact. */
  sweptToi: 3,
} as const;
export type CollisionStage = (typeof CollisionStage)[keyof typeof CollisionStage];

/** Diagnostic bitflags explaining why a collision strategy stage was chosen. */
export const StrategyReason = {
  none: 0,
  sweptBoundsDisjoint: 1 << 0,
  cachedAxisSeparates: 1 << 1,
  initialOverlap: 1 << 2,
  openSurfaceRisk: 1 << 3,
  highTravelToThickness: 1 << 4,
  rotationDominated: 1 << 5,
  highAspectRatio: 1 << 6,
  motionUncertainty: 1 << 7,
  constraintCoupled: 1 << 8,
  withinSpeculativeEnvelope: 1 << 9,
  lowRiskDiscrete: 1 << 10,
  invalidMotionBounds: 1 << 11,
  kinematicOrImpulseChange: 1 << 12,
} as const;

/** Geometric conditioning summary for a single collider shape. */
export interface ShapeConditioning {
  /** Conservative lower bound on minimum solid thickness (0 for open surface triangles). */
  readonly minThickness: number;
  /** Outer bounding radius around collider local origin. */
  readonly outerRadius: number;
  /** Conditioning ratio >= 1 (large values indicate thin plates or elongated needles). */
  readonly aspectRatio: number;
  /** True for zero-thickness open surface triangles. */
  readonly isOpenSurface: boolean;
}

/**
 * Pure geometric and kinematic inputs for automatic collision-strategy selection over one substep `[0, dt]`.
 *
 * Kept intentionally independent of world topology, solver impulses, and geometry kernels so policy
 * thresholds can be tested, tuned, and integrated cleanly during Modernization IV.
 */
export interface CollisionStrategyInput {
  readonly dt: number;
  /** Whether conservative swept AABBs of the pair overlap over [0, dt]. */
  readonly sweptBoundsOverlap: boolean;
  /** Relative linear displacement magnitude ||vA - vB|| * dt (meters, >= 0). */
  readonly relativeLinearTravel: number;
  /**
   * Optional signed closing linear travel along a valid cached separating axis (meters).
   * Only valid when `hasCachedSeparatingAxis` is true; otherwise ignored.
   */
  readonly cachedAxisClosingTravel?: number;
  /** Rotational displacement upper bound maxOmegaA * armA * dt (meters, >= 0). */
  readonly angularTravelA: number;
  /** Rotational displacement upper bound maxOmegaB * armB * dt (meters, >= 0). */
  readonly angularTravelB: number;
  /**
   * Known separation lower bound at t = 0 (meters): negative if overlapping, >= 0 if separated,
   * or `null` if no prior separation estimate is available.
   */
  readonly currentSeparation: number | null;
  /** True iff `currentSeparation` and `cachedAxisClosingTravel` come from a verified separating axis. */
  readonly hasCachedSeparatingAxis: boolean;
  /** Geometric conditioning of shape A. */
  readonly shapeA: ShapeConditioning;
  /** Geometric conditioning of shape B. */
  readonly shapeB: ShapeConditioning;
  /** Extra displacement uncertainty over [0, dt] from external acceleration, gyroscopic change, or tolerances (>= 0). */
  readonly motionUncertainty: number;
  /**
   * Optional spatial integration error bound (meters, >= 0) covering DLML / adaptive subdivision /
   * kinematic trajectory deviation over [0, dt]. Added to both `maxClosingTravel` and cached-axis skip bounds.
   */
  readonly integrationErrorBound?: number;
  /**
   * Explicit bound-validity flag (default true). When false (e.g. stale bounds after impulse/teleport),
   * all `skip` certificates are invalidated and the pair fails closed to `sweptToi`.
   */
  readonly boundsValid?: boolean;
  /** True if either body experienced a kinematic override or external impulse since the cached separation was computed. */
  readonly hasExternalImpulseOrKinematicOverride?: boolean;
  /** True if either body is coupled to active joints/constraints that can redirect velocity mid-step. */
  readonly constraintCoupled: boolean;
}

export interface CollisionStrategyThresholds {
  /** Maximum fraction of effective thickness safe for discrete-only handling (default 0.2). */
  readonly discreteThicknessRatio?: number;
  /** Maximum fraction of effective thickness handled via speculative contacts before escalating to TOI (default 0.75). */
  readonly speculativeThicknessRatio?: number;
  /** Maximum rotational displacement relative to thickness before escalating to TOI (default 0.35). */
  readonly maxSpeculativeRotationalRatio?: number;
  /** Aspect ratio threshold above which a shape is treated as thin/elongated (default 8). */
  readonly thinAspectRatio?: number;
  /** Upper cap on speculative margin (meters, default 0.5). */
  readonly maxSpeculativeMargin?: number;
  /** Minimum travel threshold below which stationary/slow pairs stay discrete (meters, default 1e-4). */
  readonly stationaryTravelEps?: number;
}

export interface CollisionStrategyDecision {
  stage: CollisionStage;
  /** Recommended speculative contact margin (meters, > 0 only when `stage === CollisionStage.speculative`). */
  speculativeMargin: number;
  /** Conservative upper bound on total relative closing travel over [0, dt] (meters). */
  maxClosingTravel: number;
  /** Diagnostic bitmask of `StrategyReason` flags explaining the decision. */
  reasons: number;
  /**
   * True iff the decision is backed by a mathematical non-interaction certificate (`skip`).
   * Discrete and speculative selections are engineering risk heuristics, NOT proofs of tunneling immunity.
   */
  certifiedCollisionFree: boolean;
}

export const createStrategyDecision = (): CollisionStrategyDecision => ({
  stage: CollisionStage.discrete,
  speculativeMargin: 0,
  maxClosingTravel: 0,
  reasons: StrategyReason.none,
  certifiedCollisionFree: false,
});

const DEFAULT_DISCRETE_RATIO = 0.2;
const DEFAULT_SPECULATIVE_RATIO = 0.75;
const DEFAULT_MAX_SPEC_ROT_RATIO = 0.35;
const DEFAULT_THIN_ASPECT = 8;
const DEFAULT_MAX_SPEC_MARGIN = 0.5;
const DEFAULT_STATIONARY_EPS = 1e-4;

/**
 * Compute geometric conditioning bounds for a `SupportShapeDesc`.
 *
 * Explicitly avoids equating `inRadius` with universal minimum solid thickness:
 * - Sphere: exact thickness `2 * radius`, aspect ratio `1`.
 * - Capsule: exact cross-sectional diameter `2 * radius`, aspect ratio `(radius + halfHeight) / radius`.
 * - Box: exact minimum slab width `2 * min(hx, hy, hz)`, aspect ratio `outerRadius / min(hx, hy, hz)`.
 * - Open triangle: explicit thickness `0`, `isOpenSurface = true`, infinite aspect ratio.
 * - Convex hull: conservative lower bound `2 * meta.inRadius` (with aspect ratio `outerRadius / inRadius`
 *   flagging flat or elongated hulls where `inRadius` understates broad extents).
 */
export const computeShapeConditioning = (shape: SupportShapeDesc): ShapeConditioning => {
  switch (shape.kind) {
    case SupportShapeKind.sphere:
      return {
        minThickness: 2 * shape.radius,
        outerRadius: shape.radius,
        aspectRatio: 1,
        isOpenSurface: false,
      };
    case SupportShapeKind.capsule: {
      const r = Math.max(shape.radius, 1e-12);

      return {
        minThickness: 2 * shape.radius,
        outerRadius: shape.outerRadius,
        aspectRatio: shape.outerRadius / r,
        isOpenSurface: false,
      };
    }
    case SupportShapeKind.box: {
      const minHalf = Math.min(shape.hx, shape.hy, shape.hz);

      return {
        minThickness: 2 * minHalf,
        outerRadius: shape.outerRadius,
        aspectRatio: minHalf > 1e-12 ? shape.outerRadius / minHalf : Infinity,
        isOpenSurface: false,
      };
    }
    case SupportShapeKind.convex: {
      const meta = shape.meta!;
      const inR = Math.max(0, meta.inRadius);

      return {
        minThickness: 2 * inR,
        outerRadius: meta.outerRadius,
        aspectRatio: inR > 1e-12 ? meta.outerRadius / inR : Infinity,
        isOpenSurface: false,
      };
    }
    case SupportShapeKind.triangle:
      return {
        minThickness: 0,
        outerRadius: shape.outerRadius,
        aspectRatio: Infinity,
        isOpenSurface: true,
      };
    default:
      return {
        minThickness: 0,
        outerRadius: shape.outerRadius,
        aspectRatio: Infinity,
        isOpenSurface: shape.isOpenSurface,
      };
  }
};

/**
 * Compute a conservative swept AABB for a moving and rotating collider over `[0, dt]`.
 *
 * Uses the rotational arm radius `||localOffset|| + outerRadius` around the swept body CoM
 * trajectory (globally enclosing all orientations in SO(3)), plus any `extraMargin` (e.g. motion uncertainty).
 */
export const computeConservativeSweptAabb = (
  shape: SupportShapeDesc,
  position: V,
  linearVelocity: V,
  _maxAngularSpeed: number,
  dt: number,
  localOffset: V | null,
  extraMargin: number,
  outMin: { x: number; y: number; z: number },
  outMax: { x: number; y: number; z: number },
): void => {
  const arm = computeRotationalArmRadius(shape, localOffset);
  const pad = Math.max(arm, shape.outerRadius) + Math.max(0, extraMargin);
  const endX = position.x + linearVelocity.x * dt;
  const endY = position.y + linearVelocity.y * dt;
  const endZ = position.z + linearVelocity.z * dt;

  outMin.x = Math.min(position.x, endX) - pad;
  outMin.y = Math.min(position.y, endY) - pad;
  outMin.z = Math.min(position.z, endZ) - pad;
  outMax.x = Math.max(position.x, endX) + pad;
  outMax.y = Math.max(position.y, endY) + pad;
  outMax.z = Math.max(position.z, endZ) + pad;
};

const writeDecision = (
  out: CollisionStrategyDecision,
  stage: CollisionStage,
  speculativeMargin: number,
  maxClosingTravel: number,
  reasons: number,
  certifiedCollisionFree: boolean,
): CollisionStrategyDecision => {
  out.stage = stage;
  out.speculativeMargin = speculativeMargin;
  out.maxClosingTravel = maxClosingTravel;
  out.reasons = reasons;
  out.certifiedCollisionFree = certifiedCollisionFree;

  return out;
};

const areStrategyBoundsValid = (input: CollisionStrategyInput): boolean => {
  if (input.boundsValid === false) {
    return false;
  }

  if (
    !Number.isFinite(input.dt) ||
    input.dt < 0 ||
    !Number.isFinite(input.relativeLinearTravel) ||
    input.relativeLinearTravel < 0 ||
    !Number.isFinite(input.angularTravelA) ||
    input.angularTravelA < 0 ||
    !Number.isFinite(input.angularTravelB) ||
    input.angularTravelB < 0 ||
    !Number.isFinite(input.motionUncertainty) ||
    input.motionUncertainty < 0
  ) {
    return false;
  }

  if (input.integrationErrorBound !== undefined && (!Number.isFinite(input.integrationErrorBound) || input.integrationErrorBound < 0)) {
    return false;
  }

  if (input.currentSeparation !== null && !Number.isFinite(input.currentSeparation)) {
    return false;
  }

  if (input.cachedAxisClosingTravel !== undefined && !Number.isFinite(input.cachedAxisClosingTravel)) {
    return false;
  }

  return true;
};

const tryCertifiedSkip = (
  input: CollisionStrategyInput,
  linTravel: number,
  rotTravel: number,
  uncertainty: number,
  maxClosingTravel: number,
  out: CollisionStrategyDecision,
): CollisionStrategyDecision | null => {
  if (!input.sweptBoundsOverlap) {
    return writeDecision(out, CollisionStage.skip, 0, maxClosingTravel, StrategyReason.sweptBoundsDisjoint, true);
  }

  // External impulses or kinematic overrides invalidate stale cached separating-axis certificates.
  if (input.hasExternalImpulseOrKinematicOverride === true) {
    return null;
  }

  if (input.currentSeparation !== null && input.currentSeparation > 0) {
    const axisLinearClose =
      input.hasCachedSeparatingAxis && input.cachedAxisClosingTravel !== undefined ? Math.max(0, input.cachedAxisClosingTravel) : linTravel;
    const axisBound = axisLinearClose + rotTravel + uncertainty;

    if (input.currentSeparation > axisBound) {
      return writeDecision(out, CollisionStage.skip, 0, axisBound, StrategyReason.cachedAxisSeparates, true);
    }
  }

  return null;
};

const collectRiskReasons = (
  input: CollisionStrategyInput,
  hasOpenSurface: boolean,
  linTravel: number,
  rotTravel: number,
  rotRatio: number,
  uncertainty: number,
  effectiveThickness: number,
  thinAspect: number,
  maxSpecRotRatio: number,
): number => {
  let reasons = StrategyReason.none;

  if (hasOpenSurface) {
    reasons |= StrategyReason.openSurfaceRisk;
  }

  if (input.shapeA.aspectRatio >= thinAspect || input.shapeB.aspectRatio >= thinAspect) {
    reasons |= StrategyReason.highAspectRatio;
  }

  if (rotTravel > linTravel * 0.5 && rotRatio > maxSpecRotRatio) {
    reasons |= StrategyReason.rotationDominated;
  }

  if (uncertainty > 0.25 * effectiveThickness) {
    reasons |= StrategyReason.motionUncertainty;
  }

  if (input.constraintCoupled) {
    reasons |= StrategyReason.constraintCoupled;
  }

  return reasons;
};

const shouldEscalateToSweptToi = (
  hasOpenSurface: boolean,
  riskReasons: number,
  travelRatio: number,
  rotRatio: number,
  discreteRatio: number,
  speculativeRatio: number,
  maxSpecRotRatio: number,
  constraintCoupled: boolean,
): boolean => {
  if (travelRatio > speculativeRatio || (riskReasons & StrategyReason.rotationDominated) !== 0) {
    return true;
  }

  if (hasOpenSurface && (travelRatio > speculativeRatio * 0.5 || rotRatio > maxSpecRotRatio * 0.5)) {
    return true;
  }

  if ((riskReasons & StrategyReason.highAspectRatio) !== 0 && travelRatio > speculativeRatio * 0.6) {
    return true;
  }

  if ((riskReasons & StrategyReason.motionUncertainty) !== 0 && travelRatio > discreteRatio) {
    return true;
  }

  return constraintCoupled && travelRatio > speculativeRatio * 0.65;
};

/**
 * Automatically classify a candidate pair into `skip`, `discrete`, `speculative`, or `sweptToi`.
 *
 * Favors inexpensive stages when geometric risk is low and escalates automatically as travel,
 * angular sweep, thin/open geometry, or motion uncertainty increases.
 *
 * Limitations (explicit):
 * - Only `skip` (backed by disjoint conservative swept AABBs or a verified separating plane whose gap
 *   strictly exceeds conservative closing travel + uncertainty) provides a mathematical proof of
 *   non-interaction.
 * - `discrete` and `speculative` selections rely on thickness/conditioning heuristics and CANNOT
 *   guarantee tunneling immunity if unmodeled constraint impulses or external forces exceed `motionUncertainty`.
 */
const resolveThresholds = (
  t?: CollisionStrategyThresholds,
): {
  discreteRatio: number;
  speculativeRatio: number;
  maxSpecRotRatio: number;
  thinAspect: number;
  maxSpecMargin: number;
  stationaryEps: number;
} => ({
  discreteRatio: t?.discreteThicknessRatio ?? DEFAULT_DISCRETE_RATIO,
  speculativeRatio: t?.speculativeThicknessRatio ?? DEFAULT_SPECULATIVE_RATIO,
  maxSpecRotRatio: t?.maxSpeculativeRotationalRatio ?? DEFAULT_MAX_SPEC_ROT_RATIO,
  thinAspect: t?.thinAspectRatio ?? DEFAULT_THIN_ASPECT,
  maxSpecMargin: t?.maxSpeculativeMargin ?? DEFAULT_MAX_SPEC_MARGIN,
  stationaryEps: t?.stationaryTravelEps ?? DEFAULT_STATIONARY_EPS,
});

export const selectCollisionStrategy = (
  input: CollisionStrategyInput,
  out: CollisionStrategyDecision,
  thresholds?: CollisionStrategyThresholds,
): CollisionStrategyDecision => {
  if (!areStrategyBoundsValid(input)) {
    return writeDecision(out, CollisionStage.sweptToi, 0, Infinity, StrategyReason.invalidMotionBounds, false);
  }

  const { discreteRatio, speculativeRatio, maxSpecRotRatio, thinAspect, maxSpecMargin, stationaryEps } = resolveThresholds(thresholds);

  const rotTravel = input.angularTravelA + input.angularTravelB;
  const uncertainty = input.motionUncertainty + (input.integrationErrorBound ?? 0);
  const linTravel = input.relativeLinearTravel;
  const maxClosingTravel = linTravel + rotTravel + uncertainty;

  const skipped = tryCertifiedSkip(input, linTravel, rotTravel, uncertainty, maxClosingTravel, out);

  if (skipped) {
    return skipped;
  }

  if (input.currentSeparation !== null && input.currentSeparation <= 0) {
    return writeDecision(out, CollisionStage.discrete, 0, maxClosingTravel, StrategyReason.initialOverlap, false);
  }

  if (maxClosingTravel <= stationaryEps && input.hasExternalImpulseOrKinematicOverride !== true) {
    return writeDecision(out, CollisionStage.discrete, 0, maxClosingTravel, StrategyReason.lowRiskDiscrete, false);
  }

  const hasOpenSurface = input.shapeA.isOpenSurface || input.shapeB.isOpenSurface;
  const minSolidThickness = hasOpenSurface
    ? Math.max(input.shapeA.minThickness, input.shapeB.minThickness)
    : Math.min(input.shapeA.minThickness, input.shapeB.minThickness);
  const effectiveThickness = Math.max(minSolidThickness, 1e-9);
  const travelRatio = maxClosingTravel / effectiveThickness;
  const rotRatio = rotTravel / effectiveThickness;
  let riskReasons = collectRiskReasons(
    input,
    hasOpenSurface,
    linTravel,
    rotTravel,
    rotRatio,
    uncertainty,
    effectiveThickness,
    thinAspect,
    maxSpecRotRatio,
  );

  if (input.hasExternalImpulseOrKinematicOverride === true) {
    riskReasons |= StrategyReason.kinematicOrImpulseChange;
  }

  if (
    shouldEscalateToSweptToi(
      hasOpenSurface,
      riskReasons,
      travelRatio,
      rotRatio,
      discreteRatio,
      speculativeRatio,
      maxSpecRotRatio,
      input.constraintCoupled,
    )
  ) {
    if (travelRatio > speculativeRatio) {
      riskReasons |= StrategyReason.highTravelToThickness;
    }

    return writeDecision(out, CollisionStage.sweptToi, 0, maxClosingTravel, riskReasons, false);
  }

  if (travelRatio <= discreteRatio && !hasOpenSurface && uncertainty <= 0.05 * effectiveThickness) {
    return writeDecision(out, CollisionStage.discrete, 0, maxClosingTravel, riskReasons | StrategyReason.lowRiskDiscrete, false);
  }

  const margin = Math.min(maxSpecMargin, maxClosingTravel);

  return writeDecision(
    out,
    CollisionStage.speculative,
    margin,
    maxClosingTravel,
    riskReasons | StrategyReason.withinSpeculativeEnvelope,
    false,
  );
};
