/** Browser smoke for an explicitly composed dry-run tree. No physical GPU claim. */
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdir, readFile, stat, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { extname, join, relative, resolve } from 'node:path';

import { chromium, firefox, type Page } from 'playwright';

import { automatedBrowserOptions } from '../../scripts/ci/browser-profiles.ts';
import { ContentStore } from '../../scripts/pages/versioned/store.ts';

const [tree, evidence, browserName = 'chromium', executablePath] = process.argv.slice(2);

if (!tree || !evidence || !['chromium', 'firefox'].includes(browserName)) {
  throw new Error('Usage: version-platform-e2e.ts COMPOSED_TREE EVIDENCE [chromium|firefox] [EXECUTABLE]');
}

const root = resolve(tree);
const store = new ContentStore(join(root, '_versions'));
const registry = store.readRegistry();
const stable = registry.stable;
const releases = registry.versions.map(entry => entry.id).filter(id => id.startsWith('v'));
assert(stable && releases.includes(stable), 'Missing numbered Stable snapshot');
const archive = releases.find(id => id !== stable) ?? stable;
const tone = archive === stable ? 'archive' : 'historical';
await mkdir(evidence, { recursive: true });
const mime: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript',
  '.mjs': 'text/javascript',
  '.json': 'application/json',
  '.css': 'text/css',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.webm': 'video/webm',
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
const browser = await (browserName === 'firefox' ? firefox : chromium).launch(
  automatedBrowserOptions(browserName, {
    executablePath,
    headless: true,
    args:
      browserName === 'chromium' ? ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--disable-webgpu'] : [],
  }),
);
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

  await scenario('canonical-next-routes', async page => {
    await page.goto(`${origin}/ExoJS/next/?retain=1#test`);
    assert(page.url().endsWith('/ExoJS/next/?retain=1#test'));
    assert.equal(await page.locator('html').getAttribute('lang'), 'en');
    assert.equal(await page.getByLabel('Language selector').count(), 0);
    await page.setViewportSize({ width: 390, height: 844 });
    await page.getByRole('button', { name: /menu/i }).first().click();
    assert.equal(await page.getByLabel('Language selector').count(), 0);
    await page.setViewportSize({ width: 1440, height: 900 });
  });
  await scenario('legacy-next-route-redirect', async page => {
    await page.goto(`${origin}/ExoJS/next/en/api/application/?retain=1#methods`);
    await page.waitForURL(`${origin}/ExoJS/next/api/application/?retain=1#methods`);
    await page.locator('#methods').waitFor({ state: 'visible' });
    assert.equal(await page.getByLabel('Language selector').count(), 0);
  });

  const galleryCapture = async (target: Page, channel: '' | 'next/'): Promise<void> => {
    const base = `${origin}/ExoJS/${channel}`;
    const examplePath = 'getting-started/hello-world.js';
    const catalogResponse = await target.request.get(`${base}examples/examples.json`);
    const catalog = (await catalogResponse.json()) as Record<string, Array<{ path: string; title: string }>>;
    const [category, title] =
      Object.entries(catalog).flatMap(([section, entries]) =>
        entries.filter(example => example.path === examplePath).map(example => [section, example.title]),
      )[0] ?? [];
    assert.ok(category && title, `Missing composed gallery example: ${examplePath}`);

    await target.goto(`${base}playground/`);
    const gallery = target.locator('[data-playground-gallery]');
    await gallery.locator('[data-gallery-example]').first().waitFor();
    const search = gallery.getByRole('searchbox', { name: 'Search examples', exact: true });

    if (await search.count()) {
      await search.fill(title);
    } else {
      // A repaired Stable release keeps the gallery it was published with.
      await gallery.getByRole('button', { name: 'All examples', exact: true }).click();
      await gallery.getByRole('combobox', { name: 'Category', exact: true }).selectOption(category);
    }

    const card = gallery.locator(`[data-gallery-example="${examplePath}"]`);
    await card.scrollIntoViewIfNeeded();
    await card.locator('img').evaluate((image: HTMLImageElement) => image.decode());
    assert.equal(await card.locator('video').count(), 0);

    if (await target.evaluate(() => !matchMedia('(prefers-reduced-motion: reduce)').matches)) {
      await card.hover();
      await target.waitForFunction(() => {
        const video = document.querySelector<HTMLVideoElement>('[data-gallery-example="getting-started/hello-world.js"] video');

        return video && !video.paused && video.currentTime > 0.1;
      });
    }
  };

  await scenario('next-gallery-desktop', page => galleryCapture(page, 'next/'));
  await scenario('next-gallery-mobile', async page => {
    await page.setViewportSize({ width: 390, height: 844 });
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await galleryCapture(page, 'next/');
  });
  await page.emulateMedia({ reducedMotion: 'no-preference' });
  await page.setViewportSize({ width: 1440, height: 900 });

  if (process.env['EXOJS_VERIFY_STABLE_GALLERY'] === '1') {
    await scenario('stable-gallery-repair', page => galleryCapture(page, ''));
  }

  await scenario('next-version-notice', async page => {
    await page.goto(`${origin}/ExoJS/next/`);
    const notice = page.locator('.version-notice[data-tone="development"]');
    await notice.waitFor();
    assert.equal(await notice.getByRole('link', { name: 'Switch to stable' }).getAttribute('href'), '/ExoJS/');
    assert((await notice.textContent())?.includes('unreleased documentation'));
    await notice.getByRole('button', { name: 'Dismiss version notice' }).click();
    await page.reload();
    await notice.waitFor({ state: 'hidden' });
    await page.goto(`${origin}/ExoJS/next/playground/`);
    assert.equal(await page.locator('.version-notice[data-next]').count(), 0);
  });
  await scenario('historic-version-notice', async page => {
    await page.goto(`${origin}/ExoJS/${archive}/`);
    const notice = page.locator(`.version-notice[data-tone="${tone}"]`);
    await notice.waitFor();
    assert.equal(await notice.getByRole('link', { name: 'Open stable' }).getAttribute('href'), '/ExoJS/');
    assert((await notice.textContent())?.includes(archive));
  });
  await scenario('next-api-desktop', async page => {
    await page.goto(`${origin}/ExoJS/next/api/application/#methods`);
    await page.locator('[data-api-navigation-list] a').filter({ hasText: 'Application' }).first().waitFor();
    await page.waitForFunction(() => document.querySelectorAll('[data-api-navigation-list] a').length > 2);
    assert(await page.locator('#methods').isVisible());
    assert((await page.locator('[data-api-navigation-list] a[aria-current="page"]').count()) === 1);
    assert(page.url().endsWith('#methods'));

    for (const width of [1024, 900, 768, 390]) {
      await page.setViewportSize({ width, height: 900 });
      const sidebar = page.locator('[data-docs-sidebar]');

      if (width > 760) {
        assert(await sidebar.isVisible(), 'The API sidebar must occupy its column on tablets.');
        assert.notEqual(await sidebar.getAttribute('aria-hidden'), 'true');
      }

      const link = page.locator('.api-sig .tok-link:has(.tok-preview)').first();
      await page.keyboard.press('Tab');
      await link.focus();
      const hint = link.locator('.tok-preview');
      await hint.waitFor({ state: 'visible' });
      assert(
        await hint.evaluate(el => {
          const rect = el.getBoundingClientRect();
          const row = el.closest('.name')?.getBoundingClientRect();

          return (
            rect.left >= 0 &&
            rect.right <= innerWidth &&
            (!row || getComputedStyle(el.closest('.name')!).overflowY === 'visible' || row.bottom >= rect.bottom)
          );
        }),
        'The focused type hint must fit outside the signature without clipping.',
      );
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), width, 'A type hint widens the document.');
    }

    await page.setViewportSize({ width: 390, height: 844 });
    const toggle = page.locator('[data-docs-toggle]');
    await toggle.click();
    assert.equal(await toggle.getAttribute('aria-expanded'), 'true');
    const drawer = page.locator('[data-docs-sidebar]');
    assert(await drawer.evaluate(panel => panel.clientHeight <= innerHeight && panel.scrollHeight > panel.clientHeight));
    await drawer.evaluate(panel => {
      panel.scrollTop = panel.scrollHeight;
    });
    assert(await drawer.locator('[data-docs-close]').evaluate(button => button.getBoundingClientRect().top >= 0));
    await page.keyboard.press('Escape');
    assert(await toggle.evaluate(node => node === document.activeElement));
  });
  await scenario('next-api-mobile', async page => {
    await page.setViewportSize({ width: 390, height: 844 });
    await page.reload();
    await page.locator('#methods').waitFor({ state: 'visible' });
    assert(page.url().endsWith('#methods'));
  });

  await scenario('version-picker-deep-link', async page => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto(`${origin}/ExoJS/next/api/application/?retain=1#methods`);
    const picker = page.locator('.version-picker').first();
    await picker.locator('summary').click();
    await picker.locator(`a[href^="/ExoJS/${archive}/"]`).click();
    await page.locator('#methods').waitFor({ state: 'visible' });
    assert(page.url().endsWith(`/ExoJS/${archive}/api/application/?retain=1#methods`));
    await page.locator('[data-archive-versions] summary').click();
    await page.locator('[data-archive-versions]').getByRole('link', { name: 'Next', exact: true }).click();
    assert(page.url().endsWith('/ExoJS/next/api/application/?retain=1#methods'));
  });
  await scenario('historic-api-mobile', async page => {
    await page.goto(`${origin}/ExoJS/${archive}/api/application/#methods`);
    await page.getByText('Release content and Playground runtime', { exact: false }).waitFor();
    await page.locator('#methods').waitFor({ state: 'visible' });
    assert(page.url().includes(`/${archive}/`));
    assert(page.url().endsWith('#methods'));
    await page.reload();
    await page.locator('#methods').waitFor({ state: 'visible' });
  });
  await scenario('historic-search', async page => {
    await page.goto(`${origin}/ExoJS/${stable}/`);
    await page.getByLabel('Search this release').fill('sprite');
    await page.getByRole('button', { name: 'Search', exact: true }).click();
    await page.getByRole('status').filter({ hasText: 'matching revisions' }).waitFor();
    assert((await page.locator('main ul li').count()) > 0);
    await page.getByLabel('Search version scope').selectOption('all');
    await page.getByRole('button', { name: 'Search', exact: true }).click();
    await page.getByRole('status').filter({ hasText: 'matching revisions' }).waitFor();
    await page.locator('main ul li a').first().click();
    await page.goBack();
    assert(page.url().includes(`/${stable}/`));
  });
  await scenario('historic-rendered-guide', async page => {
    await page.goto(`${origin}/ExoJS/${archive}/guide/getting-started/what-is-exojs/#the-model-in-one-minute`);
    await page.getByText('Guide rendered from the exact verified website artifact.', { exact: false }).waitFor();
    await page.locator('#the-model-in-one-minute').waitFor({ state: 'visible' });
    assert((await page.locator(`main a[href^="/ExoJS/${archive}/"]`).count()) > 0);
    await page.reload();
    await page.locator('#the-model-in-one-minute').waitFor({ state: 'visible' });
  });
  await scenario('next-global-search-version-scope', async page => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto(`${origin}/ExoJS/next/api/application/`);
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
    await dialog.locator(`a[href^="/ExoJS/${stable}/"]`).first().waitFor();
    await scope.selectOption('all');
    await dialog.locator('a[href*="/ExoJS/next/"]').first().waitFor();
    await scope.selectOption('stable');
    await dialog.locator(`a[href^="/ExoJS/${stable}/"]`).first().waitFor();
    await dialog.getByRole('combobox', { name: 'Search site' }).press('Enter');
    await page.waitForURL(`**/ExoJS/${stable}/**`);
  });
  await scenario('unknown-content-404', async page => {
    const missing = `${origin}/ExoJS/v99.99.99/api/removed/`;
    const response = await page.goto(missing);
    assert.equal(response?.status(), 404);
    await page.getByRole('heading', { name: 'Page not found' }).waitFor();
    assert.equal(page.url(), missing);
    const recovery = page.locator('[data-archive-recovery]');

    if (await recovery.count()) {
      const search = recovery.getByLabel('Search', { exact: true });
      assert.equal(await search.inputValue(), 'removed');
      await search.fill('sprite');
      await recovery.getByRole('button', { name: 'Search', exact: true }).click();
      await recovery.locator('li a').first().waitFor();
    } else {
      const main = page.locator('main');
      const search = main.getByRole('combobox', { name: 'Search site' });
      await search.waitFor();
      assert.equal(await search.inputValue(), 'removed');
      await search.fill('sprite');
      await main.getByRole('listbox').getByRole('option').first().waitFor();
    }

    assert.equal(page.url(), missing);
    const missingNext = `${origin}/ExoJS/next/unknown-page/`;
    assert.equal((await page.goto(missingNext))?.status(), 404);
    assert.equal(page.url(), missingNext);
  });
  await scenario('next-branded-404', async page => {
    const missing = `${origin}/ExoJS/next/api/spatial-sprite/invalid/`;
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

  const sharedTextures = new Set<string>();

  for (const version of releases) {
    await scenario(`${version}-runtime`, async page => {
      await page.goto(`${origin}/ExoJS/${version}/playground/examples/getting-started/hello-world/`);
      const runtime = page.waitForResponse(response => new URL(response.url()).pathname.endsWith('/vendor/exojs/esm/index.js'));
      const entry = registry.versions.find(item => item.id === version);
      assert(entry);
      const ref = store.loadManifest(entry).resources.find(item => item.path === 'runtime.json');
      assert(ref);
      const record = JSON.parse(store.readResource(ref).toString()) as {
        files: Array<{ path: string; sharedPath?: string; sha256: string; size: number }>;
      };
      const expected = record.files.find(file => file.path.endsWith('/media/images/platformer-tiles-image.png'));
      assert(expected?.sharedPath);
      const texture = page.waitForResponse(response => new URL(response.url()).pathname === `/ExoJS/${expected.sharedPath}`);
      await page.getByRole('button', { name: 'Run example' }).click();
      await page.frameLocator('iframe').locator('canvas').first().waitFor({ state: 'visible', timeout: 20000 });
      const response = await runtime;
      assert(response.ok());
      assert(response.url().includes('/ExoJS/_versions/runtimes/'));
      const image = await texture;
      assert(image.ok());
      const pixels = await image.body();
      assert.equal(pixels.length, expected.size);
      assert.equal(createHash('sha256').update(pixels).digest('hex'), expected.sha256);

      if (expected.sharedPath.startsWith('_versions/media/')) {
        assert.equal(expected.sharedPath, `_versions/media/${expected.sha256}.png`);
      }

      sharedTextures.add(image.url());

      if (version === stable) {
        const editor = page.getByRole('textbox', { name: 'Executable JavaScript' });
        await editor.fill(`${await editor.inputValue()}\ndocument.documentElement.dataset.edited = 'yes';`);
        await page.getByRole('button', { name: 'Run example' }).click();
        await page.frameLocator('iframe').locator('html[data-edited=yes]').waitFor();
        const result = page.waitForEvent('download');
        await page.getByRole('link', { name: 'Download original JavaScript' }).click();
        assert.equal((await result).suggestedFilename(), 'hello-world.js');
      }
    });
  }

  assert.equal(sharedTextures.size, 1, 'Equivalent release textures must use one verified URL');

  await scenario(`${stable}-path-dependent-bitmap-font`, async page => {
    await page.setViewportSize({ width: 1440, height: 1250 });
    await page.goto(`${origin}/ExoJS/${stable}/playground/examples/text-fonts/bitmap-text-basic/`);
    const metadata = page.waitForResponse(response => new URL(response.url()).pathname.endsWith('/media/fonts/font-kenney-blocks-fnt.fnt'));
    const texture = page.waitForResponse(response => new URL(response.url()).pathname.endsWith('/media/images/font-kenney-blocks-png.png'));
    await page.getByRole('button', { name: 'Run example' }).click();
    const [font, image] = await Promise.all([metadata, texture]);
    assert(font.ok());
    assert(image.ok());
    assert.equal(image.url(), new URL('../images/font-kenney-blocks-png.png', font.url()).href);
    await page.frameLocator('iframe').locator('canvas').first().waitFor({ state: 'visible', timeout: 20000 });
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
