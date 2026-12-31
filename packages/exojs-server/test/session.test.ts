import { setImmediate } from 'node:timers/promises';

import { NetworkAuthority, NetworkClient, NetworkPrediction, NetworkReplica, NetworkServer } from '@codexo/exojs/network';
import { expect, test, vi } from 'vitest';

import { SessionClient } from '../src/client.ts';
import { DedicatedServer, type SessionOptions, socketWire, Wire } from '../src/index.ts';

const number = {
  encode: (n: number) => n,
  decode(value: unknown) {
    if (typeof value !== 'number' || !Number.isSafeInteger(value)) {
      throw new Error('Bad integer');
    }

    return value;
  },
};

const schema = { version: 3, intent: number, sample: number, view: number };
const options: SessionOptions<number, number, number, number> = {
  schema,
  state: number,
  initial: 0,
  admit: subject => subject !== 'blocked',
  project: state => state,
  decide: (state, member, intent) => (member.subject === 'viewer' ? undefined : state + intent),
  priority: (recipient, source, value) => (recipient.id === source.id || value < 0 ? undefined : value),
  fanout: 1,
  pastTicks: 2,
  futureTicks: 1,
};
const authenticate = (token: string) => (token === 'bad' ? undefined : token);

const start = (changes: Partial<typeof options> = {}) => {
  const host = new DedicatedServer({ authenticate });
  const room = host.register('a', { ...options, ...changes });

  return { host, room };
};

// Deterministic unit boundary. Native connection tests live in the browser lab.
const pair = (host: DedicatedServer) => {
  const a: Wire = new Wire(
    'websocket',
    async (_, text) => {
      b.read(text);
    },
    () => b.close(),
  );
  const b: Wire = new Wire(
    'websocket',
    async (_, text) => {
      a.read(text);
    },
    () => a.close(),
  );
  host.accept(b);

  return a;
};

const join = (host: DedicatedServer, credential: string, session = 'a') => SessionClient.join(pair(host), schema, { session, credential });

test('serializes competing writes, denies unauthorized intents and protects a second clock', async () => {
  const { host, room } = start();
  const other = host.register('b', { ...options, tickRate: 10 });
  const [one, two, viewer, third] = await Promise.all([join(host, 'p'), join(host, 'q'), join(host, 'viewer'), join(host, 'p', 'b')]);
  const results: string[] = [];

  for (const c of [one, two, viewer]) {
    c.onResult = (_, result) => results.push(result);
  }

  viewer.action(3);
  const first = one.action(4)!;
  two.action(7);
  one.retry(first);
  third.action(9);
  await setImmediate();
  host.advance(100);
  expect(results.sort()).toEqual(['accepted', 'accepted', 'conflict', 'denied']);
  expect([room.state, other.state, room.tick, other.tick]).toEqual([4, 9, 3, 1]);
  expect([one.view, two.view, third.view]).toEqual([4, 4, 9]);
  expect(threeIdentities(one.id, two.id, third.id)).toBe(true);
  one.retry({ ...first, payload: 100 });
  await setImmediate();
  expect(one.connection.state).toBe('closed');
  expect(room.state).toBe(4);
  host.stop();
});
const threeIdentities = (...ids: string[]) => new Set(ids).size === 3;

test('checks transport, version and auth before allocating a seat, caps pending joins and cancels late auth', async () => {
  const { host, room } = start({ capacity: 1 });
  await expect(join(host, 'bad')).rejects.toThrow();
  await expect(join(host, 'blocked')).rejects.toThrow();
  await expect(SessionClient.join(pair(host), { ...schema, version: 2 }, { session: 'a', credential: 'x' })).rejects.toThrow();
  const bad = pair(host);
  bad.send('ordered', ['join', 1, 'a', 3, 'h3', 'x', '']);
  await setImmediate();
  expect(bad.reason).toBeDefined();
  await join(host, 'p');
  await expect(join(host, 'q')).rejects.toThrow();
  expect(room.size).toBe(1);
  host.stop();
  let resume: (subject: string) => void = () => {};
  const pending = new DedicatedServer({
    maxPending: 1,
    authenticate: () =>
      new Promise<string>(resolve => {
        resume = resolve;
      }),
  });
  const spare = pending.register('a', options);
  const request = join(pending, 'wait');
  expect(pair(pending).reason).toBeDefined();
  pending.advance(5001);
  resume('late');
  await expect(request).rejects.toThrow();
  expect(spare.size).toBe(0);
});

