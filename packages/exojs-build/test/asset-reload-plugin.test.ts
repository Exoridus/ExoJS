// @vitest-environment node
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

import { build, createServer, type ViteDevServer } from 'vite';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import { assetReloadPlugin } from '../src/index.ts';

interface Message {
  readonly type: string;
  readonly event?: string;
  readonly data?: { readonly urls: string[] };
  readonly updates?: Array<{ readonly path: string }>;
}

let staging: string;
let root: string;
let server: ViteDevServer;
let socket: WebSocket;
let origin: string;
const messages: Message[] = [];

const changes = (): Message[] => messages.filter(message => message.type === 'custom' && message.event === 'exojs:asset-change');

beforeAll(async () => {
  staging = mkdtempSync(join(tmpdir(), 'exojs-asset-reload-'));
  root = join(staging, 'app');
  mkdirSync(join(root, 'public', 'images'), { recursive: true });
  mkdirSync(join(root, 'src', 'assets'), { recursive: true });
  writeFileSync(join(root, 'index.html'), '<script type="module" src="/main.js"></script>');
  writeFileSync(join(root, 'main.js'), 'export const version = 1; if (import.meta.hot) import.meta.hot.accept();');
  writeFileSync(join(root, 'public', 'images', 'hero 1.png'), 'original-public');
  writeFileSync(join(root, 'src', 'assets', 'level data.json'), '{"version":1}');
  writeFileSync(join(root, 'src', 'assets', 'model.ase'), 'original-ase');
  writeFileSync(join(root, 'src', 'assets', 'room.tmx'), '<map/>');
  writeFileSync(join(root, 'src', 'assets', 'tileset.tx'), '<template/>');
  writeFileSync(join(staging, 'private.png'), 'outside-root');

  server = await createServer({
    configFile: false,
    envFile: false,
    root,
    base: '/game/',
    logLevel: 'silent',
    plugins: [assetReloadPlugin({ debounceMs: 40 })],
    server: { host: '127.0.0.1', port: 0, watch: { usePolling: true, interval: 20, binaryInterval: 20 } },
  });
  server.watcher.add(join(staging, 'private.png'));
  await server.listen();
  origin = server.resolvedUrls!.local[0]!.replace(/\/game\/$/, '');
  socket = new WebSocket(`${origin.replace('http:', 'ws:')}/game/?token=${server.config.webSocketToken}`, 'vite-hmr');
  socket.addEventListener('message', event => {
    messages.push(JSON.parse(String(event.data)) as Message);
  });
  await vi.waitFor(() => expect(messages.some(message => message.type === 'connected')).toBe(true), { timeout: 5000 });
  await vi.waitFor(() => expect(server.watcher.getWatched()[join(root, 'public', 'images')]).toContain('hero 1.png'));
  await fetch(`${origin}/game/main.js`);
});

afterAll(async () => {
  socket?.close();
  await server?.close();

  if (staging) {
    rmSync(staging, { recursive: true, force: true });
  }
});

describe('assetReloadPlugin with a real Vite dev server', () => {
  it('batches real public and root asset writes into browser-served URL paths', async () => {
    const before = changes().length;

    writeFileSync(join(root, 'public', 'images', 'hero 1.png'), 'updated-public-image');
    writeFileSync(join(root, 'src', 'assets', 'level data.json'), '{"version":2}');
    await vi.waitFor(() => expect(changes()).toHaveLength(before + 1), { timeout: 5000 });

    expect(changes().at(-1)?.data).toEqual({ urls: ['/game/images/hero%201.png', '/game/src/assets/level%20data.json'] });
    expect(await (await fetch(`${origin}/game/images/hero%201.png`)).text()).toBe('updated-public-image');
  });

  it('notifies for native Aseprite and Tiled XML assets', async () => {
    const before = changes().length;

    writeFileSync(join(root, 'src', 'assets', 'model.ase'), 'updated-ase');
    writeFileSync(join(root, 'src', 'assets', 'room.tmx'), '<map version="2"/>');
    writeFileSync(join(root, 'src', 'assets', 'tileset.tx'), '<template version="2"/>');
    await vi.waitFor(() => expect(changes()).toHaveLength(before + 1), { timeout: 5000 });

    expect(changes().at(-1)?.data).toEqual({
      urls: ['/game/src/assets/model.ase', '/game/src/assets/room.tmx', '/game/src/assets/tileset.tx'],
    });
  });

  it('preserves ordinary JavaScript HMR and does not expose outside-root paths', async () => {
    const before = changes().length;

    writeFileSync(join(staging, 'private.png'), 'outside-root-updated');
    writeFileSync(join(root, 'main.js'), 'export const version = 2; if (import.meta.hot) import.meta.hot.accept();');
    await vi.waitFor(() => expect(messages.some(message => message.type === 'update')).toBe(true), { timeout: 5000 });
    await new Promise(resolve => setTimeout(resolve, 120));

    expect(changes()).toHaveLength(before);
    expect(messages.find(message => message.type === 'update')?.updates?.map(update => update.path)).toContain('/main.js');
  });

  it('does not inject asset reload code into production output', async () => {
    const clientPath = resolve(import.meta.dirname, '..', 'src', 'assetReload.ts').replaceAll('\\', '/');

    writeFileSync(
      join(root, 'production.ts'),
      `import { connectAssetReload } from ${JSON.stringify(clientPath)};
export const answer = 42;
if (import.meta.hot) {
  connectAssetReload({ identify() { return { locator: 'url:/hero.png', resourceKey: 'hero' }; }, async reload() {} }, { hero: { type: 'texture', source: '/hero.png' } }, import.meta.hot);
}
`,
    );

    const result = await build({
      configFile: false,
      envFile: false,
      root,
      logLevel: 'silent',
      plugins: [assetReloadPlugin()],
      build: { write: false, minify: false, lib: { entry: join(root, 'production.ts'), formats: ['es'] } },
    });

    if ('close' in result) {
      throw new Error('Expected a production build, not a watch build');
    }

    const output = (Array.isArray(result) ? result : [result]).flatMap(result => result.output);
    const code = output.flatMap(file => (file.type === 'chunk' ? [file.code] : [])).join('\n');

    expect(code).toContain('42');
    expect(code).not.toContain('exojs:asset-change');
    expect(code).not.toContain('connectAssetReload');
    expect(code).not.toContain('node:');
    expect(code).not.toContain('vite');
  });
});
