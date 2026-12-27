/**
 * E02: the built ESM tree, actually loaded by a browser as bare module
 * specifiers through an import map.
 *
 * Serves the production `dist/` over a throwaway static server, opens a page
 * whose import map resolves `@codexo/exojs` and its subpaths to the served
 * `dist/esm` tree, and verifies in a real Chromium that:
 *
 * - every root/subpath import resolves without a bare-specifier error;
 * - all of them share ONE Core instance (class identity across entries, no
 *   duplicate Core copy introduced by the import map);
 * - the KTX2/Basis worker is served as JavaScript at its URL derived from
 *   `import.meta.url`.
 *
 * This is the browser half of the hybrid-runtime contract the node tests
 * (test/release/hybrid-runtime-*.test.ts) check through bundling and Node ESM.
 * It needs `pnpm build` to have run; the CI build job runs it right after
 * `test:release-dist`.
 */
import { existsSync, readFileSync, statSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import { dirname, extname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { chromium, type Page } from 'playwright';

import { verifyNativeBasisArtifacts } from '../lib/native-basis-artifacts.ts';
import { runtimeEntries } from '../lib/runtime-entries.ts';

const here = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(here, '..', '..');
const distEsm = join(repoRoot, 'dist', 'esm');

if (!existsSync(join(distEsm, 'index.js'))) {
  console.error('verify-esm-importmap: dist/esm is missing; run `pnpm build` first.');
  process.exit(1);
}

const MIME: Readonly<Record<string, string>> = {
  '.js': 'text/javascript',
  '.mjs': 'text/javascript',
  '.json': 'application/json',
  '.wasm': 'application/wasm',
  '.map': 'application/json',
  '.d.ts': 'text/plain',
};

const importMap = Object.fromEntries(
  runtimeEntries.flatMap(entry => (entry.import ? [[entry.name, entry.import.replace('./dist/', '/')]] : [])),
);
const SUBPATHS = Object.keys(importMap)
  .filter(name => name !== '@codexo/exojs')
  .map(name => name.slice('@codexo/exojs/'.length));

const probeScript = `
(async () => {
  const report = { imports: {}, identity: {}, worker: {}, errors: [] };
  try {
    const core = await import('@codexo/exojs');
    const debug = await import('@codexo/exojs/debug');
    const subpaths = {${SUBPATHS.map(subpath => `'${subpath}': await import('@codexo/exojs/${subpath}')`).join(', ')}};

    // One Core copy: entries that re-export Core classes must hand out the
    // same constructors the root entry hands out. The root entry does not
    // export the debug tree, so the debug check is between the two module
    // trees that do share DebugLayer (debug and physics).
    report.imports.root = typeof core.Application === 'function';
    report.identity.physicsDebugDraw = subpaths['debug/physics-2d'].PhysicsDebugDraw.prototype instanceof debug.DebugLayer;
    report.identity.tilemapNode = subpaths.tilemap.TileMapNode.prototype instanceof subpaths.rendering.Container;
    report.identity.particles = subpaths.vfx.ParticleSystem.prototype instanceof subpaths.rendering.Drawable;
    const spatialNode = new subpaths.spatial.Node3D();
    report.identity.spatialSignal = spatialNode.onDestroy instanceof core.Signal;
    spatialNode.destroy();
    const {PhysicsDebug3D}=await import('@codexo/exojs/debug/physics-3d');
    report.imports.physics3D=typeof subpaths['physics/3d'].PhysicsWorld3D==='function' && typeof PhysicsDebug3D==='function';
    report.imports.spatialLighting = typeof subpaths['lighting/3d'].ScreenSpaceLighting === 'function';
    report.imports.spatialClusteredLights = typeof subpaths['lighting/3d'].enableClusteredLights === 'function';

    // Compiled JSX imports the runtime by its own specifier; the nodes it builds
    // must be the root entry's classes.
    const jsxRuntime = await import('@codexo/exojs/jsx-runtime');
    report.identity.jsxRuntime = jsxRuntime.jsx(subpaths.rendering.Container, { children: jsxRuntime.jsx(subpaths.rendering.Sprite, {}) }).children[0] instanceof subpaths.rendering.Sprite;

    // The engine derives the KTX2/Basis worker from import.meta.url; the files
    // must be at those derived URLs with a served MIME type.
    for (const path of ['/esm/assets/factories/basis/ktx2.worker.js', '/esm/assets/factories/basis/basis_transcoder.wasm']) {
      const response = await fetch(path);
      report.worker[path] = { status: response.status, contentType: response.headers.get('content-type') ?? '' };
    }
  } catch (error) {
    report.errors.push(String(error));
  }

  window.__IMPORT_MAP_RESULT__ = report;
})();
`;

const html = `<!doctype html>
<html>
  <body>
    <script type="importmap">${JSON.stringify({ imports: importMap })}</script>
    <script type="module">${probeScript}</script>
  </body>
</html>`;

interface ProbeResult {
  imports: { root?: boolean; physics3D?: boolean; spatialLighting?: boolean; spatialClusteredLights?: boolean };
  identity: Record<string, boolean | undefined>;
  worker: Record<string, { status: number; contentType: string }>;
  errors: string[];
}

declare global {
  interface Window {
    __IMPORT_MAP_RESULT__?: ProbeResult;
  }
}

const startServer = async (): Promise<{ server: Server; base: string }> => {
  const server = createServer((request, response) => {
    const url = new URL(request.url ?? '/', 'http://localhost');

    if (url.pathname === '/') {
      response.writeHead(200, { 'content-type': 'text/html' });
      response.end(html);

      return;
    }

    if (!url.pathname.startsWith('/esm/')) {
      response.writeHead(404);
      response.end('not found');

      return;
    }

    const relative = url.pathname.slice('/esm/'.length);
    const file = resolve(distEsm, relative);

    if (!file.startsWith(distEsm) || !existsSync(file) || !statSync(file).isFile()) {
      response.writeHead(404);
      response.end('not found');

      return;
    }

    response.writeHead(200, { 'content-type': MIME[extname(file)] ?? 'application/octet-stream' });
    response.end(readFileSync(file));
  });

  await new Promise<void>(resolveStart => server.listen(0, '127.0.0.1', resolveStart));
  const address = server.address();

  if (address === null || typeof address === 'string') {
    server.close();

    throw new Error('verify-esm-importmap: failed to bind the static server.');
  }

  return { server, base: `http://127.0.0.1:${address.port}` };
};

const readResult = async (page: Page): Promise<ProbeResult> => {
  await page.goto('/');
  await page.waitForFunction(() => window.__IMPORT_MAP_RESULT__ !== undefined, undefined, { timeout: 15_000 });

  return (await page.evaluate(() => window.__IMPORT_MAP_RESULT__)) as ProbeResult;
};

const main = async (): Promise<void> => {
  const { server, base } = await startServer();
  const browser = await chromium.launch({ headless: true });
  const page = await browser.newPage({ baseURL: base });

  // A bare-specifier fetch failure surfaces as a module-script error before
  // the probe reports; capture it so the verdict names the real cause.
  const pageErrors: string[] = [];
  page.on('pageerror', error => pageErrors.push(String(error)));

  try {
    const result = await readResult(page);
    const failures: string[] = [];

    if (!result.imports.root) {
      failures.push('root import did not expose Application');
    }

    if (!result.imports.physics3D) {
      failures.push('Missing 3D physics or debug entry');
    }

    if (!result.imports.spatialLighting) {
      failures.push('lighting/3d import did not expose ScreenSpaceLighting');
    }

    if (!result.imports.spatialClusteredLights) {
      failures.push('lighting/3d import did not expose enableClusteredLights');
    }

    for (const [name, ok] of Object.entries(result.identity)) {
      if (!ok) {
        failures.push(`${name}: expected one Core copy across the import map`);
      }
    }

    for (const [path, { status, contentType }] of Object.entries(result.worker)) {
      if (path.endsWith('.wasm')) {
        if (status !== 404) {
          failures.push(`${path}: expected HTTP 404, received ${status}`);
        }
      } else if (status !== 200) {
        failures.push(`${path}: HTTP ${status}`);
      } else if (!contentType.includes('javascript')) {
        failures.push(`${path}: unexpected content type ${contentType}`);
      }
    }

    for (const error of [...result.errors, ...pageErrors]) {
      failures.push(error);
    }

    if (failures.length > 0) {
      console.error(`verify-esm-importmap: ${failures.length} failure(s):\n  ${failures.join('\n  ')}`);
      process.exitCode = 1;
    } else {
      console.log(`verify-esm-importmap: root + ${SUBPATHS.length} subpaths share one Core; native worker served.`);
    }
  } finally {
    await browser.close();
    server.close();
  }
};

verifyNativeBasisArtifacts(distEsm, { javaScript: 'basis-workers' });
main();
