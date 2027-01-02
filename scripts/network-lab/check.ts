import { strict as assert } from 'node:assert';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdirSync, writeFileSync } from 'node:fs';

import { chromium, type Page } from 'playwright';

import { automatedBrowserOptions } from '../ci/browser-profiles.ts';

const port = '18787';
const address = `http://127.0.0.1:${port}/`;
const dir = '.workspace/visual-review/current/network';
mkdirSync(dir, { recursive: true });
const browser = await chromium.launch(automatedBrowserOptions('chromium', { channel: 'chromium' }));
const server = spawn(process.execPath, ['--conditions=@codexo/exojs-source', '--import', 'tsx', 'scripts/network-lab/server.ts'], {
  env: { ...process.env, PORT: port, LAB_ORIGIN: new URL(address).origin },
  stdio: ['ignore', 'pipe', 'inherit'],
});
const exit = once(server, 'exit');

try {
  await Promise.race([
    once(server.stdout, 'data'),
    exit.then(() => {
      throw new Error('Lab failed to start');
    }),
  ]);
  const errors: string[] = [];

  const join = async (width: number): Promise<Page> => {
    const page = await browser.newPage({
      viewport: { width, height: 840 },
      hasTouch: width < 600,
      recordVideo: { dir, size: { width, height: 840 } },
    });
    page.on('pageerror', error => errors.push(error.message));
    page.on('console', message => {
      if (message.type() === 'error') {
        errors.push(`${message.location().url} ${message.text()}`);
      }
    });
    await page.goto(address);
    await page.locator('#status').filter({ hasText: 'online' }).waitFor({ timeout: 5000 });
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));

    return page;
  };

  const a = await join(1200);
  const b = await join(390);
  await a.getByText('2/4 online', { exact: false }).waitFor();
  await a.screenshot({ path: `${dir}/desktop.png` });
  await b.screenshot({ path: `${dir}/touch.png` });
  // Touch keeps implicit pointer capture when a finger crosses the canvas edge.
  const touch = await b.context().newCDPSession(b);
  const field = (await b.locator('canvas').boundingBox())!;
  const x = field.x + field.width / 2;
  await touch.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x, y: field.y + field.height - 8 }] });
  await touch.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x, y: field.y + field.height + 32 }] });
  await touch.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
  await touch.detach();
  await b.waitForTimeout(400);
  assert.match(await b.locator('#status').innerText(), /2\/4 online/u);
  await b.locator('summary').click();

  for (const [id, value] of [
    ['delay', '180'],
    ['jitter', '60'],
    ['loss', '30'],
  ] as const) {
    await b.locator(`#${id}`).fill(value);
  }

  await b.screenshot({ path: `${dir}/compact.png`, fullPage: true });
  await b.locator('summary').click();

  const move = async (page: Page, x: number, y: number): Promise<void> => {
    const box = (await page.locator('canvas').boundingBox())!;

    if (page === b) {
      await page.touchscreen.tap(box.x + box.width * x, box.y + box.height * y);
    } else {
      await page.mouse.click(box.x + box.width * x, box.y + box.height * y);
    }
  };

  await move(a, 0.26, 0.33);
  await move(b, 0.74, 0.66);

  for (const page of [a, b]) {
    await page.locator('#score').filter({ hasText: '1 pair' }).waitFor({ timeout: 8000 });
    console.log(await page.locator('main').innerText());
  }

  const samples: Array<{ on: number; off: number }> = [];
  const settled = async () => a.locator('canvas[data-settled="true"]').waitFor({ timeout: 5000 });
  await settled();

  for (let i = 0; i < 12; i++) {
    if (i === 6) {
      await a.locator('#mode').click();
      assert.equal(await a.locator('#mode').getAttribute('aria-pressed'), 'false');
    }

    await move(a, i % 2 ? 0.26 : 0.328, 0.33);
    await a.locator('canvas[data-settled="false"]').waitFor({ timeout: 3000 });

    if (i === 6) {
      await a.screenshot({ path: `${dir}/off.png` });
    }

    await settled();
    const [on, off] = (await a.locator('#response').innerText()).match(/\d+/gu)!.map(Number);
    assert.ok(on !== undefined && off !== undefined && off > on);
    samples.push({ on, off });
  }

  console.log('First motion (ms)', samples);
  writeFileSync(`${dir}/response.json`, JSON.stringify(samples));
  await a.locator('#mode').click();
  await a.locator('#boost').click();
  await a.locator('#correction').filter({ hasText: 'Boost denied' }).waitFor({ timeout: 4000 });
  assert.match(await a.locator('#correction').innerText(), /70\.0/u);
  await a.screenshot({ path: `${dir}/correction.png` });
  await a.waitForTimeout(600);
  await a.getByRole('button', { name: 'Disconnect' }).click();
  await b.getByText('1/4 online', { exact: false }).waitFor();
  await a.getByRole('button', { name: 'Reconnect' }).click();
  await a.getByText('Pilot 3', { exact: false }).waitFor();
  await a.locator('#correction').filter({ hasText: 'Last fix 0.0' }).waitFor();
  await a.keyboard.down('ArrowLeft');
  await a.waitForTimeout(500);
  await a.keyboard.up('ArrowLeft');
  await a.screenshot({ path: `${dir}/reconnected.png` });
  await a.close();
  await b.close();
  const station = await browser.newPage({
    viewport: { width: 1250, height: 910 },
    hasTouch: true,
    recordVideo: { dir, size: { width: 1250, height: 910 } },
  });
  station.on('pageerror', error => errors.push(error.message));
  station.on('console', message => {
    if (message.type() === 'error') {
      errors.push(message.text());
    }
  });
  station.setDefaultTimeout(8000);
  await station.goto(`${address}lock`);
  const views = station.locator('article');
  const first = views.first();
  const second = views.nth(1);
  const synced = async (index: number, text: string) => views.nth(index).locator('b').filter({ hasText: text }).waitFor();
  await station.locator('#race:enabled').waitFor();
  assert.equal(await station.locator('#transport').inputValue(), 'ws');
  assert.match(await station.locator('code').innerText(), /isOpen: boolean/u);
  await station.screenshot({ path: `${dir}/airlock.png` });
  await first.locator('.door').click();
  await synced(0, 'Door open · r2');
  await synced(1, 'Door open · r2');
  await second.locator('.power').click();
  await second.locator('aside').filter({ hasText: 'Denied' }).waitFor();
  await station.locator('#join').click();
  await synced(2, 'Door open · r2');
  await second.locator('.leave').click();
  await second.getByText('Reconnect').click();
  await synced(1, 'Door open · r2');
  await station.locator('#race:enabled').click();
  await station.locator('aside').filter({ hasText: 'Stale' }).waitFor();
  await synced(2, 'Door closed · r3');
  await first.locator('.power').click();
  await synced(1, 'Power off · r2');
  await station.setViewportSize({ width: 390, height: 900 });
  await first.locator('canvas').tap({ position: { x: 105, y: 122 } });
  await first.locator('canvas').press('ArrowRight');
  await station.waitForTimeout(500);
  assert.ok(await station.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
  await station.screenshot({ path: `${dir}/airlock-touch.png`, fullPage: true });
  await station.locator('#transport').selectOption('local');
  await station.locator('#race:enabled').waitFor();
  await first.locator('.door').tap();
  await synced(1, 'Door open · r2');
  await station.locator('#reset').click();
  await synced(1, 'Door closed · r1');
  await station.close();
  assert.deepEqual(errors, []);
} finally {
  server.kill();
  await browser.close();
  await exit;
}
