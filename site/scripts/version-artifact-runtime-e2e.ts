/** Offline software-rendered smoke of a real historical website artifact at its original base. */
import assert from 'node:assert/strict';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { extname, join, relative, resolve } from 'node:path';

import { chromium } from 'playwright';

import { automatedBrowserOptions } from '../../scripts/ci/browser-profiles.ts';
import { verifyChannelTree } from '../../scripts/pages/channel-artifact.ts';

const [tree, sha, evidence, executablePath] = process.argv.slice(2);

if (!tree || !sha || !evidence) {
  throw new Error('Usage: version-artifact-runtime-e2e.ts VERIFIED_STABLE_TREE TAG_SHA EVIDENCE [CHROMIUM]');
}

const root = resolve(tree);
const { problems, manifest } = verifyChannelTree(root, { channel: 'stable', sourceSha: sha });
assert.deepEqual(problems, []);
assert(manifest);
const source = 'examples/getting-started/hello-world.js';
assert(manifest.files.some(file => file.path === source));
await mkdir(evidence, { recursive: true });
const origin = 'http://historical-release.localhost';
const mime: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript',
  '.mjs': 'text/javascript',
  '.json': 'application/json',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.svg': 'image/svg+xml',
  '.wasm': 'application/wasm',
  '.woff2': 'font/woff2',
};
const browser = await chromium.launch(
  automatedBrowserOptions('chromium', {
    executablePath,
    headless: true,
    args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--disable-webgpu'],
  }),
);
const loaded = new Set<string>();
const denied: string[] = [];

try {
  const context = await browser.newContext({ viewport: { width: 1000, height: 650 }, serviceWorkers: 'block' });
  const files = new Set(manifest.files.map(file => file.path));
  await context.route('**/*', async route => {
    const url = new URL(route.request().url());

    if (url.origin !== origin || !url.pathname.startsWith('/ExoJS/')) {
      denied.push(url.href);
      await route.abort();

      return;
    }

    const path = decodeURIComponent(url.pathname.slice('/ExoJS/'.length));
    const file = resolve(root, path);

    if (relative(root, file).startsWith('..') || !files.has(path)) {
      await route.fulfill({ status: 404 });

      return;
    }

    loaded.add(path);
    await route.fulfill({ body: await readFile(file), contentType: mime[extname(file)] ?? 'application/octet-stream' });
  });
  const page = await context.newPage();
  const errors: string[] = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.goto(`${origin}/ExoJS/preview.html?v=current`);
  await page.evaluate(code => sessionStorage.setItem('historical-example-source', code), await readFile(join(root, source), 'utf8'));
  await page.goto(`${origin}/ExoJS/preview.html?v=current&source-key=historical-example-source`);

  try {
    await page.waitForFunction(
      () => {
        const status = (window as unknown as { __EXAMPLE_RENDERER_STATUS__?: { phase: string } }).__EXAMPLE_RENDERER_STATUS__;

        return status?.phase === 'active' || status?.phase === 'fallback' || status?.phase === 'failed';
      },
      undefined,
      { timeout: 20_000 },
    );
  } catch (error) {
    console.error({ errors, denied, loaded: [...loaded].slice(0, 30), text: await page.locator('body').innerText() });

    throw error;
  }

  await page.locator('canvas').first().waitFor({ state: 'visible' });
  const status = await page.evaluate(() => (window as unknown as { __EXAMPLE_RENDERER_STATUS__?: object }).__EXAMPLE_RENDERER_STATUS__);
  assert(
    ['active', 'fallback'].includes((status as { phase?: string } | undefined)?.phase ?? ''),
    JSON.stringify({ status, errors, denied }),
  );
  assert(loaded.has('vendor/exojs/esm/index.js'));
  assert([...loaded].some(path => path.startsWith('vendor/exojs-demo-assets/media/')));
  assert.deepEqual(denied, []);
  assert.deepEqual(errors, []);
  await page.screenshot({ path: join(evidence, 'historical-runtime.png') });
  const report = {
    sourceSha: sha,
    packageVersion: manifest.packageVersion,
    contentHash: manifest.contentHash,
    browser: browser.version(),
    rendering: 'software SwiftShader WebGL2; no physical GPU qualification',
    source,
    rendererStatus: status,
    loaded: [...loaded].sort(),
    denied,
    errors,
  };
  await writeFile(join(evidence, 'historical-runtime.json'), JSON.stringify(report, null, 2));
  console.log({ sourceSha: sha, packageVersion: manifest.packageVersion, rendererStatus: status, localRequests: loaded.size });
} finally {
  await browser.close();
}
