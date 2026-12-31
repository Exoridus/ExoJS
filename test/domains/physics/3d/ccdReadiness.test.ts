import { describe, expect, it } from 'vitest';

import { Body } from '../../../../src/physics/3d/Body';
import { Collider3D } from '../../../../src/physics/3d/Collider3D';
import {
  CollisionStage,
  computeConservativeSweptAabb,
  computeShapeConditioning,
  createStrategyDecision,
  selectCollisionStrategy,
  StrategyReason,
} from '../../../../src/physics/3d/CollisionStrategy';
import {
  computeConservativeToi,
  ConservativeAdvancementScratch,
  ToiFallbackReason,
  ToiResultKind,
  ToiStatus,
} from '../../../../src/physics/3d/ConservativeAdvancement';
import { createConvexHull3D } from '../../../../src/physics/3d/ConvexHull3D';
import { createSupportShapeDesc, fillSupportFromHull } from '../../../../src/physics/3d/ConvexSupport';
import { RevoluteJoint3D } from '../../../../src/physics/3d/Joint3D';
import { dot, Rot, Vec } from '../../../../src/physics/3d/math';
import { PhysicsWorld3D } from '../../../../src/physics/3d/PhysicsWorld3D';
import { FrozenBodyMotion } from '../../../../src/physics/3d/Rotation';
import { box, turnZ, v } from './fixtures';

const angularMomentum = (b: Body): Vec => {
  const axes = b.compound?.axes ?? b.axes;
  const w = b.angularVelocity;
  const i = b.inertia;

  return new Vec()
    .copy(axes[0])
    .scale(i.x * dot(axes[0], w))
    .add(axes[1], i.y * dot(axes[1], w))
    .add(axes[2], i.z * dot(axes[2], w));
};

const makeAsymmetricHull = () =>
  createConvexHull3D([
    v(-0.9, -0.18, -0.1),
    v(0.9, -0.18, -0.1),
    v(0.9, 0.22, -0.08),
    v(-0.85, 0.16, 0.12),
    v(0.1, 0.25, 0.28),
    v(-0.2, -0.24, 0.24),
    v(0.45, -0.1, -0.25),
    v(-0.35, 0.12, -0.22),
  ]);

