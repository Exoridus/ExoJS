import { Component, SceneNode } from '@codexo/exojs';
import {
  MemoryConnection,
  NetworkAuthority,
  NetworkClient,
  type NetworkObject,
  NetworkPrediction,
  NetworkReplica,
  NetworkServer,
} from '@codexo/exojs/network';
import { Node3D } from '@codexo/exojs/rendering/3d';
import { expect, test, vi } from 'vitest';

import { mission, pilot, protocol } from '../../scripts/network-lab/game.ts';
import { type Device, schema, station } from '../../scripts/network-lab/lock.ts';

const door: Device = { kind: 'door', isOpen: false };
const open: Device = { kind: 'door', isOpen: true };
const empty = () => ({ divers: [], pairs: 0, charge: 0 });

const setup = (limit = 4) => {
  const decide = vi.fn((player: number, object: NetworkObject<Device>) => {
    if (object.owner && player !== object.owner) {
      return;
    }

    return object.state.kind === 'door' && object.state.isOpen ? door : open;
  });
  const objects = new NetworkAuthority(schema, { epoch: 17, decide, actionsPerTick: limit });
  const server = new NetworkServer(protocol, { replication: objects });
  const pump = (ms = 0) => server.advance(ms, empty);

  const join = (pending = 16) => {
    const [a, b] = MemoryConnection.pair({}, 1);
    const replica = new NetworkReplica(schema, pending);
    const client = new NetworkClient(a, protocol, { replication: replica });
    server.accept(b);
    client.poll(0);
    pump();
    client.poll(0);

    return { client, replica, a, b };
  };

  return { objects, server, join, pump, decide };
};

test('concurrent intent is serialized, late join receives current values and movement acks remain independent', () => {
  const game = station(10);

  const join = () => {
    const [a, b] = MemoryConnection.pair();
    game.server.accept(b);
    const replica = new NetworkReplica(schema);
    const client = new NetworkClient(a, mission, { replication: replica });
    const predictor = new NetworkPrediction(client, pilot);
    predictor.advance(0);
    game.advance(34);
    predictor.advance(0);

    return { replica, predictor, client };
  };

  const a = join(),
    b = join();
  const results: string[] = [];

  for (const p of [a, b]) {
    p.predictor.advance(34, () => ({ target: [500, 250], boost: false }));
    expect(p.replica.request(1, 'toggle', r => results.push(r))).toBe(true);
  }

  game.advance(34);

  for (const p of [a, b]) {
    p.predictor.advance(0);
    expect(p.replica.get(1)).toMatchObject({ revision: 2, state: open });
    expect(p.client.latest?.acknowledged).toBe(1);
    expect(p.predictor.pending).toBe(0);
  }

  expect(results).toEqual(['accepted', 'stale']);
  const c = join();
  expect(c.replica.get(1)?.state).toEqual(open);
  c.replica.request(2, 'toggle', r => results.push(r));
  game.advance(0);
  c.predictor.advance(0);
  expect(results.at(-1)).toBe('denied');
  expect(c.replica.get(2)?.state).toEqual({ kind: 'breaker', powered: true });
  game.server.close();
});

test('ownership, disconnect cleanup, epoch replay and no ID reuse', () => {
  const { objects, join, pump } = setup();
  const a = join(),
    b = join();
  const id = objects.spawn(door, a.client.id);
  pump();
  b.client.poll(0);
  const receipt = vi.fn();
  b.replica.request(id, 'toggle', receipt);
  pump();
  b.client.poll(0);
  expect(receipt).toHaveBeenCalledWith('denied');
  a.client.close();
  pump();
  b.client.poll(0);
  expect(b.replica.get(id)).toBeUndefined();
  expect(objects.get(id)).toBeUndefined();
  expect(() => objects.spawn(open, a.client.id)).toThrow();
  const next = objects.spawn(door);
  expect(next).toBeGreaterThan(id);
  const c = join();
  c.a.send(JSON.stringify(['action', '17/1', 1, next, 1, '"toggle"']));
  pump();
  expect(c.client.state).toBe('closed');
  expect(objects.get(next)?.state).toEqual(door);
  expect(b.client.state).toBe('active');
});

