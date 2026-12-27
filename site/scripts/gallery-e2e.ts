import assert from 'node:assert/strict';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import type { Browser, Locator, Page } from 'playwright';

import { type GalleryMedia, getGalleryMedia, parseGalleryMediaManifest } from '../src/lib/gallery-media';
import { changedExamples, GALLERY_CAPTURE_RECIPES, qualificationRecipes } from './gallery-capture-recipes';
import { type GalleryCaptureOptions, installGalleryMedia, prepareGalleryMovie, readGalleryCaptureIdentity } from './gallery-e2e-capture';
import { selectGalleryMovie } from './gallery-e2e-media';

export interface GalleryCheckReport {
  checks: string[];
  initialCards: number;
  expandedCards: number;
  graphicsContexts: number;
  readyMs: number;
  motionSeconds: number;
  motionCapture: {
    origin: 'served-manifest' | 'isolated-current-capture';
    capture: GalleryMedia;
    evidenceDirectory?: string;
  } | null;
}

/** Loaded with pixels. `decode()` rejects in WebKit and Firefox when a lazy image only starts to load meanwhile. */
const pictureLoaded = async (card: Locator): Promise<void> => {
  const image = await card.locator('img').elementHandle();
  await card.page().waitForFunction(element => {
    const { complete, naturalWidth } = element as HTMLImageElement;

    return complete && naturalWidth > 0;
  }, image);
};

/** Whether the end of the list is still outside the window. */
const isBelowView = (page: Page): Promise<boolean> =>
  page
    .getByRole('button', { name: /Show more examples/ })
    .evaluate(button => button.getBoundingClientRect().top > window.innerHeight)
    .catch(() => true);

/** The button is the way on for everyone the scroll position does not speak for. */
const checkShowMore = async (browser: Browser, baseUrl: string, errors: string[]): Promise<void> => {
  const context = await browser.newContext({ viewport: { width: 1440, height: 1000 } });

  try {
    await context.addInitScript(() => {
      window.IntersectionObserver = class {
        observe(): void {
          /* Never reports. */
        }

        unobserve(): void {
          /* Never reports. */
        }

        disconnect(): void {
          /* Never reports. */
        }
      } as unknown as typeof IntersectionObserver;
    });
    const page = await context.newPage();
    page.on('pageerror', error => errors.push(error.message));
    await page.goto(new URL('playground/', baseUrl).toString(), { waitUntil: 'domcontentloaded' });
    const gallery = page.locator('[data-playground-gallery]');
    const cards = gallery.locator('[data-gallery-example]');
    await cards.first().waitFor();
    const more = gallery.getByRole('button', { name: /Show more examples/ });
    await more.click();
    assert.equal(await cards.count(), 24);
    await more.focus();
    await page.keyboard.press('Enter');
    assert.equal(await cards.count(), 36);
    assert.ok(await cards.nth(24).evaluate(card => card === document.activeElement), 'Focus must continue at the first new example.');
  } finally {
    await context.close();
  }
};

/** Leaves the gallery through a card far down the filtered list and expects to be back there. */
const checkReturn = async (page: Page, leave: () => Promise<void>): Promise<void> => {
  const gallery = page.locator('[data-playground-gallery]');
  const cards = gallery.locator('[data-gallery-example]');
  await gallery.getByRole('button', { name: 'All', exact: true }).click();
  await gallery.getByRole('searchbox').fill('pointer');

  while ((await cards.count()) <= 20) {
    await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight));
    await page.waitForTimeout(50);
  }

  const card = cards.nth(20);
  await card.scrollIntoViewIfNeeded();
  // The next page may still be on its way.
  await page.waitForTimeout(300);
  const path = await card.getAttribute('data-gallery-example');
  const count = await cards.count();
  const before = await card.evaluate(element => element.getBoundingClientRect().top);
  await card.click();
  await gallery.waitFor({ state: 'detached' });
  await page.locator('iframe[src*="preview.html"]').first().waitFor({ state: 'visible', timeout: 60_000 });
  await leave();
  await card.waitFor();
  assert.equal(await cards.count(), count, 'Returning must show as many examples as before.');
  assert.equal(await card.getAttribute('data-gallery-example'), path);
  assert.equal(await gallery.getByRole('searchbox').inputValue(), 'pointer');
  await page.waitForTimeout(300);
  const after = await card.evaluate(element => ({ top: element.getBoundingClientRect().top, focused: element === document.activeElement }));
  assert.ok(Math.abs(after.top - before) < 2, `The opened card was at ${before} and came back at ${after.top}.`);
  assert.ok(after.focused, 'The opened card must take the focus back.');
};

