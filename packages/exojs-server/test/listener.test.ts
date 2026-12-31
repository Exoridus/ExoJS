import { setImmediate } from 'node:timers/promises';

import { expect, test, vi } from 'vitest';

import { DedicatedServer } from '../src/index.ts';
import { listenBrowserTransport } from '../src/node.ts';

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
  const listener = {
    setRequestCallback: vi.fn(),
    startServer: vi.fn(),
    stopServer: vi.fn(),
    ready: Promise.resolve(),
    sessionStream: () =>
      new ReadableStream({
        start(controller) {
          controller.enqueue(stalled);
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
  expect(report).not.toHaveBeenCalled();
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
