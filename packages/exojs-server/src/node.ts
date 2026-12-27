import type { Server as HttpServer } from 'node:http';

import { WebSocketServer } from 'ws';

import type { DedicatedServer } from './DedicatedServer.ts';
import { frameBytes, socketWire, transportWire } from './Wire.ts';

/** Use a TLS server or a private listener behind a trusted TLS terminator. */
export const listenWebSocket = (server: DedicatedServer, http: HttpServer, origin: string, path = '/session'): (() => void) => {
  if (!origin || origin === 'null') {
    throw new Error('An explicit origin is required');
  }

  const sockets = new WebSocketServer({
    server: http,
    path,
    maxPayload: frameBytes,
    perMessageDeflate: false,
    verifyClient: (info: { origin: string }) => info.origin === origin && server.available,
  });
  sockets.on('connection', socket => {
    socket.on('error', () => socket.terminate());
    server.accept(socketWire(socket));
  });

  return () => {
    for (const socket of sockets.clients) {
      socket.terminate();
    }

    sockets.close();
  };
};

/** The subset used from a dedicated @fails-components/webtransport Http3Server. */
export interface BrowserListener {
  setRequestCallback(check: (request: { header: Record<string, unknown> }) => Promise<{ status: number; path: string }>): void;
  sessionStream(path: string, options: { noAutoPaths: boolean }): ReadableStream<WebTransport>;
  startServer(): void;
  stopServer(): void;
  ready: Promise<unknown>;
}

/** Own a fresh HTTP/3 listener and require a matching browser origin before accepting CONNECT. */
export const listenBrowserTransport = async (
  server: DedicatedServer,
  listener: BrowserListener,
  endpoint: string,
  origin: string,
  report: (error: unknown) => void,
): Promise<() => void> => {
  const url = new URL(endpoint);

  if (url.protocol !== 'https:' || url.search || url.hash || url.username || url.password || !origin || origin === 'null') {
    throw new Error('Invalid origin or endpoint');
  }

  const path = url.pathname;
  listener.setRequestCallback(({ header }) => {
    const allowed =
      header[':authority'] === url.host &&
      header[':path'] === path &&
      header[':method'] === 'CONNECT' &&
      header[':scheme'] === 'https' &&
      header.origin === origin &&
      server.available;

    return Promise.resolve({ status: allowed ? 200 : 403, path });
  });
  const sessions = listener.sessionStream(path, { noAutoPaths: true }).getReader();
  listener.startServer();
  await listener.ready;
  let stopped = false;
  const stopping = (): boolean => stopped;

  const run = async (): Promise<void> => {
    for (;;) {
      const { value, done } = await sessions.read();

      if (done) {
        return;
      }

      void value.closed.catch(() => undefined);

      try {
        await value.ready;

        if (stopping() || !server.available || value.reliability !== 'supports-unreliable' || value.datagrams.maxDatagramSize < 1024) {
          value.close();
          continue;
        }

        server.accept(transportWire(value));
      } catch (error) {
        report(error);
      }
    }
  };

  void run().catch(report);

  return () => {
    stopped = true;
    listener.stopServer();
  };
};
