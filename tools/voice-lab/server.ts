import { DedicatedServer, socketWire } from '@codexo/exojs-server';
import type { NetworkConnection } from '@codexo/exojs/network';
import { none, schema } from './session.ts';
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { join } from 'node:path';
import { build } from 'esbuild';
import { createWorker } from 'mediasoup';
import { type WebSocket, WebSocketServer } from 'ws';
import { Forwarding } from './forwarding.ts';
import { World } from './world.ts';

const dir = import.meta.dirname;
const ip = '127.0.0.1';

export async function start(port = 0, beacons = true) {
  const js = await build({
    entryPoints: [join(dir, 'client.ts')],
    write: false,
    bundle: true,
    format: 'esm',
    conditions: ['@codexo/exojs-source'],
    tsconfig: join(dir, 'tsconfig.json'),
    define: { __DEV__: 'false', __VERSION__: '"lab"', __REVISION__: '"local"' },
    plugins: [
      {
        name: 'worker-url',
        setup(b) {
          b.onLoad({ filter: /\.worker\.ts$/ }, async args => {
            if (args.suffix !== '?worker&url') return undefined;
            const worker = await build({
              entryPoints: [args.path],
              tsconfig: join(dir, 'tsconfig.json'),
              write: false,
              bundle: true,
              conditions: ['@codexo/exojs-source'],
              define: b.initialOptions.define!,
            });
            return { loader: 'dataurl', contents: worker.outputFiles[0]!.contents };
          });
        },
      },
    ],
    loader: { '.frag': 'text', '.vert': 'text', '.wgsl': 'text' },
  });
  const pages = new Map([
    ['/', readFileSync(join(dir, 'index.html'))],
    ['/client.js', Buffer.from(js.outputFiles[0]!.contents)],
    ['/style.css', readFileSync(join(dir, 'style.css'))],
  ]);
  const world = new World();
  const worker = await createWorker({ logLevel: 'error' });
  const router = await worker.createRouter({ mediaCodecs: [{ kind: 'audio', mimeType: 'audio/opus', clockRate: 48000, channels: 2 }] });
  const voice = new Forwarding(router, world);
  const names = ['Kite', 'Wren', 'Gull', 'Tern'];
  const grants = new Map(names.map(name => [String(randomUUID()), name]));
  const expiry = Date.now() + 30 * 60_000;
  const pilots = new Map<string, { connection: NetworkConnection; key: string; owned: string[] }>();
  const hostSession = new DedicatedServer({
    authenticate: credential => (Date.now() < expiry ? grants.get(credential) : undefined),
    maxConnections: 8,
    handshakeMs: 4000,
    messagesPerSecond: 60,
  });
  hostSession.register('inlet', {
    schema,
    state: none,
    initial: null,
    capacity: names.length,
    resumeMs: 0,
    admit: subject => names.includes(subject) && Date.now() < expiry,
    decide: () => undefined,
    priority: () => undefined,
    connected({ id, subject }, connection) {
      const i = names.indexOf(subject);
      const key = world.spawn(subject, i % 2 ? 'Ember' : 'Ice', 385 + Math.floor(i / 2) * 146, 258 + 118 * (i % 2));
      const owned = [key];
      pilots.set(id, { connection, key, owned });
      if (beacons && i === 0)
        owned.push(world.spawn('West buoy', 'Ice', 245, 195, true), world.spawn('East buoy', 'Ember', 780, 310, true));
    },
    project: (_, member) => pilots.get(member.id)!.owned,
    disconnected({ id }) {
      for (const key of pilots.get(id)?.owned ?? []) {
        world.remove(key);
        voice.revoke(key);
      }
      pilots.delete(id);
    },
  });
  const http = createServer((req, res) => {
    const path = req.url ?? '';
    const data = pages.get(path);
    if (req.headers.host !== host || req.method !== 'GET' || !data) return res.writeHead(404).end();
    res.setHeader('content-type', path === '/' ? 'text/html; charset=utf-8' : path.endsWith('.css') ? 'text/css' : 'text/javascript');
    res.setHeader('cache-control', 'no-store');
    res.setHeader('referrer-policy', 'no-referrer');
    res.setHeader('permissions-policy', 'camera=(), microphone=(self)');
    res.setHeader(
      'content-security-policy',
      "default-src 'self'; connect-src 'self' ws://" + host + "; frame-ancestors 'none'; base-uri 'none'",
    );
    return res.end(data);
  });
  const sockets = new WebSocketServer({ noServer: true, perMessageDeflate: false, maxPayload: 16384 });
  const live = new Set<WebSocket>();
  const guard = (socket: WebSocket) => {
    let window = performance.now(),
      count = 0;
    live.add(socket);
    socket.on('error', () => socket.terminate());
    socket.on('pong', () => live.add(socket));
    socket.once('close', () => live.delete(socket));
    socket.on('message', () => {
      if (performance.now() - window > 1000) {
        window = performance.now();
        count = 0;
      }
      if (++count > 60) socket.terminate();
    });
  };

  function play(connection: NetworkConnection, key: string, owned: string[]) {
    if (Date.now() >= expiry) return connection.close('expired');
    while (connection.state === 'open' && connection.queued) {
      try {
        const { text } = connection.receive()!;
        if (text.length > 512) throw new Error();
        const { op, data, request } = JSON.parse(text);
        if (op === 'ticket' && Number.isSafeInteger(request)) {
          const m = owned.includes(data) ? world.read(data) : undefined;
          const ticket = m && !m.hidden && (m.publish || m.listen) ? world.issue(m.key) : null;
          connection.send(JSON.stringify({ op, request, ticket }));
        } else if (op === 'move') world.steer(key, data);
        else if (op === 'toggleTeam' && data === null) world.set(key, { teamOnly: !world.read(key)!.teamOnly });
        else throw new Error();
      } catch {
        connection.close('denied');
      }
    }
  }

  http.on('upgrade', (req, socket, head) => {
    if (
      req.headers.host !== host ||
      req.headers.origin !== origin ||
      !['/world', '/voice'].includes(req.url ?? '') ||
      sockets.clients.size >= 20
    ) {
      socket.destroy();
      return;
    }
    sockets.handleUpgrade(req, socket, head, ws => {
      guard(ws);
      if (req.url === '/world') hostSession.accept(socketWire(ws));
      else voice.attach(ws);
    });
  });
  await new Promise<void>((resolve, reject) => http.once('error', reject).listen(port, ip, resolve)).catch(error => {
    worker.close();
    throw error;
  });
  const addr = http.address();
  if (!addr || typeof addr === 'string') throw new Error('No listener');
  const host = ip + ':' + addr.port;
  const origin = 'http://' + host;
  const heartbeat = setInterval(() => {
    for (const ws of sockets.clients) {
      if (!live.delete(ws)) ws.terminate();
      else ws.ping();
    }
  }, 5000);
  let last = performance.now();
  const tick = setInterval(() => {
    const now = performance.now();
    hostSession.advance(now - last);
    for (const { connection, key, owned } of pilots.values()) play(connection, key, owned);
    world.advance(now - last);
    last = now;
    for (const { connection, key } of pilots.values()) {
      connection.send(JSON.stringify({ op: 'frame', pilots: world.visible(key) }));
    }
    voice.update();
  }, 100);
  const close = () => {
    clearInterval(tick);
    hostSession.stop();
    clearInterval(heartbeat);
    for (const ws of sockets.clients) ws.terminate();
    sockets.close();
    http.close();
    worker.close();
  };
  worker.once('died', close);
  return { origin, links: Array.from(grants.keys(), token => origin + '/#' + token), voice, world, router, close };
}

if (import.meta.main) {
  const lab = await start(Number(process.env.PORT ?? 8795));
  console.log('Private pilot links for 30 minutes. Use the first to run both synthetic buoys.');
  for (const link of lab.links) console.log(link);
  process.once('SIGINT', lab.close);
  process.once('SIGTERM', lab.close);
}
