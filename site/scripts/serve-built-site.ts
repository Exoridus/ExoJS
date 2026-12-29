import { existsSync } from 'node:fs';
import { readFile, stat } from 'node:fs/promises';
import { createServer, type Server } from 'node:http';
import { extname, isAbsolute, join, relative, resolve, sep } from 'node:path';

const MIME: Record<string, string> = {
  '.js': 'text/javascript',
  '.mjs': 'text/javascript',
  '.html': 'text/html; charset=utf-8',
  '.json': 'application/json',
  '.map': 'application/json',
  '.css': 'text/css',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.jxl': 'image/jxl',
  '.webm': 'video/webm',
  '.mp4': 'video/mp4',
  '.gif': 'image/gif',
  '.ico': 'image/x-icon',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.ttf': 'font/ttf',
  '.wasm': 'application/wasm',
  '.mp3': 'audio/mpeg',
  '.ogg': 'audio/ogg',
  '.wav': 'audio/wav',
  '.txt': 'text/plain',
  '.xml': 'application/xml',
  '.csv': 'text/csv',
};

interface ServedFile {
  body: Buffer;
  type: string;
}

// A standalone Stable build has the fallback archive but no Pages composer.
// Resolve the same mount for both local test servers before path validation.
export const publicationMount = (root: string) => {
  const staged = !existsSync(join(root, 'blog')) && existsSync(join(root, '_publication', 'index.html'));

  return (path: string): string => (staged ? path.replace(/^\/blog\//, '/_publication/') : path);
};

export const serveBuiltSite = (root: string, base: string): Promise<{ port: number; server: Server }> => {
  // Every playground page pulls the editor shell, Monaco and the vendored
  // engine typings - upwards of a thousand files - and the run asks for the same
  // ones again for each example. `dist` cannot change while the run is in
  // flight, so each file is read once and answered from memory afterwards, and
  // never with a blocking read: one thread serves every concurrent page, and a
  // synchronous read stalls all of them for the duration of the slowest one.
  const files = new Map<string, Promise<ServedFile | null>>();

  const load = async (urlPath: string): Promise<ServedFile | null> => {
    let filePath = resolve(join(root, urlPath));

    const stats = await stat(filePath).catch(() => null);

    if (stats?.isDirectory()) {
      filePath = join(filePath, 'index.html');
    }

    const body = await readFile(filePath).catch(() => null);

    return body && { body, type: MIME[extname(filePath).toLowerCase()] ?? 'application/octet-stream' };
  };

  const mount = publicationMount(root);
  const server = createServer((req, res) => {
    let urlPath = decodeURIComponent((req.url ?? '/').split('?')[0]);

    // The site is built with a configured `base`, so every URL the emitted
    // HTML references carries that prefix while `dist` itself is flat.
    if (urlPath !== base && !urlPath.startsWith(`${base}/`)) {
      res.writeHead(404);
      res.end('Outside the site base');

      return;
    }

    urlPath = mount(urlPath.slice(base.length) || '/');

    const path = relative(root, resolve(join(root, urlPath)));

    if (path === '..' || path.startsWith(`..${sep}`) || isAbsolute(path)) {
      res.writeHead(403);
      res.end('Forbidden');

      return;
    }

    let pending = files.get(urlPath);

    if (!pending) {
      pending = load(urlPath);
      files.set(urlPath, pending);
    }

    pending
      .then(file => {
        if (!file) {
          res.writeHead(404);
          res.end('Not found');

          return;
        }

        // Cacheable on purpose, matching what a static host serves: a browser
        // cache is part of what the shell has to survive, and serving
        // `no-store` here would hide any regression that only shows up once
        // responses can be cached.
        const headers = { 'Content-Type': file.type, 'Cache-Control': 'public, max-age=0, must-revalidate' };

        if (urlPath.endsWith('.exopack') && req.headers.range !== undefined) {
          // ExoPack smoke must exercise the same bounded reads as a static host.
          const range = /^bytes=(\d+)-(\d+)$/u.exec(req.headers.range);
          const first = Number(range?.[1]);
          const last = Number(range?.[2]);
          const size = file.body.length;

          if (!Number.isSafeInteger(first) || !Number.isSafeInteger(last) || first > last || last >= size) {
            res.writeHead(416, { 'Content-Range': `bytes */${size}` }).end();

            return;
          }

          const body = file.body.subarray(first, last + 1);
          res
            .writeHead(206, {
              ...headers,
              'Accept-Ranges': 'bytes',
              'Content-Length': body.length,
              'Content-Range': `bytes ${first}-${last}/${size}`,
            })
            .end(body);

          return;
        }

        res.writeHead(200, headers);
        res.end(file.body);
      })
      .catch((error: unknown) => {
        res.writeHead(500);
        res.end(error instanceof Error ? error.message : String(error));
      });
  });

  return new Promise(resolvePromise => {
    server.listen(0, '127.0.0.1', () => {
      const address = server.address();
      const port = typeof address === 'object' && address ? address.port : 0;
      resolvePromise({ port, server });
    });
  });
};
