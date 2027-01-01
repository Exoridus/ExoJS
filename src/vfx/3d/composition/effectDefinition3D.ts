import type { Vector3Like } from '#math/Vector3';
import type { ParticleSubEmission3D } from '#vfx/3d/particleTypes3D';
import type {
  CustomEffectLayer,
  EffectParameterDeclarations,
  EffectTimelineEntry,
  VisualEffectDocument,
} from '#vfx/composition/effectDefinition';

/** A bounded command at layer-local seconds. Position and velocity use the layer's simulation units. */
export interface ParticleEffectEmission3D {
  readonly at: number;
  readonly count: number;
  readonly position?: Vector3Like;
  readonly velocity?: Vector3Like;
  readonly seed?: number;
  readonly lifetime?: number;
  readonly size?: number;
  readonly tint?: string;
  readonly opacity?: number;
  readonly emitterId?: number;
}

/** One native spatial population, owned by a playing effect instance. */
export interface ParticleEffectLayer3D {
  readonly type: 'particles3d';
  readonly capacity?: number;
  readonly execution?: 'auto' | 'cpu' | 'gpu';
  readonly space?: 'local' | 'world';
  /** Name of a loaded texture resource; omitted uses the native white particle texture. */
  readonly texture?: string;
  /** Borrowed ParticleShape3D, MorphToShape3D and Geometry3D resources, respectively. */
  readonly shape?: string;
  readonly morph?: string;
  readonly geometry?: string;
  readonly colliders?: string;
  readonly collisionRadius?: number;
  readonly subEmission?: ParticleSubEmission3D;
  readonly eventCapacity?: number;
  readonly maxEmittersPerStep?: number;
  readonly rate?: number;
  readonly burst?: number;
  readonly lifetime?: number;
  readonly size?: number;
  readonly tint?: string;
  readonly opacity?: number;
  readonly velocity?: Vector3Like;
  readonly acceleration?: Vector3Like;
  readonly drag?: number;
  readonly transparency?: 'additive' | 'weighted';
  readonly billboard?: 'spherical' | 'cylindrical' | 'fixed' | 'velocity' | 'stretched';
  readonly softDistance?: number;
  readonly nearFade?: number;
  readonly emissive?: number;
  readonly stretch?: number;
  readonly lit?: boolean;
  readonly fadeIn?: number;
  readonly fadeOut?: number;
  readonly angularVelocity?: number;
  readonly radius?: number;
  readonly spread?: number;
  readonly sheet?: { readonly columns: number; readonly rows: number; readonly fps: number };
  readonly emissions?: readonly ParticleEffectEmission3D[];
  /** Named inputs routed by instance.trigger(name), each producing the configured bounded burst. */
  readonly events?: Readonly<Record<string, number>>;
}

/**
 * A PointLight3D owned by the playing instance. It shines at the layer's world position while the
 * layer's window is open and joins the borrowed SpatialEnvironment named by `environment`, so that
 * environment's point-light rules apply. `opacity` scales the authored intensity, `radius` sets the
 * light radius and `tint` its color.
 */
export interface LightEffectLayer3D {
  readonly type: 'light3d';
  /** Name of an external resource: the SpatialEnvironment the light joins while it shines. */
  readonly environment: string;
  /** sRGB hex color, converted to the light's linear color. Default `#ffffff`. */
  readonly tint?: string;
  /** In `[0, 10000]`. Default `1`. */
  readonly intensity?: number;
  /** World units, positive. Default `5`. */
  readonly radius?: number;
}

/** Combines particles, light or a custom layer in a spatial effect definition. */
export type EffectLayerDefinition3D = ParticleEffectLayer3D | LightEffectLayer3D | CustomEffectLayer;

/** Explicit spatial offsets; no optional Z coordinate is added to the 2D timeline. */
export interface EffectTimelineEntry3D<K extends string = string> extends Omit<
  EffectTimelineEntry<K>,
  'layer' | 'position' | 'renderOrder'
> {
  readonly layer: EffectLayerDefinition3D;
  readonly position?: Vector3Like;
}

/** Same native VFX format and authoring rules, with a mandatory spatial dimension marker. */
export interface VisualEffectDocument3D<D extends EffectParameterDeclarations = EffectParameterDeclarations> extends Omit<
  VisualEffectDocument<D>,
  'version' | 'timeline'
> {
  readonly version: 3;
  readonly dimension: '3d';
  readonly timeline: readonly EffectTimelineEntry3D[];
}
