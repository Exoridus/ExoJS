import assert from 'node:assert/strict';
import { type ChildProcess, fork } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { setTimeout as delay } from 'node:timers/promises';

import Native from '@moq/web-transport';
import { WebSocket } from 'ws';

import { SessionClient } from '../../src/client.ts';
import { type Checkpoint, DedicatedServer, socketWire, transportWire } from '../../src/index.ts';
import { listenWebSocket } from '../../src/node.ts';
import { certificate } from './cert.ts';
import { rules, schema } from './schema.ts';
import { listenWebTransport } from './transport.ts';

const port = Number(process.env.PORT ?? 8797);
const address = `127.0.0.1:${port}`,
  origin = `http://${address}`;
const target = `https://127.0.0.1:${port + 1}/session`;

const child = async () => {
  const primary = process.argv[2] === 'blue';
  const host = new DedicatedServer({ authenticate: token => (token === process.env.TICKET ? 'pilot' : undefined) });
  const http = createServer();
  const stopWS = listenWebSocket(host, http, origin);
  const cert = certificate();
  const stopWT = primary ? undefined : await listenWebTransport(host, `127.0.0.1:${port + 1}`, target, cert.pem, cert.key, console.error);
  let then = performance.now();
  const timer = setInterval(() => {
    const now = performance.now();
    host.advance(now - then);
    then = now;
  }, 8);
  // Green pre-binds its UDP port but cannot admit a session until blue has fenced its writer.
  const register = (saved?: Checkpoint) => host.register('board', { ...rules(true), fanout: primary ? 4 : 8 }, saved);

  if (primary) {
    register();
    http.listen(port, '127.0.0.1');
    await once(http, 'listening');
  }

  process.on('message', (event: 'drain' | 'stop' | Checkpoint) => {
    if (event === 'drain') {
      host.drain();

      return;
    }

    if (event === 'stop') {
      clearInterval(timer);
      const [saved] = host.stop();
      stopWS();
      stopWT?.();

      if (primary) {
        http.close();
      }

      process.send?.(saved, () => process.disconnect?.());

      return;
    }

    register(event);
    process.send?.('online');
  });
  process.send?.(cert.hash);
};

const receive = async (p: ChildProcess) => (await once(p, 'message', { signal: AbortSignal.timeout(10000) }))[0];

const until = async (done: () => boolean) => {
  for (let i = 0; i < 200 && !done(); i++) {
    await delay(10);
  }

  assert(done(), 'Upgrade deadline');
};

const exercise = async () => {
  const credential = randomUUID(),
    env = { ...process.env, TICKET: credential };
  const blue = fork(new URL(import.meta.url), ['blue'], { env }),
    green = fork(new URL(import.meta.url), ['green'], { env });

  try {
    const [, hash] = await Promise.all([receive(blue), receive(green)]);
    const socket = new WebSocket(`ws://${address}/session`, { origin });
    await once(socket, 'open');
    const join = { session: 'board', credential };
    const old = await SessionClient.join(socketWire(socket), schema, join);
    const intent = old.action(1)!;
    await until(() => old.view[1] === 1);
    blue.send('drain');
    await until(() => old.draining);
    const start = performance.now();
    blue.send('stop');
    const saved = await receive(blue);
    green.send(saved);
    assert.equal(await receive(green), 'online');
    const link = new Native(target, { serverCertificateHashes: [{ algorithm: 'sha-256', value: Uint8Array.from(hash) }] });
    await link.ready;
    const next = await SessionClient.join(transportWire(link), schema, { ...join, resume: old.resume });
    const gap = performance.now() - start;
    assert.equal(next.id, old.id);
    assert(next.resumed);
    assert.equal(next.view[1], 1);
    let acknowledged = false;

    next.onResult = (n, r) => {
      if (n === 1 && r === 'accepted') {
        acknowledged = true;
      }
    };

    assert(next.retry(intent));
    await until(() => acknowledged);
    next.action(2);
    await until(() => next.view[2] === 1);
    assert.equal(next.revision, 2);
    assert.equal(next.view[1], 1);
    green.send('stop');
    assert.equal((await receive(green)).revision, 2);
    next.close();
    console.log({ from: old.profile, to: next.profile, resumed: next.resumed, revision: next.revision, stopToWelcomeMs: gap });
  } finally {
    for (const proc of [blue, green]) {
      if (proc.exitCode === null) {
        proc.kill();
      }
    }
  }
};

if (process.argv[2]) {
  await child();
} else {
  await exercise();
}
