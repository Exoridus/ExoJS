/**
 * Captures product previews from the real Playground, one running example at a time.
 *
 * Start a site from the same freshly built checkout, then select explicit paths:
 *   pnpm --filter @codexo/exojs-examples exec tsx scripts/capture-gallery.ts \
 *     --base-url http://127.0.0.1:4321/ExoJS/next/ --only filters/custom-fragment-shader
 *   ... --recipe gallery                      # every public example, as gallery-capture-recipes.ts directs
 *   ... --built-site dist --recipe gallery    # capture and update the verified built site
 *   ... --version 0.20.0 --only path/to/example # matching release catalog and runtime
 *   ... --executable-path /path/to/chromium --browser-args-file /path/to/args.json
 *   ... --stills-only                          # explicitly omit motion clips
 *   ... --serve                                # own a temporary local Astro server
 *   ... --run-before-capture                   # press the workspace Run button explicitly
 *
 * Motion needs FFmpeg. Captures advance on a fixed frame clock.
 * The product assets and manifest go to site/public/playground-media; raw recordings,
 * diagnostics and the capture report stay in an untracked evidence directory.
 */
import assert from 'node:assert/strict';
import { execFile, execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, readFile, rename, rm, stat, writeFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs, promisify } from 'node:util';

import { type Browser, chromium, type Frame, type Locator, type Page } from 'playwright';

import { automatedBrowserOptions, CHROMIUM_WEBGL2_ARGS, CHROMIUM_WEBGPU_ARGS } from '../../scripts/ci/browser-profiles.ts';
import { assertPromotableTree } from '../../scripts/ci/build-artifact.ts';
import {
  createSiteBuildManifest,
  readSiteBuildManifest,
  serializeSiteBuildManifest,
  SITE_BUILD_FILE,
  verifySiteTree,
} from '../../scripts/pages/site-manifest.ts';
import { type GalleryMedia, type GalleryMediaManifest, parseGalleryMediaManifest } from '../src/lib/gallery-media';
import {
  captureCandidate,
  captureKey,
  digest,
  recordCapture,
  restoreCapture,
  saveCapture,
  verifyGallery,
} from './gallery-capture-cache.ts';
import { hasVisibleCanvasContent } from './gallery-capture-image';
import {
  changedExamples,
  GALLERY_CAPTURE_RECIPES,
  type GalleryCaptureRecipe,
  type GalleryCaptureStep,
  qualificationRecipes,
  selectGalleryRecipes,
} from './gallery-capture-recipes';
import { isSameCaptureExample, isSameCaptureSource } from './gallery-capture-source';
import { getGalleryRuntimeFingerprint } from './gallery-runtime-fingerprint';
import { type CaptureWindow, encodePreview, installCapture, stepPreview } from './preview-capture.ts';
import { serveBuiltSite } from './serve-built-site.ts';

const runFile = promisify(execFile);
const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const { values } = parseArgs({
  options: {
    'base-url': { type: 'string', default: 'http://127.0.0.1:4321/ExoJS/' },
    'built-site': { type: 'string' },
    'source-root': { type: 'string' },
    version: { type: 'string', default: 'current' },
    only: { type: 'string' },
    recipe: { type: 'string' },
    cache: { type: 'string' },
    out: { type: 'string' },
    'evidence-dir': { type: 'string', default: join(repoRoot, '.workspace/visual-review/current/gallery-capture') },
    'executable-path': { type: 'string' },
    'browser-args-file': { type: 'string' },
    'browser-arg': { type: 'string', multiple: true },
    renderer: { type: 'string', default: 'webgl2' },
    ffmpeg: { type: 'string', default: 'ffmpeg' },
    'stills-only': { type: 'boolean', default: false },
    serve: { type: 'boolean', default: false },
    'run-before-capture': { type: 'boolean', default: false },
    'timeout-ms': { type: 'string', default: '120000' },
    help: { type: 'boolean', default: false },
  },
});

