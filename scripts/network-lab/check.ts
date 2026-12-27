import { strict as assert } from 'node:assert';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdirSync } from 'node:fs';

import { chromium, type Page } from 'playwright';

const port = '18787';
const address = `http://127.0.0.1:${port}/`;
const dir = '.workspace/visual-review/current/network';
mkdirSync(dir, { recursive: true });
const browser = await chromium.launch({ channel: 'chromium' });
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
    const page = await browser.newPage({ viewport: { width, height: 840 }, hasTouch: width < 600, recordVideo: { dir } });
    page.on('pageerror', error => errors.push(error.message));
    page.on('console', message => {
      if (message.type() === 'error') {
        errors.push(message.text());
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

  await b.screenshot({ path: `${dir}/compact.png` });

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

  await a.getByRole('button', { name: 'Disconnect' }).click();
  await b.getByText('1/4 online', { exact: false }).waitFor();
  await a.getByRole('button', { name: 'Reconnect' }).click();
  await a.getByText('Pilot 3', { exact: false }).waitFor();
  await a.keyboard.down('ArrowLeft');
  await a.waitForTimeout(500);
  await a.keyboard.up('ArrowLeft');
  await a.screenshot({ path: `${dir}/reconnected.png` });
  await a.close();
  await b.close();
  assert.deepEqual(errors, []);
} finally {
  server.kill();
  await browser.close();
  await exit;
}