test('validates streams, sequence, codecs and byte quotas', async () => {
  for (const [lane, frame] of [
    ['latest', ['action', 1, 0, 0, 2]],
    ['ordered', ['action', 2, 0, 0, 2]],
    ['ordered', ['action', 1, 0, 0, '2']],
    ['ordered', ['network', 'x']],
  ] as const) {
    const { host, room } = start();
    const wire = pair(host);
    await SessionClient.join(wire, schema, { session: 'a', credential: 'x' });
    wire.send(lane, [...frame]);
    expect(wire.reason).toBeDefined();
    expect(room.revision).toBe(0);
  }

  const host = new DedicatedServer({ authenticate, bytesPerSecond: 145 });
  host.register('a', options);
  const wire = pair(host);
  await SessionClient.join(wire, schema, { session: 'a', credential: 'x' });
  wire.send('ordered', ['action', 1, 0, 0, 'ü'.repeat(30)]);
  expect(host.stats.limited).toBe(1);
});

test('accepts a short delay, consumes stale and future requests, and evicts old receipts without executing again', async () => {
  const { host, room } = start({ allowRebase: true });
  const client = await join(host, 'x');
  const results: string[] = [];
  client.onResult = (_, r) => results.push(r);
  host.advance(100);
  const issue = (sequence: number, tick: number) => client.retry({ sequence, tick, revision: 0, member: client.id, payload: 1 });
  issue(1, 1);
  issue(2, 0);
  issue(3, 5);

  for (let i = 4; i <= 35; i++) {
    issue(i, 3);
  }

  issue(1, 1);
  await setImmediate();
  expect(results.slice(0, 3)).toEqual(['accepted', 'late', 'late']);
  expect(results.at(-1)).toBe('expired');
  expect(room.state).toBe(33);
  host.stop();
});

test('coalesces by sender, respects interest and priority, keeps independent reads available', async () => {
  const { host, room } = start();
  const [one, two, three] = await Promise.all([join(host, 'x'), join(host, 'y'), join(host, 'z')]);
  const samples = vi.fn();
  one.onSample = samples;
  one.onView = vi.fn();
  two.sample(4);
  two.sample(6);
  three.sample(5);
  one.read();
  await setImmediate();
  host.advance(34);
  three.sample(-1);
  host.advance(34);
  expect(samples.mock.calls).toEqual([[two.id, 6, 1]]);
  expect(one.onView).toHaveBeenCalledWith(0, 'independent');
  expect(room.stats.skipped).toBe(1);
  host.stop();
});

test('drops delayed first samples across lanes while accepting the one-second boundary', async ({ onTestFinished }) => {
  const clock = vi.spyOn(performance, 'now').mockReturnValue(0);
  onTestFinished(() => {
    clock.mockRestore();
  });
  const { host } = start();
  const wire = pair(host);
  const client = await SessionClient.join(wire, schema, { session: 'a', credential: 'x' });
  const samples = vi.fn();
  client.onSample = samples;
  wire.read('O["clock",181]');
  wire.read('D["sample","gone",1,7]');
  wire.read('D["sample","recent",151,8]');
  wire.read('D["sample","recent",150,9]');
  expect(samples.mock.calls).toEqual([['recent', 8, 151]]);
  host.stop();
});

