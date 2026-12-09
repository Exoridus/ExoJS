import type { Color } from '@codexo/exojs';
import type { GpuParticleProgramOptions } from '@codexo/exojs/particles';

import type { DistortionSourceOptions } from '../DistortionSource';
import type { FluidSourceOptions } from '../FluidSource';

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

export type EffectParameterDefinition = NumberEffectParameter | BooleanEffectParameter | ColorEffectParameter;
export type EffectParameterDeclarations = Readonly<Record<string, EffectParameterDefinition>>;
export type EffectParameterValue = number | boolean | Color;
type ParameterValue<D extends EffectParameterDefinition> = D extends NumberEffectParameter
  ? number
  : D extends BooleanEffectParameter
    ? boolean
    : Color;

export type EffectParameterValues<D extends EffectParameterDeclarations> = {
  -readonly [K in keyof D]: ParameterValue<D[K]>;
};

/** Piecewise linear native Curve key, in normalized layer time. */
export interface EffectCurveKey {
  readonly t: number;
  readonly v: number;
}

export type EffectProperty = 'rate' | 'size' | 'speed' | 'opacity' | 'radius' | 'width' | 'strength' | 'thickness' | 'tint' | 'enabled';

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
  readonly width?: number;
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
}

/**
 * One DistortionSource contributed to the caller's DistortionField at the layer's world position
 * while the layer's window is open. Omitted values use the DistortionSource defaults. Its runtime is
 * the separately imported DistortionEffectLayerType.
 */
export interface DistortionEffectLayer extends Omit<DistortionSourceOptions, 'x' | 'y'> {
  readonly type: 'distortion';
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
  readonly source?: FluidEffectInjection;
  readonly impulses?: readonly FluidEffectImpulse[];
}

export type EffectLayerDefinition =
  | ParticleEffectLayer
  | RingEffectLayer
  | GpuParticleEffectLayer
  | DistortionEffectLayer
  | FluidEffectLayer
  | CustomEffectLayer;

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

/** Version 1 of the native `<name>.vfx.json` document. */
export interface VisualEffectDocument<D extends EffectParameterDeclarations = EffectParameterDeclarations> {
  readonly format: 'exojs.vfx';
  readonly version: 1;
  readonly id: string;
  readonly parameters: D;
  readonly timeline: readonly EffectTimelineEntry[];
  /** Named moments for gameplay synchronization, ordered by time. Cues carry no behavior of their own. */
  readonly cues?: readonly EffectCue[];
  /** Repeat the timeline. Every cycle drains before the next, bounding live resources. */
  readonly loop: boolean;
  /** Shared images; source paths are relative to the VFX asset file. */
  readonly resources: Readonly<Record<string, { readonly type: 'texture'; readonly source: string }>>;
  /** Editor provenance only; never evaluated. */
  readonly metadata?: Readonly<Record<string, string>>;
}
