import assert from 'node:assert/strict';

import type { Browser } from 'playwright';

import { checkGuideInteraction } from './guide-interaction';

/** Behaviour that a reader depends on and that no source or link check can observe. */
export const runGuideChecks = async (browser: Browser, baseUrl: string): Promise<string[]> => {
  const checks: string[] = [];
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, colorScheme: 'light' });
  const page = await context.newPage();
  page.setDefaultTimeout(30_000);

  try {
    const project = `${baseUrl}guide/projects/first-2d-game/#pickup`;
    await page.goto(project);
    await page.locator('#pickup .dive a').first().click();
    const back = page.getByRole('link', { name: 'Back to First 2D Game / Collect and count' });
    assert.equal(await back.evaluate(link => (link as HTMLAnchorElement).href), project);
    await back.click();
    await page.reload();
    assert.equal(page.url(), project);
    await page.locator('#pickup .tasks a').last().click();
    assert.equal(new URL(page.url()).hash, '#hud');
    await page.goBack();
    assert.equal(page.url(), project);
    await page.setViewportSize({ width: 390, height: 844 });
    const open = page.locator('[data-guide-mobile-open]');
    await open.click();
    const firstChapter = page.locator('[data-guide-mobile-contents] a').first();
    assert(await firstChapter.evaluate(link => link.getBoundingClientRect().height >= 44), 'Small chapter touch target');
    await page.locator('#guide-tab-contents').focus();
    await page.keyboard.press('ArrowRight');
    assert.equal(await page.locator('#guide-tab-onpage').getAttribute('aria-selected'), 'true');
    const task = page.locator('[data-guide-mobile-onpage] a[href="#hud"]');
    await task.waitFor();
    assert(await task.evaluate(link => link.getBoundingClientRect().height >= 44), 'Small task touch target');
    await page.keyboard.press('Escape');
    await page.waitForFunction(() => document.activeElement?.hasAttribute('data-guide-mobile-open'));
    await page.setViewportSize({ width: 1440, height: 900 });
    checks.push('named project return, task history, reload and mobile navigation by keyboard');

    // The first lesson: a missing image is a failure with a way back, never an empty orbit.
    await page.route('**/kenney-satellite-c.png', route => route.abort());
    await page.goto(`${baseUrl}guide/`);
    const orbit = page.locator('[data-orbit]');
    const play = orbit.locator('[data-play]');
    const caption = orbit.locator('figcaption');
    await play.focus();
    await page.keyboard.press('Enter');
    await play.getByText('Retry', { exact: true }).waitFor();
    assert(await play.evaluate(button => button === document.activeElement), 'Starting the orbit loses keyboard focus');
    assert.equal(await orbit.locator('canvas').isVisible(), false);
    await page.unroute('**/kenney-satellite-c.png');
    await play.click();
    await play.getByText('Stop & reset', { exact: true }).waitFor();
    assert(await play.evaluate(button => button === document.activeElement), 'Retrying the orbit loses keyboard focus');
    checks.push('the opening lesson reports a missing image and recovers');

    await orbit.locator('input').focus();
    await page.keyboard.press('Home');
    const attached = await caption.innerText();
    await orbit.locator('[data-mode]').click();
    assert.match(attached, /radius 166/u);
    assert.match(await caption.innerText(), /radius 0/u);
    checks.push('the resting orbit shows both radii');

    // A deep link has to leave its heading below the pinned header.
    await page.goto(`${baseUrl}guide/debugging/performance/#compare-webgpu-and-webgl2`);
    await page.waitForFunction(() => scrollY > 0);
    const covered = await page.evaluate(() => {
      const heading = document.getElementById(location.hash.slice(1))!;
      const { left, top, height } = heading.getBoundingClientRect();

      return !heading.contains(document.elementFromPoint(left + 40, top + height / 2));
    });
    assert.equal(covered, false, 'The header covers the linked heading');
    checks.push('a deep link keeps its heading visible');

    await page.goto(`${baseUrl}guide/recipes/pause-menu/`);
    // Previews hydrate when they come into view.
    await page.locator('.example-preview').first().scrollIntoViewIfNeeded();
    const start = page.getByRole('button', { name: 'Run scene', disabled: false }).first();
    await start.focus();
    await page.keyboard.press('Enter');
    const stop = page.getByRole('button', { name: 'Stop', exact: true });
    await stop.focus();
    await page.keyboard.press('Enter');
    await start.waitFor();
    assert.equal(await start.evaluate(button => button === document.activeElement), true, 'Stopping a preview loses keyboard focus');
    const preview = page.locator('.example-preview').first();
    assert.equal(await preview.locator('iframe').count(), 0);
    await preview.getByRole('tab', { name: 'Scene' }).focus();
    await page.keyboard.press('ArrowRight');
    await preview.getByRole('button', { name: 'Copy', exact: true }).waitFor();
    assert((await preview.locator('pre.astro-code span').count()) > 0);
    await page.keyboard.press('ArrowLeft');
    assert(await start.isVisible());
    checks.push('stopping a preview returns focus and the keyboard opens highlighted source');

    const sceneTab = preview.getByRole('tab', { name: 'Scene' });
    const codeTab = preview.getByRole('tab', { name: 'Code' });
    const request = '**/guide-fixtures/pause-scene.js';
    await page.route(request, route => route.abort());
    // A quick first request may have completed before Stop. Remount to test a cold fetch.
    await page.reload();
    await preview.scrollIntoViewIfNeeded();
    await start.click();
    await preview.getByRole('alert').waitFor();
    assert.equal(await preview.getByText('Preview · Paused', { exact: true }).count(), 0);
    await sceneTab.focus();
    await page.keyboard.press('ArrowRight');
    await page.keyboard.press('ArrowLeft');
    assert(await sceneTab.evaluate(tab => tab === document.activeElement));
    await page.unroute(request);
    await preview.getByRole('button', { name: 'Retry' }).click();
    await preview.locator('[data-running=true]').waitFor();
    await codeTab.click();
    await preview.locator('iframe').waitFor({ state: 'detached' });
    assert.equal(await preview.locator('iframe').count(), 0);
    assert(await codeTab.evaluate(tab => tab === document.activeElement));
    await page.keyboard.press('ArrowLeft');
    assert(await start.isVisible());
    checks.push('retry preserves tab navigation and opening Code keeps focus on Code');

    await page.goto(`${baseUrl}guide/runtime/scenes-and-lifecycle/`);

    for (const hook of ['load', 'init', 'fixedupdate', 'update', 'draw', 'unload', 'destroy']) {
      const link = page.locator(`.chapter-content table a[href="${new URL(baseUrl).pathname}api/scene/#methods-${hook}"]`).first();
      assert(await link.isVisible(), `Missing Scene.${hook} link`);
    }

    checks.push('the lifecycle table links each hook to Scene');

    // Inline code styling must not reach a code block inside a list item.
    await page.goto(`${baseUrl}guide/assets/tiled-maps/`);
    assert(await page.locator('a[href*="/api/tile-map/#methods-destroy"]').isVisible(), 'The map owns its cleanup method');
    const background = await page
      .locator('li pre code')
      .first()
      .evaluate(code => getComputedStyle(code).backgroundColor);
    assert.equal(background, 'rgba(0, 0, 0, 0)', 'A code block inside a list has the light inline background');
    checks.push('code inside a list stays readable in the light theme');
  } finally {
    await context.close();
  }

  await checkGuideInteraction(browser, baseUrl);
  checks.push('passive scrolling, reduced motion, ownership, keyboard composition and application disposal');

  return checks;
};
