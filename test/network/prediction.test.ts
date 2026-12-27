import { MemoryConnection, NetworkClient, NetworkPrediction, type NetworkProtocol, NetworkServer } from '@codexo/exojs/network';
import { expect, it } from 'vitest';

import { authority, joinMission, mission, pilot, type Reef } from '../../scripts/network-lab/game.ts';
import { LabLink } from '../../scripts/network-lab/link.ts';

const codec = {
  encode: (n: number) => n,
  decode(n: unknown) {
    if (typeof n !== 'number' || !Number.isSafeInteger(n)) {
      throw new Error('Expected integer');
    }

    return n;
  },
};

const rules: NetworkProtocol<number, number> = { version: 3, inputMode: 'step', input: codec, snapshot: codec };
const options = {
  select: (state: number) => state,
  step: (state: number, command: number) => state * 10 + command,
  distance: (before: number, after: number) => Math.abs(before - after),
};

const start = (capacity = 8) => {
  const [a, b] = MemoryConnection.pair();
  const client = new NetworkClient(a, rules);
  const prediction = new NetworkPrediction(client, { ...options, capacity });
  prediction.advance(0);
  expect(b.receive()?.text).toBe('["hello",3,"step"]');
  b.send('["welcome",3,1,20]');
  b.send('["state",1,0,0]');
  prediction.advance(0);

  return { client, b, prediction };
};

it('rebases exactly the remaining suffix in order, even when one poll batches several snapshots', () => {
  const { prediction, client, b } = start();
  let n = 0;
  prediction.advance(150, () => ++n);
  expect(prediction.current).toBe(123);
  b.send('["state",2,1,4]');
  b.send('["state",2,0,8]');
  b.send('["state",1,0,9]');
  prediction.advance(20);
  expect([prediction.current, prediction.replayed, prediction.correction, prediction.rttMs, client.stale]).toEqual([423, 2, 300, 20, 2]);
  b.send('["state",3,1,5]');
  prediction.advance(5);
  expect(prediction.current).toBe(523);
  expect(prediction.rttMs).toBe(20);
  b.send('["state",4,2,52]');
  b.send('["state",5,3,520]');
  prediction.advance(25);
  expect([prediction.current, prediction.pending, prediction.visible, prediction.rttMs]).toEqual([520, 0, 520, 50]);
  expect(client.sample(3.5, (a, b, t) => a + (b - a) * t)).toBe(28.5);
  prediction.close();
});

it('stalls without sending or discarding history, resumes after ack and drops references on disconnect', () => {
  const { prediction, client, b } = start(2);
  prediction.advance(8000, () => 1);
  expect([client.sequence, prediction.pending, prediction.stalls, b.queued]).toEqual([2, 2, 3, 2]);
  b.send('["state",2,1,1]');
  prediction.advance(50, () => 3);
  expect(prediction.current).toBe(113);
  b.close();
  prediction.advance(0);
  expect([prediction.pending, prediction.current, client.latest]).toEqual([0, undefined, undefined]);
  const fresh = start();
  expect(fresh.client.sequence).toBe(0);
  expect(fresh.prediction.rttMs).toBeUndefined();
  fresh.prediction.close();
});

it('rejects backwards, premature, fractional and unsafe acks or malformed worlds', () => {
  for (const [tick, ack, world] of [
    [3, 0, 0],
    [3, 3, 3],
    [5, 4, 0],
    [3, 1.5, 0],
    [4, 2, 'bad'],
    [2 ** 53, 2, 0],
    [4, 2 ** 53, 0],
  ]) {
    const { prediction, client, b } = start();
    prediction.advance(150, () => 1);
    b.send('["state",2,1,1]');
    b.send(JSON.stringify(['state', tick, ack, world]));
    prediction.advance(0);
    expect(client.reason).toBe('invalid server message');
    expect(prediction.pending).toBe(0);
  }
});

it('does not wrap an exhausted sequence to zero or emit an unsafe command', () => {
  const { client, b } = start();
  Reflect.set(client, '_sequence', Number.MAX_SAFE_INTEGER - 1);
  expect(client.send(3)).toBe(true);
  expect(b.receive()?.text).toBe('["input",9007199254740991,3]');
  expect(client.send(4)).toBe(false);
  expect(client.reason).toBe('sequence exhausted');
});

