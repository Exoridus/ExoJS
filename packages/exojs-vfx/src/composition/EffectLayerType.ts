import type { RenderNode, Texture } from '@codexo/exojs';

import type { CustomEffectLayer, EffectParameterValue, EffectProperty } from './EffectDefinition';

/** An instance-owned layer; node is an ordinary native render node. */
export interface EffectLayerRuntime {
  readonly node: RenderNode;
  readonly complete: boolean;
  /** Delta is bounded to 1/60 second by composition; elapsed is layer-local time. */
  advance(delta: number, elapsed: number, emitting: boolean): void;
  /** Called only for authored bindings/tracks; native properties retain their own ownership. */
  set(property: EffectProperty, value: EffectParameterValue): void;
  destroy(): void;
}

/** Borrowed resources and prior dependency layers made available to a registered layer. */
export interface EffectLayerContext {
  readonly seed: number;
  readonly textures: ReadonlyMap<string, Texture>;
  readonly dependencies: ReadonlyMap<string, EffectLayerRuntime>;
}

/**
 * App-authored code for a named custom type. Registration belongs to a definition
 * or configured VisualEffectAssetType; files contain data only, never code.
 */
export interface EffectLayerType {
  readonly type: `custom:${string}`;
  /** True only when advance can directly evaluate any nonnegative elapsed time. */
  readonly analytic: boolean;
  validate(data: Readonly<Record<string, unknown>>): void;
  instantiate(layer: CustomEffectLayer, context: EffectLayerContext): EffectLayerRuntime;
}
