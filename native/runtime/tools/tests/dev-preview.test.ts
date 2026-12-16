import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';

import { startDesktopPreview } from '../dev-preview.ts';

test('preview serves isolated application content and delivers real Vite module updates over its authenticated websocket', async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'exo-vite-preview-'));
  const portReservation = net.createServer();
  await new Promise<void>(resolve => portReservation.listen(0, '127.0.0.1', resolve));
  const port = (portReservation.address() as net.AddressInfo).port;
  await new Promise<void>((resolve, reject) => portReservation.close(error => (error ? reject(error) : resolve())));
  let preview: Awaited<ReturnType<typeof startDesktopPreview>> | undefined;
  let socket: WebSocket | undefined;

  try {
    await writeFile(path.join(directory, 'index.html'), '<!doctype html><script type="module" src="/main.js"></script>');
    await writeFile(path.join(directory, 'main.js'), 'export const value = 1; if (import.meta.hot) import.meta.hot.accept();');
    const readyFile = path.join(directory, 'preview-ready.json');
    preview = await startDesktopPreview({ content: directory, port, readyFile });
    const response = await fetch(preview.ready.url);
    assert.equal(response.status, 200);
    assert.equal(response.headers.get('Cross-Origin-Opener-Policy'), 'same-origin');
    assert.equal(response.headers.get('Cross-Origin-Embedder-Policy'), 'require-corp');
    assert.match(await response.text(), /\/@vite\/client/u);
    assert.equal(JSON.parse(await readFile(readyFile, 'utf8')).origin, preview.ready.origin);
    const client = await fetch(`${preview.ready.origin}/@vite/client`).then(response => response.text());
    const token = /const wsToken = "([^"]+)"/u.exec(client)?.[1];
    assert.ok(token, 'The versioned Vite client must carry its websocket token.');
    socket = new WebSocket(`ws://127.0.0.1:${port}/?token=${token}`, 'vite-hmr');
    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('Vite websocket connection timed out.')), 5000);
      socket!.addEventListener(
        'open',
        () => {
          clearTimeout(timer);
          resolve();
        },
        { once: true },
      );
      socket!.addEventListener(
        'error',
        () => {
          clearTimeout(timer);
          reject(new Error('Vite websocket failed.'));
        },
        { once: true },
      );
    });
    await fetch(`${preview.ready.origin}/main.js`).then(response => response.text());
    const updated = new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('Vite did not publish the changed module.')), 5000);
      socket!.addEventListener('message', event => {
        const message = JSON.parse(String(event.data));

        if (message.type === 'update' && message.updates.some((update: { path: string }) => update.path === '/main.js')) {
          clearTimeout(timer);
          resolve();
        }
      });
    });
    await writeFile(path.join(directory, 'main.js'), 'export const value = 2; if (import.meta.hot) import.meta.hot.accept();');
    await updated;
    assert.match(await fetch(`${preview.ready.origin}/main.js`).then(response => response.text()), /value = 2/u);
  } finally {
    socket?.close();
    await preview?.close();
    await rm(directory, { recursive: true, force: true });
  }
});
