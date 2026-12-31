import type { QuaternionLike } from '#math/Quaternion';
import type { Vector3Like } from '#math/Vector3';

import type { BodyType } from '#physics/types';
import { Body } from './Body';
import type { Collider3D, ColliderOptions3D } from './Collider3D';
import type { Aabb3D, Shape3D } from './geometry';
import type { ContactMaterialOptions3D } from './Material3D';

/** Primary collider and body options. Defaults to a 1 kg dynamic body on layer 1, all layers enabled, friction 0.5 and zero restitution. */
export type BodyOptions3D = (
  | (ColliderOptions3D & { colliders?: never })
  | {
      /** Non-empty. The first collider is the primary collider and lives as long as the body. */
      colliders: readonly Collider3D[];
      shape?: never;
    }
) &
  ContactMaterialOptions3D & {
    type?: `${BodyType}`;
    position?: Vector3Like;
    rotation?: QuaternionLike;
    linearVelocity?: Vector3Like;
    angularVelocity?: Vector3Like;
    gravityScale?: number;
    linearDamping?: number;
    angularDamping?: number;

    allowSleep?: boolean;
    /** Sweep a single dynamic solid sphere against static geometry during each substep. */
    ccd?: 'discrete' | 'static';
  };

/** Construct with `new PhysicsBody3D({ shape })` or `new PhysicsBody3D({ colliders })`, then call `world.add(body)`. A body owns its colliders. Poses are borrowed read-only views. Velocities and impulses use world axes at the center of mass. */
export interface PhysicsBody3D {
  readonly attached: boolean;
  readonly id: number;
  readonly collider: Collider3D;
  readonly colliders: readonly Collider3D[];
  /** Current world center of mass, including all mass-bearing children. */
  readonly centerOfMass: Vector3Like;
  addCollider(options: Collider3D | ColliderOptions3D): Collider3D;
  readonly type: `${BodyType}`;
  readonly shape: Shape3D;
  readonly position: Vector3Like;
  readonly rotation: QuaternionLike;
  readonly previousPosition: Vector3Like;
  readonly previousRotation: QuaternionLike;
  readonly colliderPosition: Vector3Like;
  readonly colliderRotation: QuaternionLike;
  readonly linearVelocity: Vector3Like;
  readonly angularVelocity: Vector3Like;
  readonly bounds: Aabb3D;
  readonly active: boolean;
  readonly ccd: 'discrete' | 'static';
  readonly sleeping: boolean;
  readonly destroyed: boolean;
  readonly sensor: boolean;
  readonly layer: number;
  readonly mask: number;
  readonly group: number;
  readonly mass: number;
  /** Principal moments about the combined center of mass. */
  readonly inertia: Vector3Like;
  /** Copy material changes to all colliders and wake touching bodies. */
  setMaterial(options: ContactMaterialOptions3D): void;
  setVelocity(linear: Vector3Like, angular?: Vector3Like): void;
  teleport(position: Vector3Like, rotation?: QuaternionLike): void;
  /** Move toward a kinematic pose during the next fixed step. If a sweep cannot advance safely, motion stops short and the target is cleared. */
  setTarget(position: Vector3Like, rotation?: QuaternionLike): void;
  applyForce(force: Vector3Like, worldPoint?: Vector3Like): void;
  applyTorque(torque: Vector3Like): void;
  applyImpulse(impulse: Vector3Like, worldPoint?: Vector3Like): void;
  applyAngularImpulse(impulse: Vector3Like): void;
  setActive(active: boolean): void;
  wake(): void;
  destroy(): void;
}

export const PhysicsBody3D: new (options: BodyOptions3D) => PhysicsBody3D = Body;
