/** Capture the authored native Playground scenarios with exact source and served-resource identities. */
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { createWriteStream } from 'node:fs';
import { mkdir, mkdtemp, readFile, writeFile } from 'node:fs/promises';
import { join, relative, resolve, sep } from 'node:path';
import { parseArgs } from 'node:util';

import { type Browser, chromium, type Frame, type Page, type Response } from 'playwright';

import { getGalleryRuntimeFingerprint } from '../../../site/scripts/gallery-runtime-fingerprint.ts';
import { automatedBrowserOptions, browserProfile } from '../../ci/browser-profiles.ts';
import { computeContentHash, hashTreeFiles, type SiteBuildFileEntry } from '../../pages/site-manifest.ts';
import { coreSourceRoots, hashSourceTree, readSourceStamp } from '../../source-hash.ts';
import { transpileExampleSource } from '../../transpile-examples.ts';

type Backend = 'webgl2' | 'webgpu';

interface RendererStatus {
  phase: string;
  actual?: Backend;
  requested?: string;
  reason?: string | null;
}

interface Recording {
  recorder: MediaRecorder;
  stream: MediaStream;
  chunks: Blob[];
}

type PreviewGlobal = typeof globalThis & {
  __EXAMPLE_RENDERER_STATUS__?: RendererStatus;
  __foundationRecording?: Recording;
};

interface CaptureResult {
  example: string;
  requestedBackend: Backend;
  browserVersion?: string;
  launch: Record<string, unknown>;
  sourceSha256?: string;
  servedExampleSha256?: string;
  captures: Array<{ name: string; time: string; canvas: unknown }>;
  errors: Array<{ kind: string; message: string }>;
  resources: SiteBuildFileEntry[];
  renderer?: RendererStatus;
  adapter?: unknown;
  video?: string;
  captureCompleted: boolean;
  visualAcceptance: 'pending';
  failure?: string;
}

const EXAMPLES = [
  'scene-graph/transform-bounds-lab',
  'showcase/orbital-survey',
  'scene-graph/character-workshop',
  'scene-graph/retained-container',
] as const;

// A named diagnostic override, never substituted silently for the canonical profile.
const VULKAN_SWIFTSHADER_ARGS = [
  '--enable-webgl',
  '--enable-unsafe-webgpu',
  '--ignore-gpu-blocklist',
  '--enable-features=Vulkan',
  '--use-vulkan=swiftshader',
  '--use-angle=swiftshader',
  '--enable-unsafe-swiftshader',
  '--disable-vulkan-surface',
];

const { values } = parseArgs({
  options: {
    output: { type: 'string', default: '.workspace/visual-review/current/scene-foundation' },
    backends: { type: 'string', default: 'webgl2,webgpu' },
    examples: { type: 'string', default: EXAMPLES.join(',') },
    executable: { type: 'string' },
    'gpu-profile': { type: 'string', default: 'canonical' },
    port: { type: 'string', default: '4321' },
    headed: { type: 'boolean', default: false },
    help: { type: 'boolean', default: false },
  },
});

if (values.help) {
  console.log('Capture native Playground PNG/WebM: --backends webgl2,webgpu --examples category/slug,...');
  console.log(
    'Requires fresh Core build and site vendor/examples sync. Optional --executable PATH --gpu-profile vulkan-swiftshader is diagnostic.',
  );
  process.exit(0);
}

const root = resolve(import.meta.dirname, '../../..');
const backends = values.backends.split(',');
assert(backends.length > 0 && backends.every(value => value === 'webgl2' || value === 'webgpu'), 'Unknown backend.');
const examples = values.examples.split(',');
assert(examples.length > 0 && examples.every(value => EXAMPLES.some(example => example === value)), 'Unknown foundation example.');
assert(['canonical', 'vulkan-swiftshader'].includes(values['gpu-profile']), 'Unknown GPU profile.');
const port = Number(values.port);
assert(Number.isInteger(port) && port > 0 && port <= 65535, 'Invalid server port.');
const output = resolve(root, values.output);
assert(output.startsWith(resolve(root, '.workspace') + sep), 'Keep captures below .workspace.');
await mkdir(output, { recursive: true });
const directory = await mkdtemp(join(output, 'run-'));
const base = `http://127.0.0.1:${port}/ExoJS/next`;
const hash = (data: Uint8Array | string): string => createHash('sha256').update(data).digest('hex');
const delay = (ms: number): Promise<void> => new Promise(resolveDelay => setTimeout(resolveDelay, ms));

