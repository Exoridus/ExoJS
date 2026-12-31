import { randomBytes } from 'node:crypto';

import { type DedicatedServer, transportWire } from '../../src/index.ts';
import { listenBrowserTransport } from '../../src/node.ts';

// The load-test binding has no Origin header. Restrict its use to a disposable local lab.
export const listenWebTransport = async (
  server: DedicatedServer,
  address: string,
  endpoint: string,
  certificate: Buffer,
  key: Buffer,
  report: (error: unknown) => void,
): Promise<() => void> => {
  if (!/^127\.0\.0\.1:\d+$/.test(address)) {
    throw new Error('Loopback only');
  }

  if (process.env.QUICHE === '1') {
    const pkg = '@fails-components/webtransport';
    const { Http3Server } = await import(pkg);
    const listener = new Http3Server({
      host: '127.0.0.1',
      defaultDatagramsReadableMode: 'bytes',
      port: Number(address.split(':')[1]),
      cert: certificate.toString(),
      privKey: key.toString(),
      secret: randomBytes(32).toString('hex'),
    });

    return listenBrowserTransport(server, listener, endpoint, `http://${address}`, report);
  }

  const url = new URL(endpoint);

  if (url.protocol !== 'https:' || url.search || url.hash || url.username || url.password) {
    throw new Error('Invalid WebTransport URL');
  }

  const { Server } = await import('@moq/web-transport');
  const listener = Server.bind(address, certificate, key, { idleTimeout: 15000 });
  let closed = false;

  const run = async (): Promise<void> => {
    for (;;) {
      const request = await listener.accept();

      if (!request || closed) {
        return;
      }

      try {
        if ((await request.url) !== url.href || !server.available) {
          await request.reject(403);
          continue;
        }

        const session = await request.ok();

        if (session.reliability !== 'supports-unreliable' || session.datagrams.maxDatagramSize < 1024) {
          void session.closed.catch(report);
          session.close();
          continue;
        }

        server.accept(transportWire(session));
      } catch (error) {
        report(error);
      }
    }
  };

  void run().catch(report);

  return () => {
    closed = true;
    listener.close();
  };
};
