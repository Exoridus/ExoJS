import { strict as assert } from 'node:assert';

import { MemoryConnection, NetworkAuthority, NetworkClient, NetworkReplica, NetworkServer } from '@codexo/exojs/network';

import { authority, mission, type Reef } from './game.ts';
import { schema } from './lock.ts';

const sample = (players: number, changed: number) => {
  const layout = { ...schema, capacity: 1024 };
  const devices = new NetworkAuthority(layout, { epoch: 1, decide: () => undefined });

  for (let i = 0; i < layout.capacity; i++) {
    devices.spawn({ kind: 'door', isOpen: false });
  }

  const server = new NetworkServer(mission, { tickRate: 20, replication: devices });
  let bytes = 0,
    objectBytes = 0;
  let world: Reef = { pairs: 0, charge: 0, divers: [] };
  const clients = Array.from({ length: players }, () => {
    const [a, b] = MemoryConnection.pair();

    for (const endpoint of [a, b]) {
      const send = endpoint.send.bind(endpoint);

      endpoint.send = (text, delivery) => {
        const size = Buffer.byteLength(text);
        bytes += size;

        if (text.startsWith('["objects"')) {
          objectBytes += size;
        }

        return send(text, delivery);
      };
    }

    const replica = new NetworkReplica(layout);
    const client = new NetworkClient(a, mission, { replication: replica });
    server.accept(b);
    client.poll(0);

    return { client, replica };
  });
  const advance = () => server.advance(50, (tick, peers) => (world = authority(world, tick, peers)));
  advance();

  for (const { client, replica } of clients) {
    client.poll(0);
    assert.equal(replica.get(layout.capacity)?.revision, 1);
  }

  const initial = objectBytes / players;

  const step = (turn: number) => {
    for (const { client } of clients) {
      client.send({ target: [500, 250], boost: false });
    }

    for (let i = 0; i < changed; i++) {
      devices.set(i + 1, { kind: 'door', isOpen: turn % 2 === 0 });
    }

    advance();

    for (const { client } of clients) {
      client.poll(50);
    }
  };

  for (let i = 0; i < 200; i++) {
    step(i);
  }

  bytes = objectBytes = 0;
  const ticks = 1000;
  const start = process.cpuUsage();
  const wall = performance.now();

  for (let i = 0; i < ticks; i++) {
    step(i);
  }

  const elapsed = performance.now() - wall;
  const cpu = process.cpuUsage(start);

  for (const { client, replica } of clients) {
    assert.equal(client.latest?.acknowledged, 1200);
    assert.equal(replica.get(1)?.revision, changed ? 1201 : 1);
  }

  if (!changed) {
    assert.equal(objectBytes, 0);
  }

  server.close();

  return {
    players,
    objects: layout.capacity,
    changed,
    initialPerClient: initial,
    ticks,
    bytesPerTick: bytes / ticks,
    objectBytesPerTick: objectBytes / ticks,
    cpuUsPerTick: (cpu.user + cpu.system) / ticks,
    wallUsPerTick: (elapsed * 1000) / ticks,
  };
};

console.log(
  JSON.stringify(
    [2, 4].flatMap(n => [0, 4, 64].map(changes => sample(n, changes))),
    null,
    2,
  ),
);
