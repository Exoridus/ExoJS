import type { QuaternionLike, Vector3Like } from '@codexo/exojs/spatial';

import type { Collider3D } from './Collider3D';
import type { SolidShape3D } from './geometry';
import type { ContactModifier3D } from './Material3D';
import type { PhysicsBody3D } from './PhysicsBody3D';

/** SI units. Defaults to four collision substeps, five iterations, a 0.5 s sleep delay and a 1 m/s bounce threshold. */
export interface WorldOptions3D {
  gravity?: Vector3Like;
  substeps?: number;
  iterations?: number;
  sleepTime?: number;
  restitutionThreshold?: number;
  /** Synchronously adjust confirmed solid patches before solving, including impacts. World mutations are forbidden. */
  contactModifier?: ContactModifier3D;
  /** Collect CPU timings per fixed step in milliseconds. */
  profile?: boolean;
}
/** An ordered transition from the collision pass. The lower body ID is always first. An exit can reference a removed body. */
export interface PhysicsEvent3D {
  readonly type: 'collisionenter' | 'collisionexit' | 'triggerenter' | 'triggerexit';
  readonly colliderA: Collider3D;
  readonly colliderB: Collider3D;
  readonly a: PhysicsBody3D;
  readonly b: PhysicsBody3D;
}
/** Include layers intersecting the mask. Sensors are included by default. */
export interface QueryFilter3D {
  /** Skip this body and all its children. */ excludeBody?: PhysicsBody3D;
  /** Only include colliders whose mask accepts this layer. */ layer?: number;
  /** Ignore separating or tangential touching starts during a cast. */ ignoreSeparating?: boolean;
  /** Skip penetrating starts for outward or tangential translations. */ ignoreDepartingOverlap?: boolean;
  mask?: number;
  /** Same signed override as a collider. */ group?: number;
  includeSensors?: boolean;
}
/** A solid in world coordinates. Missing position or rotation means the origin or identity. */
export interface ShapeQuery3D {
  shape: SolidShape3D;
  position?: Vector3Like;
  rotation?: QuaternionLike;
}
