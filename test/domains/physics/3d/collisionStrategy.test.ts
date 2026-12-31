import { createConvexHull3D } from '@codexo/exojs/physics/3d';
import { describe, expect, it } from 'vitest';

import {
  CollisionStage,
  type CollisionStrategyInput,
  computeConservativeSweptAabb,
  computeShapeConditioning,
  createStrategyDecision,
  selectCollisionStrategy,
  StrategyReason,
} from '../../../../src/physics/3d/CollisionStrategy';
import { convexMetadata } from '../../../../src/physics/3d/ConvexHull3D';
import {
  createSupportShapeDesc,
  fillSupportBox,
  fillSupportCapsule,
  fillSupportConvex,
  fillSupportSphere,
  fillSupportTriangle,
} from '../../../../src/physics/3d/ConvexSupport';

describe('Automatic collision-strategy selection (discrete / speculative / sweptToi)', () => {
  const unitBox = computeShapeConditioning(fillSupportBox(0.5, 0.5, 0.5, createSupportShapeDesc()));
  const unitSphere = computeShapeConditioning(fillSupportSphere(0.5, createSupportShapeDesc()));
  const thinPlate = computeShapeConditioning(fillSupportBox(4, 0.005, 4, createSupportShapeDesc()));
  const openTri = computeShapeConditioning(
    fillSupportTriangle({ x: -2, y: 0, z: -2 }, { x: 2, y: 0, z: -2 }, { x: 0, y: 0, z: 2 }, createSupportShapeDesc()),
  );
  const needleHull = computeShapeConditioning(
    fillSupportConvex(
      convexMetadata(
        createConvexHull3D([
          { x: -0.04, y: -2, z: -0.04 },
          { x: 0.04, y: -2, z: -0.04 },
          { x: -0.04, y: -2, z: 0.04 },
          { x: 0.04, y: -2, z: 0.04 },
          { x: -0.04, y: 2, z: -0.04 },
          { x: 0.04, y: 2, z: -0.04 },
          { x: -0.04, y: 2, z: 0.04 },
          { x: 0.04, y: 2, z: 0.04 },
        ]),
      ),
      createSupportShapeDesc(),
    ),
  );

  const baseInput = (): CollisionStrategyInput => ({
    dt: 1 / 60,
    sweptBoundsOverlap: true,
    relativeLinearTravel: 0.05,
    angularTravelA: 0,
    angularTravelB: 0,
    currentSeparation: 0.04,
    hasCachedSeparatingAxis: false,
    shapeA: unitBox,
    shapeB: unitBox,
    motionUncertainty: 0,
    constraintCoupled: false,
  });

  it('certifies skip when swept bounds are disjoint or a cached separating axis exceeds closing travel', () => {
    const out = createStrategyDecision();

    selectCollisionStrategy({ ...baseInput(), sweptBoundsOverlap: false }, out);
    expect(out.stage).toBe(CollisionStage.skip);
    expect(out.certifiedCollisionFree).toBe(true);
    expect(out.reasons & StrategyReason.sweptBoundsDisjoint).not.toBe(0);

    // Cached separating axis with gap = 0.5, linear closing along axis = 0.1, rot = 0.05 -> certified skip!
    selectCollisionStrategy(
      {
        ...baseInput(),
        relativeLinearTravel: 10, // large tangential speed, small normal closing!
        cachedAxisClosingTravel: 0.1,
        angularTravelA: 0.05,
        currentSeparation: 0.5,
        hasCachedSeparatingAxis: true,
      },
      out,
    );
    expect(out.stage).toBe(CollisionStage.skip);
    expect(out.certifiedCollisionFree).toBe(true);
    expect(out.reasons & StrategyReason.cachedAxisSeparates).not.toBe(0);

    // Same gap WITHOUT cached separating axis uses full relativeLinearTravel (10 m) -> escalates to sweptToi!
    selectCollisionStrategy(
      {
        ...baseInput(),
        relativeLinearTravel: 10,
        angularTravelA: 0.05,
        currentSeparation: 0.5,
        hasCachedSeparatingAxis: false,
      },
      out,
    );
    expect(out.stage).toBe(CollisionStage.sweptToi);
    expect(out.certifiedCollisionFree).toBe(false);
  });

  it('escalates smoothly from discrete -> speculative -> sweptToi as linear travel grows', () => {
    const out = createStrategyDecision();

    // Slow motion (0.05 m vs 1.0 m thickness): discrete
    selectCollisionStrategy({ ...baseInput(), relativeLinearTravel: 0.05, currentSeparation: 0.02 }, out);
    expect(out.stage).toBe(CollisionStage.discrete);
    expect(out.speculativeMargin).toBe(0);
    expect(out.certifiedCollisionFree).toBe(false);

    // Moderate motion (0.35 m vs 1.0 m thickness): speculative with margin covering closing travel
    selectCollisionStrategy({ ...baseInput(), relativeLinearTravel: 0.35, currentSeparation: 0.2 }, out);
    expect(out.stage).toBe(CollisionStage.speculative);
    expect(out.speculativeMargin).toBeCloseTo(0.35, 9);
    expect(out.reasons & StrategyReason.withinSpeculativeEnvelope).not.toBe(0);

    // Fast motion (1.2 m vs 1.0 m thickness): sweptToi
    selectCollisionStrategy({ ...baseInput(), relativeLinearTravel: 1.2, currentSeparation: 0.5 }, out);
    expect(out.stage).toBe(CollisionStage.sweptToi);
    expect(out.reasons & StrategyReason.highTravelToThickness).not.toBe(0);
  });

  it('escalates for rotation-dominated motion, thin plates, open triangles, needles, uncertainty, and constraint coupling', () => {
    const out = createStrategyDecision();

    // Rotation-dominated motion (zero linear speed, large angular sweep)
    selectCollisionStrategy({ ...baseInput(), relativeLinearTravel: 0, angularTravelA: 0.45, currentSeparation: 0.2 }, out);
    expect(out.stage).toBe(CollisionStage.sweptToi);
    expect(out.reasons & StrategyReason.rotationDominated).not.toBe(0);

    // Thin plate (thickness 0.01 m) facing moderate 0.05 m travel -> sweptToi
    selectCollisionStrategy({ ...baseInput(), shapeB: thinPlate, relativeLinearTravel: 0.05, currentSeparation: 0.02 }, out);
    expect(out.stage).toBe(CollisionStage.sweptToi);
    expect(out.reasons & StrategyReason.highAspectRatio).not.toBe(0);

    // Open surface triangle (zero thickness) facing moderate 0.45 m travel -> sweptToi
    selectCollisionStrategy({ ...baseInput(), shapeB: openTri, relativeLinearTravel: 0.45, currentSeparation: 0.1 }, out);
    expect(out.stage).toBe(CollisionStage.sweptToi);
    expect(out.reasons & StrategyReason.openSurfaceRisk).not.toBe(0);

    // High-aspect needle hull
    expect(needleHull.aspectRatio).toBeGreaterThan(20);
    selectCollisionStrategy({ ...baseInput(), shapeA: needleHull, relativeLinearTravel: 0.08, currentSeparation: 0.04 }, out);
    expect(out.stage).toBe(CollisionStage.sweptToi);

    // Motion uncertainty from unmodeled acceleration / gyroscopic change
    selectCollisionStrategy({ ...baseInput(), relativeLinearTravel: 0.1, motionUncertainty: 0.3, currentSeparation: 0.2 }, out);
    expect(out.stage).toBe(CollisionStage.sweptToi);
    expect(out.reasons & StrategyReason.motionUncertainty).not.toBe(0);

    // Constraint-coupled body in upper speculative band escalates early
    selectCollisionStrategy({ ...baseInput(), relativeLinearTravel: 0.55, currentSeparation: 0.2, constraintCoupled: true }, out);
    expect(out.stage).toBe(CollisionStage.sweptToi);
    expect(out.reasons & StrategyReason.constraintCoupled).not.toBe(0);

    // Initial overlap always stays discrete (already intersecting at t = 0)
    selectCollisionStrategy({ ...baseInput(), relativeLinearTravel: 5, currentSeparation: -0.01 }, out);
    expect(out.stage).toBe(CollisionStage.discrete);
    expect(out.reasons & StrategyReason.initialOverlap).not.toBe(0);
  });

  it('fails closed on invalid motion bounds, integration error margins, and post-impulse/kinematic overrides', () => {
    const out = createStrategyDecision();

    // Invalidated bounds MUST NEVER certify skip even if sweptBoundsOverlap was stale false!
    selectCollisionStrategy({ ...baseInput(), sweptBoundsOverlap: false, boundsValid: false }, out);
    expect(out.stage).toBe(CollisionStage.sweptToi);
    expect(out.certifiedCollisionFree).toBe(false);
    expect(out.reasons & StrategyReason.invalidMotionBounds).not.toBe(0);

    // Non-finite or negative travel fails closed
    selectCollisionStrategy({ ...baseInput(), sweptBoundsOverlap: false, relativeLinearTravel: Number.NaN }, out);
    expect(out.stage).toBe(CollisionStage.sweptToi);
    expect(out.certifiedCollisionFree).toBe(false);
    expect(out.reasons & StrategyReason.invalidMotionBounds).not.toBe(0);

    // Integration error bound invalidates a marginal cached-axis skip
    selectCollisionStrategy(
      {
        ...baseInput(),
        relativeLinearTravel: 0.05,
        cachedAxisClosingTravel: 0.05,
        currentSeparation: 0.1,
        hasCachedSeparatingAxis: true,
        integrationErrorBound: 0.08, // 0.05 + 0.08 = 0.13 >= 0.10 -> cannot skip!
      },
      out,
    );
    expect(out.stage).not.toBe(CollisionStage.skip);
    expect(out.certifiedCollisionFree).toBe(false);

    // External impulse or kinematic override invalidates cached separating-axis skip
    selectCollisionStrategy(
      {
        ...baseInput(),
        relativeLinearTravel: 0.05,
        cachedAxisClosingTravel: 0.05,
        currentSeparation: 0.5,
        hasCachedSeparatingAxis: true,
        hasExternalImpulseOrKinematicOverride: true,
      },
      out,
    );
    expect(out.stage).not.toBe(CollisionStage.skip);
    expect(out.certifiedCollisionFree).toBe(false);
    expect(out.reasons & StrategyReason.kinematicOrImpulseChange).not.toBe(0);
  });

  it('computes conservative swept AABBs enclosing rotating offset compound colliders', () => {
    const cap = fillSupportCapsule(0.2, 0.8, createSupportShapeDesc());
    const min = { x: 0, y: 0, z: 0 };
    const max = { x: 0, y: 0, z: 0 };
    computeConservativeSweptAabb(cap, { x: 1, y: 2, z: 3 }, { x: 10, y: -5, z: 0 }, 6, 0.1, { x: 1.5, y: 0, z: 0 }, 0.05, min, max);
    // arm = 1.5 + 1.0 = 2.5, pad = 2.55; start=(1,2,3), end=(2,1.5,3)
    expect(min.x).toBeCloseTo(1 - 2.55, 10);
    expect(max.x).toBeCloseTo(2 + 2.55, 10);
    expect(min.y).toBeCloseTo(1.5 - 2.55, 10);
    expect(max.y).toBeCloseTo(2 + 2.55, 10);
    expect(min.z).toBeCloseTo(3 - 2.55, 10);
    expect(max.z).toBeCloseTo(3 + 2.55, 10);
    expect(unitSphere.minThickness).toBe(1);
    expect(openTri.minThickness).toBe(0);
    expect(openTri.isOpenSurface).toBe(true);
  });
});
