import { deflateSync, gzipSync } from 'node:zlib';

import { Codec } from '@codexo/exojs';
import { Loader } from '@codexo/exojs/assets';
import type { AssetAnalysisContext } from '@codexo/exojs/assets/formats';
import { TileMap } from '@codexo/exojs/tilemap';
import { afterEach, describe, expect, expectTypeOf, it, vi } from 'vitest';

import { tileMapImport, tileMapXmlImport } from '../../../src/importers/tiled/formats';
import { tiledExtension } from '../../../src/importers/tiled/tiledExtension';
import { TiledMap, TiledSourceAssetType } from '../../../src/importers/tiled/TiledMap';
import { TiledTileMapAssetType } from '../../../src/importers/tiled/tileMapType';
import { TiledFormatError } from '../../../src/importers/tiled/validate';
import { tiledXmlExtension, TiledXmlSourceAssetType, TiledXmlTileMapAssetType } from '../../../src/importers/tiled/xml';
import { loadFixture, makeTiledContext, readFixture } from './type-context';

const xml = new TiledXmlSourceAssetType();
const decode = (text: string) => xml.codec.decode(text, { locator: 'world.tmx' });
const level = (content: string, infinite = false) =>
  `<map version="1.10" orientation="orthogonal" width="1" height="1" tilewidth="16" tileheight="16" infinite="${Number(infinite)}">${content}</map>`;
