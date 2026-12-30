// @vitest-environment node
import { generateKeyPairSync } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';

import { coreAssetTypes, Loader } from '@codexo/exojs/assets';
import { AssetPack } from '@codexo/exojs/exopack';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';

import { runCli } from '../src/cli';
import { runAssetsContent } from '../src/commands/assetsContent';
import { runAssetsInit, runProjectAssets } from '../src/commands/assetsProject';
import { runAssetsKeygen } from '../src/commands/assetsSecurity';

let work: string;
let previous: string;

beforeEach(() => {
  work = mkdtempSync(join(tmpdir(), 'exopack-cli-'));
  previous = process.cwd();
  process.chdir(work);
  vi.spyOn(console, 'log').mockImplementation(() => undefined);
  vi.spyOn(console, 'error').mockImplementation(() => undefined);
});

afterEach(() => {
  process.chdir(previous);
  vi.restoreAllMocks();
  rmSync(work, { recursive: true, force: true });
});

const write = (path: string, value: string | Buffer | object): void => {
  const file = join(work, path);

  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, typeof value === 'string' || Buffer.isBuffer(value) ? value : JSON.stringify(value));
};

const packPath = (): string =>
  join(
    work,
    'dist/assets',
    readdirSync(join(work, 'dist/assets')).find(name => name.endsWith('.exopack'))!,
  );

