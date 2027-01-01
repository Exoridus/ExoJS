import { once } from 'node:events';
import { createServer } from 'node:http';
import { setImmediate } from 'node:timers/promises';

import { expect, test, vi } from 'vitest';
import { WebSocket } from 'ws';

import { DedicatedServer } from '../src/index.ts';
import { listenBrowserTransport, listenWebSocket } from '../src/node.ts';

test('a closing socket retains its listener slot until the peer completes the close handshake', async () => {
  const host = new DedicatedServer({ authenticate: () => undefined, maxConnections: 1 });
  const http = createServer();
  const origin = 'https://game.invalid';
  const stop = listenWebSocket(host, http, origin);
  http.listen(0, '127.0.0.1');
  await once(http, 'listening');
  const address = http.address();

  if (!address || typeof address === 'string') {
    throw new Error('Missing port');
  }

  const connect = () => new WebSocket(`ws://127.0.0.1:${address.port}/session`, { origin });
  // The client's close event can precede the listener releasing its slot.
  const released = new Promise<void>(resolve => {
    http.once('upgrade', (_request, socket) => socket.once('close', () => resolve()));
  });
  const first = connect();

  try {
    await once(first, 'open');
    first.pause();
    host.advance(5000);
    expect(host.connections).toBe(0);
    await expect(once(connect(), 'open')).rejects.toThrow('Unexpected server response: 401');
    first.resume();
    await once(first, 'close');
    await released;
    await setImmediate();
    const next = connect();
    await once(next, 'open');
    next.terminate();
  } finally {
    first.terminate();
    stop();
    http.close();
  }
});

test('a stalled HTTP/3 setup neither blocks the next peer nor survives listener shutdown', async () => {
  const host = new DedicatedServer({ authenticate: () => undefined });
  const setup = (ready: Promise<void>) => ({
    close: vi.fn(),
    closed: new Promise(() => {}),
    ready,
    datagrams: {},
    reliability: 'reliable-only',
    incomingUnidirectionalStreams: {},
    incomingBidirectionalStreams: {},
    createUnidirectionalStream: vi.fn(),
  });
  const stalled = setup(new Promise(() => {})),
    other = setup(Promise.resolve());
  const broken = setup(Promise.resolve());
  const error = new Error('capability failed');
  Object.defineProperty(broken, 'reliability', {
    get() {
      throw error;
    },
  });
  const listener = {
    setRequestCallback: vi.fn(),
    startServer: vi.fn(),
    stopServer: vi.fn(),
    ready: Promise.resolve(),
    sessionStream: () =>
      new ReadableStream({
        start(controller) {
          controller.enqueue(stalled);
          controller.enqueue(broken);
          controller.enqueue(other);
          controller.close();
        },
      }),
  };
  const report = vi.fn();
  const stop = await listenBrowserTransport(host, listener, 'https://test.invalid/session', 'https://game.invalid', report);
  await setImmediate();
  expect(other.close).toHaveBeenCalledOnce();
  expect(stalled.close).not.toHaveBeenCalled();
  stop();
  stop();
  expect(stalled.close).toHaveBeenCalledOnce();
  expect(listener.stopServer).toHaveBeenCalledOnce();
  expect(broken.close).toHaveBeenCalledOnce();
  expect(report).toHaveBeenCalledExactlyOnceWith(error);
});

test('draining after CONNECT observes both native handshake rejections', async () => {
  const host = new DedicatedServer({ authenticate: () => undefined });
  let deliver: (value: unknown) => void = () => {};
  const listener = {
    setRequestCallback: vi.fn(),
    startServer: vi.fn(),
    stopServer: vi.fn(),
    ready: Promise.resolve(),
    sessionStream: () =>
      new ReadableStream({
        start(controller) {
          deliver = value => {
            controller.enqueue(value);
            controller.close();
          };
        },
      }),
  };
  const stop = await listenBrowserTransport(host, listener, 'https://test.invalid/session', 'https://game.invalid', vi.fn());

  let failReady: (e: Error) => void = () => {},
    failClosed: (e: Error) => void = () => {};

  const close = vi.fn(() => {
    failReady(new Error('closed before ready'));
    failClosed(new Error('closed during drain'));
  });
  host.drain();
  deliver({
    ready: new Promise((_, reject) => {
      failReady = reject;
    }),
    closed: new Promise((_, reject) => {
      failClosed = reject;
    }),
    close,
    datagrams: {},
    incomingUnidirectionalStreams: {},
    incomingBidirectionalStreams: {},
    createUnidirectionalStream: vi.fn(),
  });
  await setImmediate();
  expect(close).toHaveBeenCalledOnce();
  expect(host.connections).toBe(0);
  stop();
});

test('releases the native listener when startup fails', async () => {
  const host = new DedicatedServer({ authenticate: () => undefined });
  const listener = {
    setRequestCallback: vi.fn(),
    sessionStream: () => new ReadableStream<unknown>(),
    startServer: vi.fn(),
    stopServer: vi.fn(),
    ready: Promise.reject(new Error('Bind failed')),
  };
  await expect(listenBrowserTransport(host, listener, 'https://test.invalid/session', 'https://game.invalid', vi.fn())).rejects.toThrow(
    'Bind failed',
  );
  expect(listener.stopServer).toHaveBeenCalledOnce();
});
