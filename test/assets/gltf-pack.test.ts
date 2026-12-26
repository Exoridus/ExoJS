// @vitest-environment node
import { readFileSync } from 'node:fs';

import { GltfAssetType } from '@codexo/exojs/spatial/gltf';

import { Loader } from '#assets/Loader';
import { AssetPack } from '#assets/pack/AssetPack';

import { encodeAssetPack } from '../../packages/exojs-build/src/assetPack';

test.each([
  ['scene/object.gltf', ''],
  ['scene/object.gltf', '/assets/'],
  ['/assets/scene/object.gltf', '/assets/'],
])('escaped buffer URIs in %s with base "%s" resolve to mounted logical keys without loose requests', async (source, basePath) => {
  const fixture = (name: string) => readFileSync(new URL(`../../examples/assets/models/${name}`, import.meta.url));
  const document = fixture('Triangle.gltf').toString().replace('Triangle.bin', '../data/W%C3%BCrfel%201.bin');
  const bytes = await encodeAssetPack([
    { key: 'scene/object.gltf', type: 'spatial-gltf', bytes: new TextEncoder().encode(document) },
    { key: 'data/Würfel 1.bin', type: 'binary', bytes: fixture('Triangle.bin') },
  ]);
  const pack = new AssetPack(bytes);
  const loader = new Loader({ basePath });
  const request = vi.fn();
  vi.stubGlobal('fetch', request);

  try {
    await loader.mount(pack);
    const model = await loader.load({ type: GltfAssetType, source });
    expect(model.getMesh(0).primitives[0]!.geometry.vertexCount).toBe(3);
    expect(request).not.toHaveBeenCalled();
  } finally {
    vi.unstubAllGlobals();
    loader.destroy();
    await pack.close();
  }
});
