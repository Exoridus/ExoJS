// @vitest-environment node
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';

import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';

import { defineConfig, type ExoProjectConfig, loadProjectConfig, normalizeAssetKey, resolveAssetConfig } from '../src/assetConfig';
import { AssetPackFile } from '../src/AssetPackFile';
import { extractAssetPack } from '../src/assetPackTools';
import { AssetPipeline } from '../src/AssetPipeline';
import { type AssetProcessor, ktx2Arguments } from '../src/assetProcessors';

let work: string;
const pipelines: AssetPipeline[] = [];

beforeEach(() => {
  work = mkdtempSync(join(tmpdir(), 'exopack-pipeline-'));
});

afterEach(async () => {
  await Promise.all(pipelines.splice(0).map(pipeline => pipeline.close()));
  rmSync(work, { recursive: true, force: true });
});

const write = (path: string, value: string | Uint8Array | object): void => {
  const file = join(work, path);

  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, typeof value === 'string' || value instanceof Uint8Array ? value : JSON.stringify(value));
};

const pipeline = (
  config: ExoProjectConfig = defineConfig({ assets: { root: 'assets' } }),
  processors: readonly AssetProcessor[] = [],
): AssetPipeline => {
  const created = new AssetPipeline(config, { projectRoot: work, processors });

  pipelines.push(created);

  return created;
};

describe('canonical project configuration and discovery', () => {
  test('keeps build roots, logical prefixes, runtime types and inclusion independent', () => {
    write('art/characters/player.png', 'image');
    write('data/level.json', { enemies: [] });
    write('data/boot.js', 'globalThis.called = true;');
    write('data/unused.tmp', 'not included');

    const config = defineConfig({
      assets: {
        roots: [{ root: 'art' }, { root: 'data', prefix: 'data' }],
        exclude: '**/*.tmp',
        groups: [{ name: 'levels', include: 'data/**' }],
      },
    });
    const result = pipeline(config).discover();

    expect(result.assets.map(asset => [asset.key, asset.type, asset.group])).toEqual([
      ['characters/player.png', 'texture', 'base'],
      ['data/boot.js', 'binary', 'levels'],
      ['data/level.json', 'json', 'levels'],
    ]);
    expect((globalThis as Record<string, unknown>).called).toBeUndefined();
    expect(result.groups.map(group => group.name)).toEqual(['base', 'levels']);
  });

  test('detects missing/excluded dependencies across groups and rejects overlapping groups', () => {
    write('assets/maps/main.tmj', { tilesets: [{ source: '../shared/terrain.tsj' }] });
    write('assets/shared/terrain.tsj', { image: 'tiles.png' });
    write('assets/shared/tiles.png', 'texture');
    const config = defineConfig({
      assets: {
        root: 'assets',
        groups: [
          { name: 'region', include: 'maps/**' },
          { name: 'shared', include: 'shared/**' },
        ],
      },
    });

    expect(pipeline(config).discover().groups).toEqual([
      { name: 'region', optional: false, assets: ['maps/main.tmj'], dependencies: ['shared'] },
      { name: 'shared', optional: false, assets: ['shared/terrain.tsj', 'shared/tiles.png'], dependencies: [] },
    ]);
    expect(() => pipeline({ assets: { ...config.assets, exclude: '**/tiles.png' } }).discover()).toThrow('is excluded');
    expect(() =>
      pipeline({
        assets: {
          ...config.assets,
          groups: [
            { name: 'all', include: '**/*' },
            { name: 'maps', include: 'maps/**' },
          ],
        },
      }).discover(),
    ).toThrow('overlapping groups');
  });

  test('fails portable identity collisions, traversal, ambiguous configuration and symlinks', async () => {
    write('upper/Player.png', 'one');
    write('lower/player.png', 'two');
    expect(() => pipeline({ assets: { roots: [{ root: 'upper' }, { root: 'lower' }] } }).discover()).toThrow('identity collision');
    expect(normalizeAssetKey('cafe\u0301/face.png')).toBe('caf\u00E9/face.png');
    expect(() => normalizeAssetKey('../private.key')).toThrow('traversal');
    expect(() => normalizeAssetKey('C:/private.key')).toThrow('Invalid');
    expect(() => resolveAssetConfig({ assets: { root: 'a', roots: [{ root: 'b' }] } }, work)).toThrow('not both');
    write('exo.config.json', { assets: { root: 'assets' } });
    write('exopack.config.json', { assets: { root: 'assets' } });
    await expect(loadProjectConfig(work)).rejects.toThrow('Multiple project configurations');
    expect((await loadProjectConfig(work, 'exo.config.json')).projectRoot).toBe(work);
    write('assets/Player.png', 'one');
    symlinkSync(join(work, 'upper'), join(work, 'assets/linked'), 'junction');
    expect(() => pipeline().discover()).toThrow('Symbolic links');
  });
});

