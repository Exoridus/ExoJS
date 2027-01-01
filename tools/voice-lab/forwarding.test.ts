import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import test from 'node:test';
import { setImmediate as flush } from 'node:timers/promises';
import type { types as rtc } from 'mediasoup';
import type { WebSocket } from 'ws';
import { Forwarding } from './forwarding.ts';
import { World } from './world.ts';

// Hold back the close event independently of the server initiating a close.
class Socket extends EventEmitter {
  readyState = 1;
  bufferedAmount = 0;
  send() {}
  code?: number;
  close(code: number) {
    this.code = code;
    this.readyState = 2;
  }
  terminate() {
    this.finish();
  }
  finish() {
    this.readyState = 3;
    this.emit('close');
  }
  async request(op: string, data: unknown) {
    this.emit('message', Buffer.from(JSON.stringify({ id: 1, op, data })), false);
    await flush();
  }
}

test('late close after readmission cannot orphan replacement transports', async () => {
  const world = new World();
  const key = world.spawn('A', 'crew', 120, 180);
  const closed: string[] = [];
  const router = {
    createWebRtcTransport: async () => ({
      on() {},
      close() {
        closed.push('closed');
      },
    }),
  };
  const voice = new Forwarding(router as unknown as rtc.Router, world);
  const join = async () => {
    const socket = new Socket();
    voice.attach(socket as unknown as WebSocket);
    await socket.request('join', world.issue(key));
    await socket.request('setup', {});
    return socket;
  };
  const old = await join();
  world.set(key, { hidden: true });
  voice.update();
  assert.equal(closed.length, 2);
  world.set(key, { hidden: false });
  const replacement = await join();
  old.finish();
  assert.equal(voice.peers.get(key)?.socket, replacement as unknown as WebSocket);
  world.remove(key);
  voice.update();
  assert.equal(closed.length, 4);
  assert.equal(voice.peers.size, 0);
  replacement.finish();
});

test('pending signaling counts against admission and oversized frames release that slot', () => {
  const voice = new Forwarding({} as rtc.Router, new World(), undefined, { maxSockets: 1 });
  const first = new Socket(),
    second = new Socket(),
    third = new Socket();
  voice.attach(first as unknown as WebSocket);
  voice.attach(second as unknown as WebSocket);
  assert.equal(second.readyState, 3);
  first.emit('message', Buffer.alloc(16385), false);
  assert.equal(first.readyState, 3);
  voice.attach(third as unknown as WebSocket);
  assert.equal(third.readyState, 1);
  voice.close();
  assert.equal(third.readyState, 3);
  assert.equal(voice.peers.size, 0);
});

test('only a new valid ticket can supersede an attached peer before its heartbeat expires', async () => {
  const world = new World();
  const key = world.spawn('A', 'crew', 100, 100);
  let closed = 0;
  const router = {
    createWebRtcTransport: async () => ({
      on() {},
      close() {
        closed++;
      },
    }),
  };
  const voice = new Forwarding(router as unknown as rtc.Router, world);
  const attach = async (ticket: string) => {
    const s = new Socket();
    voice.attach(s as unknown as WebSocket);
    await s.request('join', ticket);
    return s;
  };
  try {
    const ticket = world.issue(key);
    const old = await attach(ticket);
    await old.request('setup', {});
    const stale = world.issue(key);
    const fresh = world.issue(key);
    for (const invalid of [ticket, stale, key, 'invalid']) {
      const intruder = await attach(invalid);
      assert.equal(intruder.code, 4003);
      intruder.finish();
      assert.equal(voice.peers.get(key)?.socket, old as unknown as WebSocket);
      assert.equal(closed, 0);
    }
    const next = await attach(fresh);
    assert.equal(voice.peers.get(key)?.socket, next as unknown as WebSocket);
    assert.equal(closed, 2);
    assert.equal(old.code, 4003);
    old.finish();
    await next.request('setup', {});
    assert.ok(voice.peers.get(key)?.down);
    const replay = await attach(fresh);
    assert.equal(replay.code, 4003);
    assert.equal(voice.peers.get(key)?.socket, next as unknown as WebSocket);
    voice.revoke(key);
    assert.equal(next.code, 4003);
    assert.equal(closed, 4);
    next.finish();
    replay.finish();
  } finally {
    voice.close();
  }
});

test('worker shutdown is retryable, policy loss is terminal and neither retains media', async () => {
  const world = new World();
  const voice = new Forwarding({} as rtc.Router, world);
  const pilot = async (name: string) => {
    const key = world.spawn(name, 'crew', 100, 100);
    const s = new Socket();
    voice.attach(s as unknown as WebSocket);
    await s.request('join', world.issue(key));
    return { key, s };
  };
  const a = await pilot('a'),
    b = await pilot('b');
  world.set(a.key, { hidden: true });
  voice.update();
  assert.equal(a.s.code, 4003);
  voice.close();
  assert.equal(b.s.code, 1012);
  assert.equal(b.s.readyState, 2);
  assert.equal(voice.peers.size, 0);
  a.s.finish();
  b.s.finish();
});

test('an already closed socket cannot occupy the last handshake slot', () => {
  const voice = new Forwarding({} as rtc.Router, new World(), undefined, { maxSockets: 1 });
  const dead = new Socket(),
    next = new Socket();
  dead.finish();
  voice.attach(dead as unknown as WebSocket);
  voice.attach(next as unknown as WebSocket);
  try {
    assert.equal(next.readyState, 1);
  } finally {
    voice.close();
  }
});

test('a publisher losing only send access can still listen', async () => {
  const world = new World();
  const key = world.spawn('A', 'crew', 100, 100);
  const voice = new Forwarding({} as rtc.Router, world);
  const s = new Socket();
  voice.attach(s as unknown as WebSocket);
  await s.request('join', world.issue(key));
  let closed = false;
  const p = voice.peers.get(key)!;
  p.producer = {
    close: () => {
      closed = true;
    },
  } as unknown as rtc.Producer;
  world.set(key, { publish: false });
  await s.request('transmit', true);
  voice.update();
  try {
    assert.ok(closed);
    assert.equal(p.producer, undefined);
    assert.ok(voice.peers.get(key) === p);
    assert.equal(s.readyState, 1);
  } finally {
    voice.close();
    s.finish();
  }
});

test('a queued control after a room change observes terminal revocation before the policy tick', async () => {
  const world = new World();
  const key = world.spawn('A', 'crew', 100, 100);
  const voice = new Forwarding({} as rtc.Router, world);
  const s = new Socket();
  voice.attach(s as unknown as WebSocket);
  await s.request('join', world.issue(key));
  const pending = s.request('deaf', false);
  world.set(key, { room: 'away' });
  await pending;
  try {
    assert.equal(s.code, 4003);
    assert.equal(voice.peers.size, 0);
  } finally {
    s.finish();
    voice.close();
  }
});