test('resumes only the authenticated subject before expiry, preserving a lost result through a compatible handover', async () => {
  const { host } = start();
  const before = await join(host, 'x');
  const original = before.action(4)!;
  host.drain();
  await setImmediate();
  expect(before.draining).toBe(true);
  expect(pair(host).reason).toBeDefined();
  const [saved] = host.stop();
  const next = new DedicatedServer({ authenticate });
  expect(() => next.register('a', { ...options, schema: { ...schema, version: 4 } }, saved)).toThrow();
  const room = next.register('a', options, JSON.parse(JSON.stringify(saved)));
  const resume = (credential: string) => SessionClient.join(pair(next), schema, { session: 'a', credential, resume: before.resume });
  await expect(resume('y')).rejects.toThrow();
  const after = await resume('x');
  expect(after.resumed).toBe(true);
  expect(after.id).toBe(before.id);
  expect(after.view).toBe(4);
  after.retry(original);
  await setImmediate();
  expect(room.state).toBe(4);
  expect(room.stats.retries).toBe(1);
  await expect(resume('x')).rejects.toThrow();
  after.close();
  const now = vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 31000);

  try {
    await expect(resume('x')).rejects.toThrow();
  } finally {
    now.mockRestore();
  }

  next.stop();
});

test('backpressure isolates slow writes, reserves reliable capacity and bounds newest samples', () => {
  const pending = new Wire(
    'h3',
    () => new Promise<void>(() => {}),
    () => {},
  );

  for (let i = 0; i < 500; i++) {
    pending.send('latest', [i], 'cursor');
  }

  expect(pending.stats.coalesced).toBe(498);
  expect(pending.send('latest', ['x'.repeat(1050)])).toBe(false);
  expect(pending.send('independent', ['read'])).toBe(true);

  for (let i = 0; i < 100; i++) {
    pending.send('ordered', [i]);
  }

  expect(pending.reason).toBe('backpressure');
  expect(pending.bufferedBytes).toBe(0);
});

test('pumps existing step prediction, ordered authority, replica and movement acknowledgements unchanged', async () => {
  const protocol = { version: 1, inputMode: 'step' as const, input: number, snapshot: number };
  const model = { version: 1, state: number, action: number };
  const authority = new NetworkAuthority(model, { epoch: 1, decide: (_, obj, n) => obj.state + n });
  const id = authority.spawn(5);
  const simulation = new NetworkServer(protocol, { replication: authority });
  let position = 0;
  const { host } = start({
    connected: (_, connection) => simulation.accept(connection),
    step: () => simulation.advance(1000 / 30, (_, players) => (position += players[0]?.input ?? 0)),
  });
  const client = await join(host, 'pilot');
  const replica = new NetworkReplica(model);
  const engine = new NetworkClient(client.connection, protocol, { replication: replica });
  const prediction = new NetworkPrediction(engine, { select: x => x, step: (x, n) => x + n, distance: (a, b) => Math.abs(a - b) });
  prediction.advance(0);
  host.advance(34);
  await setImmediate();
  prediction.advance(0);
  expect(replica.get(id)?.state).toBe(5);
  expect(replica.request(id, 3)).toBe(true);
  prediction.advance(34, () => 2);
  await setImmediate();
  host.advance(34);
  await setImmediate();
  prediction.advance(0);
  expect(replica.get(id)?.state).toBe(8);
  expect(engine.latest?.acknowledged).toBe(1);
  expect(prediction.current).toBe(2);
  expect(prediction.pending).toBe(0);
  host.stop();
  simulation.close();
});

