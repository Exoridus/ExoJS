/// <reference types="@webgpu/types" />

import type { RenderBackend } from '#rendering/RenderBackend';
import type { RenderNode } from '#rendering/RenderNode';
import type { Texture } from '#rendering/texture/Texture';

import type {
  CustomEffectLayer,
  DistortionEffectLayer,
  EffectParameterValue,
  EffectProperty,
  FluidEffectLayer,
  GpuParticleEffectLayer,
  LightEffectLayer,
} from './EffectDefinition';

/** A layer-owned snapshot taken for seek checkpoints; the instance destroys it when it is dropped. */
export interface EffectLayerCheckpoint {
  destroy(): void;
}

/** An instance-owned layer; node is an ordinary native render node. */
export interface EffectLayerRuntime<N = RenderNode> {
  readonly node: N;
  readonly complete: boolean;
  /** The device this layer simulates on, if any; seeking rebuilds replayable layers on it. */
  readonly device?: GPUDevice | null;
  /** Snapshot of the complete simulation state between updates, or undefined when none can be taken. */
  capture?(): EffectLayerCheckpoint | undefined;
  /** Restore a snapshot this layer's type captured from an instance of the same layer. */
  restore?(checkpoint: EffectLayerCheckpoint): void;
  /** Delta is bounded to 1/60 second by composition; elapsed is layer-local time. */
  advance(delta: number, elapsed: number, emitting: boolean): void;
  /**
   * GPU work outside the scene draw, such as a field deposit. Runs from
   * {@link VisualEffectInstance.execute} with the backend of the caller's render pass.
   */
  execute?(backend: RenderBackend): void;
  /** Called only for authored bindings/tracks; native properties retain their own ownership. */
  set(property: EffectProperty, value: EffectParameterValue): void;
  /** Route an explicitly named gameplay trigger to this active layer. */
  trigger?(event: string): boolean;
  destroy(): void;
}

/** Borrowed resources and prior dependency layers made available to a registered layer. */
export interface EffectLayerContext {
  readonly seed: number;
  readonly textures: ReadonlyMap<string, Texture>;
  readonly dependencies: ReadonlyMap<string, EffectLayerRuntime>;
  /** The playback's borrowed `external` resources by name. */
  readonly resources: ReadonlyMap<string, object>;
  /** The device earlier layers of this instance simulated on; set while a seek rebuilds layers. */
  readonly device?: GPUDevice;
}

/**
 * Runtime code for a named layer type: an app-authored `custom:` type, or a built-in type whose
 * runtime ships separately (`gpu-particles`, `distortion`, `fluid`, `light`). Registration belongs
 * to a definition or configured VisualEffectAssetType; files contain data only, never code.
 */
export interface EffectLayerType<
  L extends CustomEffectLayer | GpuParticleEffectLayer | DistortionEffectLayer | FluidEffectLayer | LightEffectLayer = CustomEffectLayer,
> {
  readonly type: L['type'];
  /** True only when advance can directly evaluate any nonnegative elapsed time. */
  readonly analytic: boolean;
  /** Receives a custom layer's data, or the whole normalized built-in layer. */
  validate(data: Readonly<Record<string, unknown>>): void;
  instantiate(layer: L, context: EffectLayerContext): EffectLayerRuntime;
  /**
   * True when instances of `layer` own their complete state and replay identically from the same
   * updates, so a visual effect can seek them by replay (optionally from `capture` checkpoints).
   */
  replayable?(layer: L): boolean;
}

/** Any registrable layer runtime: a custom type or a separately shipped built-in one. */
export type AnyEffectLayerType =
  | EffectLayerType
  | EffectLayerType<GpuParticleEffectLayer>
  | EffectLayerType<DistortionEffectLayer>
  | EffectLayerType<FluidEffectLayer>
  | EffectLayerType<LightEffectLayer>;
