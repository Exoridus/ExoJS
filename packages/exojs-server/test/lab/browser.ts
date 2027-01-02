import assert from 'node:assert/strict';
import { mkdirSync } from 'node:fs';
import { createServer } from 'node:http';

import { chromium, type Page } from 'playwright';

import { automatedBrowserOptions } from '../../../../scripts/ci/browser-profiles.ts';
import { stars } from './schema.ts';
import { serve } from './serve.ts';

const dir = '../../.workspace/server';
mkdirSync(dir, { recursive: true });
const browser = await chromium.launch(
  automatedBrowserOptions('chromium', process.env.CHROME ? { executablePath: process.env.CHROME } : {}),
);
const lab = await serve(Number(process.env.PORT ?? 8795), true);
const issues: string[] = [];

const visit = async (route: string, small: boolean, profile: string) => {
  const page = await browser.newPage({ viewport: small ? { width: 390, height: 780 } : { width: 1180, height: 740 }, hasTouch: small });
  page.on('pageerror', err => {
    issues.push(err.message);
    console.error(err);
  });
  page.on('console', m => {
    if (process.env.DEBUG_SERVER) {
      console.log(m.text());
    }
  });
  page.setDefaultTimeout(7500);
  await page.goto(lab.origin + route);
  await page.locator(`body[data-profile="${profile}"][data-read]`).waitFor();

  return page;
};

const tap = async (page: Page, u: number, v: number, touch = false) => {
  const box = (await page.locator('canvas').boundingBox())!;
  const x = box.x + u * box.width,
    y = box.y + v * box.height;

  if (touch) {
    await page.touchscreen.tap(x, y);
  } else {
    await page.mouse.click(x, y);
  }
};

const wait = async (page: Page, revision: number) => page.locator(`body[data-revision="${revision}"]`).waitFor();

try {
  const a = await visit('/', false, 'h3'),
    b = await visit('/?ws', true, 'websocket');
  await a.screenshot({ path: `${dir}/desktop.png` });

  for (let i = 0; i < stars.length; i++) {
    const [x, y] = stars[i]!;
    await tap(i % 2 ? b : a, x, y, !!(i % 2));
    await Promise.all([wait(a, i + 1), wait(b, i + 1)]);
  }

  for (const page of [a, b]) {
    await page.locator('body[data-peer]').waitFor();
  }

  await b.screenshot({ path: `${dir}/compact.png` });
  await tap(b, 0.5, 0.5, true);
  await wait(a, 8);
  assert.deepEqual(lab.game.state, [0]);
  const c = await visit('/board', true, 'h3'),
    d = await visit('/board?ws', false, 'websocket');
  await c.locator('canvas').focus();
  await c.keyboard.press('Enter');
  await wait(d, 1);
  await tap(d, 0.5 + (0.05 * 534) / 1084, 0.55);
  await wait(c, 2);
  assert.equal(lab.board.state.filter(Boolean).length, 2);
  await c.screenshot({ path: `${dir}/board.png` });

  if (process.env.QUICHE === '1') {
    const foreign = createServer((_, response) => response.end('Origin check'));
    await new Promise<void>(resolve => {
      foreign.listen(0, '127.0.0.1', resolve);
    });

    try {
      const address = foreign.address();
      assert(address && typeof address !== 'string');
      const page = await browser.newPage();
      await page.goto(`http://127.0.0.1:${address.port}`);
      const hash = await a.evaluate(async () => (await (await fetch('/ticket', { method: 'POST' })).json()).hash);
      const verdict = await page.evaluate(
        async ({ hash, endpoint }) => {
          const foreignSession = new WebTransport(endpoint, {
            serverCertificateHashes: [{ algorithm: 'sha-256', value: Uint8Array.from(hash) }],
          });

          try {
            return await Promise.race([
              foreignSession.ready.then(() => 'admitted'),
              foreignSession.closed.then(() => 'closed'),
              new Promise(resolve => setTimeout(() => resolve('timeout'), 4000)),
            ]);
          } catch {
            return 'rejected';
          } finally {
            foreignSession.close();
          }
        },
        { hash, endpoint: `${lab.origin.replace('http:', 'https:')}/session` },
      );
      assert.equal(verdict, 'rejected');
      console.log('Foreign Origin rejected');
    } finally {
      foreign.closeAllConnections();
      foreign.close();
    }
  }

  const fallback = await visit('/?blocked', false, 'websocket');
  assert.equal(await fallback.locator('body').getAttribute('data-fallback'), 'true');
  assert.deepEqual(issues, []);
  console.log(browser.version(), lab.host.metrics(), lab.game.stats, lab.board.stats);
} finally {
  await browser.close();
  await lab.stop();
}
