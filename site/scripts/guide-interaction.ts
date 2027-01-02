import assert from 'node:assert/strict';

import type { Browser, Locator } from 'playwright';

interface Probe {
  state: string;
  width: number;
  height: number;
  scenes: {
    currentScene: {
      name: { value: string; getBounds(): { x: number; y: number; width: number; height: number } };
      angle: number;
      playing: boolean;
    };
  };
}

declare global {
  interface Window {
    guideProbe: Probe;
    guideDocument: Document;
  }
}

/** Exercise the production frame. Keep a reference after removal to distinguish disposal from hiding. */
export const checkGuideInteraction = async (browser: Browser, base: string): Promise<void> => {
  const page = await browser.newPage({ viewport: { width: 390, height: 844 }, hasTouch: true });
  page.setDefaultTimeout(15000);
  const scene = (slug: string): Locator => page.locator('.example-preview').filter({ has: page.locator(`a[href$="/${slug}"]`) });

  const running = async (box: Locator): Promise<void> => {
    await box.locator('[data-running=true]').waitFor();
    await box.frameLocator('iframe').locator('canvas').first().waitFor();
  };

  const released = async (box: Locator): Promise<void> => {
    await box.locator('iframe').waitFor({ state: 'detached' });
    await page.waitForFunction(() => window.guideProbe.state === 'destroyed' && !window.guideDocument.querySelector('canvas'));
  };

  try {
    await page.addInitScript(() => {
      Object.defineProperty(window, 'EditContext', { value: undefined });
    });
    await page.route(/\/(?:component-motion|pivot-and-anchor|text-entry-and-scrolling|play-sound)\.js$/u, async route => {
      const response = await route.fetch();
      const probe = 'Object.assign(parent, {guideProbe: app, guideDocument: document});';
      await route.fulfill({ response, body: `${await response.text()}\n${probe}` });
    });
    await page.goto(`${base}guide/runtime/components/`);
    const motion = scene('component-motion');
    await motion.evaluate(el => el.scrollIntoView({ block: 'center', behavior: 'instant' }));
    assert.equal(await motion.locator('iframe').count(), 0);
    await motion.getByRole('button', { name: /Start preview of/u }).click();
    await running(motion);
    assert(await motion.locator('iframe').evaluate(el => el instanceof HTMLIFrameElement && el.inert && document.activeElement !== el));
    const rect = await motion.locator('iframe').boundingBox();
    assert(rect);
    const before = await page.evaluate(() => scrollY);
    await page.mouse.move(rect.x + 40, rect.y + 40);
    await page.mouse.wheel(0, 250);
    await page.waitForFunction(y => scrollY > y, before);
    await page.evaluate(() => scrollTo({ top: 0, behavior: 'instant' }));
    await released(motion);
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await motion.scrollIntoViewIfNeeded();
    await motion.getByRole('button', { name: 'Run scene', exact: true }).waitFor();
    assert.equal(await motion.locator('iframe').count(), 0);
    await motion.getByRole('button', { name: 'Run scene', exact: true }).click();
    await running(motion);
    await page.evaluate(() => window.dispatchEvent(new PageTransitionEvent('pagehide')));
    await released(motion);
    await page.emulateMedia({ reducedMotion: 'no-preference' });

    await page.goto(`${base}guide/runtime/scene-graph/`);
    const pivot = scene('pivot-and-anchor');
    await pivot.scrollIntoViewIfNeeded();
    const start = pivot.getByRole('button', { name: 'Run scene', disabled: false });
    const width = await pivot.evaluate(el => el.clientWidth);
    await start.tap();
    await running(pivot);
    assert.equal(await pivot.evaluate(el => el.clientWidth), width);
    await pivot.frameLocator('iframe').locator('canvas').tap();
    await page.waitForFunction(() => !window.guideProbe.scenes.currentScene.playing);
    const angle = await page.evaluate(() => window.guideProbe.scenes.currentScene.angle);
    await page.keyboard.press('ArrowRight');
    await page.waitForFunction(a => window.guideProbe.scenes.currentScene.angle === a + 15, angle);
    await page.keyboard.press('Escape');
    await released(pivot);
    assert(await start.evaluate(el => document.activeElement === el));
    await start.tap();
    await running(pivot);
    const other = scene('nested-transforms');
    await other.scrollIntoViewIfNeeded();
    await other.getByRole('button', { name: 'Run scene', disabled: false }).tap();
    await released(pivot);
    await running(other);
    await page.locator('h1').first().tap();
    await other.locator('iframe').waitFor({ state: 'detached' });

    await page.goto(`${base}guide/runtime/ui-and-widgets/`);
    const text = scene('text-entry-and-scrolling');
    await text.scrollIntoViewIfNeeded();
    await text.getByRole('button', { name: 'Run scene', disabled: false }).tap();
    await running(text);
    await text.evaluate(el => el.scrollIntoView({ block: 'center', behavior: 'instant' }));
    const [x, y] = await page.evaluate(() => {
      const app = window.guideProbe;
      const bounds = app.scenes.currentScene.name.getBounds();

      return [(bounds.x + bounds.width / 2) / app.width, (bounds.y + bounds.height / 2) / app.height];
    });
    const canvas = await text.frameLocator('iframe').locator('canvas').boundingBox();
    assert(canvas);
    await page.touchscreen.tap(canvas.x + x * canvas.width, canvas.y + y * canvas.height);
    await page.waitForFunction(() => window.guideDocument.activeElement?.tagName === 'TEXTAREA');
    assert(await page.evaluate(() => !window.guideDocument.activeElement?.hasAttribute('aria-hidden')));
    await page.keyboard.type('Ada');
    const session = await page.context().newCDPSession(page);
    await session.send('Input.imeSetComposition', { text: 'か', selectionStart: 1, selectionEnd: 1 });
    await page.setViewportSize({ width: 390, height: 390 });
    await page.evaluate(() => scrollBy(0, 620));
    await session.send('Input.insertText', { text: '花' });
    await page.waitForFunction(() => window.guideProbe.scenes.currentScene.name.value === 'Ada花');
    await page.setViewportSize({ width: 390, height: 844 });
    await text.getByRole('button', { name: 'Stop' }).click();
    await released(text);

    await page.goto(`${base}guide/audio/audio-basics/`);
    const sound = scene('play-sound');
    await sound.scrollIntoViewIfNeeded();
    const play = sound.getByRole('button', { name: 'Run scene', exact: true, disabled: false });
    await play.evaluate(el => (el as HTMLButtonElement).click());
    assert.equal(await sound.locator('iframe').count(), 0);
    await play.tap();
    await running(sound);
    await sound.frameLocator('iframe').locator('canvas').first().tap();
    await page.keyboard.press('1');
    await sound.getByRole('tab', { name: 'Code' }).click();
    await released(sound);
    await sound.getByRole('tab', { name: 'Scene' }).click();
    await play.tap();
    await running(sound);
    await page.evaluate(() => {
      Object.defineProperty(document, 'hidden', { value: true, configurable: true });
      document.dispatchEvent(new Event('visibilitychange'));
    });
    await released(sound);
  } finally {
    await page.context().close();
  }
};
