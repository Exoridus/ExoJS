import { MemoryConnection, NetworkClient, NetworkServer } from '@codexo/exojs/network';
import { expect, it } from 'vitest';

import { protocol, type Reef, simulate } from '../../scripts/network-lab/game.ts';

const empty = (): Reef => ({ pairs: 0, charge: 0, divers: [] });

const join = (server: NetworkServer<[number, number], Reef>) => {
  const [a, b] = MemoryConnection.pair();
  expect(server.accept(b)).toBe(true);
  const client = new NetworkClient(a, protocol);
  expect(client.send([0, 0])).toBe(false);
  client.poll(0);
  server.advance(0, empty);
  client.poll(0);
  expect(client.state).toBe('active');

  return client;
};

it.each([2, 3, 4])('runs deterministic authoritative rounds with %i peers', count => {
  const run = (delta: number) => {
    const server = new NetworkServer(protocol);
    const clients = Array.from({ length: count }, () => join(server));
    let reef = empty();

    for (let ms = 0; ms < 3000; ms += delta) {
      for (const client of clients) {
        client.send(client.id % 2 ? [260, 165] : [740, 330]);
      }

      server.advance(delta, (tick, players) => (reef = simulate(reef, tick, players)));

      for (const client of clients) {
        client.poll(delta);
      }
    }

    expect(server.tick).toBe(90);
    expect(reef.pairs).toBe(1);
    expect(reef.divers).toHaveLength(count);

    for (const client of clients) {
      expect(client.latest).toEqual({ tick: 90, acknowledged: client.sequence, value: reef });
    }

    server.close();
    expect(server.connections).toBe(0);
    expect(clients.every(c => c.state === 'closed')).toBe(true);

    return reef;
  };

  expect(run(25)).toEqual(run(100));
});

it('bounds admission, evicts silent peers and assigns fresh identities', () => {
  const server = new NetworkServer(protocol, { maxPeers: 1, timeoutMs: 100 });
  const first = join(server);
  const [a, b] = MemoryConnection.pair();
  expect(server.accept(a)).toBe(false);
  expect(b.state).toBe('closed');
  first.close();
  server.advance(0, empty);
  const second = join(server);
  expect(second.id).not.toBe(first.id);
  expect(second.latest).toBeUndefined();
  expect(second.sequence).toBe(0);
  server.advance(100, empty);
  expect(second.reason).toBe('timeout');
  server.accept(MemoryConnection.pair()[0]);
  server.advance(100, empty);
  expect(server.connections).toBe(0);
  server.close();
  expect(server.accept(MemoryConnection.pair()[0])).toBe(false);
  expect(server.advance(10, empty)).toBe(0);
});

it.each([
  '{',
  'null',
  '["state",2,3,4]',
  '["input",2,[1,1]]',
  '["input",1,[0,1,2]]',
  '["input",1,{"position":[0,1]}]',
  '["input",1,[1e999,1]]',
  '["input",1,[1,-1]]',
])('isolates malformed traffic %s', bad => {
  const server = new NetworkServer(protocol);
  const healthy = join(server);
  const [a, b] = MemoryConnection.pair();
  server.accept(b);
  a.send('["hello",1]');
  a.send(bad);
  server.advance(34, (tick, players) => {
    expect(players.map(p => p.id)).toEqual([healthy.id]);

    return simulate(empty(), tick, players);
  });
  expect(b.state).toBe('closed');
  expect(healthy.state).toBe('active');
  server.close();
});

it('rejects duplicate commands and prevents packet-rate movement', () => {
  const server = new NetworkServer(protocol);
  const client = join(server);

  for (let i = 0; i < 50; i++) {
    client.send([900, 280]);
  }

  server.advance(34, (tick, players) => simulate(empty(), tick, players));
  client.poll(0);
  expect(client.latest?.value.divers[0].position).toEqual([382, 280]);
  expect(client.latest?.acknowledged).toBe(50);
  const [a, b] = MemoryConnection.pair();
  server.accept(b);

  for (const frame of ['["hello",1]', '["input",1,[0,0]]', '["input",1,[0,0]]']) {
    a.send(frame);
  }

  server.advance(0, empty);
  expect(a.reason).toBe('invalid sequence');
  server.close();
});

