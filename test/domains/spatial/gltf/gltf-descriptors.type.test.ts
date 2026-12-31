import { type AssetDescriptorResource, type Loader, type TypedAssetDescriptor } from '@codexo/exojs/assets';
import { expectTypeOf, test } from 'vitest';

import { type GltfAssetType } from '#importers/gltf/GltfAssetType';
import type { GltfInstance } from '#importers/gltf/GltfInstance';
import type { GltfModel } from '#importers/gltf/GltfModel';
import type { GltfSchema } from '#importers/gltf/gltfSchema';
import type { Mesh3D } from '#rendering/3d/Mesh3D';
import type { PbrMaterial3D } from '#rendering/3d/pbr/PbrMaterial3D';

interface CharacterSchema {
  nodes: 'Body' | 'RightHand';
  meshes: 'BodyGeometry';
  materials: 'Canvas';
  animations: 'Idle' | 'Walk';
  scenes: 'Main';
  morphTargets: 'Smile' | 'Blink';
}
type Descriptor = TypedAssetDescriptor<{ type: typeof GltfAssetType; source: 'character.glb' }, GltfModel<CharacterSchema>>;

test('typed import descriptors preserve native resource and authored-name intelligence', () => {
  expectTypeOf<AssetDescriptorResource<Descriptor>>().toEqualTypeOf<GltfModel<CharacterSchema>>();
  expectTypeOf<CharacterSchema>().toExtend<GltfSchema>();
  expectTypeOf<ReturnType<GltfModel<CharacterSchema>['instantiate']>>().toEqualTypeOf<GltfInstance<CharacterSchema>>();
  expectTypeOf<Parameters<GltfInstance<CharacterSchema>['playAnimation']>[0]>().toEqualTypeOf<number | 'Idle' | 'Walk'>();
  expectTypeOf<Parameters<GltfInstance<CharacterSchema>['getNode']>[0]>().toEqualTypeOf<number | 'Body' | 'RightHand'>();
  expectTypeOf<Parameters<GltfInstance<CharacterSchema>['setMorphWeight']>[1]>().toEqualTypeOf<number | 'Smile' | 'Blink'>();
  expectTypeOf<ReturnType<GltfInstance<CharacterSchema>['getMesh']>>().toEqualTypeOf<Mesh3D>();
  expectTypeOf<ReturnType<GltfInstance<CharacterSchema>['getMaterial']>>().toEqualTypeOf<PbrMaterial3D>();

  // Compile-only examples follow the generated descriptor through the real Loader overload.
  const check = async (loader: Loader, descriptor: Descriptor): Promise<void> => {
    const model = await loader.load(descriptor);
    expectTypeOf(model).toEqualTypeOf<GltfModel<CharacterSchema>>();
    const instance = model.instantiate({ scene: 'Main' });
    instance.playAnimation('Walk', { fade: 0.2 });
    instance.setMorphWeight('Body', 'Smile', 0.5);
    // @ts-expect-error The generated schema exposes authored animation names.
    instance.playAnimation('Missing');
    // @ts-expect-error The generated schema exposes authored morph target names.
    instance.setMorphWeight('Body', 'Missing', 0.5);
  };

  expectTypeOf(check).toBeFunction();
});
