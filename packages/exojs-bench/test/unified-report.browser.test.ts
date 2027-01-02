// @vitest-environment node
import { chromium } from 'playwright';

import { automatedBrowserOptions } from '../../../scripts/ci/browser-profiles.ts';
import { renderUnifiedHtml } from '../src/unified/report';
import { reportSession } from './unified-report.fixture';

test('standalone report filters and resets after the browser applies form defaults', async () => {
  const browser = await chromium.launch(automatedBrowserOptions('chromium', { headless: true }));

  try {
    const page = await browser.newPage({ viewport: { width: 390, height: 844 } });
    await page.setContent(renderUnifiedHtml(reportSession()));
    await page.locator('[data-filter=engine]').selectOption('exojs');
    expect(await page.locator('[data-observation]:visible').count()).toBe(3);
    await page.locator('#search').fill('nonexistent-scenario');
    expect(await page.locator('#no-results').isVisible()).toBe(true);
    await page.getByRole('button', { name: 'Reset filters' }).click();
    await expect.poll(() => page.locator('[data-observation]:visible').count()).toBe(6);
    expect(await page.locator('#no-results').isVisible()).toBe(false);
    expect(await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth)).toBe(false);
  } finally {
    await browser.close();
  }
});
