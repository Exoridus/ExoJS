/// <reference lib="dom" />
/// <reference types="@webgpu/types" />

/** Record the authored native examples without changing their simulation or rendering. */
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { join, resolve } from 'node:path';
import { parseArgs } from 'node:util';

import type { Application } from '@codexo/exojs';
import { createBuildDefinesFromRepo } from '@codexo/exojs-config/build-defines';
import { buildSync } from 'esbuild';
import { chromium } from 'playwright';

import { coreSourceRoots, hashSourceTree } from '../../source-hash.ts';
import { getVfxLaunchArgs } from '../vfx-performance-report.ts';
import { recordNativeMotion } from './capture-motion.ts';

interface CaptureWindow extends Window {
  __CAPTURE_APP__: Application;
  __CAPTURE_ERRORS__: string[];
  __CAPTURE_FAILURE__?: string;
}

const root = resolve(import.meta.dirname, '../../..');
const examples = ['spatial-stellar-morph', 'spatial-arcane-arena', 'spatial-inferno'] as const;
const { values } = parseArgs({
  options: {
    examples: { type: 'string', default: examples.join(',') },
    backends: { type: 'string', default: 'webgl2,webgpu' },
    output: { type: 'string' },
    'executable-path': { type: 'string' },
    seconds: { type: 'string', default: '8' },
    software: { type: 'boolean', default: false },
    'software-vulkan': { type: 'boolean', default: false },
    source: { type: 'boolean', default: false },
    headless: { type: 'boolean', default: false },
  },
});
const selected = values.examples.split(',');
const backends = values.backends.split(',') as Array<'webgl2' | 'webgpu'>;
assert(
  selected.every(example => examples.some(allowed => allowed === example)),
  'Unknown native spatial VFX example.',
);
assert(
  backends.every(backend => backend === 'webgl2' || backend === 'webgpu'),
  'Unknown native backend.',
);
assert(
  values.software || (!values.source && !values['software-vulkan']),
  'Source/software-Vulkan options require explicit software diagnostics.',
);
const seconds = Number(values.seconds);
assert(Number.isFinite(seconds) && seconds >= 4 && seconds <= 60, 'Recording duration must be 4..60 seconds.');
const directory = resolve(
  values.output ?? join(root, '.workspace/visual-review/current/spatial-vfx', new Date().toISOString().replaceAll(/[:.]/g, '-')),
);
assert(!existsSync(directory), 'Capture output exists; preserve every attempt.');
mkdirSync(directory, { recursive: true });
const hash = (value: Uint8Array | string): string => createHash('sha256').update(value).digest('hex');
const message = (error: unknown): string => (error instanceof Error ? `${error.name}: ${error.message}` : String(error));
mkdirSync(join(directory, 'capture-tools'));
const captureSources = ['capture.ts', 'capture-motion.ts'].map(file => {
  const bytes = readFileSync(join(import.meta.dirname, file));
  const archivedFile = `capture-tools/${file}`;
  writeFileSync(join(directory, archivedFile), bytes);

  return { file, archivedFile, sha256: hash(bytes) };
});
const bundles = new Map<string, Uint8Array>();
const captures: Array<Record<string, unknown>> = [];
const report: Record<string, unknown> = {
  schema: 1,
  status: 'preparing',
  startedAt: new Date().toISOString(),
  options: values,
  sourceHead: execFileSync('git', ['rev-parse', 'HEAD'], { cwd: root, encoding: 'utf8' }).trim(),
  sourceStatus: execFileSync('git', ['status', '--porcelain=v1'], { cwd: root, encoding: 'utf8' }).trim(),
  sourceHash: hashSourceTree(coreSourceRoots(root)),
  sourceMode: values.source,
  captureSources,
  classification: values.software ? 'software-diagnostic-native-visuals' : 'native-visuals-adapter-recorded',
  visualAcceptance: 'pending',
  physicalGpuThroughputQualified: false,
  motionContract: 'Observed native wall-clock motion; no deterministic frame claim or externally generated imagery.',
  captures,
};
const save = (): void => writeFileSync(join(directory, 'report.json'), JSON.stringify(report, null, 2));

