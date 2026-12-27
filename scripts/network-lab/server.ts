import { readFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { join } from 'node:path';

import { NetworkServer, WebSocketConnection } from '@codexo/exojs/network';
import { build } from 'esbuild';
import { WebSocketServer } from 'ws';

import { authority, mission, type Reef } from './game.ts';
import { station } from './lock.ts';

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
const lock = await build({
  entryPoints: [join(dir, 'views.ts')],
  write: false,
  bundle: true,
  format: 'esm',
  conditions: ['@codexo/exojs-source'],
  tsconfig: join(dir, 'tsconfig.json'),
  define: {
    sources: JSON.stringify(
      Object.fromEntries(
        ['lock.ts', 'views.ts', 'game.ts', 'link.ts', 'hatch.ts', 'scene.ts', 'server.ts'].map(name => [
          name,
          readFileSync(join(dir, name), 'utf8'),
        ]),
      ),
    ),
  },
});
const routes = new Map<string, Uint8Array>([
  ['/', html],
  ['/lab.js', js.outputFiles[0]!.contents],
  ['/lock', readFileSync(join(dir, 'lock.html'))],
  ['/lock.js', lock.outputFiles[0]!.contents],
]);
const http = createServer((request, response) => {
  const path = request.url ?? '';
  const data = routes.get(path);

  if (request.method !== 'GET' || !data) {
    response.writeHead(404).end();

    return;
  }

  response.setHeader('content-type', path.endsWith('.js') ? 'text/javascript' : 'text/html; charset=utf-8');
  response.end(data);
});

const sockets = new WebSocketServer({ noServer: true, maxPayload: 16384, perMessageDeflate: false });
const session = new NetworkServer(mission);
const rooms = new Map<string, ReturnType<typeof station>>();
let epoch = Date.now();
http.on('upgrade', (request, socket, head) => {
  const path = request.url ?? '';
  const isLock = /^\/lock\/[a-f0-9-]{36}$/u.test(path);

  if ((!isLock && path !== '/play') || request.headers.origin !== origin || sockets.clients.size >= 12) {
    socket.destroy();

    return;
  }

  sockets.handleUpgrade(request, socket, head, ws => {
    if (isLock && !rooms.has(path)) {
      rooms.set(path, station(++epoch));
    }

    (rooms.get(path)?.server ?? session).accept(new WebSocketConnection(ws));
  });
});

let world: Reef = { pairs: 0, charge: 0, divers: [] };
let last = performance.now();
const timer = setInterval(() => {
  const now = performance.now();
  session.advance(now - last, (tick, players) => {
    world = authority(world, tick, players);

    return world;
  });

  for (const [path, room] of rooms) {
    room.advance(now - last);

    if (!room.server.connections) {
      room.server.close();
      rooms.delete(path);
    }
  }

  last = now;
}, 10);

http.listen(port, '127.0.0.1', () => console.log(`Open ${origin} in two windows or ${origin}/lock for the dual-client station.`));

const shutdown = (): void => {
  clearInterval(timer);
  session.close();

  for (const room of rooms.values()) {
    room.server.close();
  }

  for (const socket of sockets.clients) {
    socket.terminate();
  }

  sockets.close();
  http.close();
};

process.once('SIGINT', shutdown);
process.once('SIGTERM', shutdown);
