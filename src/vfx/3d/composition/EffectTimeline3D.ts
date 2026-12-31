import type { Vector3Like } from '#math/Vector3';

import type { EffectLayerDefinition3D } from './effectDefinition3D';
import { EffectTimeline } from '#vfx/composition/EffectTimeline';

/** Spatial authoring specialization of the shared native effect timeline. */
export class EffectTimeline3D<K extends string = string> extends EffectTimeline<K, EffectLayerDefinition3D, Vector3Like> {}