describe('incremental cooking', () => {
  test('caches independently, detects damaged blobs, and invalidates only relevant settings', async () => {
    write('assets/a.json', '{ "number": 1 }');
    write('assets/b.json', '{ "number": 2 }');
    write('assets/music.ogg', new Uint8Array([79, 103, 103, 83, 0]));
    const config = defineConfig({ assets: { root: 'assets', rules: [{ include: '*.json', processor: 'json' }] } });
    const first = pipeline(config);
    const cold = await first.cook();

    expect(cold.cacheMisses).toBe(3);
    expect(readFileSync(cold.assets[0]!.file, 'utf8')).toBe('{"number":1}');
    expect((await first.cook()).cacheHits).toBe(3);
    write('assets/a.json', '{ "number": 3 }');
    const changed = await first.cook();

    expect(changed).toMatchObject({ cacheHits: 2, cacheMisses: 1 });
    writeFileSync(changed.assets[1]!.file, 'poisoned bytes');
    expect(await first.cook()).toMatchObject({ cacheHits: 2, cacheMisses: 1 });

    const changedSettings = pipeline({
      assets: { ...config.assets, rules: [...config.assets.rules, { include: 'a.json', options: { revision: 2 } }] },
    });

    expect(await changedSettings.cook()).toMatchObject({ cacheHits: 2, cacheMisses: 1 });
    expect(readFileSync(changed.assets[2]!.file)).toEqual(Buffer.from([79, 103, 103, 83, 0]));
  });

  test('includes declared dependency hashes, preserves distinct same-byte identities and bounds concurrency', async () => {
    for (const name of ['a.bin', 'b.bin', 'c.bin', 'd.bin']) {
      write(`assets/${name}`, 'same');
    }

    write('assets/shared.txt', 'before');
    let active = 0;
    let peak = 0;
    const processor: AssetProcessor = {
      id: 'joined',
      version: '1',
      async process(context) {
        peak = Math.max(peak, ++active);
        const dependency = await context.readDependency('shared.txt');

        await new Promise(settle => setTimeout(settle, 5));
        active--;

        return { bytes: new TextEncoder().encode(`${context.key}:${new TextDecoder().decode(dependency)}`), format: 'txt', type: 'text' };
      },
    };
    const created = pipeline(
      {
        assets: {
          root: 'assets',
          concurrency: 2,
          rules: [{ include: '*.bin', processor: 'joined', type: 'text', dependencies: ['shared.txt'] }],
        },
      },
      [processor],
    );
    const first = await created.cook();

    expect(peak).toBe(2);
    expect(new Set(first.assets.slice(0, 4).map(asset => asset.contentHash)).size).toBe(4);
    expect((await created.cook()).cacheHits).toBe(5);
    write('assets/shared.txt', 'after');
    expect((await created.cook()).cacheMisses).toBe(5);
  });

  test('shares safe target outputs and fails processor reads exceeding the configured budget', async () => {
    write('assets/data.json', '{ "value": 10 }');
    const config = defineConfig({
      assets: { root: 'assets', rules: [{ include: '*.json', processor: 'json' }], targets: { desktop: {}, mobile: {} } },
    });
    const desktop = new AssetPipeline(config, { projectRoot: work, target: 'desktop' });
    const mobile = new AssetPipeline(config, { projectRoot: work, target: 'mobile' });

    pipelines.push(desktop, mobile);
    expect((await desktop.cook()).cacheMisses).toBe(1);
    expect((await mobile.cook()).cacheHits).toBe(1);
    await expect(pipeline({ assets: { ...config.assets, cache: false, maxSourceBytes: 4 } }).cook()).rejects.toThrow('maxSourceBytes');
  });

  test('preserves discovered resource types and generates descriptors for explicit rule types', async () => {
    write('assets/player.png', 'source');
    write('assets/theme.ogg', 'source');
    const invalid: AssetProcessor = {
      id: 'changes-resource',
      version: '1',
      process: () => ({ bytes: new Uint8Array([1]), format: 'bin', type: 'binary' }),
    };

    await expect(
      pipeline({ assets: { root: 'assets', rules: [{ include: '*.png', processor: invalid.id }] } }, [invalid]).cook(),
    ).rejects.toThrow('changed the logical resource type');
    const explicit = pipeline({
      assets: { root: 'assets', rules: [{ include: '*.ogg', type: 'music' }], types: { catalog: '.exo/catalog.ts' } },
    });

    explicit.generateTypes();
    expect(readFileSync(join(work, '.exo/assets.d.ts'), 'utf8')).toContain('typeof MusicAssetType');
    expect(readFileSync(join(work, 'assets/theme.d.ogg.ts'), 'utf8')).toContain('typeof MusicAssetType');
    expect(readFileSync(join(work, '.exo/catalog.ts'), 'utf8')).toContain('type: MusicAssetType');
    expect(explicit.discover().assets.find(asset => asset.key === 'theme.ogg')?.type).toBe('music');
    expect(() => pipeline({ assets: { root: 'assets', rules: [{ include: '*.ogg', type: 'unknown-resource' }] } }).generateTypes()).toThrow(
      'AssetImportFormat',
    );
  });
});

