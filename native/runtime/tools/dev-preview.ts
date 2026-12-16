import { spawn, type ChildProcess } from 'node:child_process';
import { watch } from 'node:fs';
import { cp, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createServer } from 'vite';

import { buildConsumers } from './build-consumers.ts';
import { desktopLaunchArguments } from './runtime-artifacts.ts';

interface PreviewOptions {
  content: string;
  port?: number;
  readyFile?: string;
  host?: string;
  manifest?: string;
  watchConsumers?: boolean;
}

/** A loopback Vite adapter for the existing toolchain; application packaging remains Session C's responsibility. */
export const startDesktopPreview = async (options: PreviewOptions) => {
  const content = path.resolve(options.content);
  const port = options.port ?? 5173;

  if (!Number.isInteger(port) || port < 1024 || port > 65535) {
    throw new Error('Preview port must be between 1024 and 65535.');
  }

  await readFile(path.join(content, 'index.html'));
  const origin = `http://127.0.0.1:${port}`;
  const server = await createServer({
    configFile: false,
    root: content,
    clearScreen: false,
    appType: 'spa',
    server: {
      host: '127.0.0.1',
      port,
      strictPort: true,
      fs: { strict: true, allow: [content] },
      headers: {
        'Cross-Origin-Opener-Policy': 'same-origin',
        'Cross-Origin-Embedder-Policy': 'require-corp',
        'X-Content-Type-Options': 'nosniff',
        'Content-Security-Policy': `default-src 'self'; script-src 'self' blob: 'wasm-unsafe-eval'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; media-src 'self' blob: data:; font-src 'self' blob: data:; worker-src 'self' blob:; connect-src 'self' blob: data: https://app.exo.invalid ws://127.0.0.1:${port}; object-src 'none'; base-uri 'self'; frame-ancestors 'none'`,
      },
    },
    optimizeDeps: { noDiscovery: true },
  });
  await server.listen();
  let host: ChildProcess | undefined;
  let closed = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let rebuilding = Promise.resolve();
  const watchers: ReturnType<typeof watch>[] = [];

  try {
    if (options.watchConsumers) {
      const fixture = JSON.parse(await readFile(path.join(content, 'assets/manifest.json'), 'utf8'));

      if (fixture.fixture !== 'loose-content') {
        throw new Error('Consumer rebuilds require the generated qualification consumer directory.');
      }

      const here = path.dirname(fileURLToPath(import.meta.url));
      const rebuild = (): void => {
        clearTimeout(timer);
        timer = setTimeout(() => {
          rebuilding = rebuilding
            .then(async () => {
              if (closed) {
                return;
              }
              const temporary = await mkdtemp(path.join(os.tmpdir(), 'exo-preview-build-'));

              try {
                const built = await buildConsumers({ out: temporary, profile: 'development' });
                await cp(built.content, content, { recursive: true });
                server.ws.send({ type: 'full-reload' });
                console.log(JSON.stringify({ event: 'consumer-rebuilt', origin }));
              } finally {
                await rm(temporary, { recursive: true, force: true });
              }
            })
            .catch(error => {
              console.error(error instanceof Error ? error.message : String(error));
            });
        }, 120);
      };

      for (const directory of ['../consumers', '../typescript/src']) {
        watchers.push(watch(path.resolve(here, directory), { recursive: true }, rebuild));
      }
    }

    if (options.host !== undefined) {
      if (options.manifest === undefined) {
        throw new Error('Native preview launch requires --manifest for an application with a development profile.');
      }

      host = spawn(path.resolve(options.host), desktopLaunchArguments({ manifest: options.manifest, url: origin, devtools: true }), {
        stdio: 'inherit',
        shell: false,
      });
      host.on('error', error => console.error(`Native preview launch failed: ${error.message}`));
    }

    const ready = {
      schemaVersion: 1,
      origin,
      url: `${origin}/index.html`,
      port,
      content,
      pid: process.pid,
      hmr: 'Vite; consumer source changes use controlled reload when --watch-consumers is enabled',
    };

    if (options.readyFile !== undefined) {
      await mkdir(path.dirname(path.resolve(options.readyFile)), { recursive: true });
      await writeFile(options.readyFile, `${JSON.stringify(ready, null, 2)}\n`, { flag: 'wx' });
    }

    return {
      ready,
      async close(): Promise<void> {
        if (closed) {
          return;
        }
        closed = true;
        clearTimeout(timer);
        watchers.forEach(watcher => watcher.close());
        await rebuilding;
        host?.kill();
        await server.close();
      },
    };
  } catch (error) {
    watchers.forEach(watcher => watcher.close());
    host?.kill();
    await server.close();
    throw error;
  }
};

if (process.argv[1] !== undefined && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const args: Record<string, string | boolean> = {};

  for (let index = 2; index < process.argv.length; index++) {
    const flag = process.argv[index];

    if (flag === '--watch-consumers') {
      args.watchConsumers = true;
    } else if (['--content', '--port', '--ready-file', '--host', '--manifest'].includes(flag) && process.argv[index + 1] !== undefined) {
      args[flag === '--ready-file' ? 'readyFile' : flag.slice(2)] = process.argv[++index];
    } else {
      throw new Error(
        'Usage: dev-preview.ts --content DIR [--port 5173] [--ready-file JSON] [--watch-consumers] [--host EXE --manifest JSON]',
      );
    }
  }

  if (typeof args.content !== 'string') {
    throw new Error('Development preview requires --content pointing to an existing built application.');
  }

  const preview = await startDesktopPreview({
    content: args.content,
    ...(args.port === undefined ? {} : { port: Number(args.port) }),
    ...(typeof args.readyFile === 'string' ? { readyFile: args.readyFile } : {}),
    ...(typeof args.host === 'string' ? { host: args.host } : {}),
    ...(typeof args.manifest === 'string' ? { manifest: args.manifest } : {}),
    watchConsumers: args.watchConsumers === true,
  });
  console.log(JSON.stringify(preview.ready));

  for (const signal of ['SIGINT', 'SIGTERM'] as const) {
    process.once(signal, () => {
      void preview.close();
    });
  }
}
