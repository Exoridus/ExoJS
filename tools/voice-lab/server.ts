import { DedicatedServer, socketWire } from '@codexo/exojs-server';
import type { NetworkConnection } from '@codexo/exojs/network';
import { none, schema } from './session.ts';
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { basename, join } from 'node:path';
import { build } from 'esbuild';
import { certificate } from '../../packages/exojs-server/test/lab/cert.ts';
import { listenWebTransport } from '../../packages/exojs-server/test/lab/transport.ts';
import { Rescue } from './mission.ts';
import { type WebSocket, WebSocketServer } from 'ws';
import { Forwarding } from './forwarding.ts';
import { World } from './world.ts';

const dir = import.meta.dirname;
const ip = '127.0.0.1';

async function media(world: World) {
  const { createWorker } = await import('mediasoup');
  const worker = await createWorker({ logLevel: 'error' });
  try {
    const router = await worker.createRouter({ mediaCodecs: [{ kind: 'audio', mimeType: 'audio/opus', clockRate: 48000, channels: 2 }] });
    const voice = new Forwarding(router, world, undefined, { maxSockets: 12 });
    worker.once('died', () => voice.close());
    return { worker, router, voice };
  } catch (error) {
    worker.close();
    throw error;
  }
}

export async function start(port = 0, beacons = true) {
  const game = await expedition(port, { audio: true, beacons, lab: true });
  if (!game.radio) {
    game.close();
    throw new Error('Provision the media worker for this check');
  }
  return { ...game, ...game.radio };
}

