import { spawn, type ChildProcess } from 'node:child_process';
import { createHash } from 'node:crypto';
import { watch } from 'node:fs';
import { cp, mkdir, mkdtemp, open, readFile, rm, stat, writeFile } from 'node:fs/promises';
import type { IncomingMessage, ServerResponse } from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { pipeline } from 'node:stream/promises';
import { fileURLToPath } from 'node:url';
import { createServer, type Plugin } from 'vite';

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

const PREVIEW_CONTENT_TYPES: Record<string, string> = {
  '.avif': 'image/avif',
  '.css': 'text/css; charset=utf-8',
  '.csv': 'text/csv; charset=utf-8',
  '.exoa': 'application/vnd.exojs.container',
  '.exopack': 'application/vnd.exojs.pack',
  '.gif': 'image/gif',
  '.glb': 'model/gltf-binary',
  '.gltf': 'model/gltf+json',
  '.htm': 'text/html; charset=utf-8',
  '.html': 'text/html; charset=utf-8',
  '.ico': 'image/x-icon',
  '.jpeg': 'image/jpeg',
  '.jpg': 'image/jpeg',
  '.js': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.ktx2': 'image/ktx2',
  '.map': 'application/json; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.mp3': 'audio/mpeg',
  '.mp4': 'video/mp4',
  '.ogg': 'audio/ogg',
  '.opus': 'audio/ogg',
  '.otf': 'font/otf',
  '.png': 'image/png',
  '.svg': 'image/svg+xml',
  '.ttf': 'font/ttf',
  '.txt': 'text/plain; charset=utf-8',
  '.vtt': 'text/vtt; charset=utf-8',
  '.wasm': 'application/wasm',
  '.wav': 'audio/wav',
  '.webm': 'video/webm',
  '.webp': 'image/webp',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.xml': 'application/xml; charset=utf-8',
};

const previewContentType = (filePath: string): string => {
  const dot = filePath.lastIndexOf('.');

  return PREVIEW_CONTENT_TYPES[filePath.slice(dot).toLowerCase()] ?? 'application/octet-stream';
};

const matchesStrongTag = (header: string | undefined, tag: string): boolean =>
  header === undefined || header.trim() === '*' || header.split(',').some(value => value.trim() === tag);

/** Resolve one byte range; null ignores malformed headers and 'unsatisfiable' means 416. */
const resolvePreviewRange = (header: string | undefined, size: number): { start: number; end: number } | 'unsatisfiable' | null => {
  if (header === undefined) {
    return null;
  }

  const match = /^bytes=(\d*)-(\d*)$/u.exec(header.trim());
  const [, rawStart, rawEnd] = match ?? [];

  if (match === null || (rawStart === '' && rawEnd === '')) {
    return null;
  }

  if (rawStart === '') {
    const suffix = Number(rawEnd);

    return suffix === 0 || size === 0 ? 'unsatisfiable' : { start: Math.max(0, size - suffix), end: size - 1 };
  }

  const start = Number(rawStart);

  if (start >= size) {
    return 'unsatisfiable';
  }

  if (rawEnd !== '' && Number(rawEnd) < start) {
    return null;
  }

  return { start, end: rawEnd === '' ? size - 1 : Math.min(Number(rawEnd), size - 1) };
};

