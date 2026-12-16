import type { QuaternionLike, Vector3Like } from '@codexo/exojs/spatial';

import type { Aabb3D, Shape3D } from './geometry';

/** One primitive per body. Defaults to a 1 kg dynamic body on layer 1, all layers enabled, friction 0.5 and zero restitution. */
export interface BodyOptions3D {
  shape: Shape3D;
  type?: 'dynamic' | 'kinematic' | 'static';
  position?: Vector3Like;
  rotation?: QuaternionLike;
  /** Local origin of the single solid primitive. Its center is the center of mass. */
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
}

/** One body owns one collider. Poses are borrowed read-only views. Velocities and impulses use world axes at the center of mass. */
export interface PhysicsBody3D {
  readonly id: number;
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
  readonly sleeping: boolean;
  readonly destroyed: boolean;
  readonly sensor: boolean;
  readonly layer: number;
  readonly mask: number;
  readonly mass: number;
  /** Principal moments about the center, in collider axes. */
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
