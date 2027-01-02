/// <reference types="@webgpu/types" />

import type { Node3D } from '#rendering/3d/Node3D';
import type { Texture } from '#rendering/texture/Texture';
import type { EffectLayerRuntime } from '#vfx/composition/EffectLayerType';

import type { EffectLayerDefinition3D } from './effectDefinition3D';

/** Instance-owned native spatial layer; simulation and rendering remain with its native node. */
export type EffectLayerRuntime3D = EffectLayerRuntime<Node3D>;

/** Gives a spatial effect layer access to the playback seed, resolved resources and device. */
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
