import { chromium } from 'playwright';

import { automatedBrowserOptions } from '../../scripts/ci/browser-profiles.ts';
import { start } from './server.ts';

const launchOptions = (headless: boolean, capture: 'fake' | 'permission' | 'real') =>
  automatedBrowserOptions(
    'chromium',
    {
      headless,
      ...(process.env.CHROMIUM ? { executablePath: process.env.CHROMIUM } : {}),
      // Dedicated ephemeral loopback profile. Never use these local ICE settings for a browsing session.
      args: [
        '--allow-loopback-in-peer-connection',
        '--disable-features=WebRtcHideLocalIpsWithMdns',
        '--disable-background-timer-throttling',
        '--disable-renderer-backgrounding',
        '--disable-backgrounding-occluded-windows',
      ],
    },
    capture,
  );

export const launch = (headless: boolean, capture: 'fake' | 'permission' = 'fake') => chromium.launch(launchOptions(headless, capture));

if (import.meta.main) {
  const options = launchOptions(false, 'real');
  const browser = await chromium.launch({ ...options, args: (options.args ?? []).filter(arg => arg !== '--mute-audio') });
  try {
    const lab = await start();
    browser.once('disconnected', lab.close);
    const count = Math.max(1, Math.min(4, Number(process.argv[2]) || 1));
    for (const url of lab.links.slice(0, count)) {
      const page = await browser.newPage({ viewport: null });
      await page.goto(url);
    }
    process.once('SIGINT', () => void browser.close());
  } catch (error) {
    await browser.close();
    throw error;
  }
}
