// @vitest-environment node
import { once } from 'node:events';
import { createRequire } from 'node:module';
import { dirname } from 'node:path';

import { NetworkClient, NetworkServer, WebSocketConnection } from '@codexo/exojs/network';
import { expect, it } from 'vitest';
import type { WebSocket as Socket } from 'ws';

import { protocol, simulate } from '../../scripts/network-lab/game.ts';

// The engine test resolver selects browser exports. Exercise the Node listener here.
const load = createRequire(import.meta.url);
const { WebSocket, WebSocketServer } = load(dirname(load.resolve('ws/package.json'))) as typeof import('ws');

const listen = async () => {
  const host = new WebSocketServer({ host: '127.0.0.1', port: 0, maxPayload: 16384 });
  await once(host, 'listening');
  const address = host.address();

  if (!address || typeof address === 'string') {
    throw new Error('Missing port');
  }

  return { host, url: `ws://127.0.0.1:${address.port}` };
};

it('exchanges commands and snapshots over four independent sockets and releases them', async () => {
  const { host, url } = await listen();
  const server = new NetworkServer(protocol);
  const sockets: WebSocketConnection[] = [];
  host.on('connection', ws => {
    const connection = new WebSocketConnection(ws);
    sockets.push(connection);
    server.accept(connection);
  });
  const wires = Array.from({ length: 4 }, () => new WebSocketConnection(new WebSocket(url)));
  const clients = wires.map(wire => new NetworkClient(wire, protocol));

  try {
    await expect.poll(() => wires.every(w => w.state === 'open')).toBe(true);

    for (const wire of wires) {
      expect(wire.send('x', 'latest')).toBe(false);
    }

    for (const client of clients) {
      client.poll(0);
    }

    await expect.poll(() => sockets.filter(w => w.queued === 1).length).toBe(4);
    server.advance(0, () => {
      throw new Error('Unexpected tick');
    });
    await expect.poll(() => wires.every(w => w.queued === 1)).toBe(true);

    for (const client of clients) {
      client.poll(0);
      expect(client.send([0, 50])).toBe(true);
    }

    await expect.poll(() => sockets.every(w => w.queued === 1)).toBe(true);
    server.advance(34, (tick, players) => simulate({ pairs: 0, charge: 0, divers: [] }, tick, players));
    await expect.poll(() => wires.every(w => w.queued === 1)).toBe(true);

    for (const client of clients) {
      client.poll(0);
      expect(client.latest?.acknowledged).toBe(1);
      expect(client.latest?.value.divers).toHaveLength(4);
    }

    server.close();
    await expect.poll(() => host.clients.size).toBe(0);
  } finally {
    for (const client of clients) {
      client.close();
    }

    for (const socket of host.clients) {
      socket.terminate();
    }

    host.close();
  }

  const failed = new WebSocketConnection(new WebSocket(url));
  await expect.poll(() => failed.state).toBe('closed');
  expect(failed.reason).toBe('socket error');
});

it.each(['binary', 'overflow', 'oversize'])('fails closed on %s and enforces the outgoing byte ceiling', async mode => {
  const { host, url } = await listen();
  const accepted = once(host, 'connection');
  const raw = new WebSocket(url);
  const wire = new WebSocketConnection(raw, { capacity: 1, maxBytes: 4, highWater: 2 });

  try {
    await once(raw, 'open');
    const [remote] = (await accepted) as [Socket];
    expect(wire.send('abc')).toBe(false);

    if (mode === 'binary') {
      remote.send(new Uint8Array(1));
    } else if (mode === 'oversize') {
      remote.send('ééé');
    } else {
      remote.send('1');
      remote.send('2');
    }

    await expect.poll(() => wire.state).toBe('closed');
    expect(wire.reason).toBe(mode === 'overflow' ? 'overflow' : 'invalid frame');
    expect(wire.queued).toBe(0);
  } finally {
    wire.close();

    for (const socket of host.clients) {
      socket.terminate();
    }

    host.close();
  }
});
