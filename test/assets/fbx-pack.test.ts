// @vitest-environment node
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

import { FbxAssetType } from '@codexo/exojs/fbx';
import { createFbxAssetProcessor, fbxImport } from '@codexo/exojs/fbx/formats';

import { AssetPack } from '#assets/exopack/AssetPack';
import { Loader } from '#assets/Loader';

import { AssetPipeline } from '../../packages/exojs-build/src/AssetPipeline';
import { FbxAssetProcessor } from '../../packages/exojs-build/src/FbxAssetProcessor';

const fixtureDir = resolve(process.cwd(), 'test/domains/spatial/fbx/fixtures');

test('cooks Blender 7.4 rigged FBX and Maya ASCII 7.4 into ExoPack and loads mounted spatial-model with zero loose fetches', async () => {
  const projectRoot = mkdtempSync(join(tmpdir(), 'fbx-pack-'));
  const pipeline = new AssetPipeline(
    {
      assets: {
        types: false,
        rules: [{ include: '**/*.fbx', processor: 'fbx', options: { animationSampleRate: 24 } }],
      },
    },
    {
      projectRoot,
      formats: [fbxImport],
      processors: [new FbxAssetProcessor({ delegate: createFbxAssetProcessor() })],
    },
  );
  const loader = new Loader();
  const fetchSpy = vi.fn();
  vi.stubGlobal('fetch', fetchSpy);
  let pack: AssetPack | undefined;

  try {
    mkdirSync(join(projectRoot, 'assets/models'), { recursive: true });
    const sausageBytes = readFileSync(resolve(fixtureDir, 'blender_279_sausage_7400_binary.fbx'));
    const mayaBytes = readFileSync(resolve(fixtureDir, 'maya_cube_7400_ascii.fbx'));
    writeFileSync(join(projectRoot, 'assets/models/sausage.fbx'), sausageBytes);
    writeFileSync(join(projectRoot, 'assets/models/cube.fbx'), mayaBytes);

    const first = await pipeline.pack();
    expect(first.cacheMisses).toBe(2);
    expect(first.packs).toHaveLength(1);
    const sausageDetail = first.details.find(d => d.key === 'models/sausage.fbx');
    expect(sausageDetail?.analysis?.cooked.triangles).toBe(576);
    expect(sausageDetail?.analysis?.cooked.meshes).toBe(1);

    // Second cook hits cache cleanly with identical pack hash.
    const second = await pipeline.pack();
    expect(second.cacheHits).toBe(2);
    expect(second.cacheMisses).toBe(0);
    expect(second.manifest.packs[0]!.fileHash).toBe(first.manifest.packs[0]!.fileHash);

    pack = new AssetPack(readFileSync(first.packs[0]!.path));
    await loader.mount(pack);

    expect(pack.entry('models/sausage.fbx')).toMatchObject({ format: 'spatial-model', type: 'spatial-fbx' });
    expect(pack.entry('models/cube.fbx')).toMatchObject({ format: 'spatial-model', type: 'spatial-fbx' });

    // Load cooked model from mounted ExoPack and compare pose/animation against direct raw FBX load!
    const cookedModel = await loader.load({ type: FbxAssetType, source: 'models/sausage.fbx' });
    const directModel = await loader.load({ type: FbxAssetType, source: Uint8Array.from(sausageBytes).buffer });
    const asciiCooked = await loader.load({ type: FbxAssetType, source: 'models/cube.fbx' });

    expect(fetchSpy).not.toHaveBeenCalled();
    expect(asciiCooked.metadata.triangleCount).toBe(12);
    expect(cookedModel.metadata.triangleCount).toBe(directModel.metadata.triangleCount);
    expect(cookedModel.animations.map(a => a.name)).toEqual(directModel.animations.map(a => a.name));

    const cookedInst = cookedModel.instantiate();
    const directInst = directModel.instantiate();
    cookedInst.playAnimation('Skeleton|Wiggle');
    directInst.playAnimation('Skeleton|Wiggle');
    cookedInst.animator!.seek(0.25);
    directInst.animator!.seek(0.25);
    cookedInst.animator!.evaluate();
    directInst.animator!.evaluate();
    cookedInst.skeletons[0]!.update();
    directInst.skeletons[0]!.update();

    expect(cookedInst.skeletons[0]!.worldSkinningMatrices).toEqual(directInst.skeletons[0]!.worldSkinningMatrices);

    cookedInst.destroy();
    directInst.destroy();
  } finally {
    vi.unstubAllGlobals();
    loader.destroy();
    await pack?.close();
    await pipeline.close();
    rmSync(projectRoot, { recursive: true, force: true });
  }
});
