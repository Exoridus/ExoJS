import type { QuaternionLike, Vector3Like } from '@codexo/exojs/spatial';

import type { ColliderOptions3D, PhysicsCollider3D } from './Collider3D';
import type { Aabb3D, Shape3D } from './geometry';

/** Primary collider and body options. Defaults to a 1 kg dynamic body on layer 1, all layers enabled, friction 0.5 and zero restitution. */
export interface BodyOptions3D {
  shape: Shape3D;
  type?: 'dynamic' | 'kinematic' | 'static';
  position?: Vector3Like;
  rotation?: QuaternionLike;
  /** Primary collider center in the body frame. */
  offset?: Vector3Like;
  localRotation?: QuaternionLike;
  mass?: number;
  linearVelocity?: Vector3Like;
  angularVelocity?: Vector3Like;
  gravityScale?: number;
  linearDamping?: number;
  angularDamping?: number;
  friction?: number;
  restitution?: number;
  sensor?: boolean;
  layer?: number;
  mask?: number;
  allowSleep?: boolean;
  /** Sweep a single dynamic solid sphere against static geometry during each substep. */
  ccd?: 'discrete' | 'static';
}

/** A body owns its primary collider and any added children. Poses are borrowed read-only views. Velocities and impulses use world axes at the center of mass. */
export interface PhysicsBody3D {
  readonly id: number;
  readonly collider: PhysicsCollider3D;
  readonly colliders: readonly PhysicsCollider3D[];
  /** Current world center of mass, including all mass-bearing children. */
  readonly centerOfMass: Vector3Like;
  addCollider(options: ColliderOptions3D): PhysicsCollider3D;
  readonly type: 'dynamic' | 'kinematic' | 'static';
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
  readonly mass: number;
  /** Principal moments about the combined center of mass. */
  readonly inertia: Vector3Like;
  setVelocity(linear: Vector3Like, angular?: Vector3Like): void;
  teleport(position: Vector3Like, rotation?: QuaternionLike): void;
  /** Reach a kinematic pose in the next fixed step, then stop. */
  setTarget(position: Vector3Like, rotation?: QuaternionLike): void;
  applyForce(force: Vector3Like, worldPoint?: Vector3Like): void;
  applyTorque(torque: Vector3Like): void;
  applyImpulse(impulse: Vector3Like, worldPoint?: Vector3Like): void;
  applyAngularImpulse(impulse: Vector3Like): void;
  setActive(active: boolean): void;
  wake(): void;
  destroy(): void;
}