const source = values.source;
const alias: Record<string, string> = {
  '@codexo/exojs': join(root, source ? 'src/index.ts' : 'dist/esm/index.js'),
  '@codexo/exojs/renderer-sdk': join(root, source ? 'src/renderer-sdk.ts' : 'dist/esm/renderer-sdk.js'),
  '@examples/runtime': join(root, 'examples/shared/runtime.ts'),
  '@examples/spatial-showcase': join(root, 'examples/shared/spatial-showcase.ts'),
};

for (const name of ['particles', 'spatial', 'vfx', 'physics', 'lighting']) {
  alias[`@codexo/exojs/${name}`] = join(root, source ? `packages/exojs-${name}/src/index.ts` : `dist/esm/${name}/index.js`);
}

if (!source) {
  execFileSync(process.execPath, ['--import', 'tsx', 'scripts/check-dist-fresh.ts'], { cwd: root, stdio: 'pipe' });
}

const compiled: Array<Record<string, unknown>> = [];

for (const example of selected) {
  const entry = join(root, 'examples/vfx', `${example}.ts`);
  const built = buildSync({
    absWorkingDir: root,
    entryPoints: [entry],
    outfile: join(directory, `${example}.js`),
    bundle: true,
    minify: true,
    format: 'esm',
    platform: 'browser',
    target: 'es2022',
    write: false,
    metafile: true,
    sourcemap: 'external',
    alias,
    conditions: source
      ? ['@codexo/exojs-source', '@codexo/exojs-spatial-source', '@codexo/exojs-particles-source', '@codexo/exojs-vfx-source']
      : [],
    define: createBuildDefinesFromRepo({ mode: 'production', packageDir: root, cwd: root }),
    loader: { '.vert': 'text', '.frag': 'text', '.wgsl': 'text' },
    logLevel: 'silent',
  });

  for (const file of built.outputFiles) {
    writeFileSync(file.path, file.contents);

    if (file.path.endsWith(`${example}.js`)) {
      bundles.set(`/${example}.js`, file.contents);
    }
  }

  writeFileSync(join(directory, `${example}.metafile.json`), JSON.stringify(built.metafile, null, 2));
  const bundle = bundles.get(`/${example}.js`);
  assert(bundle !== undefined);
  compiled.push({
    example,
    sourceSha256: hash(readFileSync(entry)),
    servedBundleSha256: hash(bundle),
    bytes: bundle.byteLength,
    inputs: Object.keys(built.metafile.inputs).map(path => ({ path, sha256: hash(readFileSync(resolve(root, path))) })),
  });
}

report['compiled'] = compiled;
const server = createServer((request, response) => {
  const url = new URL(request.url ?? '/', 'http://localhost');
  const bundle = bundles.get(url.pathname);

  if (bundle !== undefined) {
    response.writeHead(200, { 'content-type': 'text/javascript', 'cache-control': 'no-store' });
    response.end(bundle);
  } else if (url.pathname === '/' && selected.includes(url.searchParams.get('example') ?? '')) {
    const script = `/${url.searchParams.get('example')}.js`;
    response.writeHead(200, { 'content-type': 'text/html', 'cache-control': 'no-store' });
    response.end(
      `<!doctype html><meta charset="utf-8"><style>html,body{margin:0;width:100%;height:100%;overflow:hidden;background:#050a12}canvas{display:block}</style><script type="module">import{app}from${JSON.stringify(script)};window.__CAPTURE_APP__=app;window.__CAPTURE_ERRORS__=[];app.onError.add(error=>window.__CAPTURE_ERRORS__.push(String(error)));</script>`,
    );
  } else if (url.pathname === '/favicon.ico') {
    response.writeHead(204).end();
  } else {
    response.writeHead(404);
    response.end();
  }
});

