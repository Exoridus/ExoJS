import type { Vector3Like } from '@codexo/exojs/spatial';

import type { EffectLayerDefinition3D } from './EffectDefinition3D';
import { EffectTimeline } from './EffectTimeline';

/** Spatial authoring specialization of the shared native effect timeline. */
export class EffectTimeline3D<K extends string = string> extends EffectTimeline<K, EffectLayerDefinition3D, Vector3Like> {}
