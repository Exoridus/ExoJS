/** Browser smoke for an explicitly composed dry-run tree. No physical GPU claim. */
import assert from 'node:assert/strict';
import { mkdir, readFile, stat, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { extname, join, relative, resolve } from 'node:path';

import { chromium, firefox, type Page } from 'playwright';

const [tree, evidence, browserName = 'chromium', executablePath] = process.argv.slice(2);

if (!tree || !evidence || !['chromium', 'firefox'].includes(browserName)) {
  throw new Error('Usage: version-platform-e2e.ts COMPOSED_TREE EVIDENCE [chromium|firefox] [EXECUTABLE]');
}

const root = resolve(tree);
await mkdir(evidence, { recursive: true });
const mime: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript',
  '.mjs': 'text/javascript',
  '.json': 'application/json',
  '.css': 'text/css',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.woff2': 'font/woff2',
  '.wasm': 'application/wasm',
};
const server = createServer((request, response) => {
  void (async () => {
    const path = decodeURIComponent(new URL(request.url ?? '/', 'http://localhost').pathname);

    if (!path.startsWith('/ExoJS/')) {
      response.writeHead(404).end();

      return;
    }

    let file = resolve(root, path.slice('/ExoJS/'.length));

    if (relative(root, file).startsWith('..')) {
      response.writeHead(403).end();

      return;
    }

    if ((await stat(file).catch(() => null))?.isDirectory()) {
      file = join(file, 'index.html');
    }

    const bytes = await readFile(file).catch(() => null);

    if (!bytes) {
      response.writeHead(404, { 'Content-Type': 'text/html' }).end(await readFile(join(root, '404.html')));

      return;
    }

    response
      .writeHead(200, { 'Content-Type': mime[extname(file)] ?? 'application/octet-stream', 'Content-Length': bytes.length })
      .end(bytes);
  })().catch(() => response.writeHead(500).end());
});
await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
const address = server.address();
assert(address && typeof address !== 'string');
const origin = `http://127.0.0.1:${address.port}`;
const browser = await (browserName === 'firefox' ? firefox : chromium).launch({ executablePath, headless: true });
const reports: Array<{ scenario: string; requests: number; responseBytes: number }> = [];

try {
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, serviceWorkers: 'block' });
  await context.route('**/*', route => (route.request().url().startsWith(`${origin}/`) ? route.continue() : route.abort()));
  const page = await context.newPage();
  let requests = 0;
  let bytes = 0;
  page.on('request', request => {
    if (request.url().startsWith(origin)) {
      requests++;
    }
  });
  page.on('response', response => {
    if (response.url().startsWith(origin)) {
      bytes += Number(response.headers()['content-length'] ?? 0);
    }
  });

  const scenario = async (name: string, run: (page: Page) => Promise<void>): Promise<void> => {
    requests = 0;
    bytes = 0;
    await run(page);
    reports.push({ scenario: name, requests, responseBytes: bytes });
    await page.screenshot({ path: join(evidence, `${name}.png`) });
  };

  await scenario('next-api-desktop', async page => {
    await page.goto(`${origin}/ExoJS/next/en/api/application/#methods`);
    await page.locator('[data-api-navigation-list] a').filter({ hasText: 'Application' }).first().waitFor();
    await page.waitForFunction(() => document.querySelectorAll('[data-api-navigation-list] a').length > 2);
    assert(await page.locator('#methods').isVisible());
    assert((await page.locator('[data-api-navigation-list] a[aria-current="page"]').count()) === 1);
    assert(page.url().endsWith('#methods'));
  });
  await scenario('next-api-mobile', async page => {
    await page.setViewportSize({ width: 390, height: 844 });
    await page.reload();
    await page.locator('#methods').waitFor({ state: 'visible' });
    assert(page.url().endsWith('#methods'));
  });
  await scenario('historic-api-mobile', async page => {
    await page.goto(`${origin}/ExoJS/v0.20.0/de/api/application/#methods`);
    await page.getByText('Read-only source archive', { exact: false }).waitFor();
    await page.locator('#methods').waitFor({ state: 'visible' });
    assert(page.url().includes('/v0.20.0/de/'));
    await page.reload();
    await page.locator('#methods').waitFor({ state: 'visible' });
  });
  await scenario('historic-search', async page => {
    await page.goto(`${origin}/ExoJS/v0.21.0/en/`);
    await page.getByLabel('Search this release').fill('sprite');
    await page.getByRole('button', { name: 'Search', exact: true }).click();
    await page.getByRole('status').filter({ hasText: 'matching revisions' }).waitFor();
    assert((await page.locator('main ul li').count()) > 0);
    await page.getByLabel('Search version scope').selectOption('all');
    await page.getByRole('button', { name: 'Search', exact: true }).click();
    await page.getByRole('status').filter({ hasText: 'matching revisions' }).waitFor();
    await page.locator('main ul li a').first().click();
    await page.goBack();
    assert(page.url().includes('/v0.21.0/en/'));
  });
  await scenario('latest-alias', async page => {
    await page.goto(`${origin}/ExoJS/latest/en/api/application/?test=1#methods`);
    await page.waitForURL('**/ExoJS/en/api/application/?test=1#methods');
    assert(page.url().includes('?test=1#methods'));
  });
  await writeFile(
    join(evidence, 'network.json'),
    JSON.stringify(
      { browser: browser.version(), reports, byteMetric: 'uncompressed HTTP response Content-Length, not wire transfer' },
      null,
      2,
    ),
  );
  console.log(reports);
} finally {
  await browser.close();
  await new Promise<void>(resolve => server.close(() => resolve()));
}
