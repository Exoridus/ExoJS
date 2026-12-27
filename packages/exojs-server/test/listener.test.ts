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