if (values.help) {
  console.log(
    'Capture real Playground thumbnails: --base-url URL (--only path[,path] | --recipe gallery|smoke) [--cache DIR] [--version current] [--stills-only] [--executable-path PATH] [--browser-args-file JSON]',
  );
  process.exit(0);
}

if (values.only ? values.recipe : values.recipe !== 'gallery' && values.recipe !== 'smoke') {
  throw new Error('Choose --only with explicit example paths, --recipe smoke or --recipe gallery.');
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

let base = new URL(values['base-url']!);

if (!['http:', 'https:'].includes(base.protocol) || !base.pathname.endsWith('/')) {
  throw new Error('--base-url must be an HTTP(S) URL with a trailing slash.');
}

const paths = values.only?.split(',').map(path => `${path.trim().replace(/\.js$/, '')}.js`);

if (paths?.some(path => !/^(?:[A-Za-z0-9_-]+\/)+[A-Za-z0-9_-]+\.js$/.test(path))) {
  throw new Error('--only accepts comma-separated catalog paths, such as filters/custom-fragment-shader.');
}

const sourceRoot = values['source-root'] ? resolve(values['source-root']) : repoRoot;
const catalog = JSON.parse(await readFile(join(sourceRoot, 'examples/examples.json'), 'utf8'));
const recipes: readonly GalleryCaptureRecipe[] =
  values.recipe === 'smoke'
    ? qualificationRecipes(changedExamples())
    : paths
      ? [...new Set(paths)].map(
          path => GALLERY_CAPTURE_RECIPES.find(recipe => recipe.path === path) ?? { path, settleMs: 1200, durationMs: 3000 },
        )
      : selectGalleryRecipes(catalog);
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

const builtSite = values['built-site'] ? resolve(values['built-site']) : null;

if (values['source-root'] && !builtSite) {
  throw new Error('--source-root requires a verified --built-site.');
}

const sourceSha = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: sourceRoot, encoding: 'utf8' }).trim();
const packageVersion = (JSON.parse(await readFile(join(sourceRoot, 'package.json'), 'utf8')) as { version: string }).version;
const runtimeFingerprint = getGalleryRuntimeFingerprint(sourceRoot);
const siteManifest = builtSite ? readSiteBuildManifest(builtSite) : null;

if (builtSite && siteManifest) {
  if (values.serve || values['run-before-capture'] || version !== 'current') {
    throw new Error('--built-site captures the current built examples directly.');
  }

  const problems = verifySiteTree(builtSite, siteManifest);

  if (siteManifest.sourceSha !== sourceSha || siteManifest.packageVersion !== packageVersion || problems.length) {
    throw new Error(`The built site must verify against the current checkout: ${problems.join(', ')}`);
  }
}

const cache = values.cache && resolve(values.cache);
const qualify = builtSite && values.recipe && !values['source-root'];

if (values.recipe === 'smoke' && !qualify) {
  throw new Error('Smoke captures require the current built site.');
}

if (cache && !qualify) {
  throw new Error('Reuse requires a verified current site and an explicit recipe.');
}

if (qualify && (values['stills-only'] || values.out || values.renderer !== 'webgl2')) {
  throw new Error('Qualification requires unmodified product recipes.');
}

let candidate: ReturnType<typeof captureCandidate> | undefined;

if (qualify && builtSite && siteManifest) {
  assert.deepEqual(JSON.parse(await readFile(join(builtSite, 'examples/examples.json'), 'utf8')), catalog);
  const paths = selectGalleryRecipes(catalog).map(recipe => recipe.path);
  assert.deepEqual(paths.sort(), GALLERY_CAPTURE_RECIPES.map(recipe => recipe.path).sort());
  assert.equal(new Set(paths).size, paths.length);
  const info = await readFile(join(builtSite, 'vendor/exojs/esm/core/BuildInfo.js'), 'utf8');
  const revision = /revision: "([a-f0-9]{7,40})"/.exec(info)?.[1];
  assert.ok(revision, 'Missing clean Core revision');

  if (!sourceSha.startsWith(revision)) {
    const built = execFileSync('git', ['rev-parse', '--verify', `${revision}^{commit}`], { cwd: sourceRoot, encoding: 'utf8' }).trim();
    assertPromotableTree(sourceRoot, built, sourceSha, true);
  }

  candidate = captureCandidate(builtSite, siteManifest, runtimeFingerprint, revision);
}