export async function expedition(port = 0, options: { audio?: boolean; beacons?: boolean; lab?: boolean; ws?: boolean } = {}) {
  const { beacons, lab } = options;
  const js = await build({
    entryPoints: [join(dir, 'client.ts')],
    write: false,
    bundle: true,
    format: 'esm',
    outdir: dir,
    splitting: true,
    minify: true,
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

    ['/style.css', readFileSync(join(dir, 'style.css'))],
  ]);
  for (const file of js.outputFiles) pages.set('/' + basename(file.path), Buffer.from(file.contents));
  const world = new World();
  let radio = options.audio
    ? await media(world).catch(() => {
        console.warn('Voice unavailable. Continuing with gameplay.');
        return undefined;
      })
    : undefined;
  let stopping = false;
  // Try one replacement per game. A broken worker installation must not cause a restart loop.
  radio?.worker.once('died', () => {
    if (stopping) return;
    void media(world)
      .then(next => {
        if (stopping) {
          next.voice.close();
          next.worker.close();
        } else radio = next;
      })
      .catch(() => console.warn('Voice restart failed. Continuing with gameplay.'));
  });
  const rescue = new Rescue();
  const parked = new Map<string, { x: number; y: number; teamOnly: boolean }>();
  const names = ['Kite', 'Wren', 'Gull', 'Tern'];
  const grants = new Map(names.map(name => [String(randomUUID()), name]));
  const expiry = Date.now() + 30 * 60_000;
  const pilots = new Map<string, { connection: NetworkConnection; key: string; owned: string[]; ack: number }>();
  const hostSession = new DedicatedServer({
    authenticate: credential => (Date.now() < expiry ? grants.get(credential) : undefined),
    maxConnections: 8,
    handshakeMs: 4000,
    messagesPerSecond: 60,
  });
  const crew = () => Array.from(pilots.values(), p => world.read(p.key)!).filter(p => !p.hidden && p.room === 'inlet');
  const room = hostSession.register('inlet', {
    schema,
    state: none,
    initial: null,
    capacity: names.length,
    resumeMs: lab ? 0 : 15000,
    tickRate: 20,
    pastTicks: 12,
    futureTicks: 3,
    allowSample(member, sample) {
      const pilot = pilots.get(member.id);
      if (!pilot || !('seq' in sample) || sample.seq <= pilot.ack || Date.now() >= expiry) return false;
      pilot.ack = sample.seq;
      world.steer(pilot.key, sample);
      return false;
    },
    admit: subject => names.includes(subject) && Date.now() < expiry,
    decide: () => undefined,
    priority: () => undefined,
    connected({ id, subject }, connection, resumed) {
      const i = names.indexOf(subject);
      const key = world.spawn(subject, i % 2 ? 'Ember' : 'Ice', 385 + Math.floor(i / 2) * 146, 258 + 118 * (i % 2));
      const owned = [key];
      const saved = parked.get(subject);
      if (resumed && saved) world.set(key, saved);
      parked.delete(subject);
      pilots.set(id, { connection, key, owned, ack: 0 });
      if (beacons && i === 0) owned.push(world.spawn('West buoy', 'Ice', 245, 195, key), world.spawn('East buoy', 'Ember', 780, 310, key));
    },
    project: (_, member) => pilots.get(member.id)!.owned,
    disconnected({ id, subject }) {
      const pilot = pilots.get(id);
      const old = pilot && world.read(pilot.key);
      if (old) parked.set(subject, { x: old.x, y: old.y, teamOnly: old.teamOnly });
      for (const key of pilots.get(id)?.owned ?? []) {
        world.remove(key);
        radio?.voice.revoke(key);
      }
      pilots.delete(id);
    },
  });
  const http = createServer((req, res) => {
    const path = (req.url ?? '').split('?')[0]!;
    const data = pages.get(path);
    if (req.headers.host !== host || req.method !== 'GET' || !data) return res.writeHead(404).end();
    res.setHeader(
      'content-type',
      path === '/'
        ? 'text/html; charset=utf-8'
        : path.endsWith('.css')
          ? 'text/css'
          : path === '/config'
            ? 'application/json'
            : 'text/javascript',
    );
    res.setHeader('cache-control', 'no-store');
    res.setHeader('referrer-policy', 'no-referrer');
    res.setHeader('permissions-policy', 'camera=(), microphone=(self)');
    res.setHeader(
      'content-security-policy',
      "default-src 'self'; connect-src 'self' ws://" +
        host +
        ' https://' +
        host +
        " https://127.0.0.1:18991; frame-ancestors 'none'; base-uri 'none'",
    );
    return res.end(data);
  });
  const sockets = new WebSocketServer({ noServer: true, perMessageDeflate: false, maxPayload: 16384 });
  const live = new Set<WebSocket>();
  const playing = new Set<WebSocket>();
  const guard = (socket: WebSocket) => {
    let window = performance.now(),
      count = 0;
    playing.add(socket);
    live.add(socket);
    socket.on('error', () => socket.terminate());
    socket.on('pong', () => live.add(socket));
    socket.once('close', () => {
      playing.delete(socket);
      live.delete(socket);
    });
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
        const message = JSON.parse(text);
        const { op, data, request } = message;
        if (Object.keys(message).length !== (op === 'ticket' ? 3 : 2)) throw new Error('Unexpected fields');
        if (op === 'ticket' && Number.isSafeInteger(request)) {
          const m = owned.includes(data) ? world.read(data) : undefined;
          const authorized = m && !m.hidden && (m.publish || m.listen);
          const ticket = !authorized ? null : radio && !radio.worker.closed ? world.issue(m.key) : undefined;
          connection.send(JSON.stringify({ op, request, ticket }));
        } else if (op === 'echo' && Number.isFinite(data)) connection.send(JSON.stringify({ op, data }));
        else if (op === 'restart' && data === null) rescue.restart(key, crew());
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
      (req.url === '/world'
        ? playing.size >= hostSession.maxConnections || !hostSession.available
        : !radio || radio.worker.closed || sockets.clients.size - playing.size >= 12)
    ) {
      socket.destroy();
      return;
    }
    sockets.handleUpgrade(req, socket, head, ws => {
      if (req.url === '/world') {
        guard(ws);
        hostSession.accept(socketWire(ws));
      } else radio?.voice.attach(ws);
    });
  });
  await new Promise<void>((resolve, reject) => http.once('error', reject).listen(port, ip, resolve)).catch(error => {
    radio?.worker.close();
    throw error;
  });
  const addr = http.address();
  if (!addr || typeof addr === 'string') throw new Error('No listener');
  const host = ip + ':' + addr.port;
  const origin = 'http://' + host;
  let stopTransport: (() => void) | undefined;
  let hash: number[] | undefined;
  if (!options.ws && !lab) {
    try {
      const cert = certificate();
      stopTransport = await listenWebTransport(hostSession, host, 'https://' + host + '/world', cert.pem, cert.key, console.error);
      hash = cert.hash;
    } catch {
      console.warn('HTTP/3 unavailable. Serving WebSocket only.');
    }
  }
  pages.set('/config', Buffer.from(JSON.stringify({ hash, voice: !!radio, lab: !!lab })));
  const heartbeat = setInterval(() => {
    for (const ws of playing) {
      if (!live.delete(ws)) ws.terminate();
      else ws.ping();
    }
  }, 5000);
  let last = performance.now(),
    elapsed = 0,
    stage = -1;
  const tick = setInterval(() => {
    const now = performance.now();
    elapsed = Math.min(250, elapsed + now - last);
    last = now;
    while (elapsed >= 50) {
      elapsed -= 50;
      hostSession.advance(50);
      for (const { connection, key, owned } of pilots.values()) play(connection, key, owned);
      world.advance(50);
      const mission = rescue.advance(crew());
      if (mission.stage !== stage) {
        stage = mission.stage;
        for (const { connection } of pilots.values()) connection.send(JSON.stringify({ op: 'stage', stage }));
      }
      room.snapshot(({ id }) => {
        const pilot = pilots.get(id);
        if (!pilot) return undefined;
        return { pilots: world.visible(pilot.key), mission, ack: pilot.ack };
      });
      if (radio && !radio.worker.closed) {
        try {
          radio.voice.update();
        } catch {
          radio.voice.close();
          radio.worker.close();
        }
      }
    }
  }, 10);
  const close = () => {
    stopping = true;
    clearInterval(tick);
    hostSession.stop();
    clearInterval(heartbeat);
    for (const ws of sockets.clients) ws.terminate();
    sockets.close();
    http.close();
    stopTransport?.();
    radio?.voice.close();
    radio?.worker.close();
  };
  return {
    origin,
    links: Array.from(grants.keys(), token => origin + '/#' + token),
    get radio() {
      return radio;
    },
    world,
    close,
  };
}

if (import.meta.main) {
  const lab = await expedition(Number(process.env.PORT ?? 8795), {
    audio: process.argv.includes('--voice'),
    ws: process.argv.includes('--ws'),
  });
  console.log('Private pilot links for 30 minutes. Open two different links. Add ?ws before # for WebSocket.');
  for (const link of lab.links) console.log(link);
  process.once('SIGINT', lab.close);
  process.once('SIGTERM', lab.close);
}
