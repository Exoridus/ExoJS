/** Matched native RenderTexture evidence; this is not a canvas-presentation or GPU-speed test. */
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { createShaderPlugin } from '@codexo/exojs-build';
import { chromium } from 'playwright';
import { createServer } from 'vite';

import { automatedBrowserOptions, CHROMIUM_WEBGL2_ARGS, CHROMIUM_WEBGPU_ARGS } from '../../../scripts/ci/browser-profiles.ts';

const args = process.argv.slice(2);

const flag = (name: string, fallback: string): string => {
  const index = args.indexOf(`--${name}`);

  return index < 0 ? fallback : args[index + 1]!;
};

const projectRoot = resolve(flag('root', '.'));
const output = resolve(flag('out', '.workspace/visual-review/current/graphics'));
const backend = flag('backend', 'webgl2');
const executablePath = flag('chromium', process.env['EXOJS_CHROMIUM_BINARY'] ?? '');
const directory = dirname(fileURLToPath(import.meta.url));
const harnessHash = createHash('sha256');

for (const filename of ['capture.ts', 'scene.ts']) {
  harnessHash.update(filename).update(readFileSync(resolve(directory, filename)));
}

const sourcePaths = execFileSync(
  'git',
  ['ls-files', '--cached', '--others', '--exclude-standard', 'src', 'src/vfx/particles/index', 'src/tilemap/index'],
  { cwd: projectRoot, encoding: 'utf8' },
)
  .trim()
  .split('\n')
  .sort();
const hash = createHash('sha256');

for (const path of sourcePaths) {
  hash.update(path).update(readFileSync(resolve(projectRoot, path)));
}

