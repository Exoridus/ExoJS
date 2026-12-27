import { readFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { join } from 'node:path';

import { NetworkServer, WebSocketConnection } from '@codexo/exojs/network';
import { build } from 'esbuild';
import { WebSocketServer } from 'ws';

import { protocol, type Reef, simulate } from './game.ts';

const dir = import.meta.dirname;
const port = Number(process.env.PORT ?? 8787);
const origin = process.env.LAB_ORIGIN ?? `http://127.0.0.1:${port}`;
const html = readFileSync(join(dir, 'index.html'));
const js = await build({
  entryPoints: [join(dir, 'client.ts')],
  bundle: true,
  format: 'esm',
  write: false,
  conditions: ['@codexo/exojs-source'],
  tsconfig: join(dir, 'tsconfig.json'),
});
const http = createServer((request, response) => {
  if (request.method !== 'GET' || (request.url !== '/' && request.url !== '/lab.js')) {
    response.writeHead(404).end();

    return;
  }

  const page = request.url === '/';
  response.setHeader('content-type', page ? 'text/html; charset=utf-8' : 'text/javascript');
  response.end(page ? html : js.outputFiles[0]!.contents);
});

const sockets = new WebSocketServer({ noServer: true, maxPayload: 16384, perMessageDeflate: false });
const session = new NetworkServer(protocol);
http.on('upgrade', (request, socket, head) => {
  if (request.url !== '/play' || request.headers.origin !== origin || sockets.clients.size >= 4) {
    socket.destroy();

    return;
  }

  sockets.handleUpgrade(request, socket, head, ws => session.accept(new WebSocketConnection(ws)));
});

let world: Reef = { pairs: 0, charge: 0, divers: [] };
let last = performance.now();
const timer = setInterval(() => {
  const now = performance.now();
  session.advance(now - last, (tick, players) => {
    world = simulate(world, tick, players);

    return world;
  });
  last = now;
}, 10);

http.listen(port, '127.0.0.1', () => console.log(`Open ${origin} in two windows.`));

const shutdown = (): void => {
  clearInterval(timer);
  session.close();

  for (const socket of sockets.clients) {
    socket.terminate();
  }

  sockets.close();
  http.close();
};

process.once('SIGINT', shutdown);
process.once('SIGTERM', shutdown);
