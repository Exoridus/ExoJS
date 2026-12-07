/**
 * Captures product previews from the real Playground, one running example at a time.
 *
 * Start a site from the same freshly built checkout, then select explicit paths:
 *   pnpm --filter @codexo/exojs-examples exec tsx scripts/capture-gallery.ts \
 *     --base-url http://127.0.0.1:4321/ExoJS/next/ --only filters/custom-fragment-shader
 *   ... --recipe featured                     # the bounded list in gallery-capture-recipes.ts
 *   ... --version 0.20.0 --only path/to/example # matching release catalog and runtime
 *   ... --executable-path /path/to/chromium --browser-args-file /path/to/args.json
 *   ... --stills-only                          # explicitly omit motion clips
 *   ... --serve                                # own a temporary local Astro server
 *   ... --run-before-capture                   # press the workspace Run button explicitly
 *
 * Motion needs FFmpeg. It is observed wall-clock video, not a simulation-frame claim.
 * The product assets and manifest go to site/public/playground-media; raw recordings,
 * diagnostics and the capture report stay in an untracked evidence directory.
 */
import { execFile, execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdir, readFile, rename, stat, writeFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs, promisify } from 'node:util';

import { chromium, type Frame, type Page } from 'playwright';

import { CHROMIUM_WEBGL2_ARGS, CHROMIUM_WEBGPU_ARGS } from '../../scripts/ci/browser-profiles.ts';
import { type GalleryMedia, type GalleryMediaManifest, parseGalleryMediaManifest } from '../src/lib/gallery-media';
import { hasVisibleCanvasContent } from './gallery-capture-image';
import { GALLERY_CAPTURE_RECIPES, type GalleryCaptureRecipe } from './gallery-capture-recipes';
import { isSameCaptureExample, isSameCaptureSource } from './gallery-capture-source';
import { getGalleryRuntimeFingerprint } from './gallery-runtime-fingerprint';

const runFile = promisify(execFile);
const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const { values } = parseArgs({
  options: {
    'base-url': { type: 'string', default: 'http://127.0.0.1:4321/ExoJS/' },
    version: { type: 'string', default: 'current' },
    only: { type: 'string' },
    recipe: { type: 'string' },
    out: { type: 'string', default: join(repoRoot, 'site/public/playground-media') },
    'evidence-dir': { type: 'string', default: join(repoRoot, '.workspace/visual-review/current/gallery-capture') },
    'executable-path': { type: 'string' },
    'browser-args-file': { type: 'string' },
    'browser-arg': { type: 'string', multiple: true },
    renderer: { type: 'string', default: 'webgl2' },
    ffmpeg: { type: 'string', default: 'ffmpeg' },
    'stills-only': { type: 'boolean', default: false },
    serve: { type: 'boolean', default: false },
    'run-before-capture': { type: 'boolean', default: false },
    'timeout-ms': { type: 'string', default: '60000' },
    help: { type: 'boolean', default: false },
  },
});

if (values.help) {
  console.log(
    'Capture real Playground thumbnails: --base-url URL (--only path[,path] | --recipe featured) [--version current] [--stills-only] [--executable-path PATH] [--browser-args-file JSON]',
  );
  process.exit(0);
}

if ((!values.only && values.recipe !== 'featured') || (values.only && values.recipe) || (values.recipe && values.recipe !== 'featured')) {
  throw new Error('Choose --only with explicit example paths, or --recipe featured. The entire catalog is never swept implicitly.');
}

const version = values.version!;

if (!/^(?:current|\d+\.\d+\.\d+(?:-[\w.-]+)?)$/.test(version)) {
  throw new Error('The selected version must be current or an exact release version.');
}

if (values.renderer !== 'webgl2' && values.renderer !== 'webgpu') {
  throw new Error('The renderer must be webgl2 or webgpu.');
}

const timeoutMs = Number(values['timeout-ms']);

if (!Number.isFinite(timeoutMs) || timeoutMs < 1000 || timeoutMs > 180_000) {
  throw new Error('--timeout-ms must be between 1000 and 180000.');
}

const base = new URL(values['base-url']!);

if (!['http:', 'https:'].includes(base.protocol) || !base.pathname.endsWith('/')) {
  throw new Error('--base-url must be an HTTP(S) URL with a trailing slash.');
}

const paths = values.only?.split(',').map(path => `${path.trim().replace(/\.js$/, '')}.js`);