const builtMedia = builtSite && join(builtSite, 'playground-media');
const staging = builtMedia && !values.out ? await mkdtemp(join(dirname(builtSite!), '.gallery-')) : null;
const output = resolve(values.out ?? (staging && join(staging, 'media')) ?? join(repoRoot, 'site/public/playground-media'));
const evidence = resolve(values['evidence-dir']!);
await mkdir(output, { recursive: true });
await mkdir(evidence, { recursive: true });
const manifestPath = join(output, 'manifest.json');
const previous = await readFile(manifestPath, 'utf8').catch(() => null);
const manifest: GalleryMediaManifest = previous ? parseGalleryMediaManifest(JSON.parse(previous))! : { schemaVersion: 1, entries: [] };

if (!manifest) {
  throw new Error('The existing media manifest is invalid. Repair it before capturing more assets.');
}

const defaultViewport = builtSite ? { width: 640, height: 360 } : { width: 1440, height: 1000 };
const successes: GalleryMedia[] = [];
const failures: Array<{ path: string; message: string; pageErrors: string[] }> = [];
let stopServer: (() => Promise<void>) | undefined;

if (builtSite && siteManifest) {
  const { port, server } = await serveBuiltSite(builtSite, siteManifest.basePath.replace(/\/$/, ''));
  base = new URL(`http://127.0.0.1:${port}${siteManifest.basePath}`);
  stopServer = () => new Promise(resolveClose => server.close(() => resolveClose()));
} else if (values.serve) {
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

const browsers = new Map<string, Browser>();

/** One browser per renderer: an example that only runs on WebGPU cannot share the WebGL2 one. */
const openBrowser = async (renderer: string): Promise<Browser> => {
  const browser =
    browsers.get(renderer) ??
    (await chromium.launch(
      automatedBrowserOptions(
        'chromium',
        {
          headless: true,
          executablePath: values['executable-path'],
          args: [...(renderer === 'webgl2' ? CHROMIUM_WEBGL2_ARGS : [...CHROMIUM_WEBGPU_ARGS, '--use-angle=swiftshader']), ...extraArgs],
        },
        builtSite || values.serve ? 'fake' : 'permission',
      ),
    ));
  browsers.set(renderer, browser);

  return browser;
};

/** Time stands still meanwhile, so the example is as old as any other one when its recipe starts. */
const drawWhile = async (frame: Frame, wait: Promise<unknown>): Promise<void> => {
  let waiting = true;
  const settled = wait.finally(() => {
    waiting = false;
  });
  settled.catch(() => undefined);

  while (waiting) {
    await stepPreview(frame, 0);
    await frame.waitForTimeout(20);
  }

  await settled;
};

const waitForRuntime = async (page: Page, loadsInFrames: boolean): Promise<Frame> => {
  let frame: Frame | null | undefined = page.mainFrame();

  if (builtSite) {
    const ready = page.waitForFunction(() => (window as CaptureWindow).captureReady, null, { polling: 50, timeout: timeoutMs });
    await (loadsInFrames ? drawWhile(frame, ready) : ready);
  } else {
    const iframe = page.locator('iframe[src*="preview.html"]').first();
    await iframe.waitFor({ state: 'visible', timeout: timeoutMs });
    frame = await (await iframe.elementHandle())?.contentFrame();
  }

  if (!frame) {
    throw new Error('The Playground preview did not create a browsing context.');
  }

  await frame.waitForSelector('canvas', { state: 'visible', timeout: timeoutMs });
  const running = frame.waitForFunction(
    () => {
      const status = (window as Window & { __EXAMPLE_RENDERER_STATUS__?: { phase: string; actual: string | null } })
        .__EXAMPLE_RENDERER_STATUS__;
      const observed = (window as CaptureWindow).captureContexts?.get(document.querySelector('canvas')!);

      return status ? status.actual && (status.phase === 'active' || status.phase === 'fallback') : observed;
    },
    undefined,
    { polling: 50, timeout: timeoutMs },
  );
  await (loadsInFrames ? drawWhile(frame, running) : running);

  return frame;
};

const performStep = async (page: Page, canvas: Locator, step: GalleryCaptureStep): Promise<void> => {
  const point = step.move ?? step.click ?? step.press;

  if (point) {
    const box = (await canvas.boundingBox())!;
    await page.mouse.move(box.x + box.width * point.x, box.y + box.height * point.y);
  }

  if (step.press || step.click) {
    await page.mouse.down();
  }

  if (step.click || step.release) {
    await page.mouse.up();
  }

  if (step.key || step.hold) {
    await canvas.focus();
  }

  if (step.key) {
    await page.keyboard.press(step.key);
  }

  if (step.hold) {
    await page.keyboard.down(step.hold);
  }

  if (step.keyUp) {
    await page.keyboard.up(step.keyUp);
  }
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

const publish = async (entry: GalleryMedia): Promise<void> => {
  manifest.entries = manifest.entries.filter(item => item.examplePath !== entry.examplePath || item.version !== version);
  manifest.entries.push(entry);
  manifest.entries.sort((left, right) => left.version.localeCompare(right.version) || left.examplePath.localeCompare(right.examplePath));
  await writeFile(`${manifestPath}.tmp`, `${JSON.stringify(manifest, null, 2)}\n`);
  await rename(`${manifestPath}.tmp`, manifestPath);
  successes.push(entry);
};

const receipts = new Map<string, ReturnType<typeof recordCapture>>();
const reused: string[] = [];
const softwareByRenderer = new Map<string, string>();

const captureSoftware = async (renderer: string, browser: Browser): Promise<string> => {
  const known = softwareByRenderer.get(renderer);

  if (known) {
    return known;
  }

  const session = await browser.newBrowserCDPSession();
  const { gpu } = await session.send('SystemInfo.getInfo');
  await session.detach();
  const scripts = [
    'site/scripts/capture-gallery.ts',
    'site/scripts/gallery-capture-cache.ts',
    'site/scripts/gallery-capture-image.ts',
    'site/scripts/gallery-capture-source.ts',
    'site/scripts/preview-capture.ts',
    'site/scripts/serve-built-site.ts',
    'scripts/ci/browser-profiles.ts',
    'pnpm-lock.yaml',
  ];
  const identity = digest(
    JSON.stringify({
      renderer,
      extraArgs,
      executable: values['executable-path']
        ? digest(await readFile(values['executable-path']))
        : chromium
            .executablePath()
            .split('/')
            .find(part => part.startsWith('chromium-')),
      browser: browser.version(),
      devices: gpu.devices,
      angle: gpu.auxAttributes?.['glRenderer'],
      platform: process.platform,
      arch: process.arch,
      node: process.version,
      image: process.env['ImageVersion'],
      encoder: capturesMotion ? (await runFile(values.ffmpeg!, ['-version'])).stdout : null,
      scripts: await Promise.all(scripts.map(async path => digest(await readFile(join(repoRoot, path))))),
    }),
  );
  softwareByRenderer.set(renderer, identity);

  return identity;
};

try {
  for (const recipe of recipes) {
    const durationMs = values['stills-only'] ? 0 : recipe.durationMs;
    const renderer = recipe.renderer ?? values.renderer!;
    const viewport = (builtSite && recipe.viewport) || defaultViewport;
    const browser = await openBrowser(renderer);
    const software = candidate ? await captureSoftware(renderer, browser) : '';

    if (candidate && cache) {
      let hit;

      try {
        hit = restoreCapture(cache, output, candidate, recipe, software);
      } catch (error) {
        console.log(`[gallery-capture] MISS ${recipe.path}: ${String(error).split('\n')[0]}`);
      }

      if (hit) {
        receipts.set(recipe.path, hit.receipt);
        await publish(hit.entry);
        reused.push(recipe.path);
        console.log(`[gallery-capture] REUSE ${recipe.path} from ${hit.receipt.original.sourceSha}`);
        continue;
      }
    }

    const context = await browser.newContext({
      viewport,
      deviceScaleFactor: 1,
      colorScheme: 'dark',
      reducedMotion: 'no-preference',
    });
    await context.addInitScript(installCapture, {
      seed: 1,
      renderer,
      readsTexture: recipe.renderer === 'webgpu',
      ...(builtSite ? { example: `./examples/${recipe.path}` } : {}),
    });

    if (renderer === 'webgl2') {
      await context.addInitScript(() => Object.defineProperty(navigator, 'gpu', { value: undefined, configurable: true }));
    }

    const requests = new Set<string>();

    if (candidate) {
      context.on('request', request => {
        const url = new URL(request.url());

        if (url.protocol === 'data:' || url.protocol === 'blob:') {
          return;
        }

        requests.add(
          url.origin === base.origin && url.pathname.startsWith(base.pathname)
            ? decodeURIComponent(url.pathname.slice(base.pathname.length))
            : url.href,
        );
      });
    }

    const page = await context.newPage();
    // Software rendering can take longer for one picture of a large scene than Playwright waits by default.
    page.setDefaultTimeout(timeoutMs);
    const errors: string[] = [];
    page.on('pageerror', error => errors.push(error.message));
    let closed = false;

    try {
      const url = new URL(builtSite ? 'preview.html?source-key=exo-capture' : 'playground/', base);

      if (!builtSite) {
        url.searchParams.set('version', version);
        url.searchParams.set('example', recipe.path.replace(/\.js$/, ''));
      }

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
        // The auto-started document can still be loading when Run starts compiling its replacement.
        const previous = await page.evaluate(() => document.querySelector<HTMLIFrameElement>('iframe[src*="preview.html"]')?.src);
        await page.getByRole('button', { name: 'Run', exact: true }).click({ timeout: timeoutMs });
        await page.waitForFunction(
          before => {
            const preview = document.querySelector<HTMLIFrameElement>('iframe[src*="preview.html"]');

            return preview && preview.src !== before && preview.contentWindow?.location.href === preview.src;
          },
          previous,
          { timeout: timeoutMs },
        );
      }

      const frame = await waitForRuntime(page, recipe.loadsInFrames ?? false);

      if (recipe.renderer === 'webgpu') {
        // The engine owns the canvas before its pipelines are ready, and draws nothing until then.
        const drawn = frame
          .waitForFunction(() => (window as CaptureWindow).capturePixels, null, { polling: 50, timeout: timeoutMs })
          .catch((cause: Error) => {
            throw new Error(`The example drew nothing into its WebGPU canvas: ${cause.message}`, { cause });
          });
        await drawWhile(frame, drawn);
      }

      const mountedAt = Date.now();
      const actual = await frame.evaluate(async () => {
        const { buildInfo } = await import('@codexo/exojs');
        const state = window as CaptureWindow & {
          __EXAMPLE_RENDERER_STATUS__?: { actual: string | null };
          __EXAMPLE_META__?: { path?: string };
        };

        return {
          version: buildInfo.version,
          revision: buildInfo.revision,
          renderer: state.__EXAMPLE_RENDERER_STATUS__?.actual ?? state.captureContexts?.get(document.querySelector('canvas')!),
          path: state.__EXAMPLE_META__?.path,
        };
      });

      if (
        (!builtSite && !isSameCaptureExample(recipe.path, actual.path)) ||
        actual.version !== (version === 'current' ? packageVersion : version)
      ) {
        throw new Error(`The loaded runtime does not match the requested example/version: ${JSON.stringify(actual)}.`);
      }

      if (actual.renderer !== 'webgl2' && actual.renderer !== 'webgpu') {
        throw new Error('The example did not report a running renderer.');
      }

      if (version === 'current') {
        const revision = actual.revision;

        if (!/^[a-f0-9]{7,40}$/.test(revision)) {
          throw new Error('Gallery media requires a clean runtime build with an identified revision. Rebuild the engine and site.');
        }

        if (!sourceSha.startsWith(revision)) {
          const built = execFileSync('git', ['rev-parse', '--verify', `${revision}^{commit}`], {
            encoding: 'utf8',
            cwd: sourceRoot,
          }).trim();
          assertPromotableTree(sourceRoot, built, sourceSha, true);
        }

        const sourceResponse = await context.request.get(new URL(`examples/${recipe.path.replace(/\.js$/, '.ts')}`, base).toString());
        const source = await readFile(join(sourceRoot, 'examples', recipe.path.replace(/\.js$/, '.ts')), 'utf8');

        if (!sourceResponse.ok() || !isSameCaptureSource(source, await sourceResponse.text())) {
          throw new Error('The served example source differs from this checkout. Sync examples and restart the site before capturing.');
        }
      }

      const canvas = frame.locator('canvas').first();
      await canvas.scrollIntoViewIfNeeded();

      const fps = 30;
      const frameMs = 1000 / fps;
      const warmup = Math.ceil(recipe.settleMs / frameMs);
      const steps = [...(recipe.prepare ?? [])];

      for (let frameIndex = 0; frameIndex < warmup; frameIndex++) {
        while (steps[0] && steps[0].ms <= frameIndex * frameMs) {
          await performStep(page, canvas, steps.shift()!);
        }

        await stepPreview(frame, frameIndex * frameMs);
      }

      if (steps.length > 0) {
        throw new Error('Every prepared step must happen within settleMs.');
      }

      const box = (await canvas.boundingBox())!;

      if (box.x < 0 || box.y < 0 || box.x + box.width > viewport.width || box.y + box.height > viewport.height) {
        throw new Error('The canvas must fit inside the capture viewport.');
      }

      const point = (fraction: { x: number; y: number }) => ({
        x: box.x + box.width * fraction.x,
        y: box.y + box.height * fraction.y,
      });
      const clip = {
        x: Math.ceil(box.x),
        y: Math.ceil(box.y),
        width: Math.floor((box.width - 1) / 2) * 2,
        height: Math.floor((box.height - 1) / 2) * 2,
      };

      if (recipe.pointer) {
        const { x, y } = point(recipe.pointer);
        await page.mouse.move(x, y);
      }

      if (recipe.key && durationMs > 0) {
        await canvas.focus();
        await page.keyboard.press(recipe.key);
      }

      if (recipe.click && durationMs > 0) {
        const { x, y } = point(recipe.click);
        await page.mouse.click(x, y);
      }

      const drag = durationMs > 0 ? recipe.drag : undefined;

      if (drag) {
        const { x, y } = point(drag.from);
        await page.mouse.move(x, y);
        await page.mouse.down();
      }

      const slug = recipe.path.replace(/\.js$/, '').replaceAll('/', '--');
      const fingerprint = version === 'current' ? runtimeFingerprint.slice(0, 12) : version.replaceAll('.', '-');
      const folder = `${version === 'current' ? 'current' : 'releases'}/${fingerprint}`;
      await mkdir(join(output, folder), { recursive: true });
      const frames = Math.max(1, Math.round(durationMs / frameMs));
      const staging = await mkdtemp(join(evidence, 'frames-'));
      const clipStartedAt = Date.now();
      let imageBytes: Buffer;
      let video: string | undefined;
      let name: string;

      try {
        let dragging = drag !== undefined;
        const actions = durationMs > 0 ? [...(recipe.during ?? [])] : [];

        for (let index = 0; index < frames; index++) {
          while (actions[0] && actions[0].ms <= index * frameMs) {
            await performStep(page, canvas, actions.shift()!);
          }

          if (drag && dragging) {
            const amount = Math.min(1, (index * frameMs) / drag.durationMs);
            const { x, y } = point({
              x: drag.from.x + (drag.to.x - drag.from.x) * amount,
              y: drag.from.y + (drag.to.y - drag.from.y) * amount,
            });
            await page.mouse.move(x, y);

            if (amount === 1) {
              await page.mouse.up();
              dragging = false;
            }
          }

          await stepPreview(frame, (warmup + index) * frameMs);
          const path = join(staging, `${String(index).padStart(4, '0')}.png`);

          if (recipe.renderer === 'webgpu') {
            const pixels = await frame.evaluate(() => (window as CaptureWindow).capturePixels!);
            await writeFile(path, Buffer.from(pixels.slice(pixels.indexOf(',') + 1), 'base64'));
          } else {
            await page.screenshot({ clip, scale: 'css', path });
          }
        }

        if (errors.length > 0) {
          throw new Error(`The page raised an uncaught error: ${errors.join('; ')}`);
        }

        if (actions.length > 0) {
          throw new Error('Every recorded input must happen within the captured frames.');
        }

        const poster = Math.min(frames - 1, Math.round((recipe.posterMs ?? 0) / frameMs));
        imageBytes = await readFile(join(staging, `${String(poster).padStart(4, '0')}.png`));

        try {
          await checkImage(page, imageBytes);
        } catch (error) {
          await writeFile(join(evidence, `${slug}.rejected.png`), imageBytes);

          throw error;
        }

        let movie: Buffer | undefined;

        if (frames > 1) {
          const target = join(staging, 'clip.webm');
          await encodePreview(staging, fps, target, values.ffmpeg);

          if ((await stat(target)).size > 2_000_000) {
            throw new Error('The motion preview exceeds the two-megabyte product-media budget.');
          }

          movie = await readFile(target);
        }

        const hash = createHash('sha256').update(imageBytes);

        if (movie) {
          hash.update(movie);
        }

        name = `${slug}-${hash.digest('hex').slice(0, 10)}`;

        if (movie) {
          video = `playground-media/${folder}/${name}.webm`;
          await writeFile(join(output, folder, `${name}.webm`), movie);
        }
      } finally {
        await rm(staging, { recursive: true, force: true });
      }

      await context.close();
      closed = true;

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

      if (candidate) {
        const dependencies = [...requests].sort();
        const key = captureKey(candidate, recipe, software, dependencies);
        const receipt = recordCapture(output, entry, key, dependencies);

        if (cache) {
          saveCapture(cache, output, recipe, receipt);
        }

        receipts.set(recipe.path, receipt);
      }

      await publish(entry);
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
  await Promise.all([...browsers.values()].map(browser => browser.close()));
  await stopServer?.();
  await writeFile(
    join(evidence, 'report.json'),
    `${JSON.stringify({ baseUrl: base.toString(), version, sourceSha, runtimeFingerprint, successes, reused, failures }, null, 2)}\n`,
  );
}

console.log(
  `[gallery-capture] Generated ${successes.length - reused.length}, reused ${reused.length}, failed ${failures.length} of ${recipes.length}.`,
);

if (failures.length > 0) {
  if (staging) {
    await rm(staging, { recursive: true, force: true });
  }

  process.exitCode = 1;
} else if (builtSite && siteManifest && builtMedia && staging) {
  if (candidate) {
    const verification = verifyGallery(output, candidate, recipes, receipts);
    await writeFile(join(output, 'verification.json'), JSON.stringify(verification));
  }

  const previous = join(staging, 'previous');
  await rename(builtMedia, previous);

  try {
    await rename(output, builtMedia);
    await writeFile(join(staging, SITE_BUILD_FILE), serializeSiteBuildManifest(createSiteBuildManifest(builtSite, siteManifest)));
    await rename(join(staging, SITE_BUILD_FILE), join(builtSite, SITE_BUILD_FILE));
  } catch (error) {
    await rename(builtMedia, output).catch(() => undefined);
    await rename(previous, builtMedia);

    throw error;
  }

  await rm(staging, { recursive: true, force: true });
}
