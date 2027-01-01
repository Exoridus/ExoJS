import type { Box3 } from '#math/Box3';
import type { Vector3Like } from '#math/Vector3';
import type { Geometry3D } from '#rendering/3d/Geometry3D';
import type { RenderTexture } from '#rendering/texture/RenderTexture';
import type { Texture } from '#rendering/texture/Texture';
import type { TextureRegion } from '#rendering/texture/TextureRegion';
import type { ParticleColliders3D } from '#vfx/3d/collision/ParticleColliders3D';

import type { MorphToShape3D } from './MorphToShape3D';
import type { ParticleShape3D } from './ParticleShape3D';

/** A bounded visual event creates children in the same population without a host round trip. */
export interface ParticleSubEmission3D {
  readonly trigger: 'death' | 'collision' | 'periodic';
  readonly count: number;
  readonly maxDepth?: number;
  readonly lifetime?: number;
  readonly size?: number;
  readonly speed?: number;
  readonly inheritVelocity?: number;
  readonly inheritColor?: boolean;
  readonly color?: number;
  readonly opacity?: number;
  /** Seconds between periodic events. At most eight crossings per particle and step are processed. */
  readonly interval?: number;
}

/** Supplies initial motion, size, lifetime and appearance for particles emitted into a spatial system. */
export interface ParticleEmission3D {
  readonly position?: Vector3Like;
  readonly velocity?: Vector3Like;
  readonly lifetime?: number;
  readonly size?: number;
  readonly scale?: { readonly x: number; readonly y: number };
  readonly rotation?: number;
  readonly angularVelocity?: number;
  readonly color?: number;
  readonly opacity?: number;
  readonly seed?: number;
  readonly emitterId?: number;
  /** Uniform sphere volume radius, applied in simulation coordinates. */
  readonly radius?: number;
  /** Adds a deterministic isotropic velocity of this magnitude. */
  readonly spread?: number;
}

/** Sets the spatial particle budget, simulation space, execution mode and initial motion and appearance. */
export interface ParticleSystemOptions3D {
  readonly capacity: number;
  readonly execution?: 'auto' | 'cpu' | 'gpu';
  readonly simulationSpace?: 'local' | 'world';
  readonly lifetime?: number;
  readonly size?: number;
  readonly color?: number;
  readonly opacity?: number;
  readonly velocity?: Vector3Like;
  readonly acceleration?: Vector3Like;
  readonly drag?: number;
  readonly angularVelocity?: number;
  readonly seed?: number;
  readonly transparency?: 'additive' | 'weighted';
  readonly billboard?: 'spherical' | 'cylindrical' | 'fixed' | 'velocity' | 'stretched';
  readonly texture?: Texture | RenderTexture | TextureRegion | null;
  /** Borrowed geometry selects mesh particles; their orientation uses the particle's scalar Z rotation. */
  readonly geometry?: Geometry3D | null;
  readonly shape?: ParticleShape3D | null;
  readonly morph?: MorphToShape3D | null;
  readonly colliders?: ParticleColliders3D | null;
  readonly collisionRadius?: number;
  readonly subEmission?: ParticleSubEmission3D | null;
  readonly eventCapacity?: number;
  readonly maxEmittersPerStep?: number;
  /** Soft intersections require weighted transparency and a sampleable-depth view. */
  readonly softDistance?: number;
  readonly nearFade?: number;
  readonly stretch?: number;
  readonly emissive?: number;
  readonly lit?: boolean;
  readonly fadeIn?: number;
  readonly fadeOut?: number;
  readonly sheet?: { readonly columns: number; readonly rows: number; readonly fps: number };
  /** Conservative simulation-space bounds. Null/omitted means unknown and prevents culling. */
  readonly bounds?: Box3 | null;
}

/** Reports particle pool occupancy, births, deaths and dropped allocations. Compare the live count with capacity when diagnosing missing particles. */
export interface ParticleDiagnostics3D {
  readonly execution: 'cpu' | 'gpu';
  readonly capacity: number;
  readonly alive: number;
  readonly free: number;
  readonly born: number;
  readonly died: number;
  readonly collisions: number;
  readonly droppedAllocations: number;
  readonly events: number;
  readonly droppedEvents: number;
  readonly step: number;
  /** Cumulative diagnostic counters exceeded their exact storage range; clear resets the flag. */
  readonly counterOverflowed: boolean;
  readonly stateBytes: number;
  readonly lastUploadBytes: number;
  readonly lastDispatchCount: number;
}

/** Reports the state of one particle, including its age, lifetime and slot generation. Use the generation to distinguish reuse of a slot. */
export interface ParticleSnapshot3D {
  readonly slot: number;
  readonly position: readonly [number, number, number];
  readonly velocity: readonly [number, number, number];
  readonly age: number;
  readonly lifetime: number;
  readonly size: readonly [number, number];
  readonly rotation: number;
  readonly color: number;
  readonly seed: number;
  readonly emitterId: number;
  readonly generation: number;
  readonly depth: number;
}
