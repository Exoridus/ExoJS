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
const output = resolve(flag('out', '.workspace/visual-review/current/graphics-strokes'));
const backend = flag('backend', 'webgl2');
const executablePath = flag('chromium', process.env['EXOJS_CHROMIUM_BINARY'] ?? '');
const headless = !args.includes('--headed');
const directory = dirname(fileURLToPath(import.meta.url));

const hashHarness = (): string => {
  const hash = createHash('sha256');

  for (const filename of ['capture.ts', 'scene.ts']) {
    hash.update(filename).update(readFileSync(resolve(directory, filename)));
  }

  return hash.digest('hex');
};

const hashSources = (): string => {
  const paths = execFileSync(
    'git',
    ['ls-files', '--cached', '--others', '--exclude-standard', 'src', 'src/vfx/particles/index', 'src/tilemap/index'],
    { cwd: projectRoot, encoding: 'utf8' },
  )
    .trim()
    .split('\n')
    .sort();
  const hash = createHash('sha256');

  for (const path of paths) {
    hash.update(path).update(readFileSync(resolve(projectRoot, path)));
  }

  return hash.digest('hex');
};

const sourceHead = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: projectRoot, encoding: 'utf8' }).trim();
const sourceHash = hashSources();
const harnessHash = hashHarness();

mkdirSync(output, { recursive: true });
const server = await createServer({
  configFile: false,
  appType: 'custom',
  root: projectRoot,
  plugins: [
    createShaderPlugin(),
    {
      name: 'stroke-evidence-page',
      configureServer(vite) {
        // Register before Vite's internal middleware, including HTML fallbacks.
        vite.middlewares.use('/stroke-evidence.html', (_request, response) => {
          response.setHeader('content-type', 'text/html');
          response.end(
            `<html><head><title>Native Graphics stroke evidence</title><link rel="icon" href="data:,"><style>body{margin:0;background:#f5f6ef}canvas{display:block}</style></head><body><script>globalThis.__DEV__=true;globalThis.__VERSION__='qualification';globalThis.__REVISION__='qualification';</script><script type="module" src="/@fs/${directory}/scene.ts"></script></body></html>`,
          );
        });
      },
    },
  ],
  cacheDir: resolve(output, 'vite-cache'),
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
    headless,
    ...(executablePath === '' ? {} : { executablePath }),
    args: [...(backend === 'webgpu' ? CHROMIUM_WEBGPU_ARGS : CHROMIUM_WEBGL2_ARGS)],
  }),
);
const page = await browser.newPage({ viewport: { width: 768, height: 432 }, deviceScaleFactor: 1 });
const errors: string[] = [];

const reportError = (error: string): void => {
  errors.push(error);
  console.error(`[graphics-strokes] ${error}`);
};

page.on('pageerror', error => reportError(`Page error: ${error.message}`));
page.on('crash', () => reportError('Browser page crashed.'));
page.on('requestfailed', request => reportError(`Request failed: ${request.method()} ${request.url()} (${request.failure()?.errorText})`));
page.on('response', response => {
  if (response.status() >= 400) {
    reportError(`HTTP ${response.status()}: ${response.url()}`);
  }
});
page.on('console', message => {
  if (message.type() === 'error') {
    reportError(`Browser console: ${message.text()} (${message.location().url})`);
  }
});
const captures: unknown[] = [];
let completed = false;