it('fails closed on mode mismatch, gaps, reordering, duplicates, malformed input or queue overflow', () => {
  const server = new NetworkServer(rules, { commandCapacity: 2 });
  const held = new NetworkClient(MemoryConnection.pair()[0], { ...rules, inputMode: 'held' });
  expect(() => new NetworkPrediction(held, options)).toThrow();
  held.close();

  for (const frames of [
    ['["hello",3]'],
    ['["hello",3,"step"]', '["input",1,{}]'],
    ...[0, 1, 3, 2 ** 53].map(n => ['["hello",3,"step"]', '["input",1,3]', JSON.stringify(['input', n, 3])]),
    ['["hello",3,"step"]', '["input",1,0]', '["input",2,0]', '["input",3,0]'],
  ]) {
    const [a, b] = MemoryConnection.pair();
    server.accept(b);

    for (const frame of frames) {
      a.send(frame);
    }

    server.advance(0, () => 0);
    expect(a.state).toBe('closed');
    expect(server.connections).toBe(0);
  }

  server.close();
});

it('consumes only one input per tick, never repeats an idle turn and keeps smoothing out of replay', () => {
  const server = new NetworkServer(mission);
  const [a, b] = MemoryConnection.pair();
  server.accept(b);
  const client = joinMission(a);
  const prediction = new NetworkPrediction(client, pilot);
  let reef: Reef = { divers: [], pairs: 0, charge: 0 };
  const turn = () => server.advance(34, (tick, players) => (reef = authority(reef, tick, players)));
  prediction.advance(0);
  turn();
  prediction.advance(100, () => ({ target: [900, 280], boost: client.sequence === 0 }));
  expect(prediction.current).toEqual([466, 280]);
  turn();
  prediction.advance(0);
  expect([client.latest?.acknowledged, prediction.correction, prediction.replayed]).toEqual([1, 70, 2]);
  expect(prediction.visible).toEqual([466, 280]);
  expect(prediction.current).toEqual([396, 280]);
  turn();
  turn();
  turn();
  prediction.advance(160);
  expect(client.latest?.acknowledged).toBe(3);
  expect(prediction.visible).toEqual([396, 280]);
  expect(prediction.current).toEqual(reef.divers[0].position);
  prediction.close();
  server.close();
});

it.each([2, 3, 4])('converges deterministically through jitter, sample loss and variable polling with %i peers', count => {
  const run = () => {
    const server = new NetworkServer(mission);
    let reef: Reef = { divers: [], pairs: 0, charge: 0 };
    const fleet = Array.from({ length: count }, (_, i) => {
      const [a, b] = MemoryConnection.pair();
      server.accept(b);
      const link = new LabLink(a);
      link.delay = 80 + i * 35;
      link.jitter = 55;
      const client = joinMission(link);

      return { client, link, prediction: new NetworkPrediction(client, pilot) };
    });
    let corrections = 0;

    for (let i = 0; i < 600; i++) {
      const delta = i % 3 ? 10 : 30;

      for (const { link, prediction, client } of fleet) {
        link.advance(delta);
        const previous = client.latest;
        prediction.advance(delta, () =>
          i >= 450 || link.drop(15) ? undefined : { target: [i % 150 < 75 ? 80 : 920, 240], boost: client.sequence === 1 },
        );

        if (previous !== client.latest && prediction.correction) {
          corrections++;
        }

        link.advance(0);
      }

      server.advance(delta, (tick, players) => (reef = authority(reef, tick, players)));
    }

    expect(corrections).toBe(count);

    for (const { link, prediction, client } of fleet) {
      expect(link.dropped).toBeGreaterThan(0);
      expect(prediction.current).toEqual(pilot.select(reef, client.id));
      expect(prediction.pending).toBe(0);
      expect(client.latest?.acknowledged).toBe(client.sequence);
      prediction.close();
      expect(link.waiting).toBe(0);
    }

    server.close();

    return reef;
  };

  expect(run()).toEqual(run());
});

it('rejects missing or ambiguous local actors even before a valid snapshot in the same poll', () => {
  const local = { id: 1, position: [10, 20] };
  const remote = { id: 2, position: [20, 30] };

  for (const divers of [[], [remote], [local, local], [local, remote, remote]]) {
    const [a, b] = MemoryConnection.pair();
    const client = joinMission(a);
    const prediction = new NetworkPrediction(client, pilot);
    prediction.advance(0);
    b.send('["welcome",2,1,30]');
    b.send(JSON.stringify(['state', 1, 0, { pairs: 0, charge: 0, divers: [local] }]));
    prediction.advance(34, () => ({ target: [100, 100], boost: false }));
    expect(prediction.pending).toBe(1);
    b.send(JSON.stringify(['state', 2, 1, { pairs: 0, charge: 0, divers }]));
    b.send(JSON.stringify(['state', 3, 1, { pairs: 0, charge: 0, divers: [local] }]));
    prediction.advance(34);
    expect(client.reason).toBe('invalid server message');
    expect(client.latest).toBeUndefined();
    expect(prediction.current).toBeUndefined();
    expect(prediction.pending).toBe(0);
  }
});
