// @vitest-environment node
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';

import { rollup } from 'rollup';
import { createServer } from 'vite';
import { afterEach, beforeEach, expect, test } from 'vitest';

import { nativeAssetImports } from '../src/assetDiscovery';
import { assetImportPlugin } from '../src/assetImports/assetImportPlugin';

let work: string;

beforeEach(() => {
  work = mkdtempSync(join(tmpdir(), 'exopack-imports-'));
});

afterEach(() => {
  rmSync(work, { recursive: true, force: true });
});

const write = (path: string, value: string): void => {
  mkdirSync(dirname(join(work, path)), { recursive: true });
  writeFileSync(join(work, path), value);
};

test('Vite serves multiple logical roots as loose files and preserves bounded audio range reads', async () => {
  write('art/player.png', 'image bytes');
  write('music/theme.ogg', '0123456789');
  const server = await createServer({
    configFile: false,
    root: work,
    publicDir: false,
    plugins: [
      assetImportPlugin({
        formats: nativeAssetImports,
        basePath: '/content',
        assets: {
          roots: [
            { root: 'art', prefix: 'textures' },
            { root: 'music', prefix: 'audio' },
          ],
        },
      }),
    ],
    server: { host: '127.0.0.1', port: 0 },
  });

  try {
    await server.listen();
    const address = server.httpServer?.address();

    if (address === null || address === undefined || typeof address === 'string') {
      throw new Error('Vite has no listening TCP address.');
    }

    const base = `http://127.0.0.1:${address.port}`;
    const image = await fetch(`${base}/content/textures/player.png`);

    expect(image.status).toBe(200);
    expect(image.headers.get('Content-Type')).toBe('image/png');
    expect(await image.text()).toBe('image bytes');
    const partial = await fetch(`${base}/content/audio/theme.ogg`, { headers: { Range: 'bytes=3-5' } });

    expect(partial.status).toBe(206);
    expect(partial.headers.get('Content-Range')).toBe('bytes 3-5/10');
    expect(await partial.text()).toBe('345');
    const head = await fetch(`${base}/content/audio/theme.ogg`, { method: 'HEAD' });

    expect(head.headers.get('Content-Length')).toBe('10');
    expect(await head.text()).toBe('');
    const invalid = await fetch(`${base}/content/audio/theme.ogg`, { headers: { Range: 'bytes=100-200' } });

    expect(invalid.status).toBe(416);
    expect(readFileSync(join(work, 'art/player.d.png.ts'), 'utf8')).toContain("readonly source: 'textures/player.png'");
  } finally {
    await server.close();
  }
});

test('Rollup relative imports are passive prefixed descriptors and static exclusions fail the build', async () => {
  write('art/player.png', 'image bytes');
  write('entry.js', "import player from './art/player.png'; export default player;");
  const settings = {
    formats: nativeAssetImports,
    assets: { roots: [{ root: join(work, 'art'), prefix: 'textures' }], types: { out: join(work, '.exo/assets.d.ts') } },
  };
  const bundle = await rollup({
    input: join(work, 'entry.js'),
    plugins: [assetImportPlugin(settings)],
    external: ['@codexo/exojs/assets'],
  });

  try {
    const result = await bundle.generate({ format: 'es' });
    const code = result.output.find(entry => entry.type === 'chunk')?.code ?? '';

    expect(code).toContain("source: 'textures/player.png'");
    expect(code).toContain('Object.freeze');
    expect(code).not.toContain('fetch(');
    expect(code).not.toContain('new Texture');
  } finally {
    await bundle.close();
  }

  await expect(
    rollup({
      input: join(work, 'entry.js'),
      plugins: [assetImportPlugin({ ...settings, assets: { ...settings.assets, exclude: '**/*.png' } })],
      external: ['@codexo/exojs/assets'],
    }),
  ).rejects.toThrow('must be included');
});
