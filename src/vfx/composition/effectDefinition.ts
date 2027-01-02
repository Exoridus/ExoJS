import type { Color } from '#core/Color';
import type { DistortionSourceOptions } from '#vfx/DistortionSource';
import type { FluidSourceOptions } from '#vfx/FluidSource';
import type { GpuParticleAdaptationOptions } from '#vfx/particles/GpuParticleAdaptation';
import type { GpuParticleProgramOptions } from '#vfx/particles/GpuParticleProgram';
import type { GpuTrailParticlesOptions } from '#vfx/particles/renderModes/GpuTrailParticles';

/** A bounded continuous parameter; live changes never resize a population. */
export interface NumberEffectParameter {
  readonly type: 'number';
  readonly default: number;
  readonly min?: number;
  readonly max?: number;
}

/** A discrete live switch. */
export interface BooleanEffectParameter {
  readonly type: 'boolean';
  readonly default: boolean;
}

/** Hex sRGB authoring color; runtime values are native Color instances. */
export interface ColorEffectParameter {
  readonly type: 'color';
  readonly default: string;
}

/** Declares a number, boolean or color parameter that a caller can override when playing an effect. */
export type EffectParameterDefinition = NumberEffectParameter | BooleanEffectParameter | ColorEffectParameter;
/** Maps the public names of effect parameters to their declared types and defaults. */
export type EffectParameterDeclarations = Readonly<Record<string, EffectParameterDefinition>>;
/** A single effect override. Match the value to the number, toggle or color declared by the effect. */
export type EffectParameterValue = number | boolean | Color;
type ParameterValue<D extends EffectParameterDefinition> = D extends NumberEffectParameter
  ? number
  : D extends BooleanEffectParameter
    ? boolean
    : Color;

/** Derives the writable set of playback values from the effect's named parameter declarations. */
export type EffectParameterValues<D extends EffectParameterDeclarations> = {
  -readonly [K in keyof D]: ParameterValue<D[K]>;
};

/** Piecewise linear native Curve key, in normalized layer time. */
export interface EffectCurveKey {
  readonly t: number;
  readonly v: number;
}

/** Identifies the layer property a parameter controls, such as emission rate, opacity or radius. */
export type EffectProperty = 'rate' | 'size' | 'speed' | 'opacity' | 'radius' | 'strength' | 'thickness' | 'tint' | 'enabled';

/** Numeric bindings evaluate value * scale + offset; other types copy by value. */
export interface EffectBinding<K extends string = string> {
  readonly parameter: K;
  readonly property: EffectProperty;
  readonly scale?: number;
  readonly offset?: number;
}

/** Curves override a numeric binding while their layer is active. */
export interface EffectTrack {
  readonly property: Exclude<EffectProperty, 'tint' | 'enabled'>;
  readonly keys: readonly EffectCurveKey[];
}

/** Describes an update operation within a particle effect, such as a force acting on each particle. */
export type ParticleEffectModule =
  | { readonly type: 'force'; readonly x: number; readonly y: number }
  | { readonly type: 'drag'; readonly value: number }
  | { readonly type: 'alpha'; readonly keys: readonly EffectCurveKey[] }
  | { readonly type: 'scale'; readonly keys: readonly EffectCurveKey[] };

/** One ordinary native ParticleSystem, independently instantiated for every playback. */
export interface ParticleEffectLayer {
  readonly type: 'particles';
  readonly capacity?: number;
  readonly simulation?: 'auto' | 'cpu';
  readonly space?: 'local' | 'world';
  readonly texture?: string;
  readonly rate?: number;
  readonly burst?: number;
  readonly lifetime?: number | readonly [min: number, max: number];
  readonly speed?: number | readonly [min: number, max: number];
  /** Direction in radians, with zero toward +X. */
  readonly direction?: number;
  readonly spread?: number;
  readonly radius?: number;
  /** Longest texture edge in simulation units; independent of source image resolution. */
  readonly size?: number | readonly [min: number, max: number];
  readonly tint?: string;
  readonly additive?: boolean;
  readonly modules?: readonly ParticleEffectModule[];
}

