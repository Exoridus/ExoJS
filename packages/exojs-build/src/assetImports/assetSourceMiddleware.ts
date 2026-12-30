import { createReadStream } from 'node:fs';
import { stat } from 'node:fs/promises';
import type { IncomingMessage, ServerResponse } from 'node:http';

import { normalizeAssetKey } from '../assetConfig.js';
import type { DiscoveredAsset } from '../assetDiscovery.js';

export type AssetSourceMiddleware = (request: IncomingMessage, response: ServerResponse, next: () => void) => void;

const MIME_TYPES: Readonly<Record<string, string>> = {
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  webp: 'image/webp',
  avif: 'image/avif',
  jxl: 'image/jxl',
  gif: 'image/gif',
  svg: 'image/svg+xml',
  ktx2: 'image/ktx2',
  ogg: 'audio/ogg',
  mp3: 'audio/mpeg',
  wav: 'audio/wav',
  m4a: 'audio/mp4',
  aac: 'audio/aac',
  mp4: 'video/mp4',
  webm: 'video/webm',
  json: 'application/json',
  xml: 'text/xml',
  txt: 'text/plain',
  wasm: 'application/wasm',
  woff: 'font/woff',
  woff2: 'font/woff2',
  ttf: 'font/ttf',
  otf: 'font/otf',
};

/** Validated URL prefix only; logical descriptors never incorporate this delivery path. */
export const assetSourceBasePath = (value = '/'): string => {
  if (!value.startsWith('/') || value.startsWith('//') || /[?#\\]/.test(value) || value.split('/').includes('..')) {
    throw new TypeError('Asset import basePath must be an absolute URL path without a host, query, fragment, or traversal.');
  }

  return value.endsWith('/') ? value : `${value}/`;
};

const byteRange = (value: string | undefined, size: number): readonly [number, number] | undefined => {
  if (value === undefined) {
    return undefined;
  }

  const match = /^bytes=(\d*)-(\d*)$/.exec(value);

  if (match === null || (match[1] === '' && match[2] === '')) {
    throw new RangeError('Unsupported byte range.');
  }

  const start = match[1] === '' ? Math.max(0, size - Number(match[2])) : Number(match[1]);
  const end = match[1] === '' || match[2] === '' ? size - 1 : Math.min(size - 1, Number(match[2]));

  if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start < 0 || start > end || start >= size) {
    throw new RangeError('Unsatisfiable byte range.');
  }

  return [start, end];
};

const serve = async (asset: DiscoveredAsset, request: IncomingMessage, response: ServerResponse): Promise<void> => {
  const metadata = await stat(asset.file);
  let range: readonly [number, number] | undefined;

  try {
    range = byteRange(request.headers.range, metadata.size);
  } catch {
    response.setHeader('Content-Range', `bytes */${metadata.size}`);
    response.writeHead(416);
    response.end();

    return;
  }

  response.setHeader('Content-Type', MIME_TYPES[asset.relativePath.split('.').pop()?.toLowerCase() ?? ''] ?? 'application/octet-stream');
  response.setHeader('Content-Length', range === undefined ? metadata.size : range[1] - range[0] + 1);
  response.setHeader('Cache-Control', 'no-cache');
  response.setHeader('Accept-Ranges', 'bytes');

  if (range !== undefined) {
    response.setHeader('Content-Range', `bytes ${range[0]}-${range[1]}/${metadata.size}`);
  }

  response.writeHead(range === undefined ? 200 : 206);

  if (request.method === 'HEAD') {
    response.end();

    return;
  }

  const stream = createReadStream(asset.file, range === undefined ? {} : { start: range[0], end: range[1] });

  response.once('close', () => stream.destroy());
  stream.once('error', () => response.destroy());
  stream.pipe(response);
};

/** Lookup-only development routing; a URL can never escape to an arbitrary filesystem path. */
export const createAssetSourceMiddleware = (
  lookup: (key: string) => DiscoveredAsset | undefined,
  basePath = '/',
): AssetSourceMiddleware => {
  const base = assetSourceBasePath(basePath);

  return (request, response, next) => {
    if (request.method !== 'GET' && request.method !== 'HEAD') {
      next();

      return;
    }

    let asset: DiscoveredAsset | undefined;

    try {
      const path = new URL(request.url ?? '/', 'http://exo.dev').pathname;

      if (!path.startsWith(base)) {
        next();

        return;
      }

      asset = lookup(normalizeAssetKey(decodeURIComponent(path.slice(base.length))));
    } catch {
      next();

      return;
    }

    if (asset === undefined) {
      next();

      return;
    }

    void serve(asset, request, response).catch(() => {
      if (!response.headersSent) {
        response.writeHead(404);
      }

      response.end();
    });
  };
};
