/**
 * Photographs the homepage scene for the still pictures in `public/home/posters/`: one per chapter,
 * wide and tall, by day and at dusk.
 *
 * Usage: pnpm home:stills --origin <address of a running site> [--out <dir>]
 *
 * Needs a GPU, and `cwebp` on the path.
 */
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { parseArgs } from 'node:util';

import { chromium } from 'playwright';

import { automatedBrowserOptions } from '../../scripts/ci/browser-profiles.ts';

const CHAPTERS = 6;
const { values } = parseArgs({
  options: {
    origin: { type: 'string', default: 'http://localhost:4321/ExoJS/' },
    out: { type: 'string', default: resolve(import.meta.dirname, '../public/home/posters') },
  },
});
const angle = process.platform === 'darwin' ? ['--use-angle=metal'] : [];
const browser = await chromium.launch(
  automatedBrowserOptions(
    'chromium',
    {
      channel: 'chromium',
      args: ['--enable-gpu', '--enable-unsafe-webgpu', '--ignore-gpu-blocklist', ...angle],
    },
    'permission',
  ),
);
const work = mkdtempSync(join(tmpdir(), 'exojs-stills-'));

try {
  for (const [shape, width, height, size] of [
    ['wide', 1920, 1080, ['1600', '900']],
    ['tall', 900, 1700, ['720', '1360']],
  ] as const) {
    for (const [part, theme] of [
      ['day', 'light'],
      ['night', 'dark'],
    ] as const) {
      const page = await browser.newPage({ viewport: { width, height } });
      await page.addInitScript(`localStorage.setItem('exo-theme', '${theme}')`);
      await page.goto(values.origin);
      await page.locator('[data-status="live"]').waitFor({ state: 'attached', timeout: 60_000 });
      await page.addStyleTag({
        content: 'body * { visibility: hidden } body canvas { visibility: visible } html { scrollbar-width: none }',
      });

      for (let chapter = 0; chapter < CHAPTERS; chapter++) {
        await page
          .locator('[data-status] section')
          .nth(chapter)
          .evaluate(section => {
            window.scrollTo({ top: Math.floor(window.scrollY + section.getBoundingClientRect().top), behavior: 'instant' });
          });
        // The camera, the sun and the falling blocks come to rest, and the world behind the o arrives.
        await page.waitForTimeout(chapter === 1 || chapter === 2 ? 6500 : 4500);
        const picture = join(work, 'still.png');
        await page.screenshot({ path: picture });
        execFileSync('cwebp', [
          '-quiet',
          '-q',
          '82',
          '-resize',
          ...size,
          picture,
          '-o',
          join(values.out, `${shape}-${part}-${chapter}.webp`),
        ]);
      }

      await page.close();
    }
  }
} finally {
  await browser.close();
  rmSync(work, { recursive: true, force: true });
}

console.log('Stills written.');