/** Analytic native Graphics ring, useful for shockwaves and impact flashes. */
export interface RingEffectLayer {
  readonly type: 'ring';
  readonly radius?: number;
  /** Stroke thickness in local units; version 1 documents named it `width`. */
  readonly thickness?: number;
  readonly tint?: string;
  readonly opacity?: number;
  readonly additive?: boolean;
}

/** Data for an explicitly registered custom layer. No executable strings are interpreted. */
export interface CustomEffectLayer {
  readonly type: `custom:${string}`;
  readonly data: Readonly<Record<string, unknown>>;
}

/** One bounded host command of a device-owned population, at layer-local seconds. */
export interface GpuParticleEffectEmission {
  readonly at: number;
  readonly count: number;
  readonly stage?: number;
  readonly x?: number;
  readonly y?: number;
  readonly velocityX?: number;
  readonly velocityY?: number;
  /** uint32; defaults to the playback seed mixed with the emission index. */
  readonly seed?: number;
}

/**
 * An additional draw of a device particle layer's population. `trail` requires the layer's `trail`
 * history; texture, tint and blending default to the layer's own.
 */
export interface GpuParticleEffectRenderOutput {
  readonly type: 'render';
  readonly mode?: 'quads' | 'trail';
  readonly texture?: string;
  readonly tint?: string;
  readonly additive?: boolean;
  /** Painter order among the layer's population and outputs. Default 0. */
  readonly renderOrder?: number;
}

/**
 * Deposits a device particle layer's population into a borrowed `GpuField` external resource with a
 * `ParticleFieldContribution`; the remaining keys are its options.
 */
export interface GpuParticleEffectFieldOutput {
  readonly type: 'field';
  /** Name of an `external` resource that resolves to a `GpuField`. */
  readonly field: string;
  readonly mode?: 'scalar' | 'velocity';
  readonly radius?: number;
  readonly rates?: readonly [number, number, number, number];
  readonly accumulate?: boolean;
  readonly stage?: number;
}

/** Routes the output of a GPU particle effect to a render layer or a field. */
export type GpuParticleEffectOutput = GpuParticleEffectRenderOutput | GpuParticleEffectFieldOutput;

/**
 * A device-owned WebGPU particle population: a native GpuParticleProgram (stages, events, typed
 * attributes, curl noise) plus scheduled emissions. Its runtime is the separately imported
 * GpuParticleEffectLayerType, so effects without this layer never bundle the device population.
 */
export interface GpuParticleEffectLayer {
  readonly type: 'gpu-particles';
  readonly capacity?: number;
  readonly texture?: string;
  readonly tint?: string;
  readonly additive?: boolean;
  readonly program: GpuParticleProgramOptions;
  readonly emissions: readonly GpuParticleEffectEmission[];
  /** Device trail history; the population then draws ribbons instead of quads. */
  readonly trail?: GpuTrailParticlesOptions;
  /** At most 8 additional draws and field deposits of the same population, without pools. */
  readonly outputs?: readonly GpuParticleEffectOutput[];
  /** Provable bounds, culling, hidden-rate execution and emission quality of a private population. */
  readonly adaptation?: GpuParticleAdaptationOptions;
}

/**
 * One DistortionSource contributed to the caller's DistortionField at the layer's world position
 * while the layer's window is open. Omitted values use the DistortionSource defaults. Its runtime is
 * the separately imported DistortionEffectLayerType.
 */
export interface DistortionEffectLayer extends Omit<DistortionSourceOptions, 'x' | 'y'> {
  readonly type: 'distortion';
  /** Name of an `external` resource that resolves to a `DistortionField`; omission uses the registered field. */
  readonly field?: string;
}

/** Fluid injection values; omitted values use the FluidSource defaults. */
export type FluidEffectInjection = Omit<FluidSourceOptions, 'x' | 'y' | 'enabled'>;