const bounded = async <T>(job: Promise<T>, ms: number, label: string): Promise<T> => {
  let timer: ReturnType<typeof setTimeout> | undefined;

  try {
    return await Promise.race([
      job,
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error(`${label} exceeded ${ms} ms.`)), ms);
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
};

const relativeOutput = (file: string): string => relative(directory, file).split(sep).join('/');
const results: CaptureResult[] = [];
const report = {
  schema: 1,
  scope:
    'Actual native Playground and native UI interactions. Observed wall-clock motion; no deterministic frame or physical-GPU performance claim.',
  visualAcceptance: 'pending',
  sourceHead: execFileSync('git', ['rev-parse', 'HEAD'], { cwd: root, encoding: 'utf8' }).trim(),
  sourceStatus: execFileSync('git', ['status', '--porcelain'], { cwd: root, encoding: 'utf8' }).trim(),
  runtimeFingerprint: getGalleryRuntimeFingerprint(root),
  sourceHash: hashSourceTree(coreSourceRoots(root)),
  builtSourceHash: readSourceStamp(join(root, 'dist')),
  engineBundleSha256: '',
  servedRuntimeHash: '',
  harnessSha256: hash(await readFile(new URL(import.meta.url))),
  browserExecutable: values.executable ?? 'Playwright canonical Chromium',
  gpuProfile: values['gpu-profile'],
  startedAt: new Date().toISOString(),
  finishedAt: '',
  completed: false,
  failures: [] as string[],
  results,
};

const save = async (): Promise<void> => {
  await writeFile(join(directory, 'summary.json'), `${JSON.stringify(report, null, 2)}\n`);
};

const serverLog = createWriteStream(join(directory, 'server.log'));
let server: ReturnType<typeof spawn> | undefined;
let serverError: Error | undefined;

const capture = async (page: Page, result: CaptureResult, directory: string): Promise<void> => {
  await page.goto(`${base}/playground/?version=current&example=${encodeURIComponent(result.example)}`, {
    waitUntil: 'domcontentloaded',
    timeout: 60000,
  });
  await page.getByRole('button', { name: 'Expand preview', exact: true }).click();
  const mountDeadline = Date.now() + 60000;
  let frame: Frame | undefined;

  while (true) {
    frame = page.frames().find(candidate => candidate.url().includes('preview.html'));

    if (frame) {
      try {
        const status = await frame.evaluate(() => (globalThis as PreviewGlobal).__EXAMPLE_RENDERER_STATUS__ ?? null);

        if (status?.phase === 'active') {
          assert.equal(status.actual, result.requestedBackend, 'The active backend differs from the requested backend.');
          result.renderer = status;
          break;
        }

        if (status?.phase === 'failed') {
          throw new Error(`Example initialization failed: ${JSON.stringify(status)}`);
        }
      } catch (error) {
        if (!String(error).includes('Execution context was destroyed')) {
          throw error;
        }
      }
    }

    if (Date.now() > mountDeadline) {
      throw new Error(`No active example renderer. Errors: ${JSON.stringify(result.errors)}`);
    }

    await delay(200);
  }

  result.adapter = await frame.evaluate(backend => {
    const nativeCanvas = document.querySelector('canvas');

    if (!nativeCanvas) {
      throw new Error('No native canvas for renderer identity.');
    }

    if (backend === 'webgpu') {
      const context = nativeCanvas.getContext('webgpu');
      const device = typeof context?.getConfiguration === 'function' ? context.getConfiguration()?.device : undefined;
      const info = device?.adapterInfo;

      return info
        ? {
            source: 'configured-canvas-device',
            vendor: info.vendor,
            architecture: info.architecture,
            device: info.device,
            description: info.description,
            fallback: info.isFallbackAdapter,
          }
        : { source: 'configured-canvas-device', unavailable: true };
    }

    const gl = nativeCanvas.getContext('webgl2');
    const extension = gl?.getExtension('WEBGL_debug_renderer_info');

    return extension && gl
      ? {
          source: 'rendering-canvas-context',
          vendor: gl.getParameter(extension.UNMASKED_VENDOR_WEBGL),
          description: gl.getParameter(extension.UNMASKED_RENDERER_WEBGL),
        }
      : { source: 'rendering-canvas-context', unavailable: true };
  }, result.requestedBackend);
  const canvas = frame.locator('canvas').first();
  await canvas.waitFor();
  await frame.evaluate(() => {
    const nativeCanvas = document.querySelector('canvas');

    if (!nativeCanvas) {
      throw new Error('No native canvas to record.');
    }

    const stream = nativeCanvas.captureStream(24);
    const chunks: Blob[] = [];
    const recorder = new MediaRecorder(stream, { mimeType: 'video/webm;codecs=vp8', videoBitsPerSecond: 2500000 });
    recorder.ondataavailable = event => chunks.push(event.data);
    (globalThis as PreviewGlobal).__foundationRecording = { recorder, stream, chunks };
    recorder.start();
  });

  const shot = async (name: string): Promise<void> => {
    await delay(350);
    const status = await frame.evaluate(() => (globalThis as PreviewGlobal).__EXAMPLE_RENDERER_STATUS__ ?? null);
    assert(
      status?.phase === 'active' && status.actual === result.requestedBackend,
      `Renderer changed at ${name}: ${JSON.stringify(status)}`,
    );
    await page.screenshot({ path: join(directory, `${name}-playground.png`) });
    await canvas.screenshot({ path: join(directory, `${name}-canvas.png`) });
    result.captures.push({ name, time: new Date().toISOString(), canvas: await canvas.boundingBox() });
  };

  const clickDesign = async (x: number, y: number): Promise<void> => {
    const box = await canvas.boundingBox();
    assert(box, 'Native canvas has no presentation bounds.');
    await page.mouse.click(box.x + (x * box.width) / 1280, box.y + (y * box.height) / 720);
    // Native controls apply during the next simulation/input step; the second
    // frame presents that change before another click queries its geometry.
    await frame.evaluate(() => new Promise<void>(resolveFrame => requestAnimationFrame(() => requestAnimationFrame(() => resolveFrame()))));
  };

  await delay(1000);
  await shot('initial');

  if (result.example.endsWith('transform-bounds-lab')) {
    await clickDesign(50, 693);
    await delay(3500);
    await shot('animated-retained');
    await clickDesign(50, 693);
    await clickDesign(165, 693);
    await clickDesign(478, 657);
    await clickDesign(385, 657);
    await clickDesign(784, 657);
    await shot('ordinary-reflected-shear');
    await clickDesign(528, 657);
    await shot('singular');
    await clickDesign(282, 693);
    await clickDesign(420, 313);
    await shot('local-picking-sensor-hidden');
  } else if (result.example.endsWith('orbital-survey')) {
    await clickDesign(700, 50);
    await clickDesign(230, 280);
    await clickDesign(1008, 502);
    await shot('two-views-selected-preview');
    await clickDesign(1162, 502);
    await delay(3500);
    await clickDesign(1162, 502);
    await clickDesign(816, 50);
    await shot('four-views-after-preview-motion');
  } else if (result.example.endsWith('character-workshop')) {
    await delay(2500);
    await clickDesign(317, 584);
    await clickDesign(122, 584);
    await shot('equipment-stowed');
    await clickDesign(540, 584);
    await clickDesign(735, 584);
    await shot('inherited-tint-composite-filter');
    await clickDesign(958, 584);
    await shot('opaque-comparison');
  } else if (result.example.endsWith('retained-container')) {
    await delay(3000);
    await shot('moving-retained-environment');
    await clickDesign(43, 520);
    await clickDesign(43, 574);
    await clickDesign(43, 628);
    await clickDesign(43, 682);
    await delay(1500);
    await shot('sparse-mutations-nested-shadow');
    await clickDesign(43, 466);
    await delay(1500);
    await shot('ordinary-group-comparison');
  }

  const videoBytes = await frame.evaluate(async () => {
    const recording = (globalThis as PreviewGlobal).__foundationRecording;

    if (!recording) {
      throw new Error('Native recording was lost.');
    }

    const { recorder, stream, chunks } = recording;
    await new Promise<void>(resolveStop => {
      recorder.onstop = () => resolveStop();
      recorder.stop();
    });
    stream.getTracks().forEach(track => track.stop());
    delete (globalThis as PreviewGlobal).__foundationRecording;

    return Array.from(new Uint8Array(await new Blob(chunks, { type: 'video/webm' }).arrayBuffer()));
  });
  const videoPath = join(directory, 'native-motion.webm');
  await writeFile(videoPath, Buffer.from(videoBytes));
  result.video = relativeOutput(videoPath);
};

try {
  assert.equal(report.sourceHash, report.builtSourceHash, 'Core dist is stale: rebuild before capture.');
  report.engineBundleSha256 = hash(await readFile(join(root, 'dist/exo.esm.js')));
  const runtimeFiles = hashTreeFiles(join(root, 'dist/esm'), file => !file.endsWith('.js'));
  const servedRuntime = hashTreeFiles(join(root, 'site/public/vendor/exojs/esm'), file => !file.endsWith('.js'));
  assert.equal(computeContentHash(servedRuntime), computeContentHash(runtimeFiles), 'Served Core differs from dist: run vendor:sync.');
  report.servedRuntimeHash = computeContentHash(servedRuntime);
  await writeFile(join(directory, 'runtime-files.json'), `${JSON.stringify(servedRuntime, null, 2)}\n`);

  // The sync joins import lines for the editor; compare canonical executable text,
  // so presentation whitespace cannot hide a stale authored example.
  for (const example of examples) {
    const sourceFile = join(root, 'examples', `${example}.ts`);
    const authored = await readFile(sourceFile, 'utf8');
    const served = await readFile(join(root, 'site/public/examples', `${example}.ts`), 'utf8');
    assert.equal(
      await transpileExampleSource(served, sourceFile),
      await transpileExampleSource(authored, sourceFile),
      `Stale example ${example}: run examples:sync.`,
    );
  }

  await save();
  // One foreground server shares the browser's network namespace and is closed
  // by this process. No validation locks or unrelated servers are removed.
  server = spawn(
    process.execPath,
    [join(root, 'site/node_modules/astro/bin/astro.mjs'), 'dev', '--host', '127.0.0.1', '--port', String(port), '--ignore-lock'],
    {
      cwd: join(root, 'site'),
      env: { ...process.env, EXOJS_SITE_CHANNEL: 'next' },
      stdio: ['ignore', 'pipe', 'pipe'],
    },
  );
  server.on('error', error => {
    serverError = error;
  });
  server.stdout!.pipe(serverLog);
  server.stderr!.pipe(serverLog);
  const readyDeadline = Date.now() + 60000;

  while (true) {
    if (serverError) {
      throw serverError;
    }

    if (server.exitCode !== null) {
      throw new Error(`Astro exited with ${server.exitCode}.`);
    }

    try {
      if ((await fetch(`${base}/preview.html`, { signal: AbortSignal.timeout(2000) })).ok) {
        break;
      }
    } catch {
      /* Wait for the owned server's first response. */
    }

    if (Date.now() > readyDeadline) {
      throw new Error('Astro did not become ready.');
    }

    await delay(250);
  }

  for (const backend of backends as Backend[]) {
    const profile = browserProfile(`chromium-${backend}`, process.env);
    const launch = {
      ...(values.executable ? { executablePath: values.executable } : { channel: profile.launchOptions.channel }),
      headless: values.headed ? false : profile.headless,
      args: [
        ...(backend === 'webgpu' && values['gpu-profile'] === 'vulkan-swiftshader'
          ? VULKAN_SWIFTSHADER_ARGS
          : (profile.launchOptions.args ?? [])),
      ],
    };
    let browser: Browser | undefined;

    try {
      browser = await chromium.launch(automatedBrowserOptions('chromium', launch));

      for (const example of examples) {
        const caseDirectory = join(directory, `${example.replaceAll('/', '-')}-${backend}`);
        await mkdir(caseDirectory, { recursive: true });
        const context = await browser.newContext({ viewport: { width: 1440, height: 1000 }, deviceScaleFactor: 1, colorScheme: 'dark' });

        if (backend === 'webgl2') {
          await context.addInitScript(() => {
            Object.defineProperty(Navigator.prototype, 'gpu', { configurable: true, value: undefined });
          });
        }

        const page = await context.newPage();
        page.setDefaultTimeout(15000);
        const result: CaptureResult = {
          example,
          requestedBackend: backend,
          browserVersion: browser.version(),
          launch,
          sourceSha256: hash(await readFile(join(root, 'examples', `${example}.ts`))),
          servedExampleSha256: hash(await readFile(join(root, 'site/public/examples', `${example}.ts`))),
          captures: [],
          errors: [],
          resources: [],
          captureCompleted: false,
          visualAcceptance: 'pending',
        };
        results.push(result);
        page.on('pageerror', error => result.errors.push({ kind: 'pageerror', message: String(error) }));
        page.on('console', message => {
          if (message.type() === 'error') {
            result.errors.push({ kind: 'console', message: message.text() });
          }
        });
        const resourceJobs: Array<Promise<void>> = [];
        const seen = new Set<string>();

        const recordResponse = async (response: Response): Promise<void> => {
          const url = new URL(response.url());
          const resource = url.pathname.slice('/ExoJS/next/'.length);

          if (
            url.origin !== new URL(base).origin ||
            !url.pathname.startsWith('/ExoJS/next/') ||
            !/^(?:vendor\/(?:exojs\/esm|exojs-assets)\/|examples\/)/.test(resource)
          ) {
            return;
          }

          if (seen.has(resource)) {
            return;
          }

          seen.add(resource);
          assert(response.ok(), `Native resource failed: ${response.status()} ${resource}`);
          const body = await response.body();
          const expected = await readFile(join(root, 'site/public', resource));
          assert.equal(hash(body), hash(expected), `Served native resource differs: ${resource}`);
          result.resources.push({ path: resource, size: body.length, sha256: hash(body) });
        };

        page.on('response', response => {
          resourceJobs.push(
            recordResponse(response).catch(error => {
              result.errors.push({ kind: 'resource', message: String(error) });
            }),
          );
        });
        console.log(`Starting ${example} / ${backend}`);

        try {
          await bounded(capture(page, result, caseDirectory), 120000, `${example}/${backend}`);
          await Promise.all(resourceJobs);
          assert(
            result.resources.some(resource => resource.path.startsWith('vendor/exojs-assets/media/')),
            'No native demo asset was observed.',
          );
          assert.equal(result.errors.length, 0, `Native capture errors: ${JSON.stringify(result.errors)}`);
          result.captureCompleted = true;
          console.log(`Captured ${example} / ${backend}; visual acceptance remains pending.`);
        } catch (error) {
          result.failure = String(error);
          await page.screenshot({ path: join(caseDirectory, 'failure.png'), timeout: 5000 }).catch(() => undefined);
          console.log(`FAILED ${example} / ${backend}: ${error}`);
        } finally {
          await context.close();
          await Promise.all(resourceJobs);

          if (result.errors.length > 0) {
            result.captureCompleted = false;
          }

          result.resources.sort((a, b) => a.path.localeCompare(b.path));
          await writeFile(join(caseDirectory, 'metadata.json'), `${JSON.stringify(result, null, 2)}\n`);
          await save();
        }
      }
    } catch (error) {
      report.failures.push(`${backend}: ${error}`);
    } finally {
      await browser?.close();
    }
  }

  assert.equal(getGalleryRuntimeFingerprint(root), report.runtimeFingerprint, 'Runtime sources changed during capture.');
  assert.equal(
    computeContentHash(hashTreeFiles(join(root, 'site/public/vendor/exojs/esm'), file => !file.endsWith('.js'))),
    report.servedRuntimeHash,
    'Served runtime changed during capture.',
  );
  report.completed =
    results.length === backends.length * examples.length &&
    results.every(result => result.captureCompleted) &&
    report.failures.length === 0;
} catch (error) {
  report.failures.push(String(error));
} finally {
  server?.kill('SIGTERM');
  serverLog.end();
  report.finishedAt = new Date().toISOString();
  await save();
  console.log(`Capture report: ${join(directory, 'summary.json')}`);
}

if (!report.completed) {
  process.exitCode = 1;
}