mkdirSync(output, { recursive: true });
const server = await createServer({
  configFile: false,
  appType: 'custom',
  root: projectRoot,
  plugins: [
    createShaderPlugin(),
    {
      name: 'graphics-evidence-page',
      configureServer(vite) {
        // Register before Vite's internal middleware, including HTML fallbacks.
        vite.middlewares.use('/graphics-evidence.html', (_request, response) => {
          response.setHeader('content-type', 'text/html');
          response.end(
            `<html><head><title>Native offscreen Graphics evidence</title><link rel="icon" href="data:,"><style>body{margin:0;background:#f5f6ef}canvas{display:block}</style></head><body><script>globalThis.__DEV__=true;globalThis.__VERSION__='qualification';globalThis.__REVISION__='qualification';</script><script type="module" src="/@fs/${directory}/scene.ts"></script></body></html>`,
          );
        });
      },
    },
  ],
  optimizeDeps: { noDiscovery: true, include: [] },
  // The comparison arm can be a pre-consolidation checkout. Always use its own materializer.
  resolve: {
    alias: [
      {
        find: /^#core\/extensions\/materialize$/,
        replacement: resolve(
          projectRoot,
          existsSync(resolve(projectRoot, 'src/core/extensions/materialize.ts'))
            ? 'src/core/extensions/materialize.ts'
            : 'src/extensions/materialize.ts',
        ),
      },
      { find: /^#(.*)$/, replacement: `${projectRoot}/src/$1` },
    ],
  },
  define: { __DEV__: 'true', __VERSION__: '"qualification"', __REVISION__: '"qualification"' },
  server: { host: '127.0.0.1', port: 0, hmr: false, fs: { allow: [projectRoot, directory] } },
  logLevel: 'error',
});
await server.listen();
const browser = await chromium.launch(
  automatedBrowserOptions('chromium', {
    headless: true,
    ...(executablePath === '' ? {} : { executablePath }),
    args: [...(backend === 'webgpu' ? CHROMIUM_WEBGPU_ARGS : CHROMIUM_WEBGL2_ARGS)],
  }),
);
const page = await browser.newPage({ viewport: { width: 768, height: 432 }, deviceScaleFactor: 1 });
const errors: string[] = [];

const reportError = (error: string): void => {
  errors.push(error);
  console.error(`[graphics-visual] ${error}`);
};

page.on('pageerror', error => reportError(`Page error: ${error.message}`));
page.on('crash', () => reportError('Browser page crashed.'));
page.on('requestfailed', request => reportError(`Request failed: ${request.method()} ${request.url()} (${request.failure()?.errorText})`));
page.on('response', response => {
  if (response.status() >= 400 && !response.url().endsWith('/favicon.ico')) {
    reportError(`HTTP ${response.status()}: ${response.url()}`);
  }
});
page.on('console', message => {
  if (message.type() === 'error') {
    reportError(`Browser console: ${message.text()}`);
  }
});
const captures: unknown[] = [];

try {
  const response = await page.goto(`${server.resolvedUrls!.local[0]}graphics-evidence.html?backend=${backend}`);

  if (response?.ok() !== true) {
    throw new Error(`Evidence page returned HTTP ${response?.status() ?? 'no response'}.`);
  }

  await page.waitForFunction(() => window.graphicsVisual !== undefined);

  for (const dpr of [1, 2]) {
    for (const samples of [1, 4]) {
      const options = { zoom: 1, dpr, samples, offset: 0.25 };
      const { png, ...record } = await page.evaluate(options => window.graphicsVisual.render(options), options);
      const filename = `quality-dpr${dpr}-samples${samples}.png`;
      writeFileSync(resolve(output, filename), Buffer.from(png, 'base64'));
      captures.push({ filename, ...record });
    }
  }

  if (args.includes('--motion')) {
    const frames = 48;

    for (let frame = 0; frame < frames; frame++) {
      const options = { zoom: 0.6 + 0.4 * (1 - Math.cos((frame * Math.PI * 2) / (frames - 1))), dpr: 1, samples: 1, offset: frame / 16 };
      const { png, ...record } = await page.evaluate(options => window.graphicsVisual.render(options), options);
      const filename = `zoom-${String(frame).padStart(3, '0')}.png`;
      writeFileSync(resolve(output, filename), Buffer.from(png, 'base64'));
      captures.push({ filename, frame, ...record });
    }

    execFileSync(
      'ffmpeg',
      [
        '-hide_banner',
        '-loglevel',
        'error',
        '-y',
        '-framerate',
        '12',
        '-i',
        'zoom-%03d.png',
        '-c:v',
        'libvpx-vp9',
        '-lossless',
        '1',
        '-pix_fmt',
        'yuv420p',
        'zoom.webm',
      ],
      { cwd: output, timeout: 60_000 },
    );
  }

  if (errors.length > 0) {
    throw new Error(errors.join('\n'));
  }
} catch (error) {
  reportError(error instanceof Error ? error.message : String(error));

  throw error;
} finally {
  writeFileSync(
    resolve(output, 'capture.json'),
    `${JSON.stringify(
      {
        sourceHead: execFileSync('git', ['rev-parse', 'HEAD'], { cwd: projectRoot, encoding: 'utf8' }).trim(),
        sourceTreeSha256: hash.digest('hex'),
        harnessSha256: harnessHash.digest('hex'),
        browser: browser.version(),
        browserExecutable: executablePath || 'Playwright default',
        browserArguments: backend === 'webgpu' ? CHROMIUM_WEBGPU_ARGS : CHROMIUM_WEBGL2_ARGS,
        scope: 'Native offscreen RenderTexture pixels, displayed without resampling in PNG. Does not verify canvas presentation.',
        resolution: 'DPR options multiply the offscreen target resolution; the browser display scale factor stays at 1.',
        motion: 'Deterministic authored scale and subpixel offsets, encoded at 12 fps; not measured runtime frame pacing.',
        labels: [
          'Circle: radius 6 local units at 8×',
          'Ellipse: radii 8 × 3.5 local units at 8×',
          'Rounded rectangle: 14 × 9 local units, radius 1.2, at 8×',
          'Tiny circle: radius 0.005 local units at 10,000×',
          'Arc: radius 6 local units at 8×',
          'Cubic stroke at 10×',
          'Quadratic stroke at 10×',
          'Straight strokes: 1.25 logical pixels',
        ],
        errors,
        captures,
      },
      null,
      2,
    )}\n`,
  );
  await browser.close();
  await server.close();
}
