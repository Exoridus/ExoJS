import { isResourcePath } from '../../../site/src/lib/version-content.ts';
import { restorePreviewHtml } from './preview-html.ts';
import type { PreviewLedger } from './preview-state.ts';
import type { PreviewApplication } from './preview-storage.ts';

interface ObjectBody {
  size: number;
  body: ReadableStream<Uint8Array>;
  json<T>(): Promise<T>;
  range?: { offset: number; length: number };
}

interface Bucket {
  get(key: string, options?: { range: Headers }): Promise<ObjectBody | null>;
}

interface ApplicationRoutes {
  assets: PreviewApplication['assets'];
  files: ReadonlyMap<string, PreviewApplication['files'][number]>;
}

const routeCache = new Map<string, ApplicationRoutes>();

const applicationRoutes = async (bucket: Bucket, hash: string): Promise<ApplicationRoutes | null> => {
  const cached = routeCache.get(hash);

  if (cached) {
    return cached;
  }

  const application = await (await bucket.get(`applications/${hash}.json`))?.json<PreviewApplication>();

  if (!application) {
    return null;
  }

  const routes = { assets: application.assets, files: new Map(application.files.map(file => [file.path, file])) };

  // The deployment pointer is read per request. Only its immutable file table can be cached.
  if (routeCache.size >= 4) {
    const oldest = routeCache.keys().next().value;

    if (oldest) {
      routeCache.delete(oldest);
    }
  }

  routeCache.set(hash, routes);

  return routes;
};

const types = new Map([
  ['html', 'text/html; charset=utf-8'],
  ['css', 'text/css'],
  ['js', 'text/javascript'],
  ['mjs', 'text/javascript'],
  ['json', 'application/json'],
  ['webmanifest', 'application/manifest+json'],
  ['wasm', 'application/wasm'],
  ['png', 'image/png'],
  ['jpeg', 'image/jpeg'],
  ['jpg', 'image/jpeg'],
  ['svg', 'image/svg+xml'],
  ['ico', 'image/x-icon'],
  ['webp', 'image/webp'],
  ['avif', 'image/avif'],
  ['jxl', 'image/jxl'],
  ['woff2', 'font/woff2'],
  ['webm', 'video/webm'],
  ['mp4', 'video/mp4'],
  ['ogg', 'audio/ogg'],
  ['wav', 'audio/wav'],
  ['mp3', 'audio/mpeg'],
  ['txt', 'text/plain; charset=utf-8'],
  ['gltf', 'model/gltf+json'],
  ['glb', 'model/gltf-binary'],
]);

const safetyHeaders = {
  'Cache-Control': 'no-store',
  'X-Robots-Tag': 'noindex, nofollow',
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'no-referrer',
};

/** Only registered preview paths can read from the private bucket. Control state is never served directly. */
export const servePreview = async (request: Request, bucket: Bucket, now = Date.now()): Promise<Response> => {
  if (request.method !== 'GET' && request.method !== 'HEAD') {
    return new Response(null, { status: 405 });
  }

  const url = new URL(request.url);
  const route = /^\/ExoJS\/pr\/([1-9]\d*)(?:\/(.*))?$/.exec(url.pathname);

  if (!route) {
    return new Response('Preview unavailable', { status: 404, headers: safetyHeaders });
  }

  const ledger = await (await bucket.get('previews.json'))?.json<PreviewLedger>();
  const state = ledger?.[route[1]];

  if (!state || state.activation !== 'active' || Date.parse(state.expiresAt) <= now) {
    return new Response('Preview unavailable', { status: 404, headers: safetyHeaders });
  }

  if (route[2] === 'status.json') {
    const body = {
      state: state.state,
      currentHead: state.head,
      deployedSha: state.deployment?.sourceSha ?? null,
      expiresAt: state.expiresAt,
    };

    return Response.json(request.method === 'HEAD' ? null : body, { headers: safetyHeaders });
  }

  if (!state.deployment) {
    return new Response('Preview update pending', { status: 404, headers: safetyHeaders });
  }

  const application = await applicationRoutes(bucket, state.deployment.applicationHash);

  if (!application) {
    return new Response('Preview temporarily unavailable', { status: 503, headers: safetyHeaders });
  }

  let path: string;

  try {
    path = decodeURIComponent(route[2] ?? '');
  } catch {
    return new Response(null, { status: 400 });
  }

  if (path && !isResourcePath(path.replace(/\/$/, ''))) {
    return new Response(null, { status: 404 });
  }

  const file = application.files.get(path && !path.endsWith('/') ? path : `${path}index.html`);

  if ((!file && application.files.has(`${path}/index.html`)) || route[2] === undefined) {
    url.pathname += '/';

    return new Response(null, { status: 308, headers: { Location: url.href, ...safetyHeaders } });
  }

  const selected = file ?? application.files.get('404.html');

  if (!selected) {
    return new Response('Page unavailable in this preview', { status: 404, headers: safetyHeaders });
  }

  const object = await bucket.get(
    `blobs/${selected.sha256}`,
    file && !selected.html && request.headers.has('Range') ? { range: request.headers } : undefined,
  );

  if (!object) {
    return new Response('Preview resource temporarily unavailable', { status: 503, headers: safetyHeaders });
  }

  const headers = new Headers(safetyHeaders);
  headers.set('Content-Type', types.get(selected.path.split('.').at(-1) ?? '') ?? 'application/octet-stream');

  if (selected.html) {
    headers.set('Content-Length', String(selected.originalSize));
    const body =
      request.method === 'HEAD'
        ? null
        : restorePreviewHtml(
            await new Response(object.body).text(),
            state.deployment.sourceSha,
            `/ExoJS/pr/${route[1]}/`,
            application.assets,
            selected.islands,
          );

    return new Response(body, { status: file ? 200 : 404, headers });
  }

  headers.set('Accept-Ranges', 'bytes');
  headers.set('Content-Length', String(object.range?.length ?? object.size));

  if (object.range) {
    const { offset, length } = object.range;
    headers.set('Content-Range', `bytes ${offset}-${offset + length - 1}/${object.size}`);
  }

  return new Response(request.method === 'HEAD' ? null : object.body, { status: file ? (object.range ? 206 : 200) : 404, headers });
};

export default {
  fetch(request: Request, env: { PREVIEW_BUCKET: Bucket }): Promise<Response> {
    return servePreview(request, env.PREVIEW_BUCKET);
  },
};