describe('complete packaging and definitions workflow', () => {
  test('publishes readable cooked groups, stable logical keys, actual extraction formats and patch reuse', async () => {
    write('assets/source.png', 'test representation');
    write('assets/shared.bin', new Uint8Array(20_000).fill(7));
    const custom: AssetProcessor = {
      id: 'fixture',
      version: '1',
      process: () => ({ bytes: new Uint8Array([1, 2, 3]), format: 'bin', type: 'binary' }),
    };
    const config = defineConfig({
      assets: {
        root: 'assets',
        pack: { layout: 'patch', compression: 'none', blockSize: 4096 },
        rules: [{ include: '*.png', processor: 'fixture', type: 'binary' }],
      },
    });
    const created = pipeline(config, [custom]);
    const first = await created.pack();
    const path = first.packs[0]!.path;
    const reader = new AssetPackFile(path);

    try {
      await reader.open();
      expect(reader.entry('source.png')).toMatchObject({ format: 'bin', type: 'binary' });
      expect(await reader.read('source.png')).toEqual(new Uint8Array([1, 2, 3]));
      expect(await reader.read('shared.bin', { offset: 4090, length: 20 })).toEqual(new Uint8Array(20).fill(7));
    } finally {
      await reader.close();
    }

    expect((await extractAssetPack(path, join(work, 'extracted'), { keys: ['source.png'] })).files).toContain('source.bin');
    write('assets/new.txt', 'addition');
    const second = await created.pack();

    expect(second.packs[0]!.reusedBlocks).toBeGreaterThan(0);
    expect(second.packs[0]!.writtenBlocks).toBe(1);
    expect(existsPath(path)).toBe(true);
    expect(JSON.parse(readFileSync(second.manifestPath, 'utf8'))).toEqual(second.manifest);
    expect(first.packs[0]!.path).not.toBe(second.packs[0]!.path);
  });

  test('keeps the previous deployment manifest if a later build fails', async () => {
    write('assets/a.json', '{ "valid": true }');
    const config = defineConfig({ assets: { root: 'assets', rules: [{ include: '*.json', processor: 'json' }] } });
    const created = pipeline(config);
    const first = await created.pack();
    const published = readFileSync(first.manifestPath);

    write('assets/a.json', '{broken');
    await expect(created.pack()).rejects.toThrow();
    expect(readFileSync(first.manifestPath)).toEqual(published);
  });

  test('types are deterministic, read-only in check mode, and follow deletions without cooking', async () => {
    write('assets/player.png', 'source');
    write('assets/theme.ogg', 'source');
    const created = pipeline({ assets: { root: 'assets', types: { strict: true, catalog: '.exo/catalog.ts' } } });
    const result = created.generateTypes();
    const path = join(work, '.exo/assets.d.ts');
    const mtime = statSync(path).mtimeMs;

    expect(result.changed).toContain('.exo/assets.d.ts');
    expect(readFileSync(path, 'utf8')).toContain('strictPaths: true');
    expect(readFileSync(join(work, '.exo/catalog.ts'), 'utf8')).toContain('Object.freeze');
    expect(created.generateTypes()).toMatchObject({ changed: [], removed: [], stale: false });
    expect(statSync(path).mtimeMs).toBe(mtime);
    write('assets/new.png', 'another');
    const old = readFileSync(path);

    expect(created.generateTypes({ check: true }).stale).toBe(true);
    expect(readFileSync(path)).toEqual(old);
    rmSync(join(work, 'assets/theme.ogg'));
    const next = created.generateTypes();

    expect(next.removed).toContain('assets/theme.d.ogg.ts');
    expect(readFileSync(path, 'utf8')).not.toContain('theme.ogg');
    expect(existsPath(join(work, '.exo/cache'))).toBe(false);
  });

  test('watches additions and removals, serializing updates without a generated-file loop', async () => {
    write('assets/first.png', 'source');
    const created = pipeline();
    const onResult = vi.fn();
    const onError = vi.fn();
    const watcher = await created.watch({ debounceMs: 10, onResult, onError });

    try {
      write('assets/second.png', 'source');
      await vi.waitFor(() => expect(readFileSync(join(work, '.exo/assets.d.ts'), 'utf8')).toContain('second.png'));
      rmSync(join(work, 'assets/first.png'));
      await vi.waitFor(() => expect(readFileSync(join(work, '.exo/assets.d.ts'), 'utf8')).not.toContain('first.png'));
      expect(onError).not.toHaveBeenCalled();
      expect(onResult.mock.calls.length).toBeLessThan(8);
    } finally {
      watcher.close();
    }
  });
});

test('KTX command settings preserve pixel art and normal-map semantics without hidden conversion', () => {
  const pixel = ktx2Arguments({ usage: 'pixel-art' }, 6, '/source.png', '/out.ktx2');
  const normal = ktx2Arguments({ usage: 'normal' }, 2, '/normal.png', '/out.ktx2');

  expect(pixel).not.toContain('--encode');
  expect(pixel).not.toContain('--generate-mipmap');
  expect(pixel).toContain('R8G8B8A8_SRGB');
  expect(normal).toContain('linear');
  expect(normal).not.toContain('--normal-mode');
  expect(normal).toContain('--uastc-quality');
  expect(() => ktx2Arguments({ usage: 'pixel-art', codec: 'etc1s' }, 6, 'a', 'b')).toThrow('preserves pixels');
  expect(() => ktx2Arguments({ usage: 'normal', colorSpace: 'srgb' }, 2, 'a', 'b')).toThrow('linear');
  expect(() => ktx2Arguments({ shell: 'untrusted' }, 6, 'a', 'b')).toThrow('Unknown');
});

const existsPath = (path: string): boolean => {
  try {
    return statSync(path).isFile() || readdirSync(path).length >= 0;
  } catch {
    return false;
  }
};
