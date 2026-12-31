import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

import { assets } from '@codexo/exojs-assets';
import { fixtures } from '@codexo/exojs-assets/fixtures';
import { TiledXmlTileMapAssetType } from '@codexo/exojs-tiled/xml';

import { coreAssetTypes } from '../../../src/assets/coreAssetTypes';
import { parseKtx2Descriptor } from '../../../src/assets/factories/ktx2Descriptor';
import { Loader } from '../../../src/assets/Loader';
import { materializeAssetTypes } from '../../../src/core/extensions/materialize';
import { LdtkMap } from '../../../src/importers/ldtk/index';
import { TiledTileMapAssetType } from '../../exojs-tiled/src/index';

const root = resolve(import.meta.dirname, '../../../examples/assets');
const base = 'https://catalog.test/media/';

afterEach(() => {
  vi.unstubAllGlobals();
});

test('native map loaders resolve external tilesets and LDtk levels through original relative paths', async () => {
  const requests: string[] = [];
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: string) => {
      const path = new URL(input).pathname.slice('/media/'.length);
      requests.push(path);

      return new Response(Uint8Array.from(readFileSync(resolve(root, path))), {
        headers: { 'content-type': path.endsWith('.png') ? 'image/png' : 'application/octet-stream' },
      });
    }),
  );
  vi.stubGlobal(
    'createImageBitmap',
    vi.fn(async (blob: Blob) => {
      const png = new DataView(await blob.arrayBuffer());

      return { width: png.getUint32(16), height: png.getUint32(20), close() {} };
    }),
  );
  const loader = new Loader();
  materializeAssetTypes(loader, coreAssetTypes);

  try {
    const jsonMap = await loader.load({ type: TiledTileMapAssetType, source: base + fixtures.tmj.tinyDungeon.metadata.path });
    const xmlMap = await loader.load({ type: TiledXmlTileMapAssetType, source: base + fixtures.tmx.tinyDungeonXml.metadata.path });
    const world = await loader.load({ type: LdtkMap, source: base + fixtures.ldtk.harborWorldProject.metadata.path });

    expect(jsonMap.width).toBe(fixtures.tmj.tinyDungeon.metadata.widthInTiles);
    expect(xmlMap.width).toBe(fixtures.tmx.tinyDungeonXml.metadata.widthInTiles);
    expect(jsonMap.height).toBe(xmlMap.height);
    expect(world.levels.length).toBe(2);
    expect(requests).toEqual(
      expect.arrayContaining([
        'maps/tiny-dungeon.tsj',
        'maps/tiny-dungeon.tsx',
        'images/tiny-dungeon-tiles.png',
        'maps/Level_Harbor.ldtkl',
        'maps/Level_Lighthouse.ldtkl',
      ]),
    );
  } finally {
    loader.destroy();
  }
});

test('the material fixture shares the texture descriptor and its KTX2 header agrees with the catalog', () => {
  const { descriptor, metadata } = fixtures.ktx2.brickNormal;
  const bytes = Uint8Array.from(readFileSync(resolve(root, metadata.path))).buffer;
  const header = parseKtx2Descriptor(bytes, metadata.path);

  expect(descriptor).toBe(assets.textures.brickNormal);
  expect([header.pixelWidth, header.pixelHeight]).toEqual([metadata.width, metadata.height]);
  expect(header.vkFormat).toBe(37); // VK_FORMAT_R8G8B8A8_UNORM.
  expect(header.supercompressionScheme).toBe(2); // KTX_SS_ZSTD.
  expect(assets.textures.brickOrm.textureOptions.colorSpace).toBe('none');
});
