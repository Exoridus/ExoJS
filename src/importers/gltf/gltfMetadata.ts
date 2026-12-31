import type { GltfAccessorLayout, GltfAccessorType } from './GltfAccessor';
import type { GltfVariantMaterials } from './gltfSceneExtensions';

/** Source layout and validated bounds, without parser buffers or expanded source arrays. */
export interface GltfAccessorMetadata {
  readonly count: number;
  readonly components: number;
  readonly type: GltfAccessorType;
  readonly layout: GltfAccessorLayout;
  readonly min: readonly number[] | undefined;
  readonly max: readonly number[] | undefined;
}

/** Authored primitive metadata retained after numeric data becomes native resources. */
export interface GltfPrimitiveMetadata {
  readonly attributes: Readonly<Record<string, GltfAccessorMetadata>>;
  readonly indices: GltfAccessorMetadata | undefined;
  readonly variantMaterials: GltfVariantMaterials;
  readonly material: number | undefined;
  readonly mode: 4 | 5 | 6;
  readonly targets: ReadonlyArray<Readonly<Record<string, GltfAccessorMetadata>>>;
}

/** Native SkeletonDefinition3D owns inverse bind matrices; this view contains source relationships only. */
export interface GltfSkinMetadata {
  readonly name: string;
  readonly joints: readonly number[];
  readonly skeleton: number | undefined;
}
