import { createHash } from 'node:crypto';
import type { BigIntStats } from 'node:fs';
import { type FileHandle, open, readFile, stat } from 'node:fs/promises';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import { join, resolve, sep } from 'node:path';
import { pipeline } from 'node:stream/promises';

import { CliError } from './CliError.js';
import { contentTypeFor } from './contentTypes.js';

/** How {@link startStaticServer} serves a directory. */
export interface StaticServerOptions {
  /** Directory to serve, resolved against the current working directory. */
  readonly root: string;
  /** Port to listen on. `0` picks a free one, which the returned server reports. */
  readonly port?: number;
  /** Interface to bind. The default stays on the loopback address. */
  readonly host?: string;
  /** Serve `index.html` for a path that matches no file. Defaults to `true`. */
  readonly spaFallback?: boolean;
  /**
   * Send `Cross-Origin-Opener-Policy: same-origin` and
   * `Cross-Origin-Embedder-Policy: require-corp`. Defaults to `true`, which is
   * what makes `SharedArrayBuffer` and a high-resolution clock available. Turn
   * it off for a page that embeds third-party content unable to supply CORP.
   */
  readonly crossOriginIsolation?: boolean;
}

/** A listening {@link startStaticServer}. */
export interface StaticServer {
  /** The address to open, with the port actually bound. */
  readonly url: string;
  readonly port: number;
  /** Stops listening, tears down remaining HTTP connections and resolves on the
   * `server.close` callback; in-flight responses are not awaited. */
  close(): Promise<void>;
}

const DEFAULT_PORT = 4173;
const DEFAULT_HOST = 'localhost';

const readBody = async (filePath: string): Promise<Buffer> => readFile(filePath);

const fileVersion = (stats: BigIntStats): string => `${stats.dev}:${stats.ino}:${stats.size}:${stats.mtimeNs}:${stats.ctimeNs}`;

const hashFileVersion = async (file: FileHandle, version: string): Promise<string> => {
  const hash = createHash('sha256');

  for await (const chunk of file.createReadStream({ start: 0, autoClose: false, highWaterMark: 256 * 1024 })) {
    hash.update(chunk as Buffer);
  }

  if (fileVersion(await file.stat({ bigint: true })) !== version) {
    throw new Error('The served file changed while its version was being identified. Publish content by atomic replacement.');
  }

  return `"${hash.digest('hex')}"`;
};

const matchesStrongTag = (header: string | undefined, tag: string): boolean =>
  header === undefined || header.trim() === '*' || header.split(',').some(value => value.trim() === tag);

/** One satisfiable byte range, resolved against a known body length. */
interface ByteRange {
  readonly start: number;
  readonly end: number;
}

/**
 * Resolve a `Range` header against a body of `size` bytes.
 *
 * `null` means "ignore the header and answer 200", which is always allowed and
 * is what a syntactically odd or multi-range request gets - a client that asked
 * for several ranges is served correctly by the whole body, and a dev server
 * has no reason to build a multipart response. `'unsatisfiable'` is the one
 * case a 416 is owed: a well-formed range that starts past the end.
 */
const resolveRange = (header: string | undefined, size: number): ByteRange | 'unsatisfiable' | null => {
  if (header === undefined) {
    return null;
  }

  const match = /^bytes=(\d*)-(\d*)$/.exec(header.trim());

  if (match === null) {
    return null;
  }

  const [, rawStart, rawEnd] = match;
  const hasStart = rawStart !== '';
  const hasEnd = rawEnd !== '';

  if (!hasStart && !hasEnd) {
    return null;
  }

  // A suffix range ("-500") counts back from the end, and asking for more than
  // the file holds is satisfied by the whole file rather than refused.
  if (!hasStart) {
    const suffix = Number(rawEnd);

    return suffix === 0 || size === 0 ? 'unsatisfiable' : { start: Math.max(0, size - suffix), end: size - 1 };
  }

  const start = Number(rawStart);

  if (start >= size) {
    return 'unsatisfiable';
  }

  if (hasEnd && Number(rawEnd) < start) {
    return null;
  }

  return { start, end: hasEnd ? Math.min(Number(rawEnd), size - 1) : size - 1 };
};

const isFile = async (filePath: string): Promise<boolean> => {
  try {
    const stats = await stat(filePath);

    return stats.isFile();
  } catch {
    return false;
  }
};

/**
 * Map a request path to a file inside `root`, or `null` when it escapes.
 *
 * A percent-encoded `..` decodes to a real traversal, so the check is made
 * against the resolved path rather than against the request text.
 */
const resolveWithinRoot = (root: string, pathname: string): string | null => {
  let decoded: string;

  try {
    decoded = decodeURIComponent(pathname);
  } catch {
    return null;
  }

  const target = resolve(root, `.${decoded.startsWith('/') ? decoded : `/${decoded}`}`);

  return target === root || target.startsWith(root + sep) ? target : null;
};

/**
 * Serve `root` over HTTP for an already-built application.
 *
 * This is a file server, not a toolchain: nothing is watched, bundled or
 * transformed. What it does add over a generic static server is the content
 * types the engine's own formats need and the cross-origin isolation headers.
 *
 * @throws CliError when `root` is not a directory, or when the port is taken.
 */