test('duplicate commands and duplicate results settle once, bounded requests and rate limits', () => {
  const { objects, join, pump, decide } = setup(2);
  const id = objects.spawn(door);
  const { a, b, client, replica } = join(2);
  const receipt = vi.fn();
  replica.request(id, 'toggle', receipt);
  const packet = b.receive()!;
  expect(JSON.parse(packet.text)).toEqual(['action', '17/1', 1, id, 1, '"toggle"']);
  a.send(packet.text);
  a.send(packet.text);
  replica.request(id, 'toggle', receipt);
  expect(replica.request(id, 'toggle')).toBe(false);
  pump();
  client.poll(0);
  expect(receipt.mock.calls).toEqual([['accepted'], ['limited']]);
  expect(decide).toHaveBeenCalledTimes(1);
  expect(objects.get(id)?.revision).toBe(2);
  pump(34);
  client.poll(0);
  replica.request(id, 'toggle', receipt);
  a.close();
  client.poll(0);
  client.close();
  expect(receipt.mock.calls.at(-1)).toEqual(['closed']);
  expect(replica.get(id)).toBeUndefined();
});

test('no unchanged traffic, coalesced updates, no transient spawns or resurrection', () => {
  const { objects, join, pump } = setup();
  const id = objects.spawn(door);
  const { a, b, client, replica } = join();
  objects.set(id, door);

  for (let i = 0; i < 1000; i++) {
    objects.despawn(objects.spawn(open));
  }

  pump();
  expect(a.queued).toBe(0);
  objects.set(id, open);
  objects.set(id, door);
  pump();
  const packet = a.receive()!;
  expect(JSON.parse(packet.text)).toEqual(['objects', '17/1', 2, [[id, 3, 0, '[0,false]']]]);
  b.send(packet.text);
  b.send(packet.text);
  client.poll(0);
  expect(replica.get(id)?.revision).toBe(3);
  b.send(JSON.stringify(['objects', '17/1', 3, [[id, 2, 0, '[0,true]']]]));
  client.poll(0);
  expect(replica.get(id)?.state).toEqual(door);
  b.send(JSON.stringify(['objects', '17/1', 4, [[id]]]));
  b.send(JSON.stringify(['objects', '17/1', 5, [[id, 4, 0, '[0,true]']]]));
  client.poll(0);
  expect(replica.get(id)).toBeUndefined();
  expect(client.state).toBe('active');
});

test.each([
  ['objects', '17/1', 3, [[1]]],
  ['objects', '17/1', 2, [[1, 2, 0, '[0,1]']]],
  ['objects', '17/1', 2, [[1, 2, 1, '[0,true]']]],
  ['objects', '17/2', 2, [[1]]],
  ['result', '17/1', 1, 'accepted'],
  ['objects', '17/1', 2, [[1, 2, 0, `${' '.repeat(33)}[0,true]`]]],
])('invalid server frame fails closed %#', (...frame) => {
  const { objects, join } = setup();
  objects.spawn(door);
  const { b, client, replica } = join();
  b.send(JSON.stringify(frame));
  client.poll(0);
  expect(client.state).toBe('closed');
  expect(replica.get(1)).toBeUndefined();
});

test.each([
  ['action', '17/1', 1, 1, 1, 'true'],
  ['action', '17/1', 2, 1, 1, '"toggle"'],
  ['action', '17/1', 1, 1, 1, `${' '.repeat(33)}"toggle"`],
  ['action', '17/1', 1, 1, 1, '"toggle"', 2],
  ['objects', '17/1', 1, [[1]]],
])('invalid requests cannot write authority %#', (...frame) => {
  const { objects, join, pump, decide } = setup();
  objects.spawn(door);
  const { a, client } = join();
  a.send(JSON.stringify(frame));
  pump();
  expect(client.state).toBe('closed');
  expect(decide).not.toHaveBeenCalled();
  expect(objects.get(1)?.state).toEqual(door);
});

test('schema handshake, detached snapshots and enforced limits', () => {
  const { objects, server, pump } = setup();

  for (let i = 0; i < 8; i++) {
    objects.spawn(door);
  }

  expect(() => objects.spawn(open)).toThrow();
  Object.assign(objects.get(1)!.state, { isOpen: true });
  expect(objects.get(1)?.state).toEqual(door);
  const [a, b] = MemoryConnection.pair();
  server.accept(b);
  const client = new NetworkClient(a, protocol, { replication: new NetworkReplica({ ...schema, version: 2 }) });
  client.poll(0);
  pump();
  expect(client.reason).toBe('protocol mismatch');
  expect(() => new NetworkServer(protocol, { replication: objects })).toThrow();
});

