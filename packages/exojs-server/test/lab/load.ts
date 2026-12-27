import assert from 'node:assert/strict';
import { fork } from 'node:child_process';
import { createSocket, type Socket } from 'node:dgram';
import { once } from 'node:events';
import { setTimeout as delay } from 'node:timers/promises';

import Native from '@moq/web-transport';
import { WebSocket } from 'ws';

import { SessionClient } from '../../src/client.ts';
import { socketWire, transportWire } from '../../src/index.ts';
import { point } from './schema.ts';

const ip = '127.0.0.1',
  port = Number(process.env.PORT ?? 8874),
  proxy = port + 1;
const integer = {
  encode: (n: number) => n,
  decode(n: unknown) {
    assert.equal(typeof n, 'number');

    return Number(n);
  },
};
const schema = { version: 1, sample: point, intent: integer, view: integer };

// Delay and discard real encrypted UDP packets, in both directions. No message-layer loss model.
const relay = async () => {
  const front = createSocket('udp4');
  const upstream = new Map<number, Socket>();
  let seed = 1234567,
    active = false,
    dropped = 0,
    packets = 0,
    closed = false;

  const forward = (socket: Socket, data: Buffer, target: number) => {
    if (!active) {
      socket.send(data, target, ip);

      return;
    }

    packets++;
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;

    if (seed % 100 < 2) {
      dropped++;

      return;
    }

    setTimeout(
      () => {
        if (!closed) {
          socket.send(data, target, ip);
        }
      },
      15 + ((seed >>> 16) % 11),
    );
  };

  front.on('message', (data, peer) => {
    let socket = upstream.get(peer.port);

    if (!socket) {
      socket = createSocket('udp4');
      socket.on('message', chunk => forward(front, chunk, peer.port));
      upstream.set(peer.port, socket);
    }

    forward(socket, data, port);
  });
  front.bind(proxy, ip);
  await once(front, 'listening');

  return {
    start() {
      active = true;
    },
    close() {
      closed = true;
      front.close();

      for (const socket of upstream.values()) {
        socket.close();
      }

      return { packets, dropped };
    },
  };
};

const run = async (count: number, profile: string) => {
  const impaired = profile === 'loss';
  const pipe = impaired ? await relay() : undefined;
  const worker = fork(new URL('./worker.ts', import.meta.url), [], {
    env: { ...process.env, PORT: String(port), PROXY: String(impaired ? proxy : port) },
  });
  const receive = async () => (await once(worker, 'message', { signal: AbortSignal.timeout(20000) }))[0];
  const clients: Array<SessionClient<number, [number, number], number>> = [];
  const clientQueues: Array<{ transientWrites: number; coalesced: number; dropped: number; peak: number }> = [];
  let closed = false;

  try {
    const hash = (await receive()) as number[];
    const rtt: number[] = [],
      pending = new Map<string, number>();
    const outcomes: Record<string, number> = {};
    let sent = 0,
      seen = 0,
      samples = 0,
      delivered = 0,
      rejected = 0;

    for (let offset = 0; offset < count; offset += 8) {
      await Promise.all(
        Array.from({ length: Math.min(count - offset, 8) }, async (_, index) => {
          const id = offset + index;

          const link = async () => {
            if (profile === 'ws') {
              const socket = new WebSocket(`ws://${ip}:${port}/session`, { origin: `http://${ip}:${port}` });
              await once(socket, 'open');

              return socketWire(socket);
            }

            const session = new Native(`https://${ip}:${impaired ? proxy : port}/session`, {
              serverCertificateHashes: [{ algorithm: 'sha-256', value: Uint8Array.from(hash) }],
            });
            await session.ready;

            return transportWire(session);
          };

          const wire = await link();
          clientQueues.push(wire.stats);
          const client = await SessionClient.join(wire, schema, { session: 'load', credential: `client-${id}` });
          clients.push(client);

          client.onSample = () => {
            delivered++;
          };
        }),
      );
    }

    // Same-session IDs are server-owned. Index outstanding actions by the receiving client.
    clients.forEach(c => {
      c.onResult = (seq, result) => {
        outcomes[result] = (outcomes[result] ?? 0) + 1;

        if (result !== 'accepted') {
          rejected++;
        }

        const key = `${c.id}/${seq}`;
        const at = pending.get(key);

        if (at !== undefined) {
          rtt.push(performance.now() - at);
          pending.delete(key);
        }

        seen++;
      };
    });
    worker.send('start');
    await receive();
    pipe?.start();
    await delay(1000);
    worker.send('idle');
    await receive();
    const duration = Number(process.env.FRAMES ?? 100);
    const start = performance.now();

    for (let f = 0; f < duration; f++) {
      const spike = f >= duration * 0.6 && f < duration * 0.8;
      clients.forEach((c, i) => {
        for (let n = 0; n < (spike ? 4 : 1); n++) {
          c.sample([(Math.cos((f + i + n / 4) * 0.07) + 1) / 2, (Math.sin(i + f * 0.08) + 1) / 2]);
          samples++;
        }

        if (f % 10 === i % 10 || (spike && f % 4 === 0)) {
          const at = performance.now(),
            receipt = c.action(1);
          assert(receipt);
          pending.set(`${c.id}/${receipt.sequence}`, at);
          sent++;
        }
      });
      await delay(Math.max(0, start + 50 * (f + 1) - performance.now()));
    }

    const offeredMs = performance.now() - start;

    for (let i = 0; i < 100 && (seen < sent || clients.some(c => c.view !== sent - rejected)); i++) {
      await delay(30);
    }

    const converged = clients.filter(c => c.view === sent - rejected).length;
    worker.send('finish');
    const metrics = await receive();
    const loss = pipe?.close();
    closed = true;
    rtt.sort((a, b) => a - b);
    const quantile = (q: number) => Number(rtt[Math.ceil(q * rtt.length) - 1]?.toFixed(2));
    console.log(
      JSON.stringify({
        profile,
        count,
        actions: sent,
        seen,
        actionDenials: rejected,
        outcomes,
        converged,
        offered: samples,
        clientWrites: clientQueues.reduce((n, q) => n + q.transientWrites, 0),
        clientCoalesced: clientQueues.reduce((n, q) => n + q.coalesced, 0),
        clientDropped: clientQueues.reduce((n, q) => n + q.dropped, 0),
        clientPeak: Math.max(...clientQueues.map(q => q.peak)),
        delivered,
        offeredMs,
        loss,
        p50: quantile(0.5),
        p95: quantile(0.95),
        p99: quantile(0.99),
        ...metrics,
      }),
    );
    assert.equal(metrics.errors, 0);
    assert.equal(metrics.limited, 0);
    assert.equal(metrics.denied, rejected);
    assert.equal(outcomes.late ?? 0, rejected);
    assert(delivered > 0);
    assert.equal(metrics.commits, sent - rejected);
    assert.equal(seen, sent);
    assert.equal(pending.size, 0);
    assert.equal(converged, count);
    assert.equal(metrics.peers, count);
  } finally {
    for (const client of clients) {
      client.close();
    }

    if (!closed) {
      pipe?.close();
    }

    if (worker.exitCode === null) {
      worker.kill();
    }

    await delay(300);
  }
};

for (const n of (process.env.CLIENTS ?? '4,32,128').split(',')) {
  for (const profile of (process.env.PROFILES ?? 'ws,h3,loss').split(',')) {
    await run(Number(n), profile);
  }
}