/** Real browser checks; the caller owns the browser and the built-site server. */
export const runGalleryChecks = async (
  browser: Browser,
  baseUrl: string,
  screenshotsDir?: string,
  captureOptions: GalleryCaptureOptions = {},
): Promise<GalleryCheckReport> => {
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
  const mediaRequests: string[] = [];
  const movieRequests: string[] = [];
  const monacoRequests: string[] = [];
  page.on('pageerror', error => errors.push(error.message));
  page.on('request', request => {
    if (new URL(request.url()).pathname.includes('/playground-media/')) {
      mediaRequests.push(request.url());
    }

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

  const report: GalleryCheckReport = {
    checks: [],
    initialCards: 0,
    expandedCards: 0,
    graphicsContexts: 0,
    readyMs: 0,
    motionSeconds: 0,
    motionCapture: null,
  };
  const graphicsCalls = (): Promise<number> =>
    page.evaluate(() => (window as Window & { __galleryGraphicsCalls?: number }).__galleryGraphicsCalls ?? 0);

  const screenshot = async (name: string): Promise<void> => {
    if (screenshotsDir) {
      await page.evaluate(async () => {
        window.scrollTo(0, 0);
        await Promise.all(
          Array.from(document.images)
            .filter(image => image.getBoundingClientRect().top < window.innerHeight)
            .map(image => image.decode().catch(() => undefined)),
        );
      });
      // Firefox holds the transitions inside a closed menu until it opens.
      await page.waitForFunction(() =>
        document
          .getAnimations()
          .every(
            animation =>
              animation.playState !== 'running' ||
              !Number.isFinite(animation.effect?.getComputedTiming().endTime) ||
              !(animation.effect as KeyframeEffect).target?.checkVisibility(),
          ),
      );
      await page.evaluate(
        () => new Promise<void>(resolveFrame => requestAnimationFrame(() => requestAnimationFrame(() => resolveFrame()))),
      );
      await page.screenshot({ path: join(screenshotsDir, `${name}.png`), animations: 'disabled' });
    }
  };

  const revealExample = async (target: Page, title: string, path: string): Promise<void> => {
    const gallery = target.locator('[data-playground-gallery]');
    await gallery.getByRole('button', { name: 'All', exact: true }).click();
    await gallery.getByRole('searchbox').fill(title);
    await target.mouse.move(0, 0);
    const card = gallery.locator(`[data-gallery-example="${path}"]`);

    while ((await card.count()) === 0) {
      const more = gallery.getByRole('button', { name: /Show more examples/ });
      assert.ok(await more.count(), `The current catalog must contain ${path}.`);
      await more.focus();
      await target.keyboard.press('Enter');
    }

    await card.scrollIntoViewIfNeeded();
  };

  try {
    const startedAt = Date.now();
    await page.goto(new URL('playground/', baseUrl).toString(), { waitUntil: 'domcontentloaded' });
    const gallery = page.locator('[data-playground-gallery]');
    const cards = gallery.locator('[data-gallery-example]');
    await cards.first().waitFor({ state: 'visible', timeout: 60_000 });
    report.readyMs = Date.now() - startedAt;
    report.initialCards = await cards.count();
    report.graphicsContexts = await graphicsCalls();
    assert.equal(report.initialCards, 12, 'The initial gallery must render only its first page.');
    assert.equal(await page.locator('iframe, canvas').count(), 0, 'Cards must not create live engine surfaces.');
    assert.equal(report.graphicsContexts, 0, 'Opening the gallery must not create graphics contexts.');
    assert.equal(await cards.locator('video').count(), 0, 'Motion must wait for hover or keyboard focus.');
    assert.equal(movieRequests.length, 0, 'The initial gallery must not request video files.');
    assert.deepEqual(monacoRequests, [], 'The gallery must defer the Monaco runtime until an editor opens.');
    assert.equal(await gallery.getByRole('combobox').count(), 0, 'Topics and one search are the only filters.');
    assert.equal(await gallery.getByRole('button', { name: 'All', exact: true }).getAttribute('aria-pressed'), 'true');
    assert.equal(await gallery.getByText('Pick up where you left off').count(), 0, 'A new visitor has nothing to continue.');
    const firstCard = await cards.first().boundingBox();
    assert.ok(firstCard && firstCard.y < 340, 'The examples must begin in the upper third of the window.');
    assert.ok(
      await cards.evaluateAll(items => items.every(item => item.tagName === 'A' && !item.querySelector('a, button, input'))),
      'The entire card must be one native link.',
    );
    assert.ok(await cards.locator('img').evaluateAll(images => images.every(image => image.getAttribute('loading') === 'lazy')));
    report.checks.push('Bounded initial native-link cards, lazy posters, no graphics contexts, eager movies or Monaco runtime');

    const catalogSize = Number.parseInt((await gallery.getByRole('status').textContent())!, 10);
    assert.ok(catalogSize > 24, 'The catalog must be long enough to load in pages.');
    const sizes = [await cards.count()];
    // Beside the cards: one that stops under the pointer would rightly start its movie.
    await page.mouse.move(4, 600);

    while (sizes.at(-1)! < catalogSize) {
      const count = sizes.at(-1)!;
      await page.mouse.wheel(0, 300);
      await page.waitForTimeout(50);
      const next = await cards.count();

      if (next !== count) {
        assert.ok(next === count + 12 || next === catalogSize, `One page at a time, but ${count} became ${next}.`);
        sizes.push(next);
      }

      assert.ok(next === catalogSize || (await isBelowView(page)), 'The next page must be there before the visitor reaches the end.');
    }

    report.expandedCards = sizes.at(-1)!;
    assert.equal(await gallery.getByRole('button', { name: /Show more examples/ }).count(), 0);
    assert.equal(new Set(await cards.evaluateAll(items => items.map(item => item.getAttribute('href')))).size, catalogSize);
    assert.equal(await graphicsCalls(), 0, 'Adding cards must not allocate graphics contexts.');
    await page.evaluate(() => window.scrollTo(0, 0));
    await page.mouse.move(0, 0);
    report.checks.push(
      `Scrolling loads the ${catalogSize} examples page by page (${sizes.join(', ')}) without additional graphics contexts`,
    );

    await checkShowMore(browser, baseUrl, errors);
    report.checks.push('Without automatic loading, Show more adds one page and takes keyboard focus to its first example');

    const topics = gallery.getByRole('group', { name: 'Topic', exact: true }).getByRole('button');
    const search = gallery.getByRole('searchbox', { name: 'Search examples', exact: true });
    const status = gallery.getByRole('status');

    for (const name of (await topics.allInnerTexts()).slice(1)) {
      await topics.filter({ hasText: name }).click();
      const count = Number.parseInt((await status.textContent())!, 10);
      assert.ok(count >= 6 && count < catalogSize / 2, `${name} must narrow the catalog to a useful size, not to ${count}.`);
      assert.equal(await topics.and(gallery.locator('[aria-pressed="true"]')).innerText(), name);
    }

    await topics.filter({ hasText: 'Effects' }).click();
    await search.fill('shaders');
    const shaders = await cards.count();
    assert.ok(shaders > 2);
    assert.equal(await status.textContent(), `${shaders} Effects examples for “shaders”`);
    await topics.filter({ hasText: 'Audio' }).click();
    assert.equal(await cards.count(), 0);
    await gallery.getByRole('heading', { name: 'No Audio examples for “shaders”', exact: true }).waitFor();
    await gallery.getByRole('button', { name: /^Show \d+ in all topics$/ }).click();
    assert.ok((await cards.count()) >= shaders);
    await search.fill('no such example');
    await gallery.getByRole('button', { name: 'Show all examples', exact: true }).click();
    assert.equal(await cards.count(), 12);
    assert.equal(await search.inputValue(), '');
    await search.fill('tide');
    await gallery.getByRole('button', { name: 'Clear search', exact: true }).click();
    assert.equal(await cards.count(), 12);
    assert.ok(await search.evaluate(element => element === document.activeElement));
    report.checks.push('Topics and search compose; an empty result leads to other topics or back to all examples');

    await gallery.getByRole('button', { name: 'New project', exact: true }).click();
    const dialog = page.getByRole('dialog', { name: 'New project', exact: true });
    await dialog.waitFor();
    assert.equal(await dialog.getByRole('radio').count(), 3);
    assert.equal(await dialog.getByRole('radio', { name: /Native ExoJS TSX/ }).isEnabled(), true);
    await page.keyboard.press('Escape');
    await dialog.waitFor({ state: 'hidden' });
    assert.ok(
      await gallery.getByRole('button', { name: 'New project', exact: true }).evaluate(element => document.activeElement === element),
    );
    report.checks.push('Secondary new-project action retains native template selection, keyboard focus and Escape');

    const mediaResponse = await context.request.get(new URL('playground-media/manifest.json', baseUrl).toString());
    const manifest = parseGalleryMediaManifest(await mediaResponse.json());
    assert.ok(manifest, 'The served capture manifest must be valid.');
    const catalogResponse = await context.request.get(new URL('examples/examples.json', baseUrl).toString());
    const catalog = (await catalogResponse.json()) as Record<string, Array<{ path: string; title: string }>>;
    const examples = Object.entries(catalog).flatMap(([section, entries]) => entries.map(entry => ({ ...entry, section })));
    const paths = new Set(examples.map(example => example.path));
    const identity = await readGalleryCaptureIdentity();

    const mode = process.env['EXOJS_REQUIRE_GALLERY_CAPTURES'];

    if (mode) {
      assert.ok(mode === '1' || mode === 'smoke');
      const required = mode === '1' ? GALLERY_CAPTURE_RECIPES : qualificationRecipes(changedExamples());
      assert.equal(manifest.entries.length, required.length);

      for (const recipe of required) {
        const capture = getGalleryMedia(manifest, recipe.path, 'current', identity);
        assert.ok(paths.has(recipe.path) && capture, `Expected a built capture for ${recipe.path}.`);
        assert.equal(Boolean(capture.video), recipe.durationMs > 0, `Unexpected motion availability for ${recipe.path}.`);

        for (const name of [capture.poster, ...(capture.video ? [capture.video] : [])]) {
          const response = await context.request.head(new URL(name, baseUrl).toString());
          assert.ok(response.ok(), `Built gallery media was unavailable: ${name}.`);
        }
      }

      assert.equal(GALLERY_CAPTURE_RECIPES.length, paths.size, 'Every public example must have a capture.');
      await page.mouse.move(4, 600);

      const expected = new Set(required.map(recipe => recipe.path));

      for (let index = 0; index < paths.size; index++) {
        const card = cards.nth(index);
        await card.scrollIntoViewIfNeeded();
        const path = await card.getAttribute('data-gallery-example');
        assert.ok(path && paths.has(path));

        if (expected.delete(path)) {
          await pictureLoaded(card);
        } else {
          await card.getByText('Preview unavailable', { exact: true }).waitFor();
          assert.equal(await card.locator('img, video').count(), 0);
        }
      }

      assert.equal(expected.size, 0, 'Every selected poster must be visible.');

      await page.evaluate(() => window.scrollTo(0, 0));
      report.checks.push(`All ${required.length} selected cards show verified pictures for this build`);
    }

    const fixture = await prepareGalleryMovie(baseUrl, manifest, identity, paths, captureOptions);
    const movie = selectGalleryMovie(fixture.manifest, identity, paths);
    assert.ok(movie?.video, 'Gallery playback requires actual footage matching this runtime, package and catalog.');
    report.motionCapture = {
      origin: fixture.evidenceDirectory ? 'isolated-current-capture' : 'served-manifest',
      capture: movie,
      ...(fixture.evidenceDirectory ? { evidenceDirectory: fixture.evidenceDirectory } : {}),
    };

    // Choose the negative oracle independently of the product's media selector.
    const stale = manifest.entries.find(
      entry =>
        entry.version === 'current' &&
        paths.has(entry.examplePath) &&
        (entry.runtimeFingerprint !== identity.runtimeFingerprint || entry.packageVersion !== identity.packageVersion),
    );
    // Even an entirely fresh manifest must exercise rejection of incompatible package metadata.
    const rejected = stale ?? { ...movie, packageVersion: identity.packageVersion === '0.0.0' ? '0.0.1' : '0.0.0' };
    const beforeRejected = mediaRequests.length;
    const restoreManifest = stale
      ? undefined
      : await installGalleryMedia(context, baseUrl, {
          manifest: { schemaVersion: 1, entries: [rejected] },
          files: new Map(),
        });

    if (restoreManifest) {
      await page.mouse.move(0, 0);
      await page.reload({ waitUntil: 'domcontentloaded' });
      await cards.first().waitFor();
    }

    const rejectedExample = examples.find(example => example.path === rejected.examplePath)!;
    await revealExample(page, rejectedExample.title, rejectedExample.path);
    const rejectedCard = gallery.locator(`[data-gallery-example="${rejected.examplePath}"]`);
    await rejectedCard.getByText('Preview unavailable', { exact: true }).waitFor();
    assert.equal(await rejectedCard.locator('img, video').count(), 0);
    await rejectedCard.hover();
    await page.waitForTimeout(400);
    await page.keyboard.press('Tab');
    await rejectedCard.focus();
    await page.waitForTimeout(400);
    assert.equal(await rejectedCard.locator('img, video').count(), 0, 'Pointer or keyboard intent must not revive stale media.');
    const rejectedUrls = new Set([rejected.poster, rejected.video].filter(Boolean).map(path => new URL(path!, baseUrl).toString()));
    assert.deepEqual(
      mediaRequests.slice(beforeRejected).filter(url => rejectedUrls.has(url)),
      [],
    );
    report.checks.push(
      'Incompatible current capture remains unavailable without image, movie or media requests under pointer and keyboard intent',
    );
    await restoreManifest?.();
    await installGalleryMedia(context, baseUrl, fixture);
    await page.mouse.move(0, 0);
    await page.reload({ waitUntil: 'domcontentloaded' });
    await cards.first().waitFor();

    const example = examples.find(entry => entry.path === movie.examplePath);
    assert.ok(example);

    await page.getByRole('heading', { name: 'Playground', exact: true }).click();
    await page.keyboard.press('/');
    const siteSearch = page.getByRole('dialog', { name: 'Search site', exact: true });
    await siteSearch.getByRole('combobox', { name: 'Search site', exact: true }).fill(example.title);
    const searchLink = siteSearch.locator(`a[href$="#/current/${example.path.replace(/\.js$/, '')}"]`);
    await searchLink.waitFor();
    assert.ok((await searchLink.textContent())?.includes(example.title));
    await page.keyboard.press('Escape');
    await siteSearch.waitFor({ state: 'hidden' });
    assert.deepEqual(monacoRequests, [], 'Global example search must not load the editor.');
    report.checks.push('The global search finds an example and exposes its direct current-runtime link');

    await revealExample(page, example.title, example.path);
    const movieCard = gallery.locator(`[data-gallery-example="${example.path}"]`);
    await movieCard.locator('img').waitFor();
    await pictureLoaded(movieCard);
    assert.equal(
      await movieCard.locator('img').evaluate(image => (image as HTMLImageElement).currentSrc),
      new URL(movie.poster, baseUrl).toString(),
    );
    assert.equal(movieRequests.length, 0, 'Revealing a card with the pointer outside must not fetch a movie.');
    await movieCard.hover();
    await page.mouse.move(0, 0);
    await page.waitForTimeout(350);
    assert.equal(movieRequests.length, 0, 'Crossing a card briefly must not fetch its movie.');
    await movieCard.hover();
    await page.waitForFunction(() => {
      const videos = document.querySelectorAll<HTMLVideoElement>('[data-gallery-example] video');

      return videos.length === 1 && !videos[0].paused && videos[0].currentTime > 0.1;
    });
    report.motionSeconds = await movieCard.locator('video').evaluate(video => (video as HTMLVideoElement).duration);
    assert.ok(report.motionSeconds > 0);
    assert.equal(
      await movieCard.locator('video').evaluate(video => (video as HTMLVideoElement).currentSrc),
      new URL(movie.video, baseUrl).toString(),
    );
    await page.mouse.move(0, 0);
    await page.waitForFunction(() => document.querySelectorAll('[data-gallery-example] video').length === 0);
    assert.equal(await movieCard.locator('img').count(), 1, 'Leaving a card must restore its poster.');
    await page.keyboard.press('Tab');
    await movieCard.focus();
    await movieCard.locator('video').waitFor();
    assert.equal(await page.locator('[data-gallery-example] video').count(), 1, 'Keyboard focus must retain one preview.');
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await page.waitForFunction(() => document.querySelectorAll('[data-gallery-example] video').length === 0);
    assert.equal(await movieCard.locator('img').count(), 1);
    assert.equal(await graphicsCalls(), 0, 'Capture previews must not allocate engine graphics contexts.');
    report.checks.push(
      'Real captured movie plays on delayed fine-pointer hover and keyboard focus, remains singular, restores its poster on exit and respects reduced motion',
    );

    const touchContext = await browser.newContext({
      viewport: { width: 390, height: 844 },
      hasTouch: true,
      reducedMotion: 'no-preference',
    });

    try {
      await installGalleryMedia(touchContext, baseUrl, fixture);
      const touchPage = await touchContext.newPage();
      touchPage.on('pageerror', error => errors.push(error.message));
      const touchMovies: string[] = [];
      touchPage.on('request', request => {
        if (/\/playground-media\/.+\.(?:webm|mp4)(?:[?#]|$)/.test(request.url())) {
          touchMovies.push(request.url());
        }
      });
      await touchPage.goto(new URL('playground/', baseUrl).toString(), { waitUntil: 'domcontentloaded' });
      await touchPage.locator('[data-gallery-example]').first().waitFor();
      const menuBox = await touchPage.getByRole('button', { name: 'Open menu', exact: true }).boundingBox();
      const brandBox = await touchPage.getByRole('link', { name: 'ExoJS home', exact: true }).boundingBox();
      const searchBox = await touchPage.getByRole('button', { name: 'Open search', exact: true }).boundingBox();
      assert.ok(menuBox && brandBox && searchBox && menuBox.x < brandBox.x && brandBox.x < searchBox.x);
      assert.ok(Math.abs(brandBox.x + brandBox.width / 2 - 195) < 2, 'The mobile brand must be centered.');
      await touchPage.evaluate(() => window.scrollTo(0, 500));
      const headerBox = await touchPage.locator('[data-app-header]').boundingBox();
      assert.ok(headerBox && headerBox.y + headerBox.height <= 0, 'The website header must scroll naturally on a phone.');
      await revealExample(touchPage, example.title, example.path);
      const touchCard = touchPage.locator(`[data-gallery-example="${example.path}"]`);
      await touchCard.locator('img').waitFor();
      await pictureLoaded(touchCard);
      assert.equal(await touchPage.locator('[data-gallery-example] video').count(), 0);
      assert.deepEqual(touchMovies, [], 'Touch scrolling must not fetch preview movies.');
      await touchCard.tap();
      await touchPage.locator('iframe[src*="preview.html"]').first().waitFor({ state: 'visible', timeout: 60_000 });
      assert.ok(touchPage.url().endsWith(`#/current/${example.path.replace(/\.js$/, '')}`));
      report.checks.push(
        'Phone header is menu / centered brand / search and scrolls naturally; tapping the whole card opens its workspace directly without preview movies',
      );
    } finally {
      await touchContext.close();
    }

    await page.emulateMedia({ reducedMotion: 'no-preference' });
    await gallery.getByRole('button', { name: 'Clear search', exact: true }).click();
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
    const phoneTop = await page.evaluate(() => window.scrollY);
    assert.ok(first.y + phoneTop < 480, 'On a phone, the first picture must show without scrolling.');
    await screenshot('gallery-mobile');
    await gallery.getByRole('button', { name: 'New project', exact: true }).click();
    await screenshot('gallery-template-mobile');
    await page.keyboard.press('Escape');
    report.checks.push('Desktop dark/light and 390px phone layout, including template chooser, remain usable');

    await page.setViewportSize({ width: 1440, height: 1000 });
    await revealExample(page, example.title, example.path);
    const href = await movieCard.getAttribute('href');
    assert.ok(href?.endsWith(`#/current/${movie.examplePath.replace(/\.js$/, '')}`));
    assert.deepEqual(monacoRequests, [], 'Gallery interactions must keep the Monaco runtime deferred until the workspace opens.');
    await movieCard.click();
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
    await gallery.waitFor();
    await movieCard.waitFor();
    assert.equal(await page.locator('iframe').count(), 0);
    report.checks.push('Native example deep link opens the workspace; browser Back restores the gallery');

    await checkReturn(page, async () => {
      await page.goBack();
    });
    await checkReturn(page, async () => {
      // The link beside the title waits for the project to be saved, which a private WebKit window cannot do.
      await page.getByRole('complementary', { name: 'Examples', exact: true }).getByRole('link', { name: 'Gallery', exact: true }).click();
    });
    // Measured on the card: the saved projects above it load on their own time and may move the page.
    const topOf = (): Promise<number> => cards.nth(20).evaluate(card => card.getBoundingClientRect().top);
    assert.ok((await page.evaluate(() => window.scrollY)) > 1000);
    const place = await topOf();
    // Longer than the delay with which a scroll position is saved.
    await page.waitForTimeout(600);
    await page.reload({ waitUntil: 'domcontentloaded' });
    await cards.nth(20).waitFor();
    await page.waitForTimeout(300);
    const reloaded = await topOf();
    assert.ok(Math.abs(reloaded - place) < 2, `The card was at ${place} and at ${reloaded} after a reload.`);
    report.checks.push('Back, the workspace link and a reload return to the same filters, examples, scroll position and focused card');

    await page.evaluate(() => window.scrollTo(0, 0));
    await gallery.getByRole('button', { name: 'New project', exact: true }).click();
    await dialog.getByRole('button', { name: 'Create project', exact: true }).click();
    await gallery.waitFor({ state: 'detached' });
    await page.locator('iframe[src*="preview.html"]').first().waitFor({ state: 'visible', timeout: 60_000 });
    await page.goBack();
    await gallery
      .getByRole('link', { name: /Blank project|Untitled/ })
      .first()
      .waitFor();
    report.checks.push('Back from a new project lists it in the gallery');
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