if (paths?.some(path => !/^(?:[A-Za-z0-9_-]+\/)+[A-Za-z0-9_-]+\.js$/.test(path))) {
  throw new Error('--only accepts comma-separated catalog paths, such as filters/custom-fragment-shader.');
}

const recipes: readonly GalleryCaptureRecipe[] = paths
  ? [...new Set(paths)].map(
      path => GALLERY_CAPTURE_RECIPES.find(recipe => recipe.path === path) ?? { path, settleMs: 1200, durationMs: 3000 },
    )
  : GALLERY_CAPTURE_RECIPES;
const capturesMotion = !values['stills-only'] && recipes.some(recipe => recipe.durationMs > 0);

if (capturesMotion) {
  await runFile(values.ffmpeg!, ['-version']).catch(() => {
    throw new Error('FFmpeg is required for motion captures. Install it, provide --ffmpeg PATH, or explicitly use --stills-only.');
  });
}

let extraArgs: string[] = values['browser-arg'] ?? [];

if (values['browser-args-file']) {
  const parsed: unknown = JSON.parse(await readFile(resolve(values['browser-args-file']), 'utf8'));

  if (!Array.isArray(parsed) || !parsed.every(value => typeof value === 'string')) {
    throw new Error('--browser-args-file must contain a JSON array of Chromium argument strings.');
  }

  extraArgs = [...parsed, ...extraArgs];
}

const output = resolve(values.out!);
const evidence = resolve(values['evidence-dir']!);
await mkdir(output, { recursive: true });
await mkdir(evidence, { recursive: true });
const manifestPath = join(output, 'manifest.json');
const previous = await readFile(manifestPath, 'utf8').catch(() => null);
const manifest: GalleryMediaManifest = previous ? parseGalleryMediaManifest(JSON.parse(previous))! : { schemaVersion: 1, entries: [] };

if (!manifest) {
  throw new Error('The existing media manifest is invalid. Repair it before capturing more assets.');
}

const sourceSha = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: repoRoot, encoding: 'utf8' }).trim();
const packageVersion = (JSON.parse(await readFile(join(repoRoot, 'package.json'), 'utf8')) as { version: string }).version;
const runtimeFingerprint = getGalleryRuntimeFingerprint(repoRoot);
const viewport = { width: 1440, height: 1000 };
const successes: GalleryMedia[] = [];
const failures: Array<{ path: string; message: string; pageErrors: string[] }> = [];
let stopServer: (() => Promise<void>) | undefined;

if (values.serve) {
  if (!['localhost', '127.0.0.1'].includes(base.hostname)) {
    throw new Error('--serve requires a loopback --base-url.');
  }

  process.env['EXOJS_SITE_CHANNEL'] ??= base.pathname.includes('/next/') ? 'next' : 'stable';
  const { dev } = await import('astro');
  const server = await dev({
    root: join(repoRoot, 'site'),
    server: { host: base.hostname, port: Number(base.port || '4321') },
    vite: { server: { watch: null } },
  });
  await server.watcher.close();
  stopServer = () => server.stop();
}

const browser = await chromium
  .launch({
    headless: true,
    executablePath: values['executable-path'],
    args: [...(values.renderer === 'webgl2' ? CHROMIUM_WEBGL2_ARGS : CHROMIUM_WEBGPU_ARGS), ...extraArgs],
  })
  .catch(async error => {
    await stopServer?.();

    throw error;
  });

const waitForRuntime = async (page: Page): Promise<Frame> => {
  const iframe = page.locator('iframe[src*="preview.html"]').first();
  await iframe.waitFor({ state: 'visible', timeout: timeoutMs });
  const frame = await (await iframe.elementHandle())?.contentFrame();

  if (!frame) {
    throw new Error('The Playground preview did not create a browsing context.');
  }

  await frame.waitForSelector('canvas', { state: 'visible', timeout: timeoutMs });
  await frame.waitForFunction(
    () => {
      const status = (window as Window & { __EXAMPLE_RENDERER_STATUS__?: { phase: string; actual: string | null } })
        .__EXAMPLE_RENDERER_STATUS__;
      const observed = (window as Window & { __EXO_GALLERY_CONTEXTS__?: WeakMap<HTMLCanvasElement, string> }).__EXO_GALLERY_CONTEXTS__?.get(
        document.querySelector('canvas')!,
      );

      return status ? status.actual && (status.phase === 'active' || status.phase === 'fallback') : observed;
    },
    undefined,
    { timeout: timeoutMs },
  );

  return frame;
};