test('application admission and projection fail before welcome without stranding a fresh seat', async () => {
  let attempt = 0;
  const { host, room } = start({
    capacity: 1,
    connected: (_, connection) => {
      attempt++;

      if (attempt === 1) {
        return false;
      }

      if (attempt === 2) {
        connection.close();
      }

      if (attempt === 3) {
        throw new Error('test');
      }

      return true;
    },
    project: state => {
      if (attempt === 4) {
        throw new Error('test');
      }

      return state;
    },
  });

  for (let i = 0; i < 4; i++) {
    await expect(join(host, 'x')).rejects.toThrow();
    expect(room.size).toBe(0);
  }

  const next = await join(host, 'x');
  expect(next.resumed).toBe(false);
  expect(room.size).toBe(1);
  host.stop();
});

test('a failed welcome write releases a fresh reservation', async () => {
  const { host, room } = start({ capacity: 1 });
  const failed = new Wire(
    'websocket',
    () => Promise.reject(new Error('closed')),
    () => {},
  );
  host.accept(failed);
  failed.read('O["join",1,"a",3,"websocket","x",""]');
  await setImmediate();
  expect(failed.reason).toBe('write failed');
  expect(room.size).toBe(0);
  await join(host, 'y');
  host.stop();
});

test('unconfirmed welcomes time out and cannot reserve a resume slot', async () => {
  const { host, room } = start({ capacity: 1 });
  const unconfirmed = pair(host);
  unconfirmed.onFrame = () => {};
  unconfirmed.send('ordered', ['join', 1, 'a', 3, 'websocket', 'one', '']);
  await setImmediate();
  expect(room.size).toBe(1);
  host.advance(5001);
  expect(room.size).toBe(0);
  await join(host, 'two');
  host.stop();
});

test('outstanding authentication retains its concurrency slot until cancellation settles', async () => {
  let resolve: (value: string) => void = () => {};
  const host = new DedicatedServer({
    maxPending: 1,
    authenticate: () =>
      new Promise<string>(done => {
        resolve = done;
      }),
  });
  host.register('a', options);
  const wire = pair(host);
  wire.send('ordered', ['join', 1, 'a', 3, 'websocket', 'one', '']);
  wire.close();
  expect(host.available).toBe(false);
  resolve('late');
  await setImmediate();
  expect(host.available).toBe(true);
  expect(host.connections).toBe(0);
});

test('refuses closing sockets and reports synchronous send failure to Core callers', () => {
  const socket = {
    readyState: 2,
    bufferedAmount: 0,
    send: vi.fn(),
    close: vi.fn(),
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
  };
  expect(socketWire(socket).reason).toBeDefined();
  socket.readyState = 1;
  const wire = socketWire(socket);
  socket.readyState = 2;
  expect(wire.send('ordered', ['read'])).toBe(false);
  expect(socket.send).not.toHaveBeenCalled();
});

test('retires and replaces one session with a compatible checkpoint while the other stays open', async () => {
  const { host } = start();
  const other = host.register('b', options);
  const a = await join(host, 'a'),
    b = await join(host, 'b', 'b');
  a.action(3);
  await setImmediate();
  const saved = host.retire('a');
  expect(saved?.revision).toBe(1);
  expect(a.connection.state).toBe('closed');
  expect(b.connection.state).toBe('open');
  const restored = host.register('a', options, saved);
  b.action(4);
  expect([restored.state, other.state]).toEqual([3, 4]);
  host.stop();
});

test('a late result reanchors the client after bounded catch-up without relaxing timing policy', async () => {
  const { host, room } = start();
  const clock = vi.spyOn(performance, 'now').mockReturnValue(0);

  try {
    const client = await join(host, 'x');
    const results: string[] = [];
    client.onResult = (_, result) => results.push(result);
    clock.mockReturnValue(1000);
    host.advance(1000);
    expect(room.tick).toBe(5);
    expect(client.tick).toBe(30);
    client.action(10);
    await setImmediate();
    expect(results).toEqual(['late']);
    expect(client.tick).toBe(5);
    client.action(2);
    await setImmediate();
    expect(results).toEqual(['late', 'accepted']);
    expect(room.state).toBe(2);
  } finally {
    clock.mockRestore();
    host.stop();
  }
});
