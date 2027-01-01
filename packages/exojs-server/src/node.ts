import type { Server as HttpServer } from 'node:http';

import { WebSocketServer } from 'ws';

import type { DedicatedServer } from './DedicatedServer.ts';
import { frameBytes, socketWire, transportWire } from './Wire.ts';

/** Use a TLS server or a private listener behind a trusted TLS terminator. */
export const listenWebSocket = (server: DedicatedServer, http: HttpServer, origin: string, path = '/session'): (() => void) => {
  if (!origin || origin === 'null') {
    throw new Error('An explicit origin is required');
  }

  const sockets: WebSocketServer = new WebSocketServer({
    server: http,
    path,
    maxPayload: frameBytes,
    perMessageDeflate: false,
    verifyClient: (info: { origin: string; req: { url?: string | undefined } }) =>
      info.origin === origin && info.req.url === path && sockets.clients.size < server.maxConnections && server.available,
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
  sessionStream(path: string, options: { noAutoPaths: boolean }): { getReader(): { read(): Promise<{ done?: boolean; value?: unknown }> } };
  startServer(): void;
  stopServer(): void;
  ready: Promise<unknown>;
}

const isSession = (value: unknown): value is WebTransport =>
  typeof value === 'object' &&
  value !== null &&
  'closed' in value &&
  'ready' in value &&
  'close' in value &&
  'datagrams' in value &&
  'incomingUnidirectionalStreams' in value &&
  'incomingBidirectionalStreams' in value &&
  'createUnidirectionalStream' in value;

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
  const pending = new Map<WebTransport, ReturnType<typeof setTimeout>>();
  let stopped = false;
  listener.setRequestCallback(({ header }) => {
    const allowed =
      header[':authority'] === url.host &&
      header[':path'] === path &&
      header[':method'] === 'CONNECT' &&
      header[':scheme'] === 'https' &&
      header.origin === origin &&
      !stopped &&
      pending.size < 32 &&
      server.available;

    return Promise.resolve({ status: allowed ? 200 : 403, path });
  });
  const sessions = listener.sessionStream(path, { noAutoPaths: true }).getReader();

  try {
    listener.startServer();
    await listener.ready;
  } catch (error) {
    stopped = true;
    listener.stopServer();

    throw error;
  }

  const finish = (session: WebTransport): boolean => {
    clearTimeout(pending.get(session));

    return pending.delete(session);
  };

  const cancel = (session: WebTransport): void => {
    if (finish(session)) {
      session.close();
    }
  };

  const prepare = (session: WebTransport): void => {
    void session.closed.then(
      () => finish(session),
      () => finish(session),
    );

    if (stopped || !server.available || pending.size >= 32) {
      // Draining can race a previously accepted CONNECT. Early close rejects both promises.
      void session.ready.catch(() => undefined);
      session.close();

      return;
    }

    pending.set(
      session,
      setTimeout(() => cancel(session), 5000),
    );
    void session.ready
      .then(() => {
        if (!pending.has(session)) {
          return;
        }

        if (stopped || !server.available || session.reliability !== 'supports-unreliable' || session.datagrams.maxDatagramSize < 1024) {
          cancel(session);

          return;
        }

        server.accept(transportWire(session));
        finish(session);
      })
      .catch((error: unknown) => {
        cancel(session);
        report(error);
      });
  };

  const run = async (): Promise<void> => {
    for (;;) {
      const { value, done } = await sessions.read();

      if (done === true) {
        return;
      }

      // Node and DOM differ in their stream reader overloads. Check the adapter boundary at runtime.
      if (!isSession(value)) {
        report(new TypeError('Expected a WebTransport session'));
        continue;
      }

      prepare(value);
    }
  };

  void run().catch(report);

  return () => {
    if (stopped) {
      return;
    }

    stopped = true;

    for (const session of [...pending.keys()]) {
      cancel(session);
    }

    listener.stopServer();
  };
};
