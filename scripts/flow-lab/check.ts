import assert from 'node:assert/strict';
import { mkdirSync } from 'node:fs';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

import { chromium } from 'playwright';

const out = resolve(import.meta.dirname, '../../.workspace/visual-review/current');
mkdirSync(out, { recursive: true });
const url = pathToFileURL(resolve(import.meta.dirname, '../../.workspace/flow-lab/ExoJS-Night-Post.html'));
const browser = await chromium.launch({
  ...(process.env.CHROMIUM ? { executablePath: process.env.CHROMIUM } : {}),
  args: ['--enable-unsafe-webgpu', '--use-angle=swiftshader', '--enable-unsafe-swiftshader'],
});

try {
  for (const backend of ['webgl2', 'webgpu']) {
    const page = await browser.newPage({ viewport: { width: 960, height: 600 }, hasTouch: true });
    const errors: string[] = [];
    page.on('pageerror', error => errors.push(error.message));
    page.on('console', message => {
      if (message.type() === 'error') {
        errors.push(message.text());
      }
    });
    page.on('request', req => {
      if (/^https?:/.test(req.url())) {
        errors.push(req.url());
      }
    });
    await page.addInitScript(() => {
      // Count distinct decoded samples submitted to a running context, including repeat triggers.
      const start = AudioBufferSourceNode.prototype.start;

      AudioBufferSourceNode.prototype.start = function (...args) {
        if (this.buffer && this.buffer.duration > 0.04 && this.context.state === 'running') {
          document.body.dataset.sounds = `${(document.body.dataset.sounds ?? '') + this.buffer.length},`;
        }

        start.apply(this, args);
      };
    });

    const wait = async (name: string) => {
      await page.waitForFunction(value => document.getElementById('state')!.textContent === value, name, { timeout: 90000 });
      console.log(backend, name);
    };

    const snap = async (name: string) => {
      await page.evaluate(
        () => new Promise<void>(resolveFrame => requestAnimationFrame(() => requestAnimationFrame(() => resolveFrame()))),
      );
      await page.screenshot({ path: resolve(out, `${backend}-${name}.png`) });
    };

    await page.goto(`${url.href}?backend=${backend}`);
    await wait('roost');
    await snap('home');
    assert.ok(await page.evaluate(type => !!document.querySelector('canvas')?.getContext(type), backend));
    await page.click('#first');
    await wait('offer');
    await page.click('#inspect');
    assert.equal(JSON.parse(await page.locator('pre').innerText()).initial, 'roost');
    await page.keyboard.press('Escape');
    await snap('offer');
    await page.evaluate(() => {
      document.getElementById('first')!.click();
      document.getElementById('second')!.click();
    });
    await wait('delivered');
    assert.match(await page.locator('#dialog').innerText(), /fishing boats/);
    await snap('harbor');
    await page.click('#first');
    await wait('roost');
    await page.setViewportSize({ width: 390, height: 844 });
    await snap('portrait');
    await page.tap('#first');
    await wait('approach');
    await page.tap('#back');
    await wait('roost');
    await page.keyboard.press('1');
    await wait('offer');
    await snap('choice');
    await page.tap('#second');
    await wait('delivered');
    assert.match(await page.locator('#dialog').innerText(), /letters/);
    await snap('stars');
    await page.keyboard.press('Escape');
    await wait('roost');
    await snap('return');
    const sounds = (await page.locator('body').getAttribute('data-sounds'))?.split(',').filter(Boolean) ?? [];
    console.log(backend, 'running audio buffer lengths', sounds);
    assert.deepEqual(errors, []);
    assert.equal(new Set(sounds).size, 3);
    assert.ok(sounds.length === 4 || sounds.length === 5);
    await page.close();
  }
} finally {
  await browser.close();
}