export const startStaticServer = async (options: StaticServerOptions): Promise<StaticServer> => {
  const root = resolve(options.root);
  const port = options.port ?? DEFAULT_PORT;
  const host = options.host ?? DEFAULT_HOST;
  const spaFallback = options.spaFallback ?? true;
  const crossOriginIsolation = options.crossOriginIsolation ?? true;

  try {
    const stats = await stat(root);

    if (!stats.isDirectory()) {
      throw new CliError(`"${options.root}" is not a directory`);
    }
  } catch (error: unknown) {
    if (error instanceof CliError) {
      throw error;
    }

    throw new CliError(`cannot serve "${options.root}": the directory does not exist`, {
      hint: 'Build the app first, then point `exo serve` at its output directory.',
      cause: error,
    });
  }

  const indexPath = join(root, 'index.html');
  const versions = new Map<string, { readonly version: string; readonly tag: Promise<string> }>();

  const identifyFile = (filePath: string, file: FileHandle, version: string): Promise<string> => {
    const cached = versions.get(filePath);

    if (cached?.version === version) {
      versions.delete(filePath);
      versions.set(filePath, cached);

      return cached.tag;
    }

    const tag = hashFileVersion(file, version);
    const record = { version, tag };

    versions.set(filePath, record);

    // Keep only small version records, never whole files or response buffers.
    if (versions.size > 64) {
      const oldest = versions.keys().next().value;

      if (oldest !== undefined) {
        versions.delete(oldest);
      }
    }

    void tag.catch(() => {
      if (versions.get(filePath) === record) {
        versions.delete(filePath);
      }
    });

    return tag;
  };

  const responseHeaders = (response: ServerResponse, contentType: string, length: number): void => {
    response.setHeader('Content-Type', contentType);
    response.setHeader('Content-Length', length);
    response.setHeader('Cache-Control', 'no-store');

    if (crossOriginIsolation) {
      response.setHeader('Cross-Origin-Opener-Policy', 'same-origin');
      response.setHeader('Cross-Origin-Embedder-Policy', 'require-corp');
    }
  };

  const send = (response: ServerResponse, status: number, body: Buffer, contentType: string, headOnly: boolean): void => {
    // A development server that lets a browser cache is a development server
    // that serves yesterday's build after a rebuild.
    responseHeaders(response, contentType, body.byteLength);
    response.writeHead(status);
    response.end(headOnly ? undefined : body);
  };

  /**
   * Serve a file, honouring a `Range` request.
   *
   * `Accept-Ranges` is advertised on every file response, not only on a ranged
   * one: a client decides whether to range-fetch at all from the answer to its
   * first whole-file or HEAD request. The body is never content-encoded here,
   * so a range always addresses the bytes on disk. A strong ETag and If-Match
   * bind an ExoPack reader's separate acquisitions to one content version.
   */
  const sendFile = async (response: ServerResponse, request: IncomingMessage, filePath: string, headOnly: boolean): Promise<void> => {
    const file = await open(filePath, 'r');

    try {
      const stats = await file.stat({ bigint: true });
      const size = Number(stats.size);
      const version = fileVersion(stats);

      if (!stats.isFile() || !Number.isSafeInteger(size)) {
        throw new Error('The requested source is not a supported ordinary file.');
      }

      const tag = await identifyFile(filePath, file, version);

      if (fileVersion(await file.stat({ bigint: true })) !== version) {
        throw new Error('The requested content changed before acquisition.');
      }

      response.setHeader('Accept-Ranges', 'bytes');
      response.setHeader('ETag', tag);

      if (!matchesStrongTag(request.headers['if-match'], tag)) {
        send(response, 412, Buffer.from('Precondition Failed'), 'text/plain; charset=utf-8', headOnly);

        return;
      }

      const range = resolveRange(request.headers.range, size);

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

      responseHeaders(response, contentTypeFor(filePath), end - start + 1);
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

  const handle = async (request: IncomingMessage, response: ServerResponse): Promise<void> => {
    const method = request.method ?? 'GET';

    if (method !== 'GET' && method !== 'HEAD') {
      response.setHeader('Allow', 'GET, HEAD');
      response.writeHead(405);
      response.end();

      return;
    }

    const headOnly = method === 'HEAD';
    const pathname = new URL(request.url ?? '/', 'http://localhost').pathname;
    const target = resolveWithinRoot(root, pathname);

    if (target === null) {
      send(response, 403, Buffer.from('Forbidden'), 'text/plain; charset=utf-8', headOnly);

      return;
    }

    const candidate = pathname.endsWith('/') ? join(target, 'index.html') : target;

    if (await isFile(candidate)) {
      await sendFile(response, request, candidate, headOnly);

      return;
    }

    if (spaFallback && (await isFile(indexPath))) {
      // A client-side route has no file of its own; the app resolves it once
      // the document has booted. A range over it would address the fallback
      // document rather than the path the client asked for, so this answers
      // whole regardless of what was requested.
      send(response, 200, await readBody(indexPath), contentTypeFor(indexPath), headOnly);

      return;
    }

    send(response, 404, Buffer.from('Not Found'), 'text/plain; charset=utf-8', headOnly);
  };

  const server: Server = createServer((request, response) => {
    handle(request, response).catch(() => {
      if (!response.headersSent) {
        response.setHeader('Content-Type', 'text/plain; charset=utf-8');
        response.writeHead(500);
      }

      response.end('Internal Server Error');
    });
  });

  const boundPort = await new Promise<number>((resolvePort, rejectPort) => {
    server.once('error', (error: NodeJS.ErrnoException) => {
      rejectPort(
        error.code === 'EADDRINUSE'
          ? new CliError(`port ${port} is already in use`, {
              hint: 'Pass --port with a free port, or --port 0 to let the system pick one.',
              cause: error,
            })
          : error,
      );
    });

    server.listen(port, host, () => {
      const address = server.address();

      resolvePort(typeof address === 'object' && address !== null ? address.port : port);
    });
  });

  return {
    url: `http://${host}:${boundPort}/`,
    port: boundPort,
    close: () =>
      new Promise<void>((resolveClose, rejectClose) => {
        server.close(error => (error ? rejectClose(error) : resolveClose()));
        server.closeAllConnections();
      }),
  };
};
