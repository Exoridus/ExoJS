import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { join } from 'node:path';

import { build } from 'esbuild';

import { DedicatedServer } from '../../src/index.ts';
import { listenWebSocket } from '../../src/node.ts';
import { certificate } from './cert.ts';
import { rules } from './schema.ts';
import { listenWebTransport } from './transport.ts';

export const serve = async (port: number, h3: boolean) => {
  const address = `127.0.0.1:${port}`,
    origin = `http://${address}`,
    endpoint = `https://${address}/session`;
  const tickets = new Map<string, number>();
  const host = new DedicatedServer({
    authenticate: credential => ((tickets.get(credential) ?? 0) > Date.now() ? credential : undefined),
    observe: e => {
      if (process.env.DEBUG_SERVER) {
        console.log(e);
      }
    },
  });
  const game = host.register('stars', rules(false));
  const board = host.register('board', rules(true));
  const html = readFileSync(join(import.meta.dirname, 'index.html'));
  const bundle = await build({
    entryPoints: [join(import.meta.dirname, 'app.ts')],
    format: 'esm',
    target: 'es2022',
    write: false,
    bundle: true,
  });
  const cert = h3 ? certificate() : undefined;
  const http = createServer((req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader(
      'Content-Security-Policy',
      `default-src 'self'; style-src 'unsafe-inline'; frame-ancestors 'none'; connect-src 'self' ws://${address} ${
        endpoint
      } https://127.0.0.1:18991`,
    );

    if (req.headers.host !== address) {
      res.writeHead(403).end();

      return;
    }

    if (req.url === '/ticket' && req.method === 'POST' && req.headers.origin === origin && host.available) {
      for (const [id, end] of tickets) {
        if (end <= Date.now()) {
          tickets.delete(id);
        }
      }

      if (tickets.size >= 256) {
        res.writeHead(429).end();

        return;
      }

      const credential = randomUUID();
      tickets.set(credential, Date.now() + 3600000);
      res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify({ credential, hash: cert?.hash }));
    } else if (req.url === '/app.js') {
      res.writeHead(200, { 'Content-Type': 'text/javascript' }).end(bundle.outputFiles[0]!.contents);
    } else if (req.url?.split('?')[0] === '/' || req.url?.split('?')[0] === '/board') {
      res.writeHead(200, { 'Content-Type': 'text/html' }).end(html);
    } else {
      res.writeHead(404).end();
    }
  });
  const stopWS = listenWebSocket(host, http, origin);
  const stopWT = cert ? await listenWebTransport(host, address, endpoint, cert.pem, cert.key, console.error) : undefined;
  await new Promise<void>((resolve, reject) => {
    http.once('error', reject);
    http.listen(port, '127.0.0.1', resolve);
  }).catch(error => {
    stopWT?.();

    throw error;
  });
  let then = performance.now();
  const tick = setInterval(() => {
    const now = performance.now();
    host.advance(now - then);
    then = now;
  }, 8);

  return {
    host,
    origin,
    game,
    board,
    async stop() {
      clearInterval(tick);
      host.stop();
      stopWS();
      stopWT?.();
      await new Promise<void>(resolve => {
        http.close(() => resolve());
        http.closeAllConnections();
      });
    },
  };
};
