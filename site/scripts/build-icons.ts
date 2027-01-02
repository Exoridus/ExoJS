/**
 * Draws the icon files a browser or a phone asks for from the tiles `brand:build` writes.
 *
 * Usage: pnpm brand:build && pnpm brand:icons
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';

import { chromium } from 'playwright';

import { automatedBrowserOptions } from '../../scripts/ci/browser-profiles.ts';

const PUBLIC = resolve(import.meta.dirname, '../public');
const small = readFileSync(resolve(PUBLIC, 'favicon.svg'), 'utf8');
const large = readFileSync(resolve(PUBLIC, 'brand/icon.svg'), 'utf8');
const browser = await chromium.launch(automatedBrowserOptions('chromium'));

try {
  const page = await browser.newPage({ viewport: { width: 600, height: 600 } });

  const draw = async (svg: string, size: number): Promise<Buffer> => {
    await page.setContent(`<body style="margin:0">${svg.replace('<svg ', `<svg style="display:block" width="${size}" height="${size}" `)}`);

    return page.screenshot({ clip: { x: 0, y: 0, width: size, height: size } });
  };

  for (const [name, svg, size] of [
    ['favicon-96x96', small, 96],
    ['apple-touch-icon', large, 180],
    ['icon-192', large, 192],
    ['icon-512', large, 512],
  ] as const) {
    writeFileSync(resolve(PUBLIC, `${name}.png`), await draw(svg, size));
  }

  // An ICO is a list of pictures, and every current browser reads PNG inside of it.
  const sizes = [16, 32, 48];
  const head = Buffer.alloc(6 + 16 * sizes.length);
  head.writeUInt16LE(1, 2);
  head.writeUInt16LE(sizes.length, 4);
  const pictures: Buffer[] = [];
  let at = head.length;

  for (const [i, size] of sizes.entries()) {
    const picture = await draw(small, size);
    const entry = 6 + 16 * i;
    head.writeUInt8(size, entry);
    head.writeUInt8(size, entry + 1);
    head.writeUInt16LE(1, entry + 4);
    head.writeUInt16LE(32, entry + 6);
    head.writeUInt32LE(picture.length, entry + 8);
    head.writeUInt32LE(at, entry + 12);
    at += picture.length;
    pictures.push(picture);
  }

  writeFileSync(resolve(PUBLIC, 'favicon.ico'), Buffer.concat([head, ...pictures]));
} finally {
  await browser.close();
}

console.log('Icons written.');
