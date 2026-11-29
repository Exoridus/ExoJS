import assert from 'node:assert/strict';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import type { Browser } from 'playwright';

import { parseGalleryMediaManifest } from '../src/lib/gallery-media';

export interface GalleryCheckReport {
  checks: string[];
  initialCards: number;
  expandedCards: number;
  graphicsContexts: number;
  readyMs: number;
  motionSeconds: number;
}

/** Real browser checks; the caller owns the browser and the built-site server. */
export const runGalleryChecks = async (browser: Browser, baseUrl: string, screenshotsDir?: string): Promise<GalleryCheckReport> => {
  const context = await browser.newContext({
    viewport: { width: 1440, height: 1000 },
    colorScheme: 'dark',
    reducedMotion: 'no-preference',
  });
  await context.addInitScript(() => {
    const state = window as Window & { __galleryGraphicsCalls?: number };
    state.__galleryGraphicsCalls = 0;
    const original = HTMLCanvasElement.prototype.getContext;
    HTMLCanvasElement.prototype.getContext = function (this: HTMLCanvasElement, kind: string, ...options: unknown[]) {
      if (['webgl', 'webgl2', 'webgpu', 'experimental-webgl'].includes(kind)) {
        state.__galleryGraphicsCalls = (state.__galleryGraphicsCalls ?? 0) + 1;
      }

      return Reflect.apply(original, this, [kind, ...options]);
    } as typeof original;
  });

  const page = await context.newPage();
  page.setDefaultTimeout(20_000);
  const errors: string[] = [];
  const movieRequests: string[] = [];
  const monacoRequests: string[] = [];
  page.on('pageerror', error => errors.push(error.message));
  page.on('request', request => {
    if (/\/playground-media\/.+\.(?:webm|mp4)(?:[?#]|$)/.test(request.url())) {
      movieRequests.push(request.url());
    }

    if (/\/vendor-monaco(?:\.[^/]+)?\.js$/.test(new URL(request.url()).pathname)) {
      monacoRequests.push(request.url());
    }
  });

  if (screenshotsDir) {
    await mkdir(screenshotsDir, { recursive: true });
  }

  const report: GalleryCheckReport = { checks: [], initialCards: 0, expandedCards: 0, graphicsContexts: 0, readyMs: 0, motionSeconds: 0 };
  const graphicsCalls = (): Promise<number> =>
    page.evaluate(() => (window as Window & { __galleryGraphicsCalls?: number }).__galleryGraphicsCalls ?? 0);

  const screenshot = async (name: string): Promise<void> => {
    if (screenshotsDir) {
      await page.evaluate(() => window.scrollTo(0, 0));
      await page.screenshot({ path: join(screenshotsDir, `${name}.png`) });
    }
  };

  try {
    const startedAt = Date.now();
    await page.goto(new URL('en/playground/#/current', baseUrl).toString(), { waitUntil: 'domcontentloaded' });
    const cards = page.locator('[data-gallery-example]');
    await cards.first().waitFor({ state: 'visible', timeout: 60_000 });
    report.readyMs = Date.now() - startedAt;
    report.initialCards = await cards.count();
    // Capability detection probes WebGL after its asynchronous GPU adapter check.
    await page.waitForFunction(() => ((window as Window & { __galleryGraphicsCalls?: number }).__galleryGraphicsCalls ?? 0) > 0);
    report.graphicsContexts = await graphicsCalls();
    assert.equal(report.initialCards, 12, 'The initial gallery must render only its first page.');
    assert.equal(await page.locator('iframe, canvas').count(), 0, 'Cards must not create live engine surfaces.');
    assert.equal(await page.locator('[data-gallery-example] video').count(), 0, 'Motion must wait for hover or focus.');
    assert.equal(movieRequests.length, 0, 'The initial gallery must not request video files.');
    assert.deepEqual(monacoRequests, [], 'The gallery must defer the Monaco runtime until an editor opens.');
    assert.ok(report.graphicsContexts < report.initialCards, 'The gallery must not allocate one graphics context per card.');
    assert.ok(
      await page
        .locator('[data-gallery-example] img')
        .evaluateAll(images => images.every(image => image.getAttribute('loading') === 'lazy')),
    );
    report.checks.push('Bounded initial cards, lazy images, no live card surfaces, eager movies or Monaco runtime');

    await page.getByRole('button', { name: 'All examples', exact: true }).click();
    await page.getByRole('button', { name: /Show more examples/ }).click();
    report.expandedCards = await cards.count();
    assert.equal(report.expandedCards, 24);
    assert.equal(await graphicsCalls(), report.graphicsContexts, 'Adding cards must not allocate graphics contexts.');
    assert.equal(await page.locator('iframe, canvas').count(), 0);
    report.checks.push('Show more grows by one bounded page without additional graphics contexts');

    const search = page.getByRole('searchbox', { name: 'Search examples' });
    await search.fill('shader');
    await page.getByRole('combobox', { name: 'Category', exact: true }).selectOption('effects-rendering');
    await page.getByRole('combobox', { name: 'Feature', exact: true }).selectOption('shader');
    assert.ok((await cards.count()) > 0);
    assert.ok(
      await cards
        .locator('p')
        .allTextContents()
        .then(contents => contents.some(text => text === 'Effects & rendering')),
    );
    await search.fill('no-such-example-unique-query');
    await page.getByRole('heading', { name: 'No matching examples' }).waitFor();
    await page.getByRole('button', { name: 'Clear filters', exact: true }).click();
    assert.equal(await search.inputValue(), '');
    assert.equal(await cards.count(), 12);
    report.checks.push('Search, category and feature compose; empty results and clearing recover');

    await page.getByRole('heading', { name: 'Playground', exact: true }).click();
    await page.keyboard.press('/');
    assert.ok(await search.evaluate(element => document.activeElement === element));
    await page.getByRole('button', { name: 'New project', exact: true }).click();
    const dialog = page.getByRole('dialog', { name: 'New project', exact: true });
    await dialog.waitFor();
    assert.equal(await dialog.getByRole('radio').count(), 3);
    assert.equal(await dialog.getByRole('radio', { name: /Native ExoJS TSX/ }).isEnabled(), true);
    await page.keyboard.press('Escape');
    await dialog.waitFor({ state: 'hidden' });
    assert.ok(await page.getByRole('button', { name: 'New project', exact: true }).evaluate(element => document.activeElement === element));
    report.checks.push('Search shortcut and native template dialog support keyboard focus and Escape');

    const mediaResponse = await context.request.get(new URL('playground-media/manifest.json', baseUrl).toString());
    const manifest = parseGalleryMediaManifest(await mediaResponse.json());
    assert.ok(manifest, 'The served capture manifest must be valid.');
    const movie = manifest.entries.find(entry => entry.version === 'current' && entry.video);
    assert.ok(movie, 'Capture at least one real current motion preview before running gallery checks.');
    const catalogResponse = await context.request.get(new URL('examples/examples.json', baseUrl).toString());
    const catalog = (await catalogResponse.json()) as Record<string, Array<{ path: string; title: string }>>;
    const example = Object.values(catalog)
      .flat()
      .find(entry => entry.path === movie.examplePath);
    assert.ok(example);
    await search.fill(example.title);
    const movieCard = page.locator(`[data-gallery-example="${movie.examplePath}"]`);
    await movieCard.locator('img').waitFor();
    await page.waitForFunction(() =>
      [...document.querySelectorAll<HTMLImageElement>('[data-gallery-example] img')].some(
        image => image.complete && image.naturalWidth > 0,
      ),
    );
    await movieCard.hover();
    await page.waitForFunction(() => {
      const videos = document.querySelectorAll<HTMLVideoElement>('[data-gallery-example] video');

      return videos.length === 1 && !videos[0].paused && videos[0].currentTime > 0.1;
    });
    report.motionSeconds = await movieCard.locator('video').evaluate(video => (video as HTMLVideoElement).duration);
    assert.ok(report.motionSeconds > 0);
    await movieCard.locator('a').focus();
    await page.mouse.move(0, 0);
    assert.equal(await page.locator('[data-gallery-example] video').count(), 1, 'Keyboard focus must retain the single preview.');
    await page.getByRole('checkbox', { name: 'Motion previews' }).uncheck();
    assert.equal(await page.locator('[data-gallery-example] video').count(), 0);
    await page.getByRole('checkbox', { name: 'Motion previews' }).check();
    await movieCard.locator('a').focus();
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await page.waitForFunction(() => document.querySelectorAll('[data-gallery-example] video').length === 0);
    assert.equal(await page.getByRole('checkbox', { name: 'Motion previews' }).isDisabled(), true);
    assert.equal(await graphicsCalls(), report.graphicsContexts, 'Image and video previews must not allocate engine graphics contexts.');
    report.checks.push('Real movie plays on hover/focus, stays singular, pauses by choice, and is suppressed for reduced motion');

    const touchContext = await browser.newContext({
      viewport: { width: 390, height: 844 },
      hasTouch: true,
      reducedMotion: 'no-preference',
    });

    try {
      const touchPage = await touchContext.newPage();
      touchPage.on('pageerror', error => errors.push(error.message));
      await touchPage.goto(new URL('en/playground/#/current', baseUrl).toString(), { waitUntil: 'domcontentloaded' });
      await touchPage.getByRole('searchbox', { name: 'Search examples' }).fill(example.title);
      const touchCard = touchPage.locator(`[data-gallery-example="${movie.examplePath}"]`);
      await touchCard.locator('img').waitFor();
      assert.equal(await touchPage.locator('[data-gallery-example] video').count(), 0);
      await touchCard.getByRole('button', { name: `Play motion preview: ${example.title}`, exact: true }).tap();
      await touchPage.waitForFunction(() => {
        const video = document.querySelector<HTMLVideoElement>('[data-gallery-example] video');

        return video !== null && !video.paused && video.currentTime > 0.1;
      });
      assert.equal(await touchPage.locator('iframe, canvas').count(), 0, 'Tapping a preview must keep the gallery open.');
      await touchCard.getByRole('button', { name: `Pause motion preview: ${example.title}`, exact: true }).tap();
      assert.equal(await touchPage.locator('[data-gallery-example] video').count(), 0);
      report.checks.push('Touch users can explicitly play and stop a real motion preview without opening the example');
    } finally {
      await touchContext.close();
    }

    await page.emulateMedia({ reducedMotion: 'no-preference' });
    await page.getByRole('button', { name: 'Clear filters', exact: true }).click();
    await page.getByRole('button', { name: 'Featured', exact: true }).click();
    await page.mouse.move(0, 0);
    await page.getByRole('heading', { name: 'Playground', exact: true }).click();
    await screenshot('gallery-desktop-dark');
    await page.getByRole('button', { name: 'Use light theme', exact: true }).click();
    await screenshot('gallery-desktop-light');
    await page.getByRole('button', { name: 'Use dark theme', exact: true }).click();
    await page.setViewportSize({ width: 390, height: 844 });
    assert.ok(
      await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth),
      'The phone gallery must not scroll horizontally.',
    );
    const first = await cards.nth(0).boundingBox();
    const second = await cards.nth(1).boundingBox();
    assert.ok(first && second && second.y >= first.y + first.height, 'Phone cards must form one column.');
    await screenshot('gallery-mobile');
    await page.getByRole('button', { name: 'New project', exact: true }).click();
    await screenshot('gallery-template-mobile');
    await page.keyboard.press('Escape');
    report.checks.push('Desktop dark/light and 390px phone layout, including template chooser, remain usable');

    await page.setViewportSize({ width: 1440, height: 1000 });
    await search.fill(example.title);
    const href = await movieCard.locator('a').getAttribute('href');
    assert.ok(href?.endsWith(`#/current/${movie.examplePath.replace(/\.js$/, '')}`));
    assert.deepEqual(monacoRequests, [], 'Gallery interactions must keep the Monaco runtime deferred until the workspace opens.');
    await movieCard.locator('a').click();
    await page.locator('iframe[src*="preview.html"]').first().waitFor({ state: 'visible', timeout: 60_000 });
    await page.waitForFunction(
      () => {
        const editor = (window as Window & { monaco?: { editor: { getEditors(): Array<{ getModel(): unknown }> } } }).monaco?.editor;

        return editor?.getEditors().some(instance => instance.getModel());
      },
      null,
      { timeout: 60_000 },
    );
    assert.ok(monacoRequests.length > 0, 'Opening the workspace must load the deferred Monaco runtime.');
    await page.goBack();
    await page.locator('[data-playground-gallery]').waitFor();
    await page.getByRole('button', { name: 'Recently opened', exact: true }).click();
    await movieCard.waitFor();
    assert.equal(await page.locator('iframe').count(), 0);
    report.checks.push('Native example deep link opens the workspace; browser Back restores the gallery and recent entry');
    assert.deepEqual(errors, [], 'Gallery interactions must not raise uncaught page errors.');

    if (screenshotsDir) {
      await writeFile(join(screenshotsDir, 'gallery-checks.json'), `${JSON.stringify(report, null, 2)}\n`);
    }

    return report;
  } catch (error) {
    await screenshot('gallery-check-failure');

    if (screenshotsDir) {
      await writeFile(
        join(screenshotsDir, 'gallery-check-failure.json'),
        `${JSON.stringify({ report, errors, message: String(error) }, null, 2)}\n`,
      );
    }

    throw error;
  } finally {
    await context.close();
  }
};
