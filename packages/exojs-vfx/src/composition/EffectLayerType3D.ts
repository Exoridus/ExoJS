/// <reference types="@webgpu/types" />

import type { Texture } from '@codexo/exojs/rendering';
import type { Node3D } from '@codexo/exojs/spatial';

import type { EffectLayerDefinition3D } from './EffectDefinition3D';
import type { EffectLayerRuntime } from './EffectLayerType';

/** Instance-owned native spatial layer; simulation and rendering remain with its native node. */
export type EffectLayerRuntime3D = EffectLayerRuntime<Node3D>;

export interface EffectLayerContext3D {
  readonly seed: number;
  readonly textures: ReadonlyMap<string, Texture>;
  readonly dependencies: ReadonlyMap<string, EffectLayerRuntime3D>;
  readonly resources: ReadonlyMap<string, object>;
  readonly device?: GPUDevice;
}

/** Opt-in runtime registration. Authored files contain only validated data. */
export interface EffectLayerType3D<L extends EffectLayerDefinition3D = EffectLayerDefinition3D> {
  readonly type: L['type'];
  readonly analytic: boolean;
  validate(data: Readonly<Record<string, unknown>>): void;
  instantiate(layer: L, context: EffectLayerContext3D): EffectLayerRuntime3D;
  replayable?(layer: L): boolean;
}
