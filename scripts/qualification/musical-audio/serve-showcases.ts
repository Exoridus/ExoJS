/** Capture-only Astro server; preserves the site configuration without the development toolbar. */
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';

const { values } = parseArgs({ options: { 'site-root': { type: 'string' }, port: { type: 'string' } } });
assert(values['site-root'], 'A site root is required.');
const root = resolve(values['site-root']);
const port = Number(values.port);
assert(Number.isInteger(port) && port > 0 && port <= 65535, 'Invalid server port.');
const resolveFromSite = createRequire(join(root, 'package.json'));
const astro = (await import(pathToFileURL(resolveFromSite.resolve('astro')).href)) as {
  dev(options: {
    root: string;
    server: { host: string; port: number };
    devToolbar: { enabled: boolean };
  }): Promise<{ stop(): Promise<void> }>;
};
const server = await astro.dev({ root, server: { host: '127.0.0.1', port }, devToolbar: { enabled: false } });
console.log(JSON.stringify({ server: 'astro-dev', root, port, devToolbarEnabled: false }));
let stopping = false;

const stop = (): void => {
  if (stopping) {
    return;
  }

  stopping = true;
  void server.stop().then(
    () => process.exit(0),
    error => {
      console.error(error);
      process.exit(1);
    },
  );
};

process.once('SIGINT', stop);
process.once('SIGTERM', stop);
