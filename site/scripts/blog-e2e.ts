import assert from 'node:assert/strict';
import { globSync } from 'node:fs';
import { join } from 'node:path';

import type { Browser } from 'playwright';

export const checkBlog = async (browser: Browser, root: string, shots: string): Promise<void> => {
  const page = await browser.newPage({ reducedMotion: 'reduce', colorScheme: 'dark' });
  const errors: string[] = [];
  page.on('pageerror', error => errors.push(error.message));

  try {
    const index = new URL('blog/', root);

    for (const width of [1440, 390]) {
      await page.setViewportSize({ width, height: width === 390 ? 844 : 900 });
      await page.emulateMedia({ colorScheme: width === 390 ? 'light' : 'dark' });
      await page.goto(new URL('guide/', root).href);

      if (width === 390) {
        await page.locator('astro-island:has([data-app-header]):not([ssr])').first().waitFor({ state: 'attached' });
        await page.getByRole('button', { name: 'Open menu' }).click();
      }

      await page.getByRole('link', { name: 'Blog', exact: true }).click();
      await page.waitForURL(index.href);
      const links = page.locator('main a:has(time)');
      const paths = await links.evaluateAll(nodes => nodes.map(node => node.getAttribute('href')));
      assert.equal(new Set(paths).size, paths.length);
      // Drafts live outside this collection. Every archive entry must come from published MDX.
      const published = globSync('**/*.mdx', { cwd: new URL('../src/content/blog/', import.meta.url) });
      assert.equal(paths.length, published.length);
      const filter = page.locator('[data-filters]');

      const kinds = await filter.locator('button').evaluateAll(nodes => nodes.map(button => button.getAttribute('value')).filter(Boolean));
      assert(kinds.includes('Release') && kinds.includes('Engineering'));

      for (const kind of kinds) {
        await filter.locator(`[value="${kind}"]`).press('Enter');
        assert.equal(await page.locator(`[data-kind]:visible:not([data-kind="${kind}"])`).count(), 0);
        assert((await page.locator('[data-kind]:visible').count()) > 0);
      }

      await filter.getByText('All', { exact: true }).click();
      assert.equal(await page.locator('[data-kind]:visible').count(), paths.length);
      await page.evaluate(() => window.scrollTo(0, 0));
      await page.evaluate(async () => {
        await document.fonts.ready;
        await Promise.all(
          [...document.querySelectorAll<HTMLImageElement>('main img')].map(image => {
            image.loading = 'eager';

            return image.decode();
          }),
        );
      });
      await page.screenshot({ path: join(shots, `index-${width}.png`), fullPage: true });

      for (const slug of ['exojs-0-22', 'afterglow', 'exojs-0-21', 'screen-space-strokes', 'exojs-0-20', 'exojs-0-19-1', 'exojs-0-19']) {
        const article = new URL(`${slug}/`, index);
        assert(paths.includes(article.pathname));
        article.searchParams.set('backend', 'webgl2');
        await page.goto(article.href, { waitUntil: 'networkidle' });
        assert.equal(await page.locator('article h1').count(), 1);

        if (['/ExoJS/blog/', '/ExoJS/next/blog/'].includes(index.pathname)) {
          const canonical = await page.locator('link[rel="canonical"]').getAttribute('href');
          assert.equal(canonical, `https://exoridus.github.io/ExoJS/blog/${slug}/`);
        }

        const linksInStory = await page
          .locator('article a[href]')
          .evaluateAll(nodes => nodes.map(node => new URL((node as HTMLAnchorElement).href).pathname));

        for (const path of linksInStory) {
          if (path.startsWith(index.pathname) && path !== index.pathname && path.endsWith('/')) {
            assert(paths.includes(path), `Missing article linked from ${slug}: ${path}`);
          }
        }

        assert.equal(await page.locator('article canvas').count(), 0);
        assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
        const tracks = await page
          .locator('.version-picker')
          .first()
          .locator('a')
          .evaluateAll(nodes =>
            nodes.map(node => [new URL(node.getAttribute('href')!, location.href).pathname, node.getAttribute('target')]),
          );
        assert.deepEqual(tracks.slice(0, 2), [
          ['/ExoJS/', '_blank'],
          ['/ExoJS/next/', '_blank'],
        ]);

        await page.screenshot({ path: join(shots, `${slug}-${width}.png`), fullPage: true });

        if (await page.locator('[data-start]').count()) {
          const start = page.locator('[data-start]');
          await start.waitFor();
          const trigger = await start.locator('span').boundingBox();
          assert(trigger && trigger.y + trigger.height <= page.viewportSize()!.height, slug);
          await start.click();
          const stage = page.locator('figure.live');
          const actions = stage.locator('[data-change]');
          await stage.locator('canvas').waitFor();
          await stage.locator('[data-change]:enabled').first().waitFor();
          await actions.first().press('Enter');
          const status = stage.getByRole('status');
          await page.waitForFunction(() => {
            const text = document.querySelector('figure.live [role=status]')?.textContent;

            return text && text !== 'Scene running.' && text !== 'Loading…';
          });
          assert(await actions.first().isEnabled(), await status.innerText());

          if (slug === 'exojs-0-21') {
            assert.match(await status.innerText(), /energy 2/);
            await actions.first().click();
            await actions.nth(1).click();
            assert.match(await status.innerText(), /YOU WIN/);
          }

          if (slug === 'exojs-0-22') {
            await actions.last().press('Enter');
            assert.equal(await actions.last().getAttribute('aria-pressed'), 'true');
          }

          await stage.locator('[data-stop]').press('Enter');
          assert.equal(await stage.locator('canvas').count(), 0);
          assert(await start.evaluate(button => document.activeElement === button));
          const source = await page.getByText('Full source', { exact: true }).getAttribute('href');
          assert(source);
          const code = await page.request.get(new URL(source, article).href);
          assert(code.ok() && (await code.text()).includes('@codexo/exojs@'));
          continue;
        }

        const input = page.locator('figure input').first();
        const output = page.locator('figure output');
        const initial = await output.innerText();
        await input.press('End');
        assert.notEqual(await output.innerText(), initial);
      }
    }

    // Exercise the real preview inactivity policy without adding minutes to the suite.
    await page.clock.install();
    const duel = new URL('exojs-0-21/', index);
    duel.searchParams.set('backend', 'webgl2');
    await page.goto(duel.href);
    const stage = page.locator('figure.live');
    const start = stage.locator('[data-start]');
    const action = stage.locator('[data-change]').first();
    await start.click();
    await action.waitFor();
    await stage.locator('[data-change]:enabled').first().waitFor();
    await action.focus();
    await page.clock.fastForward(120_000);
    await stage.dispatchEvent('pointerdown');
    await page.clock.fastForward(120_000);
    assert.equal(await stage.locator('canvas').count(), 1, 'active play expired from the original start time');
    await page.clock.fastForward(61_000);
    await start.waitFor();
    assert.equal(await stage.locator('canvas').count(), 0);
    assert.match(await stage.getByRole('status').innerText(), /inactivity/);
    assert(await start.evaluate(button => button === document.activeElement));

    assert.deepEqual(errors, []);
  } finally {
    await page.context().close();
  }
};