const layer = (payload: string) => level(`<layer id="1" name="Floor" width="1" height="1">${payload}</layer>`);
const analysis = (path: string, files: Record<string, string>): AssetAnalysisContext => ({
  path,
  read: file => files[file]!,
  bytes: (file = path) => new TextEncoder().encode(files[file]),
  json: (file = path) => JSON.parse(files[file]!),
  resolve: reference => reference,
  exists: file => Object.hasOwn(files, file),
  fail(reason) {
    throw new Error(reason);
  },
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('Tiled XML', () => {
  it('requires an explicit source type when both suffix-free source types are installed', async () => {
    const loader = new Loader();
    loader._installAssetTypes([...tiledExtension.assets!, ...tiledXmlExtension.assets!]);
    vi.stubGlobal(
      'fetch',
      vi
        .fn()
        .mockResolvedValueOnce(new Response(JSON.stringify(loadFixture('minimal.tmj'))))
        .mockResolvedValueOnce(new Response(level(''))),
    );
    await expect(async () => loader.load({ type: TiledMap, source: 'one.tmj' })).rejects.toThrow(/ambiguous/);
    await expect(async () => loader.load({ type: TiledMap, source: 'two.tmx' })).rejects.toThrow(/ambiguous/);
    expect(await loader.load({ type: TiledSourceAssetType, source: 'one.tmj' })).toBeInstanceOf(TiledMap);
    expect(await loader.load({ type: TiledXmlSourceAssetType, source: 'two.tmx' })).toBeInstanceOf(TiledMap);
    loader.destroy();
  });

  it.each([
    ['type', 'class'],
    ['class', 'type'],
  ])('overrides a template %s alias across map and template versions', async (own, inherited) => {
    const files = {
      'world.tmx': level(`<objectgroup id="1" name="Objects"><object id="1" x="0" y="0" ${own}="New" template="old.tj"/></objectgroup>`),
      'old.tj': JSON.stringify({ type: 'template', object: { [inherited]: 'Old' } }),
    };
    const { contextFor } = makeTiledContext(files);
    const parsed = await xml.createFactory().create(await decode(files['world.tmx']), contextFor('world.tmx') as never);
    expect(parsed.toTileMap().getObjectLayer('Objects')?.objects[0]?.type).toBe('New');
    const schema = JSON.stringify(tileMapXmlImport.analyze!(analysis('world.tmx', files)));
    expect(schema).toContain('New');
    expect(schema).not.toContain('Old');
  });

  it('rejects invalid dimensions and aggregate mixed map budgets before starting decompression', async () => {
    const inflate = vi.spyOn(Codec, 'decompress');
    const payload = { type: 'tilelayer', encoding: 'base64', compression: 'gzip', data: 'AA==', height: 1 };

    for (const layers of [
      [payload],
      [{ ...payload, width: 8_388_609 }],
      [
        { ...payload, width: 5_000_000 },
        { type: 'group', layers: [{ ...payload, width: 5_000_000 }] },
      ],
      [{ type: 'tilelayer', encoding: 'base64', compression: 'gzip', chunks: Array(4097).fill({ data: 'AA==', width: 1, height: 1 }) }],
    ]) {
      await expect(xml.codec.decode(JSON.stringify({ layers }), { locator: 'bad.tmj' })).rejects.toThrow(/width|height|limit/);
    }

    expect(inflate).not.toHaveBeenCalled();
  });

  it('caps image collections for standalone TSJ and inline TMJ before acquiring any textures', async () => {
    const tileset = { name: 'large', tilewidth: 1, tileheight: 1, tilecount: 1, columns: 0, tiles: [{ id: 1_000_000, image: 'tile.png' }] };
    const { contextFor, textureLoad } = makeTiledContext({ 'large.tsj': tileset });
    const data = await decode(level('<tileset firstgid="1" source="large.tsj"/>'));
    await expect(xml.createFactory().create(data, contextFor('world.tmx') as never)).rejects.toThrow(/tile ID limit/);
    expect(textureLoad).not.toHaveBeenCalled();
    const json = JSON.stringify({ ...(loadFixture('minimal.tmj') as object), tilesets: [{ ...tileset, firstgid: 1 }] });
    await expect(xml.codec.decode(json, { locator: 'bad.tmj' })).rejects.toThrow(/tile ID limit/);
  });

  it('bounds simultaneous inflations across layers and groups', async () => {
    let active = 0;
    let peak = 0;
    const inflate = vi.spyOn(Codec, 'decompress').mockImplementation(async () => {
      peak = Math.max(peak, ++active);
      await Promise.resolve();
      active--;

      return new Uint8Array(4);
    });
    const groups = Array.from(
      { length: 5 },
      (_, i) =>
        `<group id="${10 + i}"><layer id="${i + 1}" width="1" height="1"><data encoding="base64" compression="gzip">${'<chunk x="0" y="0" width="1" height="1">AA==</chunk>'.repeat(5)}</data></layer></group>`,
    ).join('');
    await decode(level(groups, true));
    expect(inflate).toHaveBeenCalledTimes(25);
    expect(peak).toBeLessThanOrEqual(4);
  });

  it('stops scheduling inflations on abort and preserves the cancellation reason', async () => {
    const controller = new AbortController();
    const context = { locator: 'world.tmx', signal: controller.signal };
    const inflate = vi.spyOn(Codec, 'decompress').mockResolvedValue(new Uint8Array(4));
    const layers = Array.from(
      { length: 16 },
      (_, i) => `<layer id="${i + 1}" width="1" height="1"><data encoding="base64" compression="gzip">AA==</data></layer>`,
    ).join('');
    const pending = xml.codec.decode(level(layers), context);
    controller.abort();

    await expect(pending).rejects.toBe(controller.signal.reason);
    expect(inflate).toHaveBeenCalledTimes(4);
    await expect(xml.codec.decode('<broken', context)).rejects.toBe(controller.signal.reason);
  });

  it('installs only map suffixes alongside the JSON extension', () => {
    const loader = new Loader();
    loader._installAssetTypes([...tiledExtension.assets!, ...tiledXmlExtension.assets!]);
    expect(loader.resolveExtensionType('tmx')).toBe('tileMapXml');
    expect(loader.resolveExtensionType('tmj')).toBe('tileMap');
    expect(loader.resolveExtensionType('tsx')).toBeUndefined();
    expect(loader.resolveExtensionType('tx')).toBeUndefined();
    loader.destroy();
  });

  it('keeps absent TMX instance fields for TX inheritance and resolves map suffixes before query parameters', async () => {
    const data = await xml.codec.decode(
      level('<objectgroup id="1" name="Props"><object id="3" template="base.tx" x="4" y="5" visible="1"/></objectgroup>'),
      { locator: 'url:game.tmx?name=other.json' },
    );
    const { contextFor } = makeTiledContext({
      'base.tx': '<template><object name="barrel" type="prop" visible="0" width="12" height="9"/></template>',
    });
    const parsed = await xml.createFactory().create(data, contextFor('game.tmx') as never);
    expect(parsed.toTileMap().getObjectLayer('Props')?.objects).toMatchObject([
      { name: 'barrel', type: 'prop', visible: true, width: 12, height: 9, x: 4, y: 5 },
    ]);
  });

  it('normalizes Wang terrain sets and collision groups without editor layer IDs', async () => {
    const map = await decode(
      level(`<tileset firstgid="1" name="Terrain" tilewidth="16" tileheight="16" tilecount="1" columns="1">
      <tile id="0"><objectgroup><object id="1" x="0" y="0"><polyline points="0,1 2,3"/></object></objectgroup></tile>
      <wangsets><wangset name="Road" type="edge" tile="-1">
        <wangcolor name="Brown" color="#885533" tile="0" probability="0.5"/>
        <wangtile tileid="0" wangid="1,0,1,0,1,0,1,0"/>
      </wangset></wangsets>
    </tileset>`),
    );
    expect(map.tilesets[0]).toMatchObject({
      tiles: [
        {
          objectgroup: {
            id: 0,
            objects: [
              {
                polyline: [
                  { x: 0, y: 1 },
                  { x: 2, y: 3 },
                ],
              },
            ],
          },
        },
      ],
      wangsets: [{ name: 'Road', colors: [{ probability: 0.5 }], wangtiles: [{ tileid: 0, wangid: [1, 0, 1, 0, 1, 0, 1, 0] }] }],
    });
  });

  it('matches the authored JSON map through conversion, including mixed layer order and unsigned flags', async () => {
    const { loadSource, contextFor } = makeTiledContext(
      {
        'world.tmj': loadFixture('orthogonal-rich.tmj'),
        'tileset-b.tsj': loadFixture('tileset-b.tsj'),
      },
      { 'tiles-a.png': { w: 64, h: 32 }, 'tiles-b.png': { w: 80, h: 20 } },
    );
    const json = await loadSource('world.tmj');
    const data = await decode(readFixture('orthogonal-rich.tmx'));
    expect(data).toEqual(json.data);
    const parsed = await xml.createFactory().create(data, contextFor('world.tmx') as never);
    const map = parsed.toTileMap();
    const expected = json.toTileMap();
    expect(map.layers.map(layer => layer.name)).toEqual(['Ground', 'DecorTiles']);
    expect(map.getObjectLayer('Spawns')?.getObjectByName('sign')).toEqual(expected.getObjectLayer('Spawns')?.getObjectByName('sign'));

    for (const id of [0, 1, 3]) {
      expect(map.getTileset('tiles-a')?.getTileDefinition(id)).toEqual(expected.getTileset('tiles-a')?.getTileDefinition(id));
    }

    for (let index = 0; index < 8; index++) {
      const transform = (runtime: TileMap) => runtime.getTileLayer('Ground')?.getTileAt(index % 4, Math.floor(index / 4))?.transform;
      expect(transform(map)).toEqual(transform(expected));
    }
  });

  it('shares one load between source and runtime and keeps suffix registration opt-in', async () => {
    const fetch = vi.fn(async () => new Response(layer('<data><tile gid="0"/></data>')));
    vi.stubGlobal('fetch', fetch);
    const loader = new Loader({ basePath: '/' });
    const [runtime, source] = await loader.load([
      { type: TiledXmlTileMapAssetType, source: 'world.tmx' },
      { type: TiledXmlSourceAssetType, source: 'world.tmx' },
    ]);
    expectTypeOf(runtime).toEqualTypeOf<TileMap>();
    expect(runtime).toBeInstanceOf(TileMap);
    expect(runtime.getTileLayer('Floor')).toBeDefined();
    expect(source).toBeInstanceOf(TiledMap);
    expect(loader.resolveExtensionType('tmx')).toBeUndefined();
    expect(fetch).toHaveBeenCalledTimes(1);
    loader.destroy();
  });

  it('coexists with JSON descriptors on one loader', async () => {
    const data = await decode(layer('<data encoding="csv">0</data>'));
    vi.stubGlobal(
      'fetch',
      vi
        .fn()
        .mockResolvedValueOnce(new Response(JSON.stringify(data)))
        .mockResolvedValueOnce(new Response(layer('<data encoding="csv">0</data>'))),
    );
    const loader = new Loader({ basePath: '/' });
    const jsonMap = await loader.load({ type: TiledTileMapAssetType, source: 'one.tmj' });
    const xmlMap = await loader.load({ type: TiledXmlTileMapAssetType, source: 'two.tmx' });
    expect(jsonMap).toBeInstanceOf(TileMap);
    expect(xmlMap).toBeInstanceOf(TileMap);
    expect(xmlMap).not.toBe(jsonMap);
    loader.destroy();
  });

  it('merges TX instances, keeps overrides and remaps flagged tile IDs relative to the TSX file', async () => {
    const tmj = {
      ...(loadFixture('minimal.tmj') as object),
      tilesets: [{ firstgid: 5, source: 'sets/art.tsx' }],
      layers: [
        {
          id: 1,
          name: 'Props',
          type: 'objectgroup',
          visible: true,
          opacity: 1,
          x: 0,
          y: 0,
          objects: [
            { id: 1, x: 0, y: 8, template: 'objects/box.tx', properties: [{ name: 'hp', type: 'int', value: 5 }] },
            { id: 2, x: 8, y: 8, template: 'objects/box.tx', name: 'other' },
          ],
        },
      ],
    };
    const files = {
      'game.tmj': JSON.stringify(tmj),
      'objects/box.tx':
        '<template><tileset firstgid="1" source="../sets/art.tsx"/><object name="box" type="Crate" gid="2147483649" width="16" height="16"><properties><property name="hp" type="int" value="10"/></properties></object></template>',
      'sets/art.tsx':
        '<tileset name="Art" tilewidth="16" tileheight="16" columns="0" tilecount="1"><tile id="0"><image source="box.png" width="16" height="16"/></tile></tileset>',
    };
    const { contextFor, load, textureLoad } = makeTiledContext(files);
    const data = await xml.codec.decode(files['game.tmj'], { locator: 'game.tmj' });
    const parsed = await xml.createFactory().create(data, contextFor('game.tmj') as never);
    expect(load).toHaveBeenCalledTimes(3);
    expect(textureLoad).toHaveBeenCalledWith({ type: 'texture', source: 'sets/box.png' });
    expect(parsed.toTileMap().getObjectLayer('Props')?.objects).toMatchObject([
      { name: 'box', type: 'Crate', properties: { hp: 5 }, tile: { localTileId: 0, transform: { flipX: true } } },
      { name: 'other', type: 'Crate', properties: { hp: 10 } },
    ]);
    const schema = tileMapXmlImport.analyze!(analysis('game.tmj', files));
    expect(JSON.stringify(schema)).toContain('Crate');
    expect(JSON.stringify(schema)).toContain('Art');
    expect(() => tileMapImport.analyze!(analysis('game.tmj', files))).toThrow(/tileMapXmlImport/);
  });

  it('preserves nested class values, entities, CDATA and geometry while inheriting JSON templates', async () => {
    const data = await decode(
      level(`<objectgroup id="1" name="Objects">
      <object id="1" x="0" y="0" template="base.tj">
       <properties><property name="stats" type="class" propertytype="Stats"><properties>
        <property name="name">a&amp;b<![CDATA[<3]]></property><property name="speed" type="float" value="0.5"/>
        <property name="nested" type="class"><properties><property name="ready" type="bool" value="true"/></properties></property>
       </properties></property></properties>
      </object>
      <object id="2" x="1" y="2"><polygon points="0,0 1.5,-2 3,4"/></object>
    </objectgroup>`),
    );
    const { contextFor } = makeTiledContext({ 'base.tj': { type: 'template', object: { name: 'hero', type: 'Player', ellipse: true } } });
    const parsed = await xml.createFactory().create(data, contextFor('world.tmx') as never);
    expect(parsed.toTileMap().getObjectLayer('Objects')?.objects).toMatchObject([
      {
        name: 'hero',
        kind: 'ellipse',
        properties: { stats: { name: 'a&b<3', speed: 0.5, nested: { ready: true }, tiledClassName: 'Stats' } },
      },
      {
        kind: 'polygon',
        points: [
          { x: 0, y: 0 },
          { x: 1.5, y: -2 },
          { x: 3, y: 4 },
        ],
      },
    ]);
  });

  it.each(['csv', 'base64', 'gzip', 'zlib'])('decodes signed chunks with %s', async encoding => {
    const bytes = Buffer.from([1, 0, 0, 128, 0, 0, 0, 0]);
    const compressed = encoding === 'gzip' || encoding === 'zlib';
    const payload = encoding === 'gzip' ? gzipSync(bytes) : encoding === 'zlib' ? deflateSync(bytes) : bytes;
    const map = await decode(
      level(
        `<group id="1"><layer id="2" width="2" height="1"><data encoding="${compressed ? 'base64' : encoding}" ${compressed ? `compression="${encoding}"` : ''}>
      <chunk x="-2" y="5" width="2" height="1">${encoding === 'csv' ? '2147483649,0' : payload.toString('base64')}</chunk>
    </data></layer></group>`,
        true,
      ),
    );
    expect(map.layers).toMatchObject([{ layers: [{ chunks: [{ x: -2, y: 5, data: [2147483649, 0] }] }] }]);
  });

  it('analyzes the same schema and dependencies as the paired JSON map', () => {
    const files = {
      'orthogonal-rich.tmx': readFixture('orthogonal-rich.tmx'),
      'orthogonal-rich.tmj': readFixture('orthogonal-rich.tmj'),
      'tileset-b.tsj': readFixture('tileset-b.tsj'),
    };
    expect(tileMapXmlImport.analyze!(analysis('orthogonal-rich.tmx', files))).toEqual(
      tileMapImport.analyze!(analysis('orthogonal-rich.tmj', files)),
    );
    expect(tileMapXmlImport.runtime).toEqual({ module: '@codexo/exojs/tiled/xml', name: 'TiledXmlTileMapAssetType' });
    expect(tileMapXmlImport.extensions).toEqual(['tmx']);
  });

  it.each([
    '<!DOCTYPE map SYSTEM "file:///example.dtd"><map/>',
    '<!DOCTYPE map [<!ENTITY x "123">]><map>&x;</map>',
    '<map>&unknown;</map>',
    '<map><tileset></map>',
    '<tileset/>',
    '{}',
    level('<group>'.repeat(129) + '</group>'.repeat(129)),
    level('<layer id="1" width="100000" height="100000"><data encoding="base64" compression="gzip"/></layer>'),
    layer('<data encoding="csv">1,0</data>'),
    layer('<data encoding="csv">4294967296</data>'),
    layer('<data encoding="csv">1e2</data>'),
    layer('<data encoding="base64" compression="zstd">AA==</data>'),
    layer(`<data encoding="base64" compression="gzip">${gzipSync(Buffer.alloc(1024)).toString('base64')}</data>`),
    layer('<data encoding="base64">%%%!</data>'),
    layer('<data/><data/>'),
  ])('reports malformed or unsafe XML with its source URL (%#)', async value => {
    await expect(decode(value)).rejects.toMatchObject({ name: TiledFormatError.name, source: 'world.tmx' });
  });
});

describe('Tiled XML byte acquisition', () => {
  const malformed = new Uint8Array([0x3c, 0x78, 0x3e, 0xc0, 0x80, 0x3c, 0x2f, 0x78, 0x3e]);
  const context = { locator: 'world.tmx' };

  it('distinguishes malformed UTF-8 from an encoded replacement character and consumes exactly one BOM', async () => {
    await expect(xml.codec.fromBytes!(malformed.buffer, context)).rejects.toThrow(/world.tmx.*UTF-8/);
    await expect(xml.codec.fromResponse(new Response(malformed), context)).rejects.toThrow(/world.tmx.*UTF-8/);
    const text = `\uFEFF${level('<properties><property name="𝄞">\uFFFD</property></properties>')}`;
    const bytes = new TextEncoder().encode(text);
    expect(await decode(await xml.codec.fromBytes!(bytes.buffer, context))).toMatchObject({ properties: [{ name: '𝄞', value: '\uFFFD' }] });
    await expect(decode(await xml.codec.fromResponse(new Response(`\uFEFF${text}`), context))).rejects.toThrow(TiledFormatError);
  });

  it.each(['<?xml version="1.0" encoding="UTF-16"?>', "\uFEFF<?xml version='1.0' encoding='iso-8859-1'?>"])(
    'rejects contradictory byte declarations in %s without reinterpreting decoded strings',
    async declaration => {
      const text = declaration + level('');
      await expect(xml.codec.fromResponse(new Response(text), context)).rejects.toThrow(/world.tmx.*UTF-8/);
      await expect(decode(text)).resolves.toBeDefined();
    },
  );

  it('only checks the encoding of the XML declaration', async () => {
    const text = `\uFEFF<?xml version='1.0'\r\nencoding = "uTf-8"?><?xml-stylesheet encoding="UTF-16"?>${level('')}`;
    await expect(decode(await xml.codec.fromResponse(new Response(text), context))).resolves.toBeDefined();
  });

  it.each([
    ['art.tsx', 'tileset', '<tileset firstgid="1" source="art.tsx"/>'],
    ['base.tx', 'template', '<objectgroup id="1"><object id="1" x="0" y="0" template="base.tx"/></objectgroup>'],
  ])('reports the external document when %s exceeds the byte limit', async (file, kind, content) => {
    const loader = new Loader({ basePath: '/' });
    const large = new Response('', { headers: { 'Content-Length': '100663297' } });
    vi.stubGlobal(
      'fetch',
      vi
        .fn()
        .mockResolvedValueOnce(new Response(level(content)))
        .mockResolvedValueOnce(large),
    );

    try {
      await expect(loader.load({ type: TiledXmlTileMapAssetType, source: 'world.tmx' })).rejects.toThrow(
        `${file}" at ${kind}: XML document exceeds 32 Mi characters`,
      );
    } finally {
      loader.destroy();
    }
  });

  it('loads a TX dependency through a standalone loader without preinstalling binary assets', async () => {
    const loader = new Loader({ basePath: '/' });
    const map = level('<objectgroup id="1" name="Items"><object id="1" x="0" y="0" template="base.tx"/></objectgroup>');
    const template = '<template><object name="café" type="prop"/></template>';
    vi.stubGlobal('fetch', vi.fn().mockResolvedValueOnce(new Response(map)).mockResolvedValueOnce(new Response(template)));

    try {
      const result = await loader.load({ type: TiledXmlTileMapAssetType, source: 'world.tmx' });

      expect(result.getObjectLayer('Items')?.objects[0]?.name).toBe('café');
    } finally {
      loader.destroy();
    }
  });

  it('keeps analysis available to text-only virtual file systems', () => {
    const files = analysis('world.tmx', {
      'world.tmx': level('<tileset firstgid="1" source="art.tsx"/>'),
      'art.tsx': '<tileset name="Art"/>',
    });
    const result = tileMapXmlImport.analyze!({ ...files, bytes: () => files.fail('no binary reads') });

    expect(JSON.stringify(result)).toContain('Art');
  });

  it.each([
    ['art.tsx', '<tileset firstgid="1" source="art.tsx"/>'],
    ['base.tx', '<objectgroup id="1"><object id="1" x="0" y="0" template="base.tx"/></objectgroup>'],
  ])('rejects invalid UTF-8 in %s at runtime and during analysis', async (file, content) => {
    const { contextFor } = makeTiledContext({ [file]: malformed.buffer });
    const data = await decode(level(content));
    await expect(xml.createFactory().create(data, contextFor('world.tmx') as never)).rejects.toMatchObject({
      name: TiledFormatError.name,
      source: file,
    });
    const files = analysis('world.tmx', { 'world.tmx': level(content) });
    expect(() => tileMapXmlImport.analyze!({ ...files, bytes: path => (path === file ? malformed : files.bytes(path)) })).toThrow(/UTF-8/);
  });
});
