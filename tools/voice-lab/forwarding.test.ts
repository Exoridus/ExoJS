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
  close() {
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