try {
  await new Promise<void>((ready, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', ready);
  });
  const address = server.address();
  assert(address !== null && typeof address !== 'string');
  report['status'] = 'capturing';
  save();

  for (const backend of backends) {
    const args = [
      ...new Set([
        ...getVfxLaunchArgs(backend, values.software, values['software-vulkan']),
        ...(values.software ? ['--use-angle=swiftshader', '--enable-unsafe-swiftshader'] : []),
      ]),
    ];

    for (const example of selected) {
      const browser = await chromium.launch({
        headless: values.software || values.headless,
        args,
        ...(values['executable-path'] === undefined ? { channel: 'chromium' } : { executablePath: values['executable-path'] }),
      });

      try {
        const id = `${example}-${backend}`;
        const errors: string[] = [];
        const result: Record<string, unknown> = {
          example,
          backend,
          browser: browser.version(),
          args,
          errors,
          status: 'capturing',
          visualAcceptance: 'pending',
        };
        captures.push(result);
        save();
        console.log(`Capturing ${id}`);
        const context = await browser.newContext({ viewport: { width: 1280, height: 720 }, deviceScaleFactor: 1 });
        const page = await context.newPage();
        await page.addInitScript(() => {
          window.addEventListener('error', event => {
            (window as unknown as CaptureWindow).__CAPTURE_FAILURE__ = event.message;
          });
          window.addEventListener('unhandledrejection', event => {
            (window as unknown as CaptureWindow).__CAPTURE_FAILURE__ = String(event.reason);
          });
        });
        page.on('pageerror', error => errors.push(message(error)));
        page.on('console', event => {
          if (event.type() === 'error') {
            const { url } = event.location();
            const detail = event.text();
            errors.push(url ? `${url}: ${detail}` : detail);
          }
        });

        try {
          await page.goto(`http://127.0.0.1:${address.port}/?example=${example}&backend=${backend}`, {
            waitUntil: 'domcontentloaded',
            timeout: 180000,
          });
          await page.waitForFunction(
            () =>
              (window as unknown as CaptureWindow).__CAPTURE_APP__ !== undefined ||
              (window as unknown as CaptureWindow).__CAPTURE_FAILURE__ !== undefined,
            undefined,
            {
              timeout: 180000,
            },
          );
          const initializationFailure = await page.evaluate(() => (window as unknown as CaptureWindow).__CAPTURE_FAILURE__);
          assert(initializationFailure === undefined, initializationFailure);
          result['renderer'] = await page.evaluate(() => (window as unknown as CaptureWindow).__EXAMPLE_RENDERER_STATUS__);
          result['adapter'] = await page.evaluate(() => {
            const backend = (window as unknown as CaptureWindow).__CAPTURE_APP__.backend;

            if (backend.backendType === 'webgpu') {
              const info = (backend as unknown as { device: GPUDevice }).device.adapterInfo;

              return {
                backend: 'webgpu',
                vendor: info.vendor,
                architecture: info.architecture,
                device: info.device,
                renderer: info.description,
              };
            }

            const gl = (backend as unknown as { context: WebGL2RenderingContext }).context;
            const extension = gl.getExtension('WEBGL_debug_renderer_info');

            return {
              backend: 'webgl2',
              vendor: extension === null ? '' : String(gl.getParameter(extension.UNMASKED_VENDOR_WEBGL)),
              renderer: extension === null ? '' : String(gl.getParameter(extension.UNMASKED_RENDERER_WEBGL)),
            };
          });
          const canvas = page.locator('canvas').first();
          await page.waitForTimeout(1800);
          await canvas.screenshot({ path: join(directory, `${id}-initial.png`), timeout: 180000 });
          const recording = await recordNativeMotion(page, directory, id, seconds, async () => {
            await page.waitForTimeout(seconds * 500);
            await page.keyboard.press(example === 'spatial-stellar-morph' ? 'r' : example === 'spatial-arcane-arena' ? 'e' : 'f');
            await page.mouse.move(1010, 340);
            await page.mouse.down({ button: 'right' });
            await page.mouse.move(925, 365, { steps: 6 });
            await page.mouse.up({ button: 'right' });
          });
          const video = readFileSync(join(directory, `${id}.webm`));
          result['video'] = { file: `${id}.webm`, bytes: video.byteLength, sha256: hash(video), ...recording };
          await canvas.screenshot({ path: join(directory, `${id}-interactive.png`), timeout: 180000 });
          result['final'] = await page.evaluate(() => {
            const host = window as unknown as CaptureWindow;

            return {
              renderer: host.__EXAMPLE_RENDERER_STATUS__,
              errors: host.__CAPTURE_ERRORS__,
              frame: host.__CAPTURE_APP__.backend.stats.frame,
            };
          });
          const final = result['final'] as { renderer: { phase: string; actual: string | null }; errors: string[] };
          assert(final.renderer.phase === 'active' && final.renderer.actual === backend, 'Requested backend is not active after capture.');
          assert(final.errors.length === 0 && errors.length === 0, `Native errors: ${[...errors, ...final.errors].join('; ')}`);
          result['stills'] = [`${id}-initial.png`, `${id}-interactive.png`].map(file => ({
            file,
            sha256: hash(readFileSync(join(directory, file))),
          }));
          const media = JSON.parse(
            execFileSync(
              'ffprobe',
              [
                '-v',
                'error',
                '-count_frames',
                '-show_entries',
                'format=duration:stream=codec_name,width,height,nb_read_frames',
                '-of',
                'json',
                join(directory, `${id}.webm`),
              ],
              { encoding: 'utf8' },
            ),
          ) as {
            streams: Array<{ codec_name: string; width: number; height: number; nb_read_frames: string }>;
            format: { duration: string };
          };
          result['mediaValidation'] = media;
          assert(media.streams.length === 1, 'Expected one native video stream.');
          const videoStream = media.streams[0];
          assert(
            videoStream?.codec_name === 'vp8' && videoStream.width === 1280 && videoStream.height === 720,
            'Native capture codec or dimensions do not match the canvas.',
          );
          assert(Number(videoStream.nb_read_frames) >= 2, 'Native recording contains fewer than two decoded frames.');
          assert(Number(media.format.duration) >= seconds * 0.5, 'Native recording is shorter than half the requested duration.');
          result['status'] = 'captured';
        } catch (error) {
          result['status'] = 'failed';
          result['failure'] = message(error);

          try {
            await page.screenshot({ path: join(directory, `${id}-failure.png`), timeout: 5000 });
          } catch {
            /* Preserve all earlier evidence if the page is lost. */
          }
        } finally {
          try {
            await page.evaluate(async () => {
              await (window as unknown as CaptureWindow).__CAPTURE_APP__?.destroy();
            });
          } catch (error) {
            errors.push(`Teardown: ${message(error)}`);
            result['status'] = 'failed';
          }

          await context.close();
          save();
          console.log(`${String(result['status'])}: ${id}`);
        }
      } finally {
        await browser.close();
      }
    }
  }

  report['status'] = captures.every(capture => capture['status'] === 'captured') ? 'captured' : 'failed';
} catch (error) {
  report['status'] = 'failed';
  report['failure'] = message(error);
} finally {
  report['finishedAt'] = new Date().toISOString();
  report['sourceHashAfterRun'] = hashSourceTree(coreSourceRoots(root));
  report['sourceChangedDuringRun'] = report['sourceHashAfterRun'] !== report['sourceHash'];
  save();
  server.close();
  console.log(`Evidence: ${directory}`);

  if (report['status'] !== 'captured') {
    process.exitCode = 1;
  }
}
