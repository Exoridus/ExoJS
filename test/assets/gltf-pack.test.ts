// @vitest-environment node
import { readFileSync } from 'node:fs';

import { GltfAssetType } from '@codexo/exojs/spatial/gltf';

import { Loader } from '#assets/Loader';
import { AssetPack } from '#assets/pack/AssetPack';

import { encodeAssetPack } from '../../packages/exojs-build/src/assetPack';

test('Blender-style escaped buffer URIs resolve to mounted logical keys without loose requests', async () => {
  const fixture = (name: string) => readFileSync(new URL(`../../examples/assets/models/${name}`, import.meta.url));
  const document = fixture('Triangle.gltf').toString().replace('Triangle.bin', '../data/W%C3%BCrfel%201.bin');
  const bytes = await encodeAssetPack([
    { key: 'scene/object.gltf', type: 'spatial-gltf', bytes: new TextEncoder().encode(document) },
    { key: 'data/Würfel 1.bin', type: 'binary', bytes: fixture('Triangle.bin') },
  ]);
  const pack = new AssetPack(bytes);
  const loader = new Loader();
  const request = vi.fn();
  vi.stubGlobal('fetch', request);

  try {
    await loader.mount(pack);
    const model = await loader.load({ type: GltfAssetType, source: 'scene/object.gltf' });
    expect(model.getMesh(0).primitives[0]!.geometry.vertexCount).toBe(3);
    expect(request).not.toHaveBeenCalled();
  } finally {
    vi.unstubAllGlobals();
    loader.destroy();
    await pack.close();
  }
});