test('a dimension-neutral component follows only its explicit binding and unsubscribes on detach', () => {
  const { objects, join, pump } = setup();
  const id = objects.spawn(door);
  const { client, replica } = join();
  class Panel extends Component<SceneNode | Node3D> {
    private stop?: () => void;

    protected override onAttach(): void {
      this.stop = replica.observe((key, object) => {
        if (key === id) {
          this.node.visible = object?.state.kind === 'door' && !object.state.isOpen;
        }
      });
    }

    protected override onDetach(): void {
      this.stop?.();
    }
  }
  const flat = new SceneNode(),
    spatial = new Node3D();
  flat.addComponent(new Panel());
  spatial.addComponent(new Panel());
  objects.set(id, open);
  pump();
  client.poll(0);
  expect([flat.visible, spatial.visible]).toEqual([false, false]);
  flat.removeComponent(Panel);
  objects.set(id, door);
  pump();
  client.poll(0);
  expect([flat.visible, spatial.visible]).toEqual([false, true]);
  client.close();
  expect(spatial.visible).toBe(false);
  spatial.destroy();
  flat.destroy();
});

test('cleanup completes other callbacks even if an observer fails', () => {
  const { objects, join } = setup();
  const id = objects.spawn(open);
  const { client, replica } = join();
  const receipt = vi.fn(),
    apply = vi.fn();
  replica.observe((_, object) => {
    if (!object) {
      throw new Error('detach');
    }
  });
  replica.observe(apply);
  replica.request(id, 'toggle', receipt);
  expect(() => client.close()).toThrow('detach');
  expect(apply).toHaveBeenLastCalledWith(id, undefined);
  expect(receipt).toHaveBeenCalledWith('closed');
  expect(replica.get(id)).toBeUndefined();
});

test('one stalled subscriber cannot strand its owned objects on healthy replicas', () => {
  const { objects, join, pump, server } = setup();
  const stalled = join();
  const other = join();
  const id = objects.spawn(door, stalled.client.id);
  pump();
  other.client.poll(0);
  expect(other.replica.get(id)?.state).toEqual(door);

  for (let i = 0; i < 63; i++) {
    expect(stalled.b.send('[]')).toBe(true);
  }

  objects.set(id, open);
  pump();
  expect(server.connections).toBe(1);
  pump();
  other.client.poll(0);
  expect(other.client.state).toBe('active');
  expect(other.replica.get(id)).toBeUndefined();
});

test('a failed despawn hook does not leave another binding visible', () => {
  const { objects, join, pump } = setup();
  const id = objects.spawn(open);
  const { client, replica } = join();
  const apply = vi.fn();
  replica.observe((_, object) => {
    if (!object) {
      throw new Error('detach');
    }
  });
  replica.observe(apply);
  objects.despawn(id);
  pump();
  client.poll(0);
  expect(client.state).toBe('closed');
  expect(apply).toHaveBeenLastCalledWith(id, undefined);
  expect(apply).toHaveBeenCalledTimes(2);
});

test.each(['local', 'remote'])('prediction drops pending inputs on %s shutdown despite a throwing hook', side => {
  const game = station(9);
  const [a, b] = MemoryConnection.pair();
  game.server.accept(b);
  const replica = new NetworkReplica(schema);
  const client = new NetworkClient(a, mission, { replication: replica });
  const prediction = new NetworkPrediction(client, pilot);
  replica.observe((_, object) => {
    if (!object) {
      throw new Error('detach');
    }
  });
  prediction.advance(0);
  game.advance(34);
  prediction.advance(34, () => ({ target: [400, 240], boost: false }));
  expect(prediction.pending).toBe(1);

  if (side === 'local') {
    expect(() => prediction.close()).toThrow('detach');
  } else {
    game.server.close();
    expect(() => prediction.advance(0)).toThrow('detach');
  }

  expect(prediction.pending).toBe(0);
  expect(prediction.current).toBeUndefined();
  expect(prediction.visible).toBeUndefined();
  game.server.close();
});