it('negotiates exact versions and enforces timeouts and bounded catch-up', () => {
  const server = new NetworkServer(protocol);
  const [a, b] = MemoryConnection.pair();
  server.accept(b);
  const client = new NetworkClient(a, { ...protocol, version: 2 });
  client.poll(0);
  server.advance(0, empty);
  expect(client.reason).toBe('protocol mismatch');
  const stalled = new NetworkClient(MemoryConnection.pair()[0], protocol, 50);
  stalled.poll(50);
  expect(stalled.reason).toBe('timeout');
  expect(server.advance(3000, empty)).toBe(5);
  expect(() => server.advance(NaN, empty)).toThrow();
  expect(() => new NetworkServer(protocol, { tickRate: 0 })).toThrow();
  server.close();
});

it('interpolates server ticks, clamps, expires history and discards stale state', () => {
  const [a, b] = MemoryConnection.pair();
  const client = new NetworkClient(a, protocol);
  client.poll(0);
  b.send('["welcome",1,1,30]');

  for (const tick of [1, 5, 3, 5]) {
    b.send(JSON.stringify(['state', tick, 0, { ...empty(), pairs: tick }]));
  }

  client.poll(0);
  const sample = (tick: number) => client.sample(tick, (x, y, t) => ({ ...x, pairs: x.pairs + (y.pairs - x.pairs) * t }))?.pairs;
  expect([sample(0), sample(2), sample(8), client.stale]).toEqual([1, 2, 5, 2]);

  for (let tick = 6; tick <= 40; tick++) {
    b.send(JSON.stringify(['state', tick, 0, { ...empty(), pairs: tick }]));
  }

  client.poll(0);
  expect(sample(0)).toBe(9);
  b.send('["state",41,1,{}]');
  client.poll(0);
  expect(client.state).toBe('closed');
  client.close();
  expect(client.latest).toBeUndefined();
});

it('bounds UTF-8 bytes and queues, drops only latest and releases on abort', () => {
  const abort = new AbortController();
  const [a, b] = MemoryConnection.pair({ maxBytes: 3, capacity: 2, signal: abort.signal }, 2);
  expect(a.send('éé')).toBe(false);

  for (const value of ['a', 'b']) {
    expect(a.send(value, 'latest')).toBe(true);
  }

  expect(a.send('c')).toBe(true);
  expect(a.send('d')).toBe(false);
  expect([b.receive()?.text, b.receive()?.text]).toEqual(['a', 'c']);
  b.send('z');
  abort.abort();
  expect(a.queued).toBe(0);
  expect(b.send('a')).toBe(false);
  expect(MemoryConnection.pair({ signal: abort.signal })[0].reason).toBe('aborted');
});

it('disconnects undrained peers on reliable backpressure', () => {
  const server = new NetworkServer(protocol);
  const [a, b] = MemoryConnection.pair({ capacity: 1 });
  server.accept(b);
  a.send('["hello",1]');
  server.advance(34, empty);
  expect(a.reason).toBe('send limit');
  expect(server.connections).toBe(0);
});

it('keeps all four pilots visible on join and after a replacement', () => {
  const server = new NetworkServer(protocol);
  const first = join(server);

  for (let i = 0; i < 3; i++) {
    join(server);
  }

  let reef = empty();

  const step = (): void => {
    server.advance(34, (tick, players) => (reef = simulate(reef, tick, players)));
    expect(new Set(reef.divers.map(d => d.position.join(','))).size).toBe(4);
  };

  step();
  first.close();
  server.advance(0, empty);
  join(server);
  step();
  server.close();
});
