import assert from 'node:assert/strict';
import { mkdirSync } from 'node:fs';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

import { chromium } from 'playwright';

import { decodeScreenshot } from '../qualification/spatial/pixel-evidence.ts';

const out = resolve(import.meta.dirname, '../../.workspace/visual-review/current');
mkdirSync(out, { recursive: true });
const url = pathToFileURL(resolve(import.meta.dirname, '../../.workspace/flow-lab/ExoJS-Night-Post.html'));

for (const backend of ['webgpu', 'webgl2']) {
  const heard = new Set<string>();

  for (const compact of [true, false]) {
    const browser = await chromium.launch({
      ...(process.env.CHROMIUM ? { executablePath: process.env.CHROMIUM } : {}),
      args: [
        '--use-angle=swiftshader',
        '--enable-unsafe-swiftshader',
        ...(backend === 'webgpu'
          ? [
              '--enable-unsafe-webgpu',
              '--ignore-gpu-blocklist',
              '--enable-features=Vulkan',
              '--use-vulkan=swiftshader',
              '--disable-vulkan-surface',
            ]
          : []),
      ],
    });

    try {
      const page = await browser.newPage({ viewport: compact ? { width: 390, height: 844 } : { width: 960, height: 600 }, hasTouch: true });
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

      const snap = async (name: string, attempt = 0): Promise<void> => {
        await page.evaluate(
          () => new Promise<void>(resolveFrame => requestAnimationFrame(() => requestAnimationFrame(() => resolveFrame()))),
        );
        const png = await page.screenshot({ path: resolve(out, `${backend}-${name}.png`) });
        const { width, height, rgb } = decodeScreenshot(png);
        // The title and controls still work even if the spatial pass is blank.
        let enamel = 0;
        const portrait = height > width;

        for (let y = Math.floor(height * 0.1); y < height * (portrait ? 0.5 : 0.8); y++) {
          for (let x = Math.floor(width * (portrait ? 0.18 : 0.52)); x < width * 0.88; x++) {
            const i = (y * width + x) * 3;

            if (rgb[i]! > 210 && rgb[i + 1]! > 70 && rgb[i + 1]! < 210 && rgb[i + 2]! < 85) {
              enamel++;
            }
          }
        }

        // The first composite can precede the initial pipeline compilation on software GPUs.
        if (enamel <= 1000 && attempt < 5) {
          return snap(name, attempt + 1);
        }

        assert.ok(enamel > 1000, `${backend} ${name} missing Pip (${enamel} amber pixels), errors ${errors.join(', ')}`);
      };

      await page.goto(`${url.href}?backend=${backend}`);
      await wait('roost');
      await snap(compact ? 'portrait' : 'home');
      assert.ok(await page.evaluate(type => !!document.querySelector('canvas')?.getContext(type), backend));

      if (compact) {
        await page.tap('#first');
        await wait('offer');
        await snap('choice');
        // Interrupt before the 29-tick cue. Replay immediately on the opposite route.
        await page.tap('#first');
        await wait('flying');
        await page.evaluate(() => document.getElementById('back')!.click());
        await wait('roost');
        assert.equal(await page.locator('#dialog').textContent(), '');
        await page.keyboard.press('1');
        await wait('offer');
        await page.tap('#second');
        await wait('delivered');
        assert.match(await page.locator('#dialog').innerText(), /letters/);
        await snap('stars');
        await page.keyboard.press('Escape');
      } else {
        await page.click('#first');
        await wait('approach');
        await page.click('#back');
        await wait('roost');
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
      }

      await wait('roost');
      await snap(compact ? 'return' : 'reset');
      const sounds = (await page.locator('body').getAttribute('data-sounds'))?.split(',').filter(Boolean) ?? [];
      console.log(backend, 'running audio buffer lengths', sounds);
      assert.deepEqual(errors, []);
      assert.equal(new Set(sounds).size, 2);
      assert.ok(compact ? sounds.length === 3 : sounds.length === 2 || sounds.length === 3);

      for (const sound of sounds) {
        heard.add(sound);
      }

      await page.close();
    } finally {
      await browser.close();
    }
  }

  assert.equal(heard.size, 3);
}