const checkImage = async (page: Page, bytes: Buffer): Promise<void> => {
  const pixels = await page.evaluateHandle(async encoded => {
    const source = Uint8Array.from(atob(encoded), character => character.charCodeAt(0));
    const image = await createImageBitmap(new Blob([source], { type: 'image/png' }));
    const surface = new OffscreenCanvas(image.width, image.height);
    const context = surface.getContext('2d')!;
    context.drawImage(image, 0, 0);
    image.close();

    return context.getImageData(0, 0, surface.width, surface.height);
  }, bytes.toString('base64'));

  try {
    if (!(await pixels.evaluate(hasVisibleCanvasContent))) {
      throw new Error('The captured canvas appears blank; no product thumbnail was published.');
    }
  } finally {
    await pixels.dispose();
  }
};

// Element screenshots can temporarily resize Chromium's screencast surface.
// Crop a normal viewport screenshot so recording geometry stays stable.
const captureCanvas = async (page: Page, box: { x: number; y: number; width: number; height: number }): Promise<Buffer> => {
  const viewportImage = await page.screenshot({ type: 'png', scale: 'css', timeout: timeoutMs });
  const cropped = await page.evaluate(
    async ({ encoded, bounds }) => {
      const source = Uint8Array.from(atob(encoded), character => character.charCodeAt(0));
      const image = await createImageBitmap(new Blob([source], { type: 'image/png' }));
      const surface = new OffscreenCanvas(Math.floor(bounds.width), Math.floor(bounds.height));
      surface.getContext('2d')!.drawImage(image, -Math.floor(bounds.x), -Math.floor(bounds.y));
      image.close();

      return Array.from(new Uint8Array(await (await surface.convertToBlob({ type: 'image/png' })).arrayBuffer()));
    },
    { encoded: viewportImage.toString('base64'), bounds: box },
  );

  return Buffer.from(cropped);
};

