// @vitest-environment node
import { createHash, randomBytes, webcrypto } from 'node:crypto';
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';

import { MeshoptEncoder } from 'meshoptimizer/encoder';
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
  test('JSON cooking preserves numeric values and original quoted tokens', async () => {
    const source =
      ' \t{ "negativeZero" : -0, "large" : 1e400, "exact" : 9007199254740993, "escape" : "\\u0020", "quoted" : "  \\"value\\" \\\\  ", "utf8" : "café" }\r\n';
    const expected =
      '{"negativeZero":-0,"large":1e400,"exact":9007199254740993,"escape":"\\u0020","quoted":"  \\"value\\" \\\\  ","utf8":"café"}';
    write('assets/data.json', source);
    const created = pipeline({ assets: { root: 'assets', rules: [{ include: '*.json', processor: 'json' }] } });
    const cooked = await created.cook();
    const result = readFileSync(cooked.assets[0]!.file, 'utf8');

    expect(result).toBe(expected);
    expect(JSON.parse(result)).toEqual(JSON.parse(source));
    expect(Object.is((JSON.parse(result) as { negativeZero: number }).negativeZero, -0)).toBe(true);
    expect(readFileSync(join(work, 'assets/data.json'), 'utf8')).toBe(source);
    expect(await created.cook()).toMatchObject({ cacheHits: 1, cacheMisses: 0 });
  });

  test.each([
    ['syntax', new TextEncoder().encode('{ broken }')],
    ['UTF-8', new Uint8Array([0x22, 0xff, 0x22])],
  ])('JSON cooking rejects invalid %s before publishing cooked content', async (_kind, bytes) => {
    write('assets/data.json', bytes);
    const created = pipeline({ assets: { root: 'assets', rules: [{ include: '*.json', processor: 'json' }] } });

    await expect(created.cook()).rejects.toThrow();
  });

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
  test('keeps immutable artifact paths distinct across signing transitions and key rotation', async () => {
    write('assets/content.bin', 'content remains unchanged');
    const config = defineConfig({ assets: { root: 'assets', types: false, pack: { compression: 'none' } } });
    const first = await pipeline(config).pack();
    const firstBytes = readFileSync(first.packs[0]!.path);
    const signingKeys = (await Promise.all([
      webcrypto.subtle.generateKey('Ed25519', false, ['sign', 'verify']),
      webcrypto.subtle.generateKey('Ed25519', false, ['sign', 'verify']),
    ])) as webcrypto.CryptoKeyPair[];
    const trustedKeys = new Map(signingKeys.map((keys, index) => [`release-${index}`, keys.publicKey]));
    const signedPipelines = signingKeys.map((keys, index) => {
      const created = new AssetPipeline(config, {
        projectRoot: work,
        packOptions: { signing: { keyId: `release-${index}`, key: keys.privateKey }, verification: { trustedKeys } },
      });

      pipelines.push(created);

      return created;
    });
    const signed = await signedPipelines[0]!.pack();
    const signedBytes = readFileSync(signed.packs[0]!.path);
    const rotated = await signedPipelines[1]!.pack();
    const builds = [first, signed, rotated];

    expect(new Set(builds.map(build => build.manifest.packs[0]!.indexHash)).size).toBe(1);
    expect(new Set(builds.map(build => build.packs[0]!.path)).size).toBe(3);
    expect(signed.packs[0]!.byteLength).toBe(rotated.packs[0]!.byteLength);
    expect(readFileSync(first.packs[0]!.path)).toEqual(firstBytes);
    expect(readFileSync(signed.packs[0]!.path)).toEqual(signedBytes);

    for (const [index, build] of builds.entries()) {
      const bytes = readFileSync(build.packs[0]!.path);
      const fileHash = createHash('sha256').update(bytes).digest('hex');

      expect(build.manifest.packs[0]).toMatchObject({ fileHash, path: `base.${fileHash}.exopack` });
      const keys = signingKeys[index - 1];
      const reader = new AssetPackFile(build.packs[0]!.path, keys === undefined ? {} : { trustedKeys, requireSignature: true });

      try {
        await reader.open();
        expect(new TextDecoder().decode(await reader.read('content.bin'))).toBe('content remains unchanged');
      } finally {
        await reader.close();
      }
    }

    expect((await signedPipelines[1]!.pack()).packs[0]!.path).toBe(rotated.packs[0]!.path);
  });

  test('compact builds reuse protected ciphertext and reject implicit protection removal before activation', async () => {
    write('assets/content.bin', 'protected content remains unchanged');
    const config = defineConfig({ assets: { root: 'assets', types: false, pack: { compression: 'none' } } });
    const keys = (await webcrypto.subtle.generateKey('Ed25519', false, ['sign', 'verify'])) as webcrypto.CryptoKeyPair;
    const rawKey = randomBytes(32);
    const key = await webcrypto.subtle.importKey('raw', rawKey, 'AES-GCM', false, ['decrypt']);
    const verification = {
      trustedKeys: new Map([['release', keys.publicKey]]),
      keyProvider: () => Promise.resolve(key),
    };
    let counter = 0;
    // Test-only sequence: this newly generated key is never persisted or reused elsewhere.
    const next = vi.fn(async () => {
      const nonce = new Uint8Array(12);

      new DataView(nonce.buffer).setUint32(8, ++counter);

      return nonce;
    });
    const encryption = { keyId: 'payload', key: rawKey, nonces: { next } };
    const signing = { keyId: 'release', key: keys.privateKey };
    const protectedPipeline = new AssetPipeline(config, { projectRoot: work, packOptions: { encryption, signing, verification } });

    pipelines.push(protectedPipeline);
    const first = await protectedPipeline.pack();
    const firstBytes = readFileSync(first.packs[0]!.path);
    const firstNonceCalls = next.mock.calls.length;
    const repeated = await protectedPipeline.pack();

    expect(firstNonceCalls).toBeGreaterThan(0);
    expect(next.mock.calls.length).toBe(firstNonceCalls);
    expect(repeated.packs[0]!.reusedBlocks).toBe(first.packs[0]!.writtenBlocks);
    expect(repeated.packs[0]!.writtenBlocks).toBe(0);
    expect(repeated.packs[0]!.path).toBe(first.packs[0]!.path);
    expect(readFileSync(first.packs[0]!.path)).toEqual(firstBytes);
    const reader = new AssetPackFile(repeated.packs[0]!.path, verification);

    try {
      await reader.open();
      expect(new TextDecoder().decode(await reader.read('content.bin'))).toBe('protected content remains unchanged');
    } finally {
      await reader.close();
    }

    const active = readFileSync(first.manifestPath);

    for (const packOptions of [{ signing, verification }, { encryption, verification }, { verification }]) {
      const unprotected = new AssetPipeline(config, { projectRoot: work, packOptions });

      pipelines.push(unprotected);
      await expect(unprotected.pack()).rejects.toThrow('cannot silently remove signing or encryption');
      expect(readFileSync(first.manifestPath)).toEqual(active);
      expect(readFileSync(first.packs[0]!.path)).toEqual(firstBytes);
    }
  });

  test('publishes readable cooked groups, stable logical keys, actual extraction formats and patch reuse', async () => {
    write('assets/source.png', 'test representation');
    write('assets/legal/LICENSE', 'extensionless binary content');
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
      expect(reader.entry('legal/LICENSE')).toMatchObject({ format: 'bin', type: 'binary' });
      expect(new TextDecoder().decode(await reader.read('legal/LICENSE'))).toBe('extensionless binary content');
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

  test('refuses to reuse or replace another target deployment in the same output directory', async () => {
    write('assets/content.bin', 'one source');
    const config = defineConfig({
      assets: { root: 'assets', types: false, targets: { desktop: { output: 'shared' }, mobile: { output: 'shared' } } },
    });
    const desktop = new AssetPipeline(config, { projectRoot: work, target: 'desktop' });
    const mobile = new AssetPipeline(config, { projectRoot: work, target: 'mobile' });

    pipelines.push(desktop, mobile);
    const first = await desktop.pack();
    const published = readFileSync(first.manifestPath);

    await expect(mobile.pack()).rejects.toThrow('previous deployment target does not match');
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

  test('watches authored asset names containing .d. while ignoring generated declarations', async () => {
    write('assets/first.d.png', 'source');
    const created = pipeline();
    const onResult = vi.fn();
    const onError = vi.fn();
    const watcher = await created.watch({ debounceMs: 10, onResult, onError });
    const definitions = join(work, '.exo/assets.d.ts');

    try {
      await new Promise(settle => setTimeout(settle, 100));
      expect(onResult).toHaveBeenCalledTimes(1);
      write('assets/second.d.png', 'source');
      await vi.waitFor(() => expect(readFileSync(definitions, 'utf8')).toContain('second.d.png'));
      rmSync(join(work, 'assets/first.d.png'));
      await vi.waitFor(() => expect(readFileSync(definitions, 'utf8')).not.toContain('first.d.png'));
      const completed = onResult.mock.calls.length;

      write('assets/second.d.png', 'changed source');
      await vi.waitFor(() => expect(onResult.mock.calls.length).toBeGreaterThan(completed));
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

describe('semantic asset cooking', () => {
  test.each(['data', 'msdf', 'sdf', 'alpha-mask'])('preserves %s values in the runtime RGBA8 profile', usage => {
    const args = ktx2Arguments({ usage }, 2, 'original', 'result');
    expect(args).toContain('R8G8B8A8_UNORM');
    expect(args).toContain('none');
    expect(args).not.toContain('--generate-mipmap');
    expect(() => ktx2Arguments({ usage, codec: 'uastc' }, 2, 'a', 'b')).toThrow('preserves pixels');
    expect(() => ktx2Arguments({ usage, zstd: 2 }, 2, 'a', 'b')).toThrow('UASTC');
  });
  test('keeps normal channels and prevents accidental alpha loss', () => {
    expect(ktx2Arguments({ usage: 'normal', mipmaps: true }, 2, 'a', 'b')).toContain('--normalize');
    expect(() => ktx2Arguments({ usage: 'normal', mipmaps: true }, 6, 'a', 'b')).toThrow('alpha');
    expect(() => ktx2Arguments({ usage: 'transparent', mipmaps: true }, 6, 'a', 'b')).toThrow('alpha');
    expect(() => ktx2Arguments({ usage: 'orm', colorSpace: 'srgb' }, 2, 'a', 'b')).toThrow('linear');
  });
  const modelFile = (name: string): Buffer => readFileSync(join(import.meta.dirname, '../../../examples/assets/models', name));
  const config = { assets: { types: false, rules: [{ include: ['*.gltf', '*.glb'], processor: 'gltf', options: { meshopt: true } }] } };
  test.each([
    [{}, 'attributes'],
    [{ TRANSLATION: 3 }, 'attributes.TRANSLATION'],
    [{ ROTATION: 1 }, 'attributes.ROTATION'],
    [{ TRANSLATION: 1, SCALE: 2 }, 'attributes.SCALE'],
    [{ COLOR: 1 }, 'attributes.COLOR'],
  ] as const)('rejects invalid GPU instancing attributes %j before publishing', async (attributes, field) => {
    const source = JSON.parse(modelFile('Triangle.gltf').toString()) as { accessors: object[] };
    const extension = 'EXT_mesh_gpu_instancing';
    write('assets/Triangle.bin', modelFile('Triangle.bin'));
    write('assets/instances.gltf', {
      ...source,
      extensionsUsed: [extension],
      nodes: [{ mesh: 0, extensions: { [extension]: { attributes } } }],
      accessors: [...source.accessors, { bufferView: 1, componentType: 5126, count: 2, type: 'VEC3' }],
    });
    await expect(pipeline(config).pack()).rejects.toThrow(`instances.gltf nodes[0].extensions.${extension}.${field}`);
  });

  test('refuses required instancing on a mesh instead of a node', async () => {
    const source = JSON.parse(modelFile('Triangle.gltf').toString()) as { meshes: object[] };
    const extension = 'EXT_mesh_gpu_instancing';
    write('assets/Triangle.bin', modelFile('Triangle.bin'));
    write('assets/mesh.gltf', {
      ...source,
      extensionsUsed: [extension],
      extensionsRequired: [extension],
      meshes: [{ ...source.meshes[0], extensions: { [extension]: { attributes: { TRANSLATION: 1 } } } }],
    });
    await expect(pipeline(config).pack()).rejects.toThrow(`mesh.gltf meshes[0].extensions.${extension}`);
  });

  test('charges morph copies alongside ordinary meshes but counts a rigid batch only once', async () => {
    const source = JSON.parse(modelFile('Triangle.gltf').toString()) as { meshes: Array<{ primitives: object[] }>; accessors: object[] };
    const extension = 'EXT_mesh_gpu_instancing';
    const project = pipeline(config);
    write('assets/Triangle.bin', modelFile('Triangle.bin'));
    const scene = (morph: boolean): void =>
      write('assets/instances.gltf', {
        ...source,
        extensionsUsed: [extension],
        nodes: [{ mesh: 0, extensions: { [extension]: { attributes: { TRANSLATION: 2 } } } }, { mesh: 0 }],
        meshes: morph ? [{ primitives: [{ ...source.meshes[0]!.primitives[0], targets: [{ POSITION: 1 }] }] }] : source.meshes,
        accessors: [...source.accessors, { componentType: 5126, count: 16384, type: 'VEC3' }],
      });
    scene(false);
    await expect(project.cook()).resolves.toBeDefined();
    scene(true);
    await expect(project.pack()).rejects.toThrow('expanded instance primitive count exceeds 16384');
  });

  test('bounds implicit instance transforms across nodes before reading values', async () => {
    const source = JSON.parse(modelFile('Triangle.gltf').toString()) as { accessors: object[] };
    const extension = 'EXT_mesh_gpu_instancing';
    const node = { mesh: 0, extensions: { [extension]: { attributes: { TRANSLATION: 2 } } } };
    write('assets/Triangle.bin', modelFile('Triangle.bin'));
    write('assets/instances.gltf', {
      ...source,
      extensionsUsed: [extension],
      nodes: [node, node],
      accessors: [...source.accessors, { componentType: 5126, count: 500000, type: 'VEC3' }],
    });
    await expect(pipeline(config).cook()).rejects.toThrow('instance count exceeds the runtime decode budget');
  });

  test.each(['plain', 'interleaved', 'sparse', 'meshopt', 'byte', 'short'] as const)(
    'checks decoded %s GPU instance rotations',
    async layout => {
      const source = JSON.parse(modelFile('Triangle.gltf').toString()) as { accessors: object[]; bufferViews: object[]; buffers: object[] };
      const extension = 'EXT_mesh_gpu_instancing';
      const codec = 'EXT_meshopt_compression';
      const project = pipeline(config);
      write('assets/Triangle.bin', modelFile('Triangle.bin'));
      await MeshoptEncoder.ready;

      const scene = (valid: boolean): void => {
        const w = valid ? 1 : 0;
        const attributes = { ROTATION: 2 };
        const accessor = { componentType: 5126, count: 2, type: 'VEC4', bufferView: 2 };
        let payload = Buffer.from(new Float32Array([0, 0, 0, 1, 0, 0, 0, w]).buffer);
        const views: object[] = [{ buffer: 1, byteLength: payload.length }];
        const fallback: object[] = [];

        if (layout === 'byte' || layout === 'short') {
          // Signed bytes tolerate 1/127 of quantization error. Signed shorts use the float tolerance.
          const components =
            layout === 'byte'
              ? new Int8Array([0, 0, 0, -128, 0, 0, 0, valid ? 126 : 125])
              : new Int16Array([0, 0, 0, -32768, 0, 0, 0, valid ? 32767 : 32600]);
          payload = Buffer.from(components.buffer);
          views[0] = { buffer: 1, byteLength: payload.length };
          Object.assign(accessor, { componentType: layout === 'byte' ? 5120 : 5122, normalized: true });
        } else if (layout === 'interleaved') {
          payload = Buffer.from(new Float32Array([8, 0, 0, 0, 1, 9, 0, 0, 0, w]).buffer);
          views[0] = { buffer: 1, byteLength: payload.length, byteStride: 20 };
          Object.assign(accessor, { byteOffset: 4 });
        } else if (layout === 'sparse') {
          // The second element is zero in the base and replaced by a tightly packed sparse value.
          payload = Buffer.from(new Float32Array([0, 0, 0, 1, 0, 0, 0, 0, 0, 0, 0, 0, w]).buffer);
          payload[33] = 1;
          views.push({ buffer: 1, byteOffset: 32, byteLength: 4 }, { buffer: 1, byteOffset: 36, byteLength: 16 });
          Object.assign(accessor, {
            sparse: { count: 1, indices: { bufferView: 3, byteOffset: 1, componentType: 5121 }, values: { bufferView: 4 } },
          });
        } else if (layout === 'meshopt') {
          payload = Buffer.from(MeshoptEncoder.encodeGltfBuffer(payload, 2, 16, 'ATTRIBUTES'));
          views[0] = {
            buffer: 2,
            byteLength: 32,
            extensions: { [codec]: { buffer: 1, byteLength: payload.length, byteStride: 16, count: 2, mode: 'ATTRIBUTES' } },
          };
          fallback.push({ byteLength: 32, extensions: { [codec]: { fallback: true } } });
        }

        write('assets/instances.bin', payload);
        write('assets/instances.gltf', {
          ...source,
          extensionsUsed: layout === 'meshopt' ? [extension, codec] : [extension],
          extensionsRequired: layout === 'meshopt' ? [extension, codec] : [extension],
          nodes: [{ mesh: 0, extensions: { [extension]: { attributes } } }],
          buffers: [...source.buffers, { uri: 'instances.bin', byteLength: payload.length }, ...fallback],
          bufferViews: [...source.bufferViews, ...views],
          accessors: [...source.accessors, accessor],
        });
      };

      scene(true);
      await expect(project.cook()).resolves.toBeDefined();
      scene(false);
      await expect(project.pack()).rejects.toThrow('attributes.ROTATION[1]: rotation must be a unit quaternion');
    },
  );

  test.each([
    [{ type: 'directional', range: 2 }, 'range'],
    [{ type: 'point', range: 1e-49 }, 'range'],
    [{ type: 'point', intensity: 1e39 }, 'intensity'],
    [{ type: 'point', spot: {} }, 'spot'],
    [{ type: 'area' }, 'type'],
  ] as const)('rejects invalid punctual light %j before publishing', async (light, field) => {
    const extension = 'KHR_lights_punctual';
    write('assets/light.gltf', {
      asset: { version: '2.0' },
      extensionsUsed: [extension],
      extensions: { [extension]: { lights: [light] } },
      nodes: [{ extensions: { [extension]: { light: 0 } } }],
    });
    await expect(pipeline(config).pack()).rejects.toThrow(`light.gltf extensions.${extension}.lights[0].${field}`);
  });

  test.each(['KHR_lights_punctual', 'KHR_materials_variants'])('requires the root table for %s', async extension => {
    write('assets/missing.gltf', { asset: { version: '2.0' }, extensionsUsed: [extension] });
    await expect(pipeline(config).cook()).rejects.toThrow(`missing.gltf extensions.${extension}`);
  });

  test('cooks a light-only scene as GLB without synthesizing an empty BIN chunk', async () => {
    const extension = 'KHR_lights_punctual';
    const scene = {
      asset: { version: '2.0' },
      extensionsUsed: [extension],
      extensions: { [extension]: { lights: [{ type: 'directional' }] } },
      nodes: [{ extensions: { [extension]: { light: 0 } } }],
      scenes: [{ nodes: [0] }],
      scene: 0,
    };
    write('assets/sun.gltf', scene);
    const glb = readFileSync((await pipeline(config).cook()).assets[0]!.file);
    expect(glb.length).toBe(20 + glb.readUInt32LE(12));
    expect(JSON.parse(glb.toString('utf8', 20))).toEqual(scene);
  });

  test('preserves required material extensions, independent map roles and HDR factors through meshopt cooking', async () => {
    const source = JSON.parse(modelFile('BoxTextured.gltf').toString()) as { materials: Array<Record<string, unknown>> };
    const extensions = {
      KHR_materials_ior: { ior: 1.9 },
      KHR_materials_transmission: { transmissionFactor: 0.75, transmissionTexture: { index: 0 } },
      KHR_materials_volume: {
        thicknessFactor: 1.8,
        thicknessTexture: { index: 0 },
        attenuationDistance: 2,
        attenuationColor: [1, 0.2, 0.5],
      },
      KHR_materials_emissive_strength: { emissiveStrength: 8 },
      KHR_materials_specular: { specularFactor: 0.5, specularTexture: { index: 0 }, specularColorTexture: { index: 0 } },
      KHR_materials_clearcoat: {
        clearcoatFactor: 1,
        clearcoatRoughnessFactor: 0.4,
        clearcoatTexture: { index: 0 },
        clearcoatRoughnessTexture: { index: 0 },
        clearcoatNormalTexture: { index: 0, scale: 0.5 },
      },
    };
    source.materials[0]!.extensions = extensions;
    source.materials[0]!.normalTexture = { index: 0 };
    source.materials[0]!.emissiveFactor = [1, 0.5, 0.25];
    const keys = Object.keys(extensions);
    write('assets/box.gltf', { ...source, extensionsUsed: keys, extensionsRequired: keys });
    write('assets/BoxTextured0.bin', modelFile('BoxTextured0.bin'));
    write('assets/CesiumLogoFlat.png', modelFile('CesiumLogoFlat.png'));
    const box = (await pipeline(config).cook()).assets.find(a => a.key === 'box.gltf')!;
    const glb = readFileSync(box.file);
    const output = JSON.parse(glb.toString('utf8', 20, 20 + glb.readUInt32LE(12))) as {
      materials: Array<Record<string, unknown>>;
      extensionsRequired: string[];
    };
    expect(output.materials[0]!.extensions).toEqual(extensions);
    expect(output.extensionsRequired).toEqual(expect.arrayContaining(keys));
  });
  test('validates, preserves graph and extras, compresses identical accessor bytes and reloads cached analysis', async () => {
    const original = modelFile('wayfarer.glb');
    write('assets/hero.glb', original);
    const project = pipeline(config);
    const cold = await project.cook();
    const asset = cold.assets[0]!;
    const output = readFileSync(asset.file);
    const json = (data: Buffer): Record<string, unknown> =>
      JSON.parse(data.toString('utf8', 20, 20 + data.readUInt32LE(12))) as Record<string, unknown>;
    const before = json(original);
    const after = json(output);

    for (const key of ['nodes', 'scenes', 'skins', 'animations', 'meshes', 'materials', 'accessors']) {
      expect(after[key]).toEqual(before[key]);
    }

    expect(after.extensionsRequired).toContain('EXT_meshopt_compression');
    expect(output.length).toBeLessThan(original.length);
    expect(asset.details.analysis?.cooked.triangles).toBe(8886);
    expect((await project.cook()).assets[0]?.details).toMatchObject({ cacheHit: true, analysis: asset.details.analysis });
    expect(readFileSync(join(work, 'assets/hero.glb')).equals(original)).toBe(true);
    write('assets/reload.glb', output);
    expect((await project.cook()).assets[1]?.contentHash).toBe(asset.contentHash);
  });
  test('resolves escaped external buffers and images identically in discovery, validation and GLB recook', async () => {
    const source = modelFile('BoxTextured.gltf')
      .toString()
      .replace('BoxTextured0.bin', 'W%C3%BCrfel%201.bin')
      .replace('CesiumLogoFlat.png', 'Logo%202.png');
    write('assets/box.gltf', source);
    write('assets/Würfel 1.bin', modelFile('BoxTextured0.bin'));
    write('assets/Logo 2.png', modelFile('CesiumLogoFlat.png'));
    const project = pipeline(config);
    const box = project.discover().assets.find(a => a.key === 'box.gltf')!;
    expect(box.dependencies).toEqual(['Logo 2.png', 'Würfel 1.bin']);
    const cooked = (await project.cook()).assets.find(a => a.key === box.key)!;
    write('assets/reload.glb', readFileSync(cooked.file));
    expect((await project.cook()).assets.find(a => a.key === 'reload.glb')?.contentHash).toBe(cooked.contentHash);
  });

  test.each(['%2e%2e/mesh.bin', 'dir%2fmesh.bin', '%5cmesh.bin', 'bad%ZZ.bin'])('rejects ambiguous local glTF URI %s', uri => {
    write('assets/mesh.gltf', modelFile('Triangle.gltf').toString().replace('Triangle.bin', uri));
    expect(() => pipeline(config).discover()).toThrow('mesh.gltf buffers[0].uri');
  });

  test('rejects point topology and EXT streams with a KHR bitstream header', async () => {
    const source = JSON.parse(modelFile('Triangle.gltf').toString()) as { meshes: Array<{ primitives: Array<{ mode: number }> }> };
    source.meshes[0]!.primitives[0]!.mode = 0;
    write('assets/Triangle.gltf', source);
    write('assets/Triangle.bin', modelFile('Triangle.bin'));
    const project = pipeline(config);
    await expect(project.cook()).rejects.toThrow('triangle');
    write('assets/Triangle.gltf', modelFile('Triangle.gltf'));
    write('assets/hero.glb', modelFile('wayfarer.glb'));
    const hero = (await project.cook()).assets.find(asset => asset.key === 'hero.glb')!;
    const glb = readFileSync(hero.file);
    const end = 20 + glb.readUInt32LE(12);
    const model = JSON.parse(glb.toString('utf8', 20, end)) as {
      bufferViews: Array<{ extensions?: { EXT_meshopt_compression?: { mode: string; byteOffset: number } } }>;
    };
    const stream = model.bufferViews.map(view => view.extensions?.EXT_meshopt_compression).find(view => view?.mode === 'ATTRIBUTES')!;
    glb[end + 8 + stream.byteOffset] = 0xa1;
    write('assets/hero.glb', glb);
    await expect(project.cook()).rejects.toThrow('bitstream');
  });

  test('preserves a packed sRGB Basis specular tint and weight without treating alpha as RGB data', async () => {
    const source = JSON.parse(modelFile('BoxTextured.gltf').toString()) as object;
    const basis = 'KHR_texture_basisu';
    const specular = 'KHR_materials_specular';
    write('assets/box.gltf', {
      ...source,
      extensionsUsed: [basis, specular],
      extensionsRequired: [basis],
      images: [{ uri: 'spec.ktx2' }],
      textures: [{ extensions: { [basis]: { source: 0 } } }],
      materials: [{ extensions: { [specular]: { specularTexture: { index: 0 }, specularColorTexture: { index: 0 } } } }],
    });
    write('assets/BoxTextured0.bin', modelFile('BoxTextured0.bin'));
    write('assets/spec.ktx2', readFileSync(join(import.meta.dirname, '../../../test/fixtures/basis/etc1s-alpha-srgb.ktx2')));
    const cooked = await pipeline(config).cook();
    expect(cooked.assets.find(asset => asset.key === 'box.gltf')?.details.analysis?.cooked.extensions).toContain(specular);
  });

  test('checks existing Basis against all material slots and counts authored mips', async () => {
    const source = JSON.parse(modelFile('BoxTextured.gltf').toString()) as { materials: Array<Record<string, unknown>> };
    const key = 'KHR_texture_basisu';
    const model = {
      ...source,
      extensionsUsed: [key],
      extensionsRequired: [key],
      images: [{ uri: 'color.ktx2' }],
      textures: [{ extensions: { [key]: { source: 0 } } }],
    };
    write('assets/box.gltf', model);
    write('assets/BoxTextured0.bin', modelFile('BoxTextured0.bin'));
    write('assets/color.ktx2', readFileSync(join(import.meta.dirname, '../../../test/fixtures/basis/etc1s-opaque-srgb.ktx2')));
    const project = pipeline(config);
    const box = (await project.cook()).assets.find(asset => asset.key === 'box.gltf')!;
    expect(box.details.analysis?.cooked.estimatedGpuBytes).toBeGreaterThan(840);
    source.materials[0]!.normalTexture = { index: 0 };
    write('assets/box.gltf', model);
    await expect(project.cook()).rejects.toThrow('conflicting color');
    delete source.materials[0]!.pbrMetallicRoughness;
    write('assets/box.gltf', model);
    await expect(project.cook()).rejects.toThrow('material role');
  });

  test('invalidates GLB and glTF recipes on a shared external edit and reports incompatible image roles', async () => {
    const source = JSON.parse(modelFile('BoxTextured.gltf').toString()) as { materials: Array<Record<string, unknown>> };
    source.materials[0]!.occlusionTexture = { index: 0 };
    write('assets/box.gltf', source);
    write('assets/BoxTextured0.bin', modelFile('BoxTextured0.bin'));
    write('assets/CesiumLogoFlat.png', modelFile('CesiumLogoFlat.png'));
    const project = pipeline(config);
    const first = (await project.cook()).assets.find(a => a.key === 'box.gltf')!;
    expect(first.details.analysis?.diagnostics.join()).toContain('conflicting roles');
    write('assets/copy.glb', readFileSync(first.file));
    await project.cook();
    write('assets/CesiumLogoFlat.png', readFileSync(join(import.meta.dirname, '../../../test/fixtures/color-external/source.png')));
    expect((await project.cook()).cacheMisses).toBe(3);
    await expect(pipeline({ assets: { ...config.assets, budgets: { triangles: 1 } } }).pack()).rejects.toThrow('triangles');
  });
  test.each([false, true])('identifies material loss before repacking (required=%s)', async required => {
    const extension = 'KHR_materials_sheen';
    write('assets/coat.gltf', {
      asset: { version: '2.0' },
      extensionsUsed: [extension],
      ...(required && { extensionsRequired: [extension] }),
      materials: [{ name: 'Cloth', extensions: { [extension]: { sheenColorFactor: [1, 0, 0] } } }],
    });
    const kind = required ? 'required' : 'optional';
    await expect(pipeline(config).cook()).rejects.toThrow(`coat.gltf materials[0].extensions.${extension} ("Cloth"): ${extension} ${kind}`);
  });

  test('requires real PNG or JPEG bytes for the core fallback of an optional Basis texture', async () => {
    const source = JSON.parse(modelFile('BoxTextured.gltf').toString()) as object;
    const key = 'KHR_texture_basisu';
    write('assets/box.gltf', {
      ...source,
      extensionsUsed: [key],
      images: [{ uri: 'fallback.png' }, { uri: 'color.ktx2' }],
      textures: [{ source: 0, extensions: { [key]: { source: 1 } } }],
    });
    write('assets/BoxTextured0.bin', modelFile('BoxTextured0.bin'));
    const basis = readFileSync(join(import.meta.dirname, '../../../test/fixtures/basis/etc1s-opaque-srgb.ktx2'));
    write('assets/color.ktx2', basis);
    write('assets/fallback.png', basis);
    const project = pipeline(config);
    await expect(project.cook()).rejects.toThrow('textures[0].source: provide a PNG/JPEG fallback');
    write('assets/fallback.png', modelFile('CesiumLogoFlat.png'));
    await expect(project.cook()).resolves.toBeDefined();
  });

  test('rejects optional Basis without a core fallback and explains the experimental gate', async () => {
    const key = 'KHR_texture_basisu';
    write('assets/missing.gltf', {
      asset: { version: '2.0' },
      extensionsUsed: [key],
      images: [{ uri: 'color.ktx2' }],
      textures: [{ extensions: { [key]: { source: 0 } } }],
    });
    write('assets/color.ktx2', readFileSync(join(import.meta.dirname, '../../../test/fixtures/basis/etc1s-opaque-srgb.ktx2')));
    await expect(pipeline(config).cook()).rejects.toThrow('textures[0].source: provide a PNG/JPEG fallback');
    write('assets/missing.gltf', { asset: { version: '2.0' }, extensionsUsed: ['EXT_texture_avif'] });
    await expect(pipeline(config).cook()).rejects.toThrow('EXT_texture_avif requires experimental: true');
  });

  test('rejects invalid meshes and unsupported extensions before publication', async () => {
    write('assets/bad.gltf', { asset: { version: '2.0' }, nodes: [{ mesh: 1 }] });
    await expect(pipeline(config).cook()).rejects.toThrow('validation failed');
    write('assets/bad.gltf', { asset: { version: '2.0' }, extensionsUsed: ['KHR_draco_mesh_compression'] });
    await expect(pipeline(config).cook()).rejects.toThrow('KHR_draco_mesh_compression');
  });
});

test('cancellation discards staged output and leaves the previous deployment intact', async () => {
  write('assets/hero.bin', 'original');
  const controller = new AbortController();
  const created = pipeline({ assets: { types: false, rules: [{ include: 'hero.bin', processor: 'abort' }] } }, [
    {
      id: 'abort',
      version: '1',
      process(ctx) {
        writeFileSync(ctx.output, 'partial');
        controller.abort();

        return { file: ctx.output, format: 'bin' };
      },
    },
  ]);
  const original = await pipeline({ assets: { types: false } }).pack();
  const manifest = readFileSync(original.manifestPath);
  await expect(created.pack({ signal: controller.signal })).rejects.toThrow();
  expect(readFileSync(original.manifestPath)).toEqual(manifest);
  expect(readdirSync(join(work, '.exo/cache/assets/blobs')).some(name => name.startsWith('.cook.'))).toBe(false);
});
