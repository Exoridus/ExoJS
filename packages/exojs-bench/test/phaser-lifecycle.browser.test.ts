// @vitest-environment node

import { fileURLToPath } from 'node:url';

import { type Browser, chromium, type Page } from 'playwright';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test } from 'vitest';

import { automatedBrowserOptions } from '../../../scripts/ci/browser-profiles.ts';
import { readEngineVersion, startViteServer, type ViteDevServer } from '../src/shared/viteServer';

type BrowserFixture = typeof import('./phaser-lifecycle.fixture');

describe('Phaser adapter lifecycle', () => {
  let server: ViteDevServer;
  let browser: Browser;
  let page: Page;

  beforeAll(async () => {
    server = await startViteServer({
      pageDir: fileURLToPath(new URL('../src/rendering/page', import.meta.url)),
      version: readEngineVersion(),
      libraryArms: ['phaser'],
    });
    browser = await chromium.launch(
      automatedBrowserOptions('chromium', {
        channel: 'chromium',
        headless: true,
        ...(process.env['EXOJS_CHROMIUM_BINARY'] ? { executablePath: process.env['EXOJS_CHROMIUM_BINARY'] } : {}),
      }),
    );
  }, 60_000);

  beforeEach(async () => {
    page = await browser.newPage({ viewport: { width: 1280, height: 720 }, deviceScaleFactor: 1 });
    // The lifecycle probe needs no harness boot or unrelated engine imports.
    await page.route('**/harness.ts', route => route.fulfill({ contentType: 'text/javascript', body: '' }));
    await page.goto(server.resolvedUrls!.local[0]!);
    const fixturePath = `/@fs/${fileURLToPath(new URL('./phaser-lifecycle.fixture.ts', import.meta.url)).replaceAll('\\', '/')}`;

    // Keep browser imports in a string so Vitest cannot rewrite them to its SSR loader.
    await page.evaluate(`import(${JSON.stringify(fixturePath)}).then(fixture => { globalThis.phaserLifecycle = fixture; })`);
  }, 60_000);

  afterEach(async () => {
    await page?.close();
  });

  afterAll(async () => {
    await browser?.close();
    await server?.close();
  });

  test('repeated picking builds replace the container and interactive objects without changing the queries', async () => {
    const results = await page.evaluate(() =>
      (globalThis as unknown as { phaserLifecycle: BrowserFixture }).phaserLifecycle.observeRepeatedPickingBuilds(),
    );

    for (const result of results) {
      expect(result, `picking build with ${result.count} objects`).toMatchObject({
        containers: 1,
        interactive: result.count,
        pendingInsertion: 0,
        pendingRemoval: 0,
        oldDestroyed: true,
        textures: ['bench-pick'],
        oldTexturesDestroyed: true,
        oldSourcesReleased: true,
      });
      expect(result.queryResults).toHaveLength(100);
    }

    expect(results[0]!.hits).toBeGreaterThan(0);
    expect(results[2]!.hits).toBe(0);
    expect(results[3]!.queryResults).toEqual(results[0]!.queryResults);
  }, 60_000);

  test.each(['sprites', 'particles', 'picking', 'tilemap'] as const)(
    'rebuilding an ordinary sprite scene as %s releases its previous ownership',
    async kind => {
      const result = await page.evaluate(
        kind => (globalThis as unknown as { phaserLifecycle: BrowserFixture }).phaserLifecycle.observeLeavingSprites(kind),
        kind,
      );

      expect(result).toMatchObject({
        displayRoots: 1,
        oldObjectsDestroyed: true,
        oldTextureDestroyed: true,
        oldSourcesReleased: true,
        oldRootStillDisplayed: false,
      });
    },
    60_000,
  );

  test('leaving a picking scene releases its input objects with the game loop stopped', async () => {
    const result = await page.evaluate(() =>
      (globalThis as unknown as { phaserLifecycle: BrowserFixture }).phaserLifecycle.observeLeavingPicking(),
    );

    expect(result).toMatchObject({
      containers: 1,
      interactive: 0,
      pendingRemoval: 0,
      oldDestroyed: true,
      loopRunning: false,
      pickingTexturePresent: false,
      textureDestroyed: true,
      sourceReleased: true,
    });
  }, 60_000);

  test('successful initialization retains the context and can repeat after teardown', async () => {
    const results = await page.evaluate(() =>
      (globalThis as unknown as { phaserLifecycle: BrowserFixture }).phaserLifecycle.observeSuccessfulReinitialization(),
    );

    expect(results).toEqual([
      { sameContext: true, loopRunning: false, scenes: 1, canvasConnected: true },
      { sameContext: true, loopRunning: false, scenes: 1, canvasConnected: true },
    ]);
  }, 60_000);

  test('sprite rebuilds preserve animation handling and teardown releases listeners and resources', async () => {
    const result = await page.evaluate(() =>
      (globalThis as unknown as { phaserLifecycle: BrowserFixture }).phaserLifecycle.observeSpriteTeardown(),
    );

    expect(result).toEqual({
      listenersBeforeRebuild: 6,
      listenersBeforeTeardown: 4,
      listenersAfterFirstDestroy: 0,
      listenersAfterTeardown: 0,
      animationRemoved: true,
      previousSpritesDestroyed: true,
      spritesDestroyed: true,
      textureReleased: true,
      textureSourcesReleased: true,
      rendererReleased: true,
      scenesReleased: true,
      canvasConnected: true,
    });
  }, 60_000);

  test('a scene that never creates rejects within a bound and releases the game before settling', async () => {
    const result = await page.evaluate(() =>
      (globalThis as unknown as { phaserLifecycle: BrowserFixture }).phaserLifecycle.observeNeverCreatedScene(),
    );

    expect(result).toMatchObject({
      initialization: 'rejected',
      createReached: true,
      loopRunning: false,
      scenes: 0,
      inputDestroyed: true,
      canvasConnected: true,
      recovered: true,
    });
    expect(result.error).toMatch(/phaser.*(?:initializ|scene).*(?:timed out|timeout)/i);
  }, 60_000);

  test('a game that never reaches READY releases its partially booted resources before rejecting', async () => {
    const result = await page.evaluate(() =>
      (globalThis as unknown as { phaserLifecycle: BrowserFixture }).phaserLifecycle.observeNeverReadyGame(),
    );

    expect(result).toMatchObject({
      initialization: 'rejected',
      textureLoadReached: true,
      sceneManagerWasBooted: false,
      sourcesReleased: true,
      texturesReleased: true,
      rendererReleased: true,
      inputReleased: true,
      scaleReleased: true,
      loopReleased: true,
      gameListeners: 0,
      canvasConnected: true,
      recovered: true,
      teardownError: '',
    });
    expect(result.sourceCount).toBeGreaterThan(0);
    expect(result.error).toMatch(/phaser.*(?:initializ|scene).*(?:timed out|timeout)/i);
  }, 60_000);

  test('default image loads completing after initialization times out cannot revive the game', async () => {
    const result = await page.evaluate(() =>
      (globalThis as unknown as { phaserLifecycle: BrowserFixture }).phaserLifecycle.observeLateBootImages(),
    );
    const released = {
      texturesReleased: true,
      rendererReleased: true,
      inputReleased: true,
      scaleReleased: true,
      loopReleased: true,
      gameListeners: 0,
    };

    expect(result).toMatchObject({
      beforeImages: {
        ...released,
        initialization: 'rejected',
        sceneManagerWasBooted: false,
        sourcesReleased: true,
        canvasConnected: true,
      },
      afterImages: { ...released, sceneManagerBooted: false, lateErrors: [] },
      recovered: true,
      teardownError: '',
    });
    expect(result.beforeImages.sourceCount).toBeGreaterThan(0);
    expect(result.beforeImages.error).toMatch(/phaser.*(?:initializ|scene).*(?:timed out|timeout)/i);
    expect(result.afterImages.loadedImages).toBeGreaterThan(0);
  }, 60_000);

  test('a synchronous boot failure preserves its error and releases resources before rejecting', async () => {
    const result = await page.evaluate(() =>
      (globalThis as unknown as { phaserLifecycle: BrowserFixture }).phaserLifecycle.observeBootFailure(),
    );
    const released = {
      texturesReleased: true,
      rendererReleased: true,
      inputReleased: true,
      scaleReleased: true,
      loopReleased: true,
      gameListeners: 0,
    };

    expect(result).toMatchObject({
      beforeImages: {
        ...released,
        initialization: 'rejected',
        error: 'Controlled Phaser boot failure.',
        sceneManagerWasBooted: false,
        sourcesReleased: true,
        canvasConnected: true,
      },
      afterImages: { ...released, sceneManagerBooted: false, lateErrors: [] },
      recovered: true,
    });
    expect(result.beforeImages.sourceCount).toBeGreaterThan(0);
    expect(result.afterImages.loadedImages).toBeGreaterThan(0);
  }, 60_000);
});
