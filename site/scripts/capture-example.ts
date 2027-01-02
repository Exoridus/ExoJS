import { copyFile, mkdir, mkdtemp, readFile, rm } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { parseArgs } from 'node:util';

import { chromium } from 'playwright';

import { automatedBrowserOptions, CHROMIUM_WEBGL2_ARGS, CHROMIUM_WEBGPU_ARGS } from '../../scripts/ci/browser-profiles.ts';
import { readSiteBuildManifest } from '../../scripts/pages/site-manifest.ts';
import { PRESERVED_EXAMPLES } from '../src/lib/preserved-examples.ts';
import { type CaptureWindow, encodePreview, installCapture, previewCodecs, stepPreview } from './preview-capture.ts';
import { serveBuiltSite } from './serve-built-site.ts';

interface Interaction {
  frame: number;
  key?: string;
  click?: [x: number, y: number];
}

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    renderer: { type: 'string', default: 'webgl2' },
    resolution: { type: 'string', default: '640x360' },
    frame: { type: 'string' },
    time: { type: 'string' },
    warmup: { type: 'string', default: '0' },
    frames: { type: 'string', default: '1' },
    fps: { type: 'string', default: '30' },
    seed: { type: 'string', default: '1' },
    interactions: { type: 'string' },
    out: { type: 'string', default: '.workspace/visual-review/current/example' },
    video: { type: 'boolean' },
    codec: { type: 'string' },
  },
});

const site = resolve(import.meta.dirname, '..');
const root = join(site, 'dist');
const example = positionals[0]?.replace(/\.tsx?$/, '.js').replace(/(?<!\.js)$/, '.js');
const renderer = values.renderer!;
const codec = values.codec ?? 'vp9';
const [width, height] = values.resolution!.split('x').map(Number);
const fps = Number(values.fps);
const warmup = Number(values.warmup);
const selectedFrame = values.time === undefined ? Number(values.frame ?? 0) : Math.round(Number(values.time) * fps);
const first = warmup + selectedFrame;
const frames = Number(values.frames);
const seed = Number(values.seed);
const catalog = JSON.parse(await readFile(join(site, '../examples/examples.json'), 'utf8')) as Record<string, Array<{ path: string }>>;

if (
  positionals.length !== 1 ||
  ![...Object.values(catalog).flat(), ...PRESERVED_EXAMPLES].some(entry => entry.path === example) ||
  !['webgl2', 'webgpu'].includes(renderer) ||
  !/^\d+x\d+$/.test(values.resolution!) ||
  ![width!, height!].every(size => Number.isInteger(size) && size >= 2 && size <= 4096 && size % 2 === 0) ||
  ![fps, warmup, selectedFrame, first, frames, seed].every(Number.isSafeInteger) ||
  fps < 1 ||
  fps > 120 ||
  warmup < 0 ||
  selectedFrame < 0 ||
  first < 0 ||
  frames < 1 ||
  first + frames > 3600 ||
  (values.frame !== undefined && values.time !== undefined) ||
  !Object.hasOwn(previewCodecs, codec) ||
  (values.codec !== undefined && !values.video) ||
  (values.video && frames < 2)
) {
  throw new Error(
    'Usage: pnpm examples:capture <catalog/path> [--renderer webgl2|webgpu] [--resolution 640x360] [--frame N | --time SECONDS] [--warmup N] [--frames N] [--fps N] [--seed N] [--interactions FILE.json] [--out DIR] [--video [--codec vp9|av1|h264]]',
  );
}

const interactions = values.interactions ? (JSON.parse(await readFile(values.interactions, 'utf8')) as Interaction[]) : [];

if (
  !Array.isArray(interactions) ||
  interactions.some(
    event =>
      !event ||
      !Number.isInteger(event.frame) ||
      event.frame < 0 ||
      event.frame >= first + frames ||
      (typeof event.key !== 'string' &&
        !(Array.isArray(event.click) && event.click.length === 2 && event.click.every(value => value >= 0 && value <= 1))),
  )
) {
  throw new Error('Interactions must specify a captured or warmup frame and a key or normalized click.');
}

const out = resolve(site, '..', values.out!);
await mkdir(out, { recursive: true });
const base = readSiteBuildManifest(root).basePath.replace(/\/$/, '');
const { port, server } = await serveBuiltSite(root, base);
const staging = await mkdtemp(join(out, '.frames-'));

try {
  const browser = await chromium.launch(
    automatedBrowserOptions('chromium', {
      channel: 'chromium',
      args: [...(renderer === 'webgpu' ? CHROMIUM_WEBGPU_ARGS : CHROMIUM_WEBGL2_ARGS)],
    }),
  );

  try {
    const page = await browser.newPage({ viewport: { width: width!, height: height! }, deviceScaleFactor: 1 });
    const errors: Error[] = [];
    page.on('pageerror', error => errors.push(error));
    await page.addInitScript(installCapture, { seed, renderer, example: `./examples/${example}` });
    await page.goto(`http://127.0.0.1:${port}${base}/preview.html?source-key=exo-capture`);
    await page
      .waitForFunction(
        () => (window as CaptureWindow).captureReady === true && typeof (window as CaptureWindow).stepCapture === 'function',
        null,
        { polling: 50, timeout: 20_000 },
      )
      .catch(error => {
        throw errors[0] ?? error;
      });
    const canvas = page.locator('canvas').first();
    await page.addStyleTag({
      content:
        'body *:not(canvas):not(:has(canvas)) { visibility: hidden !important; } ' +
        'canvas { width: 100vw !important; height: 100vh !important; object-fit: contain; }',
    });

    for (let frame = 0; frame < first + frames; frame++) {
      for (const event of interactions.filter(event => event.frame === frame)) {
        if (event.key) {
          await page.keyboard.press(event.key);
        }

        if (event.click) {
          await page.mouse.click(event.click[0] * width!, event.click[1] * height!);
        }
      }

      await stepPreview(page.mainFrame(), frame * (1000 / fps));

      if (errors.length > 0) {
        throw errors[0];
      }

      if (frame === 0) {
        const active = await canvas.evaluate(element => (window as CaptureWindow).captureContexts?.get(element as HTMLCanvasElement));

        if (active !== renderer) {
          throw new Error(`Expected ${renderer} canvas, observed ${String(active)}`);
        }
      }

      if (frame >= first) {
        await canvas.screenshot({ path: join(staging, `${String(frame - first).padStart(4, '0')}.png`) });
      }
    }
  } finally {
    await browser.close();
  }

  if (values.video) {
    const format = codec as keyof typeof previewCodecs;
    await encodePreview(staging, fps, join(out, `preview.${previewCodecs[format].extension}`), undefined, format);
  }

  await copyFile(join(staging, '0000.png'), join(out, 'poster.png'));

  if (!values.video) {
    for (let frame = 1; frame < frames; frame++) {
      const name = `${String(frame).padStart(4, '0')}.png`;
      await copyFile(join(staging, name), join(out, name));
    }
  }

  console.log(`Captured ${example} on ${renderer} from frame ${first} at ${fps} fps into ${out}`);
} finally {
  server.close();
  await rm(staging, { recursive: true, force: true });
}
