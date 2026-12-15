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

  await scenario('english-default-no-language-selector', async page => {
    await page.goto(`${origin}/ExoJS/next/`);
    await page.evaluate(() => localStorage.setItem('exo-language', 'de'));
    await page.goto(`${origin}/ExoJS/next/?retain=1#test`);
    await page.waitForURL('**/ExoJS/next/en/?retain=1#test');
    assert.equal(await page.getByLabel('Language selector').count(), 0);
    await page.setViewportSize({ width: 390, height: 844 });
    await page.getByRole('button', { name: /menu/i }).first().click();
    assert.equal(await page.getByLabel('Language selector').count(), 0);
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto(`${origin}/ExoJS/next/de/api/application/?retain=1#methods`);
    await page.waitForURL('**/ExoJS/next/en/api/application/?retain=1#methods');
    assert.equal(await page.getByLabel('Language selector').count(), 0);
  });
  await scenario('next-version-notice', async page => {
    await page.goto(`${origin}/ExoJS/next/en/`);
    const notice = page.locator('.version-notice[data-tone="development"]');
    await notice.waitFor();
    assert.equal(await notice.getByRole('link', { name: 'Open stable' }).getAttribute('href'), '/ExoJS/en/');
    assert((await notice.textContent())?.includes('Development preview'));
  });
  await scenario('historic-version-notice', async page => {
    await page.goto(`${origin}/ExoJS/v0.20.0/en/`);
    const notice = page.locator('.version-notice[data-tone="historical"]');
    await notice.waitFor();
    assert.equal(await notice.getByRole('link', { name: 'Open stable' }).getAttribute('href'), '/ExoJS/en/');
    assert((await notice.textContent())?.includes('v0.20.0'));
  });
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
    assert(page.url().includes('/v0.20.0/en/'));
    assert(page.url().endsWith('#methods'));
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
  await scenario('historic-rendered-guide', async page => {
    await page.goto(`${origin}/ExoJS/v0.20.0/en/guide/getting-started/what-is-exojs/#the-model-in-one-minute`);
    await page.getByText('Guide rendered from the exact verified website artifact.', { exact: false }).waitFor();
    await page.locator('#the-model-in-one-minute').waitFor({ state: 'visible' });
    assert((await page.locator('main a[href^="/ExoJS/v0.20.0/"]').count()) > 0);
    await page.reload();
    await page.locator('#the-model-in-one-minute').waitFor({ state: 'visible' });
  });
  await scenario('next-global-search-version-scope', async page => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto(`${origin}/ExoJS/next/en/api/application/`);
    await page
      .getByRole('button', { name: /Search/ })
      .first()
      .click();
    const dialog = page.getByRole('dialog', { name: 'Search site' });
    const scope = dialog.getByLabel('Search version scope');
    assert.equal(await scope.inputValue(), 'selected');
    await dialog.getByRole('combobox', { name: 'Search site' }).fill('sprite');
    await dialog.getByRole('listbox').getByRole('option').first().waitFor();
    await scope.selectOption('stable');
    await dialog.locator('a[href^="/ExoJS/v0.21.0/"]').first().waitFor();
    await scope.selectOption('all');
    await dialog.locator('a[href*="/ExoJS/next-"]').first().waitFor();
    await scope.selectOption('stable');
    await dialog.locator('a[href^="/ExoJS/v0.21.0/"]').first().waitFor();
    await dialog.getByRole('combobox', { name: 'Search site' }).press('Enter');
    await page.waitForURL('**/ExoJS/v0.21.0/**');
  });
  await scenario('unknown-content-404', async page => {
    const missing = `${origin}/ExoJS/v99.99.99/en/api/removed/`;
    const response = await page.goto(missing);
    assert.equal(response?.status(), 404);
    await page.getByRole('heading', { name: 'Page not found' }).waitFor();
    assert.equal(page.url(), missing);
    assert.equal(await page.getByLabel('Search', { exact: true }).inputValue(), 'removed');
    await page.getByLabel('Search', { exact: true }).fill('sprite');
    await page.getByRole('button', { name: 'Search', exact: true }).click();
    await page.locator('[data-archive-recovery] li a').first().waitFor();
    assert.equal(page.url(), missing);
    const missingGerman = `${origin}/ExoJS/next/de/unknown-page/`;
    assert.equal((await page.goto(missingGerman))?.status(), 404);
    assert.equal(page.url(), missingGerman);
  });
  await scenario('next-branded-404', async page => {
    const missing = `${origin}/ExoJS/next/en/api/spatial-sprite/invalid/`;
    await page.route(missing, async route => {
      await route.fulfill({ status: 404, contentType: 'text/html', body: await readFile(join(root, 'next/404.html')) });
    });
    assert.equal((await page.goto(missing))?.status(), 404);
    await page.getByRole('heading', { name: 'Page not found' }).waitFor();
    const search = page.locator('main').getByRole('combobox', { name: 'Search site' });
    await search.waitFor();
    assert.equal(await search.inputValue(), 'invalid');
    await search.fill('sprite');
    await page.locator('main').getByRole('listbox').getByRole('option').first().waitFor();
    assert.equal(page.url(), missing);
  });
  await scenario('latest-alias', async page => {
    await page.goto(`${origin}/ExoJS/latest/en/api/application/?test=1#methods`);
    await page.waitForURL('**/ExoJS/en/api/application/?test=1#methods');
    assert(page.url().includes('?test=1#methods'));
    assert.equal(await page.locator('.version-notice').count(), 0);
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