/** One FluidField impulse at layer-local seconds. */
export interface FluidEffectImpulse extends FluidEffectInjection {
  readonly at: number;
  /** Offset from the layer origin in layer-local units. */
  readonly x?: number;
  readonly y?: number;
}

/**
 * Injection into the caller's FluidField: a persistent source at the layer's world position while
 * the layer's window is open, scheduled impulses, or both. Its runtime is the separately imported
 * FluidEffectLayerType.
 */
export interface FluidEffectLayer {
  readonly type: 'fluid';
  /** Name of an `external` resource that resolves to a `FluidField`; omission uses the registered field. */
  readonly field?: string;
  readonly source?: FluidEffectInjection;
  readonly impulses?: readonly FluidEffectImpulse[];
}

/**
 * A native PointLight or SpotLight at the layer's position, owned by the playing instance. In an
 * active scene it joins that scene's Lighting like any other light. Its runtime is
 * LightEffectLayerType from `@codexo/exojs/vfx/lighting`.
 */
export interface LightEffectLayer {
  readonly type: 'light';
  readonly kind?: 'point' | 'spot';
  readonly tint?: string;
  readonly intensity?: number;
  readonly radius?: number;
  readonly height?: number;
  readonly softness?: number;
  /** Spot cone half-angle in degrees, `[0, 90]`. */
  readonly angle?: number;
  readonly coneSoftness?: number;
}

/** Selects the kind of layer to play in a visual effect and the settings specific to that layer. */
export type EffectLayerDefinition =
  | ParticleEffectLayer
  | RingEffectLayer
  | GpuParticleEffectLayer
  | DistortionEffectLayer
  | FluidEffectLayer
  | LightEffectLayer
  | CustomEffectLayer;

/** A texture the native loader acquires as a dependency of the effect asset. */
export interface TextureEffectResource {
  readonly type: 'texture';
  readonly source: string;
}

/**
 * A live object the caller supplies per playback through `VisualEffectPlayOptions.resources`,
 * such as a FluidField, DistortionField or GpuField. The instance borrows it and never destroys it.
 */
export interface ExternalEffectResource {
  readonly type: 'external';
}

/** Describes a texture or an externally supplied dependency that a layer needs during playback. */
export type EffectResource = TextureEffectResource | ExternalEffectResource;

/** The one canonical record for a layer's timing, painter order, dependencies and bindings. */
export interface EffectTimelineEntry<K extends string = string> {
  readonly id: string;
  readonly at: number;
  /** Emission/presentation window in seconds. Particle residuals may live longer. */
  readonly duration: number | 'continuous';
  readonly layer: EffectLayerDefinition;
  readonly renderOrder?: number;
  readonly bindings?: ReadonlyArray<EffectBinding<K>>;
  readonly tracks?: readonly EffectTrack[];
  /** Explicit same-instance dependencies; they must start no later than this layer. */
  readonly dependencies?: readonly string[];
  readonly position?: { readonly x: number; readonly y: number };
}

/** A named moment on the timeline, dispatched through {@link VisualEffectInstance.onCue}. */
export interface EffectCue {
  readonly id: string;
  /** Playback time in seconds from the start of each cycle. */
  readonly at: number;
}

/** Version 2 of the native `<name>.vfx.json` document; version 1 documents migrate on load. */
export interface VisualEffectDocument<D extends EffectParameterDeclarations = EffectParameterDeclarations> {
  readonly format: 'exojs.vfx';
  readonly version: 2;
  readonly id: string;
  readonly parameters: D;
  readonly timeline: readonly EffectTimelineEntry[];
  /** Named moments for gameplay synchronization, ordered by time. Cues carry no behavior of their own. */
  readonly cues?: readonly EffectCue[];
  /** Repeat the timeline. Every cycle drains before the next, bounding live resources. */
  readonly loop: boolean;
  /** Named textures, with source paths relative to the VFX asset file, and borrowed external objects. */
  readonly resources: Readonly<Record<string, EffectResource>>;
  /** Editor provenance only; never evaluated. */
  readonly metadata?: Readonly<Record<string, string>>;
}