describe('Workstream F: CCD integration readiness (FrozenRotation <-> ConservativeAdvancement & CollisionStrategy)', () => {
  it('matches FrozenBodyMotion curve with ConservativeAdvancement for triaxial DLML tumbling and conserves angular momentum on fractional commit', () => {
    const hull = makeAsymmetricHull();
    const tumbler = new Body({
      shape: hull,
      position: v(0, 0.75, 0),
      rotation: turnZ(0.25),
      linearVelocity: v(0, -40, 0),
      angularVelocity: v(12, 22, -9),
    });
    const plate = new Body({
      type: 'static',
      shape: box(4, 0.02, 4),
      position: v(0, 0, 0),
    });

    const h = 1 / 60;
    const frozenA = new FrozenBodyMotion();
    const frozenB = new FrozenBodyMotion();
    frozenA.freeze(tumbler, h);
    frozenB.freeze(plate, h);

    const shapeA = fillSupportFromHull(tumbler, createSupportShapeDesc());
    const shapeB = fillSupportFromHull(plate, createSupportShapeDesc());
    const offA = new Vec();
    const offB = new Vec();
    const scratch = new ConservativeAdvancementScratch();

    const status = computeConservativeToi(
      shapeA,
      frozenA.toSweepMotion(tumbler, offA),
      shapeB,
      frozenB.toSweepMotion(plate, offB),
      { dt: h, impactTolerance: 1e-5 },
      scratch,
    );

    expect(status === ToiStatus.hit || status === ToiStatus.proximity).toBe(true);
    expect(scratch.fallbackReason).toBe(ToiFallbackReason.none);
    expect(scratch.bracketValid).toBe(true);
    expect(scratch.safeLowerBound).toBeGreaterThan(0);
    expect(scratch.safeLowerBound).toBeLessThan(h);

    // Fractional commit at safeLowerBound must reproduce sampled pose and conserve world angular momentum L.
    const L0 = angularMomentum(tumbler);
    const sampledPos = { x: 0, y: 0, z: 0 };
    const sampledRot = { x: 0, y: 0, z: 0, w: 1 };
    frozenA.samplePose(scratch.safeLowerBound, sampledPos, sampledRot);
    frozenA.commit(tumbler, scratch.safeLowerBound);

    expect(
      Math.hypot(tumbler.centerOfMass.x - sampledPos.x, tumbler.centerOfMass.y - sampledPos.y, tumbler.centerOfMass.z - sampledPos.z),
    ).toBeLessThan(1e-13);
    expect(
      Math.hypot(
        tumbler.rotation.x - sampledRot.x,
        tumbler.rotation.y - sampledRot.y,
        tumbler.rotation.z - sampledRot.z,
        tumbler.rotation.w - sampledRot.w,
      ),
    ).toBeLessThan(1e-13);

    const L1 = angularMomentum(tumbler);
    const relL = Math.hypot(L1.x - L0.x, L1.y - L0.y, L1.z - L0.z) / Math.hypot(L0.x, L0.y, L0.z);
    expect(relL).toBeLessThan(1e-12);
  });

  it('bounds axisymmetric spinning needle, extreme capped-precession (>64 substeps), split turn, and stationary hinge bearing curves', () => {
    const scratch = new ConservativeAdvancementScratch();
    const h = 1 / 60;
    const target = new Body({ type: 'static', shape: box(0.05, 2, 0.05), position: v(0.9, 0, 0) });
    const shapeTarget = fillSupportFromHull(target, createSupportShapeDesc());
    const frozenTarget = new FrozenBodyMotion();
    frozenTarget.freeze(target, h);

    // 1. Axisymmetric needle aligned along Z sweeping >pi/2 around Y (with slight nutation) into a thin post at x = 0.9
    const needle = new Body({
      shape: box(0.02, 0.02, 1.2),
      position: v(0, 0, 0),
      rotation: turnZ(0),
      angularVelocity: v(0, 120, 20),
    });
    expect(needle.inertiaClass).toBe('axisymmetric-z');
    const frozenNeedle = new FrozenBodyMotion();
    frozenNeedle.freeze(needle, h);
    const offA = new Vec();
    const offB = new Vec();
    const stNeedle = computeConservativeToi(
      fillSupportFromHull(needle, createSupportShapeDesc()),
      frozenNeedle.toSweepMotion(needle, offA),
      shapeTarget,
      frozenTarget.toSweepMotion(target, offB),
      { dt: h, impactTolerance: 1e-5 },
      scratch,
    );
    expect(stNeedle === ToiStatus.hit || stNeedle === ToiStatus.proximity).toBe(true);
    expect(scratch.fallbackReason).toBe(ToiFallbackReason.none);

    // 2. Extreme triaxial spin triggering capped precession (>64 subdivisions)
    const extreme = new Body({
      shape: box(1, 0.25, 0.05),
      position: v(0, 10, 0),
      angularVelocity: v(150, 900, 120),
    });
    expect(extreme.inertiaClass).toBe('triaxial');
    const frozenExtreme = new FrozenBodyMotion();
    frozenExtreme.freeze(extreme, h);
    const stExtreme = computeConservativeToi(
      fillSupportFromHull(extreme, createSupportShapeDesc()),
      frozenExtreme.toSweepMotion(extreme, offA),
      shapeTarget,
      frozenTarget.toSweepMotion(target, offB),
      { dt: h },
      scratch,
    );
    expect(stExtreme).toBe(ToiStatus.separated);
    expect(scratch.certifiedCollisionFree).toBe(true);
    expect(scratch.fallbackReason).toBe(ToiFallbackReason.none);

    // 3. Combined linear push + rotational turn split correction
    const splitBody = new Body({
      shape: box(0.6, 0.3, 0.15),
      position: v(0, 2, 0),
      linearVelocity: v(2, 0, 0),
      angularVelocity: v(5, 8, -3),
    });
    splitBody.push.set(3, -1, 0);
    splitBody.turn.set(0, 0, 6);
    const frozenSplit = new FrozenBodyMotion();
    frozenSplit.freeze(splitBody, h);
    const stSplit = computeConservativeToi(
      fillSupportFromHull(splitBody, createSupportShapeDesc()),
      frozenSplit.toSweepMotion(splitBody, offA),
      shapeTarget,
      frozenTarget.toSweepMotion(target, offB),
      { dt: h },
      scratch,
    );
    expect(scratch.fallbackReason).toBe(ToiFallbackReason.none);
    expect(stSplit).toBe(ToiStatus.separated);

    // Full-step FrozenBodyMotion.commit(h) matches Body.integrate(h) with turn/push
    const clone = new Body({
      shape: box(0.6, 0.3, 0.15),
      position: v(0, 2, 0),
      linearVelocity: v(2, 0, 0),
      angularVelocity: v(5, 8, -3),
    });
    clone.push.set(3, -1, 0);
    clone.turn.set(0, 0, 6);
    clone.integrate(h, false);
    frozenSplit.commit(splitBody, h);
    expect(
      Math.hypot(splitBody.position.x - clone.position.x, splitBody.position.y - clone.position.y, splitBody.position.z - clone.position.z),
    ).toBeLessThan(1e-13);
    expect(
      Math.hypot(
        splitBody.rotation.x - clone.rotation.x,
        splitBody.rotation.y - clone.rotation.y,
        splitBody.rotation.z - clone.rotation.z,
        splitBody.rotation.w - clone.rotation.w,
      ),
    ).toBeLessThan(1e-13);

    // 4. Stationary revolute hinge bearing uses constant-spin exponential (matches Body.integrate)
    const world = new PhysicsWorld3D({ gravity: v() });
    const anchor = world.add(new Body({ type: 'static', shape: box(0.2, 0.2, 0.2) })) as Body;
    const arm = world.add(new Body({ shape: box(0.8, 0.1, 0.05), angularVelocity: v(0, 0, 25) })) as Body;
    const hinge = world.addJoint(new RevoluteJoint3D({ a: anchor, b: arm, axis: v(0, 0, 1) }));
    world.step(h);
    const frozenHinge = new FrozenBodyMotion();
    frozenHinge.freeze(arm, h);
    const qSample = new Rot();
    const wSample = new Vec();
    const posSample = { x: 0, y: 0, z: 0 };
    frozenHinge.sampleState(h, posSample, qSample, wSample);
    arm.integrate(h, false);
    expect(
      Math.hypot(arm.rotation.x - qSample.x, arm.rotation.y - qSample.y, arm.rotation.z - qSample.z, arm.rotation.w - qSample.w),
    ).toBeLessThan(1e-13);
    world.removeJoint(hinge);
  });

  it('aligns compound child offsets from CoM between FrozenBodyMotion and Body.refresh', () => {
    const body = new Body({
      shape: box(0.3, 0.3, 0.3),
      position: v(1, 2, -0.5),
      rotation: turnZ(0.4),
      linearVelocity: v(3, -2, 1),
      angularVelocity: v(4, 7, -5),
    });
    body.addCollider(new Collider3D({ shape: box(0.2, 0.4, 0.2), offset: v(0.8, 0.1, -0.2), localRotation: turnZ(0.6), mass: 2 }));
    const child = body.compound!.children[0]!;

    const h = 1 / 60;
    const tMid = h * 0.43;
    const frozen = new FrozenBodyMotion();
    frozen.freeze(body, h);

    const localOff = new Vec();
    const motion = frozen.toSweepMotion(child, localOff);

    // Compute child world pose from SweepMotion at tMid
    const comPos = { x: 0, y: 0, z: 0 };
    const bodyRot = new Rot();
    frozen.samplePose(tMid, comPos, bodyRot);
    const expectedChildPos = new Vec().rotate(motion.localOffset!, bodyRot).add(comPos);
    const expectedChildRot = new Rot().mul(bodyRot, motion.localRotation!);

    // Commit body at tMid and verify child collider world pose matches identically
    frozen.commit(body, tMid);
    expect(
      Math.hypot(
        child.colliderPosition.x - expectedChildPos.x,
        child.colliderPosition.y - expectedChildPos.y,
        child.colliderPosition.z - expectedChildPos.z,
      ),
    ).toBeLessThan(1e-13);
    expect(
      Math.hypot(
        child.colliderRotation.x - expectedChildRot.x,
        child.colliderRotation.y - expectedChildRot.y,
        child.colliderRotation.z - expectedChildRot.z,
        child.colliderRotation.w - expectedChildRot.w,
      ),
    ).toBeLessThan(1e-13);

    // Conservative swept AABB encloses child at tMid
    const shapeChild = fillSupportFromHull(child, createSupportShapeDesc());
    const min = new Vec();
    const max = new Vec();
    computeConservativeSweptAabb(
      shapeChild,
      motion.position,
      motion.linearVelocity,
      motion.maxAngularSpeed!,
      h,
      motion.localOffset!,
      0,
      min,
      max,
    );
    expect(child.colliderPosition.x).toBeGreaterThanOrEqual(min.x);
    expect(child.colliderPosition.x).toBeLessThanOrEqual(max.x);
    expect(child.colliderPosition.y).toBeGreaterThanOrEqual(min.y);
    expect(child.colliderPosition.y).toBeLessThanOrEqual(max.y);
    expect(child.colliderPosition.z).toBeGreaterThanOrEqual(min.z);
    expect(child.colliderPosition.z).toBeLessThanOrEqual(max.z);
  });

  it('enforces motion-epoch invalidation and fail-closed strategy/TOI contracts after impulses or overrides', () => {
    const a = new Body({ shape: box(0.3, 0.3, 0.3), position: v(0, 0, 0), linearVelocity: v(10, 0, 0) });
    const b = new Body({ type: 'static', shape: box(0.3, 0.3, 0.3), position: v(5, 0, 0) });
    const frozenA = new FrozenBodyMotion();
    const frozenB = new FrozenBodyMotion();
    const h = 1 / 60;

    frozenA.freeze(a, h);
    frozenB.freeze(b, h);
    const epochBefore = frozenA.motionEpoch;

    // External impulse invalidates certificate immediately
    frozenA.invalidate();
    expect(frozenA.valid).toBe(false);
    expect(frozenA.motionEpoch).toBe(epochBefore + 1);

    const shapeA = fillSupportFromHull(a, createSupportShapeDesc());
    const shapeB = fillSupportFromHull(b, createSupportShapeDesc());
    const offA = new Vec();
    const offB = new Vec();
    const scratch = new ConservativeAdvancementScratch();

    // Invalidated certificate MUST fail closed in computeConservativeToi
    const st = computeConservativeToi(shapeA, frozenA.toSweepMotion(a, offA), shapeB, frozenB.toSweepMotion(b, offB), { dt: h }, scratch);
    expect(st).toBe(ToiStatus.uncertain);
    expect(scratch.resultKind).toBe(ToiResultKind.unresolved);
    expect(scratch.fallbackReason).toBe(ToiFallbackReason.invalidMotionBounds);
    expect(scratch.certifiedCollisionFree).toBe(false);
    expect(scratch.bracketValid).toBe(false);
    expect(scratch.safeLowerBound).toBe(0);

    // Invalidated certificate MUST fail closed in selectCollisionStrategy even with disjoint swept bounds
    const decision = selectCollisionStrategy(
      {
        dt: h,
        sweptBoundsOverlap: false,
        relativeLinearTravel: 0.1,
        angularTravelA: 0,
        angularTravelB: 0,
        currentSeparation: 4,
        hasCachedSeparatingAxis: true,
        cachedAxisClosingTravel: 0.1,
        shapeA: computeShapeConditioning(shapeA),
        shapeB: computeShapeConditioning(shapeB),
        motionUncertainty: 0,
        boundsValid: frozenA.valid,
        hasExternalImpulseOrKinematicOverride: true,
        constraintCoupled: false,
      },
      createStrategyDecision(),
    );
    expect(decision.stage).toBe(CollisionStage.sweptToi);
    expect(decision.certifiedCollisionFree).toBe(false);
    expect((decision.reasons & StrategyReason.invalidMotionBounds) !== 0).toBe(true);
  });
});
