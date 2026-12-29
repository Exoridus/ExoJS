// @vitest-environment node
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';

import { expect, test } from 'vitest';

import { resolveAssetConfig } from '../src/assetConfig';
import { discoverAssets } from '../src/assetDiscovery';

test('nested extensionless payloads use a safe binary representation format', () => {
  const project = mkdtempSync(join(tmpdir(), 'exopack-discovery-'));

  try {
    for (const key of ['data/LICENSE', 'data.v1/README', 'data/module.WASM', 'textures/tile.JXL']) {
      const file = join(project, 'assets', key);

      mkdirSync(dirname(file), { recursive: true });
      writeFileSync(file, 'generic payload');
    }

    const discovery = discoverAssets(resolveAssetConfig({ assets: { root: 'assets' } }, project));

    expect(discovery.assets.map(asset => [asset.key, asset.format])).toEqual([
      ['data.v1/README', 'bin'],
      ['data/LICENSE', 'bin'],
      ['data/module.WASM', 'wasm'],
      ['textures/tile.JXL', 'jxl'],
    ]);
    expect(discovery.assets.find(asset => asset.key === 'textures/tile.JXL')?.type).toBe('texture');
  } finally {
    rmSync(project, { recursive: true, force: true });
  }
});

test('reads a JSON document BOM and rejects malformed UTF-8 in dependency names', () => {
  const project = mkdtempSync(join(tmpdir(), 'exopack-discovery-'));

  try {
    const assets = join(project, 'assets');
    mkdirSync(assets);
    const path = join(assets, 'level.prefab.json');
    const config = resolveAssetConfig({ assets: { root: 'assets' } }, project);
    const document = JSON.stringify({ version: 5, root: { type: 'Sprite', texture: { $type: 'texture', source: 'sky.png' } } });
    writeFileSync(join(assets, 'sky.png'), 'png');
    writeFileSync(path, `\uFEFF${document}`);
    expect(discoverAssets(config).assets.find(asset => asset.key === 'level.prefab.json')?.dependencies).toEqual(['sky.png']);

    const invalid = Buffer.from(document);
    invalid[document.indexOf('sky.png')] = 0xff;
    writeFileSync(path, invalid);
    expect(() => discoverAssets(config)).toThrow(/Cannot inspect JSON asset "level.prefab.json"/);
  } finally {
    rmSync(project, { recursive: true, force: true });
  }
});

test('records references from native Tiled XML maps, tilesets and templates', () => {
  const project = mkdtempSync(join(tmpdir(), 'exopack-discovery-'));

  try {
    const files: Record<string, string> = {
      'maps/world.tmx': `<?xml version="1.0" encoding="UTF-8"?>
<!-- <image source="ignored.png"/> -->
<map version="1.10" orientation="orthogonal" width="1" height="1" tilewidth="16" tileheight="16">
  <tileset firstgid="1" note="x>y" source="../sets/art.tsx"/>
  <imagelayer><image source="sky.png"/></imagelayer>
  <objectgroup><object template="../objects/box.tx"/></objectgroup>
</map>`,
      'sets/art.tsx': '<tileset name="Art" tilewidth="16" tileheight="16"><image source=\'tiles&amp;more.png\'/></tileset>',
      'objects/box.tx': '<template><tileset source="../sets/art.tsx"/><object gid="1"/></template>',
      'maps/sky.png': 'png',
      'sets/tiles&more.png': 'png',
    };

    for (const [key, value] of Object.entries(files)) {
      const file = join(project, 'assets', key);

      mkdirSync(dirname(file), { recursive: true });
      writeFileSync(file, value);
    }

    const discovery = discoverAssets(resolveAssetConfig({ assets: { root: 'assets' } }, project));
    const dependencies = (key: string): readonly string[] | undefined => discovery.assets.find(asset => asset.key === key)?.dependencies;
    const keys = discovery.assets.map(asset => asset.key);

    expect(dependencies('maps/world.tmx')).toEqual(['maps/sky.png', 'objects/box.tx', 'sets/art.tsx']);
    expect(dependencies('sets/art.tsx')).toEqual(['sets/tiles&more.png']);
    expect(dependencies('objects/box.tx')).toEqual(['sets/art.tsx']);
    expect(keys).not.toContain('maps/ignored.png');
  } finally {
    rmSync(project, { recursive: true, force: true });
  }
});

test('discovers mixed-case suffixes while preserving dependency paths and typed analyzer input', () => {
  const project = mkdtempSync(join(tmpdir(), 'exopack-discovery-'));

  try {
    const assets = join(project, 'assets');
    mkdirSync(assets);
    writeFileSync(join(assets, 'Sky.PNG'), 'png');
    writeFileSync(join(assets, 'Hero.SPATIAL.JSON'), JSON.stringify({ materials: { sky: { texture: 'Sky.PNG' } } }));
    writeFileSync(join(assets, 'World.LDTK'), '\uFEFF{"defs":{"tilesets":[{"relPath":"Sky.PNG"}]}}');
    const config = resolveAssetConfig({ assets: { root: 'assets' } }, project);
    const discovery = discoverAssets(config, [
      {
        id: 'ldtkMap',
        extensions: ['ldtk'],
        runtime: { module: '@codexo/exojs-ldtk', name: 'LdtkMap' },
        analyze(context) {
          context.json();

          return { schema: { ref: 'object' } };
        },
      },
    ]);

    expect(discovery.assets.map(asset => [asset.key, asset.dependencies])).toEqual([
      ['Hero.SPATIAL.JSON', ['Sky.PNG']],
      ['Sky.PNG', []],
      ['World.LDTK', ['Sky.PNG']],
    ]);
    expect(discovery.assets[2]?.type).toBe('ldtkMap');
  } finally {
    rmSync(project, { recursive: true, force: true });
  }
});