try {
  const response = await page.goto(`${server.resolvedUrls!.local[0]}stroke-evidence.html?backend=${backend}`);

  if (response?.ok() !== true) {
    throw new Error(`Evidence page returned HTTP ${response?.status() ?? 'no response'}.`);
  }

  await page.waitForFunction(() => window.graphicsStrokes !== undefined);

  const stills = [
    ...(['styles', 'dashes', 'widths', 'grid'] as const).flatMap(scenario =>
      [1, 2].flatMap(density => [1, 4].map(samples => ({ scenario, density, samples, zoom: 1, frame: 45 }))),
    ),
    ...(['local', 'screen', 'minimum'] as const).flatMap(policy =>
      [1, 2].flatMap(density =>
        [1, 4].map(samples => ({ scenario: 'contours' as const, policy, density, samples, zoom: 0.75, frame: 45 })),
      ),
    ),
    ...(['local', 'screen', 'minimum'] as const).flatMap(policy =>
      [1, 2].flatMap(density => [1, 4].map(samples => ({ scenario: 'opacity' as const, policy, density, samples, zoom: 0.8, frame: 45 }))),
    ),
    ...[0.0001, 0.1, 10, 10_000].flatMap(zoom =>
      (['widths', 'grid'] as const).map(scenario => ({ scenario, density: 1, samples: 1, zoom, frame: 45 })),
    ),
  ];

  for (const options of stills) {
    const { png, ...record } = await page.evaluate(options => window.graphicsStrokes.render(options), options);
    const policy = 'policy' in options ? `-${options.policy}` : '';
    const filename = `${options.scenario}${policy}-zoom${options.zoom}-density${options.density}-samples${options.samples}.png`;
    writeFileSync(resolve(output, filename), Buffer.from(png, 'base64'));
    captures.push({ filename, ...record });
  }

  if (args.includes('--motion')) {
    for (const scenario of ['dashes', 'widths', 'grid', 'opacity'] as const) {
      for (let frame = 0; frame < 48; frame++) {
        const options = {
          scenario,
          zoom:
            scenario === 'dashes'
              ? 1
              : scenario === 'opacity'
                ? 0.7 + 0.3 * Math.sin((frame / 47) * Math.PI * 2)
                : 10 ** (-3 + (frame / 47) * 6),
          frame: Math.round((frame / 47) * 360),
          density: 1,
          samples: 4,
        };
        const { png, ...record } = await page.evaluate(options => window.graphicsStrokes.render(options), options);
        const filename = `${scenario}-motion-${String(frame).padStart(3, '0')}.png`;
        writeFileSync(resolve(output, filename), Buffer.from(png, 'base64'));
        captures.push({ filename, sequenceFrame: frame, ...record });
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
          `${scenario}-motion-%03d.png`,
          '-c:v',
          'libvpx-vp9',
          '-lossless',
          '1',
          '-pix_fmt',
          'yuv420p',
          `${scenario}.webm`,
        ],
        { cwd: output, timeout: 60_000 },
      );
    }
  }

  if (errors.length > 0) {
    throw new Error(errors.join('\n'));
  }

  completed = true;
} catch (error) {
  reportError(error instanceof Error ? error.message : String(error));

  throw error;
} finally {
  const finalSourceHash = hashSources();
  const finalHarnessHash = hashHarness();
  const finalSourceHead = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: projectRoot, encoding: 'utf8' }).trim();

  if (sourceHash !== finalSourceHash || sourceHead !== finalSourceHead || harnessHash !== finalHarnessHash) {
    reportError('Source or harness changed during capture; this evidence is invalid.');
    process.exitCode = 1;
  }

  writeFileSync(
    resolve(output, 'capture.json'),
    `${JSON.stringify(
      {
        completed: completed && errors.length === 0,
        sourceHead,
        finalSourceHead,
        sourceTreeSha256: sourceHash,
        finalSourceTreeSha256: finalSourceHash,
        sourceStable: sourceHash === finalSourceHash && sourceHead === finalSourceHead,
        harnessSha256: harnessHash,
        finalHarnessSha256: finalHarnessHash,
        harnessStable: harnessHash === finalHarnessHash,
        browser: browser.version(),
        browserExecutable: executablePath || 'Playwright default',
        browserArguments: backend === 'webgpu' ? CHROMIUM_WEBGPU_ARGS : CHROMIUM_WEBGL2_ARGS,
        headless,
        scope: 'Native offscreen RenderTexture pixels, displayed without resampling in PNG. Does not verify canvas presentation.',
        resolution:
          'Density multiplies target dimensions while its view stays 768 x 432. Explicit RenderTexture screen units are target texels; root DPR is a separate browser-suite contract.',
        motion: 'Deterministic authored frames and logarithmic zoom, encoded at 12 fps; not measured runtime frame pacing.',
        coverage:
          'Straight line coverage is analytic. General joins, dashes and closed outlines use native tessellation and effective MSAA; these captures do not claim every contour is analytic.',
        baseline: 'A source without strokeOptions remains a valid legacy comparator; every record states strokeOptionsSupported.',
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
