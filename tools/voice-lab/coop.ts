import assert from 'node:assert/strict';
import { fork } from 'node:child_process';
import { once } from 'node:events';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import type { Browser, Page } from 'playwright';

import { routes } from './mission.ts';

const audio = process.argv.includes('--voice');
const out = join(import.meta.dirname, '../../.workspace/server');
mkdirSync(out, { recursive: true });
const kind = process.env.ENGINE ?? 'chromium';
const errors: string[] = [];
const browsers: Browser[] = [];
const open = async (url: string, engine: string) => {
  const { launch } = await import('./launch.ts');
  const { firefox, webkit } = await import('playwright');
  const browser =
    engine === 'chromium'
      ? launch(true)
      : (engine === 'firefox' ? firefox : webkit).launch(process.env.BROWSER_BIN ? { executablePath: process.env.BROWSER_BIN } : {});
  const running = await browser;
  browsers.push(running);
  const page = await running.newPage({ viewport: { width: 1100, height: 760 }, hasTouch: true });
  page.setDefaultTimeout(15000);
  page.on('pageerror', error => errors.push(error.message));
  await page.goto(url);
  await page.waitForSelector('body[data-role]');
  return page;
};
const steer = async (page: Page, x: number, y: number, touch: boolean) => {
  const box = (await page.locator('canvas').boundingBox())!;
  const scale = Math.max(box.width / 1100, box.height / 870, Math.min(box.width / 900, box.height / 485));
  const [u, v] = (await page.getAttribute('body', 'data-position'))!.split(',').map(Number);
  const camera = (extent: number, at: number, bound: number) =>
    Math.min(Math.max(0, bound - extent), Math.max(0, at - extent / 2)) + Math.min(0, (bound - extent) / 2);
  const px = box.x + (x - camera(box.width / scale, u!, 1000)) * scale;
  const py = box.y + (y - camera(box.height / scale, v!, 520)) * scale;
  if (touch) await page.touchscreen.tap(px, py);
  else await page.mouse.click(px, py);
};
const check = async () => {
  const child = fork(new URL(import.meta.url), ['host', ...process.argv.slice(2)]);
  try {
    const [links] = (await once(child, 'message', { signal: AbortSignal.timeout(90000) })) as [string[]];
    const a = await open(links[0]!, 'chromium');
    const b = await open(links[1]!.replace('#', '?ws&lag=90&jitter=30&loss=12#'), kind);
    assert.equal(await a.getAttribute('body', 'data-profile'), 'h3');
    assert.equal(await b.getAttribute('body', 'data-profile'), 'websocket');
    assert.equal(await a.getAttribute('body', 'data-role'), 'lead');
    assert.equal(await b.getAttribute('body', 'data-role'), 'wing');
    await a.screenshot({ path: join(out, 'rescue.png') });
    let radioRecoveryMs: number | undefined;
    if (audio) {
      for (const page of [a, b]) {
        await page.click('#join');
        await page.waitForFunction(() => document.querySelector('#status')?.textContent === 'Mic off');
      }
      await a.click('#signal');
      await b.waitForFunction(() => Number(document.querySelector<HTMLElement>('#meter')?.dataset.level) > 0.0004);
      const begin = performance.now();
      child.send('stop-radio');
      await b.waitForFunction(() => document.querySelector('#status')?.textContent === 'reconnecting');
      for (const page of [a, b]) {
        await page.waitForFunction(() => document.querySelector('#status')?.textContent === 'Mic off');
        assert.equal(await page.getAttribute('body', 'data-resumed'), 'false');
      }
      radioRecoveryMs = performance.now() - begin;
      // Listening recovers. Publishing needs a fresh gesture on the replacement worker.
      await a.click('#signal');
      await b.waitForFunction(() => Number(document.querySelector<HTMLElement>('#meter')?.dataset.level) > 0.0004);
      await a.click('#signal');
      for (const page of [a, b]) await page.click('summary');
    }
    for (const [index, [lead, wing]] of routes.entries()) {
      await Promise.all([steer(a, lead.x, lead.y, false), steer(b, wing.x, wing.y, true)]);
      for (const page of [a, b]) await page.waitForSelector('body[data-stage="' + (index + 1) + '"]');
    }
    await a.screenshot({ path: join(out, 'rescue-complete.png') });
    assert.equal(await b.isVisible('#restart'), false);
    await a.click('#restart');
    await b.waitForSelector('body[data-stage="0"]');
    await b.setViewportSize({ width: 390, height: 844 });
    await b.waitForTimeout(300);
    await b.screenshot({ path: join(out, 'rescue-compact.png') });
    await a.click('summary');
    const start = performance.now();
    await a.click('#reconnect');
    await a.waitForSelector('body[data-resumed="true"][data-role="wing"]');
    await b.waitForSelector('body[data-role="lead"]');
    const recovery = performance.now() - start;
    const diagnostics = await b.textContent('#diagnostics');
    await browsers[0]!.close();
    const fallback = await open(links[2]!.replace('#', '?fallback#'), 'chromium');
    assert.equal(await fallback.getAttribute('body', 'data-profile'), 'websocket');
    assert.equal(await fallback.getAttribute('body', 'data-fallback'), 'true');
    assert.deepEqual(errors, []);
    console.log(
      JSON.stringify({
        browsers: browsers.map(b => b.version()),
        engine: kind,
        audio,
        radioRecoveryMs,
        recovery,
        diagnostics,
        stages: routes.length,
        fallback: true,
      }),
    );
  } finally {
    await Promise.all(browsers.map(b => b.close()));
    if (child.connected) child.send('stop');
    else child.kill();
  }
};
if (process.argv[2] === 'host') {
  const { expedition } = await import('./server.ts');
  const game = await expedition(0, { audio });
  process.on('message', message => {
    if (message === 'stop-radio' && game.radio) process.kill(game.radio.worker.pid, 'SIGKILL');
    if (message === 'stop') process.disconnect?.();
  });
  process.once('disconnect', game.close);
  process.send?.(game.links);
} else await check();
