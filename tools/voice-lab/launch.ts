import { chromium } from 'playwright';

export const launch = (headless: boolean, fakeCapture = false) =>
  chromium.launch({
    headless,
    ...(process.env.CHROMIUM ? { executablePath: process.env.CHROMIUM } : {}),
    // Dedicated ephemeral loopback profile. Never use these local ICE settings for a browsing session.
    args: [
      '--allow-loopback-in-peer-connection',
      '--disable-features=WebRtcHideLocalIpsWithMdns',
      '--disable-background-timer-throttling',
      '--disable-renderer-backgrounding',
      '--disable-backgrounding-occluded-windows',
      ...(fakeCapture ? ['--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream'] : []),
    ],
  });

if (import.meta.main) {
  const browser = await launch(false);
  try {
    const { start, expedition } = await import('./server.ts');
    const lab = process.argv.includes('--rescue') ? await expedition(0, { audio: true }) : await start();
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