const previewStaticContent = (root: string): Plugin => {
  const tags = new Map<string, { version: string; tag: Promise<string> }>();
  let securityHeaders: Record<string, string> = {};
  const send = (response: ServerResponse, status: number, body: Buffer, type: string, headOnly: boolean): void => {
    for (const [name, value] of Object.entries(securityHeaders)) {
      response.setHeader(name, value);
    }
    response.setHeader('Content-Type', type);
    response.setHeader('Content-Length', body.byteLength);
    response.setHeader('Cache-Control', 'no-store');
    response.writeHead(status);
    response.end(headOnly ? undefined : body);
  };
  const versionOf = (stats: { dev: bigint; ino: bigint; size: bigint; mtimeNs: bigint; ctimeNs: bigint }): string =>
    `${stats.dev}:${stats.ino}:${stats.size}:${stats.mtimeNs}:${stats.ctimeNs}`;
  const identify = async (filePath: string, file: Awaited<ReturnType<typeof open>>, version: string): Promise<string> => {
    const cached = tags.get(filePath);

    if (cached?.version === version) {
      return cached.tag;
    }

    const tag = (async () => {
      const hash = createHash('sha256');

      for await (const chunk of file.createReadStream({ start: 0, autoClose: false, highWaterMark: 256 * 1024 })) {
        hash.update(chunk as Buffer);
      }

      if (versionOf(await file.stat({ bigint: true })) !== version) {
        throw new Error('The preview content changed while its version was identified.');
      }

      return `"${hash.digest('hex')}"`;
    })();
    tags.set(filePath, { version, tag });
    void tag.catch(() => {
      if (tags.get(filePath) === cached) {
        tags.delete(filePath);
      }
    });

    return tag;
  };
  const serve = async (request: IncomingMessage, response: ServerResponse, filePath: string, headOnly: boolean): Promise<void> => {
    const file = await open(filePath, 'r');

    try {
      const stats = await file.stat({ bigint: true });
      const size = Number(stats.size);
      const version = versionOf(stats);

      if (!stats.isFile() || !Number.isSafeInteger(size)) {
        throw new Error('The requested preview source is not an ordinary file.');
      }

      const tag = await identify(filePath, file, version);

      if (versionOf(await file.stat({ bigint: true })) !== version) {
        throw new Error('The preview content changed before acquisition.');
      }

      response.setHeader('Accept-Ranges', 'bytes');
      response.setHeader('ETag', tag);

      if (!matchesStrongTag(request.headers['if-match'], tag)) {
        send(response, 412, Buffer.from('Precondition Failed'), 'text/plain; charset=utf-8', headOnly);

        return;
      }

      const range = resolvePreviewRange(request.headers.range, size);

      if (range === 'unsatisfiable') {
        response.setHeader('Content-Range', `bytes */${size}`);
        send(response, 416, Buffer.from('Range Not Satisfiable'), 'text/plain; charset=utf-8', headOnly);

        return;
      }

      const start = range?.start ?? 0;
      const end = range?.end ?? size - 1;

      if (range !== null) {
        response.setHeader('Content-Range', `bytes ${start}-${end}/${size}`);
      }

      for (const [name, value] of Object.entries(securityHeaders)) {
        response.setHeader(name, value);
      }
      response.setHeader('Content-Type', previewContentType(filePath));
      response.setHeader('Content-Length', end - start + 1);
      response.setHeader('Cache-Control', 'no-store');
      response.writeHead(range === null ? 200 : 206);

      if (headOnly || size === 0) {
        response.end();
      } else {
        await pipeline(file.createReadStream({ start, end, autoClose: false, highWaterMark: 256 * 1024 }), response);
      }
    } finally {
      await file.close();
    }
  };

  return {
    name: 'exo-preview-static-content',
    configureServer(server) {
      securityHeaders = (server.config.server.headers ?? {}) as Record<string, string>;
      server.middlewares.use((request, response, next) => {
        const method = request.method ?? 'GET';

        if (method !== 'GET' && method !== 'HEAD') {
          next();

          return;
        }

        let pathname: string;

        try {
          pathname = decodeURIComponent(new URL(request.url ?? '/', 'http://localhost').pathname);
        } catch {
          next();

          return;
        }

        const exopack = /\.(?:exopack|exoa)$/iu.test(pathname);

        if (!exopack && request.headers.range === undefined && request.headers['if-match'] === undefined) {
          next();

          return;
        }

        const target = path.resolve(root, `.${pathname.startsWith('/') ? pathname : `/${pathname}`}`);

        if (target !== root && !target.startsWith(root + path.sep)) {
          next();

          return;
        }

        void stat(target).then(
          info => {
            if (!info.isFile()) {
              next();

              return;
            }
            void serve(request, response, target, method === 'HEAD').catch(error => {
              if (!response.headersSent) {
                next(error);
              } else {
                response.destroy(error instanceof Error ? error : new Error(String(error)));
              }
            });
          },
          () => next(),
        );
      });
    },
  };
};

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
    plugins: [previewStaticContent(content)],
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