try {
  for (const recipe of recipes) {
    const durationMs = values['stills-only'] ? 0 : recipe.durationMs;
    const context = await browser.newContext({
      viewport,
      deviceScaleFactor: 1,
      colorScheme: 'dark',
      reducedMotion: 'no-preference',
      ...(durationMs > 0 ? { recordVideo: { dir: evidence, size: viewport } } : {}),
    });
    await context.addInitScript(() => {
      const observed = new WeakMap<HTMLCanvasElement, string>();
      (window as Window & { __EXO_GALLERY_CONTEXTS__?: WeakMap<HTMLCanvasElement, string> }).__EXO_GALLERY_CONTEXTS__ = observed;
      const original = HTMLCanvasElement.prototype.getContext;
      HTMLCanvasElement.prototype.getContext = function (this: HTMLCanvasElement, kind: string, ...options: unknown[]) {
        const result = Reflect.apply(original, this, [kind, ...options]);

        if (result && (kind === 'webgl2' || kind === 'webgpu')) {
          observed.set(this, kind);
        }

        return result;
      } as typeof original;
    });

    if (values.renderer === 'webgl2') {
      await context.addInitScript(() => Object.defineProperty(navigator, 'gpu', { value: undefined, configurable: true }));
    }

    const page = await context.newPage();
    const errors: string[] = [];
    page.on('pageerror', error => errors.push(error.message));
    let closed = false;

    try {
      const url = new URL('en/playground/', base);
      url.searchParams.set('version', version);
      url.searchParams.set('example', recipe.path.replace(/\.js$/, ''));
      const response = await page.goto(url.toString(), { waitUntil: 'domcontentloaded', timeout: timeoutMs });

      if (!response?.ok()) {
        throw new Error(`The Playground returned HTTP ${response?.status() ?? 'no response'}.`);
      }

      if (values['run-before-capture']) {
        await page.locator('.monaco-editor').first().waitFor({ state: 'attached', timeout: timeoutMs });
        await Promise.race([
          page.locator('iframe[src*="preview.html"]').first().waitFor({ state: 'visible', timeout: timeoutMs }),
          page
            .getByText('Files changed during compilation. Run again to apply the latest edits.', { exact: true })
            .waitFor({ state: 'visible', timeout: timeoutMs }),
        ]);
        await page.getByRole('button', { name: 'Run', exact: true }).click({ timeout: timeoutMs });
      }

      const frame = await waitForRuntime(page);
      const mountedAt = Date.now();
      const actual = await frame.evaluate(async () => {
        const { buildInfo } = await import('@codexo/exojs');
        const state = window as Window & {
          __EXAMPLE_RENDERER_STATUS__?: { actual: string | null };
          __EXAMPLE_META__?: { path?: string };
          __EXO_GALLERY_CONTEXTS__?: WeakMap<HTMLCanvasElement, string>;
        };

        return {
          version: buildInfo.version,
          revision: buildInfo.revision,
          renderer: state.__EXAMPLE_RENDERER_STATUS__?.actual ?? state.__EXO_GALLERY_CONTEXTS__?.get(document.querySelector('canvas')!),
          path: state.__EXAMPLE_META__?.path,
        };
      });

      if (!isSameCaptureExample(recipe.path, actual.path) || actual.version !== (version === 'current' ? packageVersion : version)) {
        throw new Error(`The loaded runtime does not match the requested example/version: ${JSON.stringify(actual)}.`);
      }

      if (actual.renderer !== 'webgl2' && actual.renderer !== 'webgpu') {
        throw new Error('The example did not report a running renderer.');
      }

      if (version === 'current') {
        const revision = actual.revision.replace(/-dirty$/, '');

        if (revision.length < 7 || !sourceSha.startsWith(revision)) {
          throw new Error(
            `The runtime was built from ${actual.revision}, not this checkout. Rebuild the engine and site before capturing.`,
          );
        }

        const sourceResponse = await context.request.get(new URL(`examples/${recipe.path.replace(/\.js$/, '.ts')}`, base).toString());
        const source = await readFile(join(repoRoot, 'examples', recipe.path.replace(/\.js$/, '.ts')), 'utf8');

        if (!sourceResponse.ok() || !isSameCaptureSource(source, await sourceResponse.text())) {
          throw new Error('The served example source differs from this checkout. Sync examples and restart the site before capturing.');
        }
      }

      const canvas = frame.locator('canvas').first();
      await canvas.scrollIntoViewIfNeeded();

      if (recipe.prepareKey) {
        await canvas.focus();
        await page.keyboard.press(recipe.prepareKey);
      }

      await page.waitForTimeout(recipe.settleMs);

      if (recipe.pointer) {
        const bounds = (await canvas.boundingBox())!;
        await page.mouse.move(bounds.x + bounds.width * recipe.pointer.x, bounds.y + bounds.height * recipe.pointer.y);
        await page.waitForTimeout(150);
      }

      const box = (await canvas.boundingBox())!;

      if (box.x < 0 || box.y < 0 || box.x + box.width > viewport.width || box.y + box.height > viewport.height) {
        throw new Error('The canvas must fit inside the capture viewport. Adjust the viewport or preview layout before publishing.');
      }

      const slug = recipe.path.replace(/\.js$/, '').replaceAll('/', '--');
      const imageBytes = await captureCanvas(page, box);

      try {
        await checkImage(page, imageBytes);
      } catch (error) {
        await writeFile(join(evidence, `${slug}.rejected.png`), imageBytes);

        throw error;
      }

      const fingerprint = version === 'current' ? runtimeFingerprint.slice(0, 12) : version.replaceAll('.', '-');
      const folder = `${version === 'current' ? 'current' : 'releases'}/${fingerprint}`;
      let name = `${slug}-${createHash('sha256').update(imageBytes).digest('hex').slice(0, 10)}`;
      await mkdir(join(output, folder), { recursive: true });
      let video = durationMs > 0 ? `playground-media/${folder}/${name}.webm` : undefined;
      const clipStartedAt = Date.now();

      if (recipe.key && durationMs > 0) {
        await canvas.focus();
        await page.keyboard.press(recipe.key);
      }

      if (recipe.click && durationMs > 0) {
        await page.mouse.click(box.x + box.width * recipe.click.x, box.y + box.height * recipe.click.y);
      }

      if (recipe.drag && durationMs > 0) {
        const { from, to } = recipe.drag;
        await page.mouse.move(box.x + box.width * from.x, box.y + box.height * from.y);
        await page.mouse.down();

        for (let step = 1; step <= 12; step++) {
          const amount = step / 12;
          await page.mouse.move(
            box.x + box.width * (from.x + (to.x - from.x) * amount),
            box.y + box.height * (from.y + (to.y - from.y) * amount),
          );
          await page.waitForTimeout(recipe.drag.durationMs / 12);
        }

        await page.mouse.up();
      }

      if (durationMs > 0) {
        await page.waitForTimeout(Math.max(250, durationMs + 250 - (Date.now() - clipStartedAt)));
      }

      if (errors.length > 0) {
        throw new Error(`The page raised an uncaught error: ${errors.join('; ')}`);
      }

      const recording = page.video();
      await context.close();
      closed = true;

      if (video && recording) {
        const raw = await recording.path();
        const width = Math.floor(box.width / 2) * 2;
        const height = Math.floor(box.height / 2) * 2;
        const crop = `crop=${width}:${height}:${Math.floor(box.x)}:${Math.floor(box.y)},fps=15,scale='min(640,iw)':-2:flags=neighbor`;
        const target = join(evidence, `${name}.crop.webm`);
        await runFile(values.ffmpeg!, [
          '-hide_banner',
          '-loglevel',
          'error',
          '-y',
          '-sseof',
          String(-(durationMs + 250) / 1000),
          '-i',
          raw,
          '-t',
          String(durationMs / 1000),
          '-vf',
          crop,
          '-an',
          '-c:v',
          'libvpx-vp9',
          '-crf',
          '40',
          '-b:v',
          '0',
          '-pix_fmt',
          'yuv420p',
          target,
        ]);

        if ((await stat(target)).size > 2_000_000) {
          throw new Error('The motion preview exceeds the two-megabyte product-media budget. Shorten the recipe or lower its resolution.');
        }

        const movieBytes = await readFile(target);
        name = `${slug}-${createHash('sha256').update(imageBytes).update(movieBytes).digest('hex').slice(0, 10)}`;
        video = `playground-media/${folder}/${name}.webm`;
        await writeFile(join(output, folder, `${name}.webm`), movieBytes);
      }

      const poster = `playground-media/${folder}/${name}.png`;
      await writeFile(join(output, folder, `${name}.png`), imageBytes);
      const entry: GalleryMedia = {
        examplePath: recipe.path,
        version,
        packageVersion: actual.version,
        sourceSha: version === 'current' ? sourceSha : actual.revision,
        runtimeFingerprint:
          version === 'current' ? runtimeFingerprint : createHash('sha256').update(`${version}:${actual.revision}`).digest('hex'),
        poster,
        ...(video ? { video, durationMs } : {}),
        width: imageBytes.readUInt32BE(16),
        height: imageBytes.readUInt32BE(20),
        capturedAt: new Date(clipStartedAt).toISOString(),
        elapsedMs: clipStartedAt - mountedAt,
        renderer: actual.renderer,
      };
      manifest.entries = manifest.entries.filter(item => item.examplePath !== recipe.path || item.version !== version);
      manifest.entries.push(entry);
      manifest.entries.sort(
        (left, right) => left.version.localeCompare(right.version) || left.examplePath.localeCompare(right.examplePath),
      );
      await writeFile(`${manifestPath}.tmp`, `${JSON.stringify(manifest, null, 2)}\n`);
      await rename(`${manifestPath}.tmp`, manifestPath);
      successes.push(entry);
      console.log(`[gallery-capture] OK ${recipe.path} (${entry.renderer}${video ? ', still + motion' : ', still'})`);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      failures.push({ path: recipe.path, message, pageErrors: errors });

      if (!closed) {
        await page
          .screenshot({ path: join(evidence, `${recipe.path.replaceAll('/', '--')}.failure.png`), fullPage: true })
          .catch(() => undefined);
      }

      console.error(`[gallery-capture] FAIL ${recipe.path}: ${message}`);
    } finally {
      if (!closed) {
        await context.close();
      }
    }
  }
} finally {
  await browser.close();
  await stopServer?.();
  await writeFile(
    join(evidence, 'report.json'),
    `${JSON.stringify({ baseUrl: base.toString(), version, sourceSha, runtimeFingerprint, successes, failures }, null, 2)}\n`,
  );
}

console.log(`[gallery-capture] Published ${successes.length}/${recipes.length} selected previews to ${manifestPath}.`);

if (failures.length > 0) {
  process.exitCode = 1;
}