describe('ExoPack project commands', () => {
  test('pack rejects positional inputs and unknown output flags without writing files', async () => {
    write('exo.config.json', { assets: { root: 'assets' } });
    write('assets/level.json', { name: 'first' });
    expect(await runCli(['assets', 'pack', 'assets/level.json'])).toBe(1);
    expect(await runCli(['assets', 'pack', '--manifest', 'output.json'])).toBe(1);
    expect(readdirSync(work).sort()).toEqual(['assets', 'exo.config.json']);
  });

  test('a packed KTX2 texture keeps its bytes and its DFD transfer and alpha meaning', async () => {
    const srgb = readFileSync(new URL('../../../test/fixtures/color/alpha-straight-srgb.ktx2', import.meta.url));
    const linear = readFileSync(new URL('../../../test/fixtures/color/rgba8-linear.ktx2', import.meta.url));

    write('exo.config.json', { assets: { root: 'assets', pack: true } });
    // Deliberately misleading names. Only the DFD determines the colour metadata.
    write('assets/linear-looking.ktx2', srgb);
    write('assets/srgb-looking.ktx2', linear);
    expect(await runCli(['assets', 'pack', '--json'])).toBe(0);

    const pack = new AssetPack(readFileSync(packPath()));
    const loader = new Loader({ basePath: '/' });

    loader._installAssetTypes(coreAssetTypes);

    try {
      await loader.mount(pack);
      expect(await pack.read('linear-looking.ktx2')).toEqual(new Uint8Array(srgb));
      expect(await pack.read('srgb-looking.ktx2')).toEqual(new Uint8Array(linear));

      const first = await loader.load({ type: 'texture', source: 'linear-looking.ktx2' });
      const second = await loader.load({ type: 'texture', source: 'srgb-looking.ktx2' });

      expect([first.colorSpace, first.alphaMode]).toEqual(['srgb', 'straight']);
      expect(second.colorSpace).toBe('linear-srgb');
    } finally {
      loader.destroy();
      await pack.close();
    }
  });

  test.each([
    'exo.config.ts',
    'exo.config.mts',
    'exo.config.js',
    'exo.config.mjs',
    'exo.config.json',
    'exopack.config.ts',
    'exopack.config.json',
  ])('default initialization preserves an existing %s without creating competing files', async name => {
    write(name, 'authored configuration; do not evaluate');
    await expect(runAssetsInit([])).rejects.toThrow(join(work, name));
    expect(readdirSync(work)).toEqual([name]);
    expect(readFileSync(join(work, name), 'utf8')).toBe('authored configuration; do not evaluate');
  });

  test('explicit standalone initialization preserves another project configuration', async () => {
    write('exo.config.json', { assets: { root: 'original-assets' } });
    const existing = readFileSync(join(work, 'exo.config.json'));

    expect(await runAssetsInit(['--config', 'standalone.json', '--json'])).toBe(0);
    expect(readFileSync(join(work, 'exo.config.json'))).toEqual(existing);
    expect(JSON.parse(readFileSync(join(work, 'standalone.json'), 'utf8'))).toEqual({ assets: { root: './assets', pack: true } });
    expect(existsSync(join(work, 'exo.config.ts'))).toBe(false);
  });

  test('initializes definitions, checks staleness and preserves authored configuration', async () => {
    mkdirSync(join(work, 'src'));
    expect(await runAssetsInit(['--config', 'exo.config.json', '--json'])).toBe(0);
    expect(JSON.parse(readFileSync(join(work, 'exo.config.json'), 'utf8'))).toEqual({ assets: { root: './assets', pack: true } });
    expect(readFileSync(join(work, 'src/exo-assets.d.ts'), 'utf8')).toContain('../.exo/assets.d.ts');
    expect(await runProjectAssets('types', ['--check'])).toBe(0);
    write('assets/player.png', 'fake image bytes');
    expect(await runProjectAssets('types', ['--check', '--json'])).toBe(1);
    expect(await runCli(['assets', 'types', '--json'])).toBe(0);
    expect(await runProjectAssets('types', ['--check'])).toBe(0);
    await expect(runAssetsInit(['--config', 'exo.config.json'])).rejects.toThrow('Cannot initialize');
    expect(JSON.parse(readFileSync(join(work, 'exo.config.json'), 'utf8')).assets.root).toBe('./assets');
  });

  test('packs, lists, verifies, extracts actual formats, compares and compacts through the existing CLI', async () => {
    write('exo.config.json', {
      assets: {
        root: 'assets',
        rules: [{ include: '*.json', processor: 'json' }],
        pack: { layout: 'patch', compression: 'none', blockSize: 4096 },
      },
    });
    write('assets/level.json', '{ "name": "first" }');
    write('assets/large.bin', Buffer.alloc(20_000, 42));
    expect(await runCli(['assets', 'pack', '--json'])).toBe(0);
    const first = packPath();

    expect(await runAssetsContent('list', [first, '--json'])).toBe(0);
    expect(await runAssetsContent('inspect', [first, '--json'])).toBe(0);
    expect(await runAssetsContent('verify', [first, '--json'])).toBe(0);
    expect(await runAssetsContent('extract', [first, 'level.json', '--out', 'extracted', '--json'])).toBe(0);
    expect(readFileSync(join(work, 'extracted/level.json'), 'utf8')).toBe('{"name":"first"}');
    expect(await runAssetsContent('compact', [first, '--out', 'compact.exopack', '--json'])).toBe(0);
    expect(await runAssetsContent('verify', ['compact.exopack', '--json'])).toBe(0);
    write('assets/level.json', '{ "name": "second" }');
    expect(await runProjectAssets('pack', ['--json'])).toBe(0);
    const manifest = JSON.parse(readFileSync(join(work, 'dist/assets/assets.manifest.json'), 'utf8')) as {
      packs: Array<{ path: string; indexHash: string }>;
    };
    const second = join(work, 'dist/assets', manifest.packs[0]!.path);

    expect(await runAssetsContent('diff', [first, second, '--json'])).toBe(0);
    expect(await runAssetsContent('reconstruct', [first, second, '--out', 'reconstructed.exopack', '--json'])).toBe(0);
    expect(await runAssetsContent('verify', ['reconstructed.exopack', '--json'])).toBe(0);
    expect(JSON.parse(String(vi.mocked(console.log).mock.calls.at(-1)?.[0])).indexHash).toBe(manifest.packs[0]!.indexHash);
    expect(await runAssetsContent('extract', ['reconstructed.exopack', 'level.json', '--out', 'reconstructed-content', '--json'])).toBe(0);
    expect(readFileSync(join(work, 'reconstructed-content/level.json'), 'utf8')).toBe('{"name":"second"}');
    expect(await runCli(['assets', 'extract', first, '../escape', '--out', 'bad'])).toBe(1);
  });

  test.runIf(process.platform === 'linux')(
    'protects content with file-supplied keys, rejects wrong keys and reuses encrypted payloads',
    async () => {
      write('exo.config.json', { assets: { root: 'assets', pack: { layout: 'patch', compression: 'none', domain: 'cli-test' } } });
      write('assets/a.bin', Buffer.alloc(32, 7));
      expect(await runAssetsKeygen(['content.key', '--nonce-dir', 'nonce-state', '--json'])).toBe(0);
      const pair = generateKeyPairSync('ed25519');

      write('sign.pem', pair.privateKey.export({ type: 'pkcs8', format: 'pem' }));
      write('trust.pem', pair.publicKey.export({ type: 'spki', format: 'pem' }));
      const protect = [
        '--key-file',
        'content.key',
        '--key-id',
        'content',
        '--nonce-dir',
        'nonce-state',
        '--sign-key-file',
        'sign.pem',
        '--sign-key-id',
        'publisher',
      ];

      expect(await runProjectAssets('pack', [...protect, '--json'])).toBe(0);
      const first = packPath();
      const verify = [
        '--key-file',
        'content.key',
        '--key-id',
        'content',
        '--trust-key-file',
        'trust.pem',
        '--trust-key-id',
        'publisher',
        '--require-signature',
      ];

      expect(await runAssetsContent('verify', [first, ...verify, '--json'])).toBe(0);
      write('bad.key', Buffer.alloc(32, 99));
      expect(
        await runCli([
          'assets',
          'verify',
          first,
          '--key-file',
          'bad.key',
          '--key-id',
          'content',
          '--trust-key-file',
          'trust.pem',
          '--trust-key-id',
          'publisher',
        ]),
      ).toBe(1);
      expect(await runCli(['assets', 'inspect', first])).toBe(1);
      expect(await runProjectAssets('pack', [...protect, '--json'])).toBe(0);
      const log = vi.mocked(console.log).mock.calls.at(-1)?.[0];

      expect(JSON.parse(String(log)).packs[0].reusedBlocks).toBe(1);
      await expect(runAssetsKeygen(['content.key', '--nonce-dir', 'nonce-state'])).rejects.toThrow('not reset');
      const logs = JSON.stringify(vi.mocked(console.log).mock.calls);

      expect(logs).not.toContain(readFileSync(join(work, 'content.key')).toString('hex'));
      expect(logs).not.toContain('PRIVATE KEY');
    },
  );

  test('rejects simulated unsupported nonce durability before creating a key or ledger', async () => {
    const descriptor = Object.getOwnPropertyDescriptor(process, 'platform')!;
    let keygen: Promise<number>;

    try {
      // Exercise the real early guard; this does not qualify Windows durability.
      Object.defineProperty(process, 'platform', { value: 'win32' });
      keygen = runAssetsKeygen(['content.key', '--nonce-dir', 'nonce-state']);
    } finally {
      Object.defineProperty(process, 'platform', descriptor);
    }

    expect(Object.getOwnPropertyDescriptor(process, 'platform')).toEqual(descriptor);
    await expect(keygen).rejects.toThrow('requires Linux');
    expect(existsSync(join(work, 'content.key'))).toBe(false);
    expect(existsSync(join(work, 'nonce-state'))).toBe(false);
    expect(readdirSync(work)).toEqual([]);
  });
});

test('analyzes without publishing and applies target budgets on warm cooks', async () => {
  write('assets/a.json', { a: true });
  write('exo.config.json', { assets: { types: false, targets: { small: { budgets: { cookedBytes: 1 } } } } });
  expect(await runCli(['assets', 'analyze', '--json'])).toBe(0);
  expect(console.log).toHaveBeenCalledWith(expect.stringContaining('"cacheMisses":1'));
  expect(await runCli(['assets', 'analyze', '--target', 'small'])).toBe(1);
  expect(existsSync(join(work, 'dist/assets'))).toBe(false);
});
