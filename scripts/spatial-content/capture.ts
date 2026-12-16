/** Capture the actual authored Playground examples and native UI interactions on both backends. */
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { extname, join, resolve, sep } from 'node:path';
import { parseArgs } from 'node:util';

import type { AnimationController, AnimationStateInfo, Application } from '@codexo/exojs';
import type { WebGl2Backend, WebGpuBackend } from '@codexo/exojs/renderer-sdk';
import type { Node3D } from '@codexo/exojs/spatial';
import { createBuildDefinesFromRepo } from '@codexo/exojs-config/build-defines';
import { buildSync } from 'esbuild';
import { type BrowserContext, chromium, type Page } from 'playwright';

import { getVfxLaunchArgs, verifyVfxAdapter } from '../qualification/vfx-performance-report.ts';
import type { measureApplication } from './measureApplication.ts';

interface CaptureWindow extends Window {
  __NATIVE_CONTENT_APP__?: Application;
  __NATIVE_CONTENT_RECREATE__?: () => Promise<{ replacedScene: boolean; recreatedApp: boolean }>;
  __NATIVE_CONTENT_MEASURE__?: (warmup: number, frames: number, gpu: boolean) => ReturnType<typeof measureApplication>;
}

interface CaptureNode {
  readonly text?: unknown;
  readonly label?: unknown;
  readonly children?: Iterable<CaptureNode>;
}

const root = resolve(import.meta.dirname, '../..');
const contentExamples = ['asset-gallery', 'material-environment', 'imported-character'];
const supported = [...contentExamples, 'lantern-relay'];
const { values } = parseArgs({
  options: {
    output: { type: 'string' },
    examples: { type: 'string', default: contentExamples.join(',') },
    backends: { type: 'string', default: 'webgl2,webgpu' },
    'executable-path': { type: 'string' },
    'expect-adapter': { type: 'string', default: 'RTX 5070 Ti' },
    benchmark: { type: 'string' },
    'direct-only': { type: 'boolean', default: false },
    warmup: { type: 'string', default: '60' },
    frames: { type: 'string', default: '180' },
    software: { type: 'boolean', default: false },
    'software-vulkan': { type: 'boolean', default: false },
    source: { type: 'boolean', default: false },
    'allow-dirty': { type: 'boolean', default: false },
    headless: { type: 'boolean', default: false },
    help: { type: 'boolean', default: false },
  },
});

if (values.help) {
  console.log(`Native Playground PNG/WebM: --output <new directory> --backends webgl2,webgpu --examples ${supported.join(',')}`);
  console.log(
    'Use --software --software-vulkan --source --allow-dirty only for explicit software diagnostics. Physical captures require fresh dist, clean source and the expected adapter.',
  );
  console.log('Use --examples lantern-relay --benchmark timing|gpu|allocation [--direct-only] in a separate idle acquisition.');
  process.exit(0);
}

const hash = (bytes: string | Uint8Array): string => createHash('sha256').update(bytes).digest('hex');
const git = (...args: string[]): string => execFileSync('git', args, { cwd: root, encoding: 'utf8' }).trim();
const status = git('status', '--porcelain=v1');
assert(values.software || (!values.source && !values['allow-dirty'] && !values['software-vulkan']), 'Diagnostic flags require --software.');
assert(values['allow-dirty'] || status === '', 'Capture requires clean source unless explicitly diagnostic.');

if (!values.source) {
  execFileSync(process.execPath, ['--import', 'tsx', 'scripts/check-dist-fresh.ts'], { cwd: root, stdio: 'pipe' });
}

const examples = values.examples.split(',');
const backends = values.backends.split(',') as Array<'webgl2' | 'webgpu'>;
assert(examples.length > 0 && examples.every(example => supported.includes(example)), 'Unknown example.');
assert(backends.length > 0 && backends.every(backend => ['webgl2', 'webgpu'].includes(backend)), 'Unknown backend.');
assert(values.output !== undefined, 'Provide --output <new directory>.');
const benchmark = values.benchmark;
const warmup = Number(values.warmup);
const frames = Number(values.frames);
assert(!values['direct-only'] || benchmark !== undefined, '--direct-only requires --benchmark.');

if (benchmark !== undefined) {
  assert(['timing', 'gpu', 'allocation'].includes(benchmark), 'Unknown benchmark instrumentation mode.');
  assert(examples.length === 1 && examples[0] === 'lantern-relay', 'Select only lantern-relay for the combined benchmark.');
  assert(Number.isInteger(warmup) && warmup >= 1 && warmup <= 3600, 'Warmup must be an integer in [1, 3600].');
  assert(Number.isInteger(frames) && frames >= 2 && frames <= 3600, 'Frames must be an integer in [2, 3600].');
}

const output = resolve(values.output);
assert(!existsSync(output), 'Preserve previous captures; use a new directory.');
mkdirSync(output, { recursive: true });
const extension = values.source ? '.ts' : '.js';
const spatial = join(root, values.source ? 'packages/exojs-spatial/src' : 'dist/esm/spatial');
const bundles = new Map<string, Uint8Array>();
const resources: Record<string, { bytes: number; sha256: string }> = {};
const inputs: Record<string, string> = {};
const results: Array<Record<string, unknown>> = [];
const report: Record<string, unknown> = {
  schema: 1,
  status: 'running',
  startedAt: new Date().toISOString(),
  head: git('rev-parse', 'HEAD'),
  tree: git('rev-parse', 'HEAD^{tree}'),
  dirtyStatus: status,
  trackedDiffSha256: hash(git('diff', 'HEAD')),
  settings: values,
  scope:
    benchmark === undefined
      ? 'Actual authored native examples. Observed wall-clock animation and native canvas UI. No frame-rate or physical-performance claim.'
      : 'Continuous native application frames from the production showcase. Animation uses the normal application clock. Timing, GPU probes and allocation sampling are separate acquisitions.',
  visualAcceptance: benchmark === undefined ? 'maintainer-pending' : 'separate visual acquisition',
  classification: values.software ? 'software-diagnostic' : 'physical-adapter-required',
  resources,
  inputs,
  results,
  harnessSha256: hash(readFileSync(import.meta.filename)),
};
const save = (): void => writeFileSync(join(output, 'report.json'), JSON.stringify(report, null, 2));

const bounded = async <T>(operation: Promise<T>, stage: string): Promise<T> => {
  let timer: ReturnType<typeof setTimeout> | undefined;

  try {
    return await Promise.race([
      operation,
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error(`${stage} exceeded 30 seconds.`)), 30000);
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
};

for (const example of examples) {
  const file = join(root, 'examples/spatial', `${example}.ts`);
  const lifecycle =
    example === 'lantern-relay'
      ? `
        import { createApplication } from ${JSON.stringify(file)};
        import { startExample } from '@examples/runtime';
        window.__NATIVE_CONTENT_RECREATE__ = async () => {
          const scene = app.scenes.currentScene;
          await app.scenes.change('LanternRelayScene');
          const replacedScene = scene !== app.scenes.currentScene;
          await app.destroy();
          const recreated = createApplication();
          await startExample(recreated, () => recreated.start('LanternRelayScene'));
          window.__NATIVE_CONTENT_APP__ = recreated;
          return { replacedScene, recreatedApp: app !== recreated };
        };`
      : '';
  const measurement =
    benchmark === undefined
      ? ''
      : `import { measureApplication } from ${JSON.stringify(join(root, 'scripts/spatial-content/measureApplication.ts'))};
        window.__NATIVE_CONTENT_MEASURE__ = (warmup, frames, gpu) => measureApplication(app, warmup, frames, gpu);`;
  const built = buildSync({
    absWorkingDir: root,
    stdin: {
      contents: `import { app } from ${JSON.stringify(file)}; window.__NATIVE_CONTENT_APP__ = app;${lifecycle}${measurement}`,
      resolveDir: root,
      loader: 'ts',
    },
    outfile: join(output, `${example}.js`),
    platform: 'browser',
    format: 'esm',
    bundle: true,
    minify: true,
    sourcemap: 'external',
    metafile: true,
    target: 'es2022',
    write: false,
    loader: { '.vert': 'text', '.frag': 'text', '.wgsl': 'text' },
    conditions: values.source ? ['@codexo/exojs-source', '@codexo/exojs-spatial-source'] : [],
    define: createBuildDefinesFromRepo({ mode: 'production', packageDir: root, cwd: root }),
    alias: {
      '@codexo/exojs': join(root, values.source ? 'src/index.ts' : 'dist/esm/index.js'),
      '@codexo/exojs/renderer-sdk': join(root, values.source ? 'src/renderer-sdk.ts' : 'dist/esm/renderer-sdk.js'),
      '@codexo/exojs/spatial': join(spatial, `index${extension}`),
      '@codexo/exojs/spatial/gltf': join(spatial, `gltf/index${extension}`),
      '@codexo/exojs/spatial/pbr': join(spatial, `pbr/index${extension}`),
      '@codexo/exojs/spatial/animation': join(spatial, `animation/index${extension}`),
      '@codexo/exojs/spatial/lighting': join(spatial, `lighting/index${extension}`),
      '@codexo/exojs/vfx': join(root, values.source ? 'packages/exojs-vfx/src/index.ts' : 'dist/esm/vfx/index.js'),
      '@codexo/exojs-demo-assets': join(root, 'packages/exojs-demo-assets/src/index.ts'),
      '@examples/runtime': join(root, 'examples/shared/runtime.ts'),
      '@examples/spatial-showcase': join(root, 'examples/shared/spatial-showcase.ts'),
      '@examples/wayfarer-animation': join(root, 'examples/shared/wayfarer-animation.ts'),
    },
    logLevel: 'silent',
  });

  for (const artifact of built.outputFiles) {
    writeFileSync(artifact.path, artifact.contents);
  }

  writeFileSync(join(output, `${example}.meta.json`), JSON.stringify(built.metafile, null, 2));

  for (const input of Object.keys(built.metafile.inputs)) {
    const file = resolve(root, input);

    if (!existsSync(file)) {
      continue;
    }

    const digest = hash(readFileSync(file));
    assert(inputs[input] === undefined || inputs[input] === digest, `Source moved while bundling: ${input}`);
    inputs[input] = digest;
  }

  const bundle = readFileSync(join(output, `${example}.js`));
  bundles.set(`/example/${example}.js`, bundle);
  resources[`/example/${example}.js`] = { bytes: bundle.byteLength, sha256: hash(bundle) };
  resources[`source/${example}.ts`] = { bytes: readFileSync(file).byteLength, sha256: hash(readFileSync(file)) };
}

const media = join(root, 'examples/assets');
const server = createServer((request, response) => {
  const url = new URL(request.url ?? '/', 'http://localhost');
  const bundle = bundles.get(url.pathname);

  if (bundle !== undefined) {
    response.setHeader('content-type', 'text/javascript');
    response.end(bundle);

    return;
  }

  if (url.pathname.startsWith('/media/')) {
    const file = resolve(media, decodeURIComponent(url.pathname.slice('/media/'.length)));

    if (file.startsWith(media + sep) && existsSync(file)) {
      const bytes = readFileSync(file);
      resources[url.pathname] = { bytes: bytes.byteLength, sha256: hash(bytes) };
      response.setHeader(
        'content-type',
        ({ '.gltf': 'model/gltf+json', '.glb': 'model/gltf-binary', '.png': 'image/png', '.jpg': 'image/jpeg' } as Record<string, string>)[
          extname(file)
        ] ?? 'application/octet-stream',
      );
      response.end(bytes);

      return;
    }
  }

  const example = url.searchParams.get('example');

  if (url.pathname === '/' && example !== null && examples.includes(example)) {
    response.setHeader('content-type', 'text/html');
    response.end(
      `<!doctype html><html><head><meta charset="utf-8"><style>html,body{margin:0;width:100%;height:100%;overflow:hidden;background:#101923}canvas{display:block}</style></head><body><script type="module" src="/example/${example}.js"></script></body></html>`,
    );

    return;
  }

  if (url.pathname === '/favicon.ico') {
    response.statusCode = 204;
    response.end();

    return;
  }

  response.statusCode = 404;
  response.end('Missing capture resource');
});
await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
const address = server.address();
assert(address !== null && typeof address !== 'string');
const base = `http://127.0.0.1:${address.port}`;

const switchLanternLighting = async (page: Page, expected: 'Direct only' | 'Indirect on'): Promise<void> => {
  await page.waitForFunction(() => (window as CaptureWindow).__NATIVE_CONTENT_APP__!.frameCount >= 2);
  await page.mouse.click(981, 686);
  await page.waitForFunction(
    label =>
      Array.from((window as CaptureWindow).__NATIVE_CONTENT_APP__!.scenes.currentScene!.ui.children).some(
        child => 'label' in child && child.label === label,
      ),
    expected,
  );
};

const snapshot = async (page: Page, directory: string, label: string): Promise<Record<string, unknown>> => {
  await page.waitForTimeout(650);
  const state = await page.evaluate(() => {
    const app = (window as CaptureWindow).__NATIVE_CONTENT_APP__!;

    const ui: string[] = [];
    const pending = [app.scenes.currentScene!.ui as unknown as CaptureNode];

    while (pending.length > 0) {
      const node = pending.pop()!;

      if (typeof node.text === 'string') {
        ui.push(node.text);
      }

      if (typeof node.label === 'string') {
        ui.push(node.label);
      }

      if (node.children !== undefined) {
        pending.push(...node.children);
      }
    }

    const world = (app.scenes.currentScene as unknown as { spatialRoot?: Node3D }).spatialRoot;
    const hero = world?.children.find(node => node.name === 'Wayfarer / lead performer');
    const animation = hero?.components.find(
      component => typeof (component as unknown as Partial<AnimationController>).info === 'function',
    ) as AnimationController | undefined;

    return {
      renderer: (window as CaptureWindow).__EXAMPLE_RENDERER_STATUS__,
      frameCount: app.frameCount,
      canvasFocused: app.input.canvasFocused,
      ui,
      animation: animation === undefined ? null : Object.fromEntries(animation.layers.map(layer => [layer, animation.info(layer)])),
      stats: { ...app.backend.stats },
      assets: app.loader.inspect().map(entry => ({ locator: entry.locator, state: entry.state })),
    };
  });
  const path = join(directory, `${label}.png`);
  await page.screenshot({ path });

  return { label, capturedAt: new Date().toISOString(), sha256: hash(readFileSync(path)), ...state };
};

try {
  for (const backend of backends) {
    const launch = {
      executablePath: values['executable-path'],
      headless: values.headless,
      args: getVfxLaunchArgs(backend, values.software, values['software-vulkan']),
    };
    const browser = await chromium.launch(launch);

    try {
      for (const example of examples) {
        const directory = join(output, `${backend}-${example}`);
        mkdirSync(directory);
        const errors: string[] = [];
        const captures: Array<Record<string, unknown>> = [];
        const result: Record<string, unknown> = {
          example,
          backend,
          launch,
          browser: browser.version(),
          status: 'running',
          errors,
          captures,
        };
        results.push(result);
        save();
        let context: BrowserContext | undefined;
        let page: Page | undefined;

        const fail = (error: unknown): void => {
          result['status'] = 'failed';
          result['failure'] ??= error instanceof Error ? error.message : String(error);
        };

        try {
          context = await browser.newContext({
            viewport: { width: 1280, height: 720 },
            ...(benchmark === undefined ? { recordVideo: { dir: directory, size: { width: 1280, height: 720 } } } : {}),
          });
          page = await context.newPage();
          page.on('pageerror', error => errors.push(error.message));
          page.on('console', message => {
            if (message.type() === 'error') {
              errors.push(message.text());
            }
          });
          await page.goto(`${base}/?example=${example}&backend=${backend}`, { waitUntil: 'domcontentloaded', timeout: 90000 });
          await page.waitForFunction(
            () =>
              (window as CaptureWindow).__NATIVE_CONTENT_APP__ !== undefined ||
              (window as CaptureWindow).__EXAMPLE_RENDERER_STATUS__?.phase === 'failed',
            undefined,
            { timeout: 90000 },
          );
          const identity = await page.evaluate(() => {
            const app = (window as CaptureWindow).__NATIVE_CONTENT_APP__;

            if (app === undefined) {
              throw new Error(JSON.stringify((window as CaptureWindow).__EXAMPLE_RENDERER_STATUS__));
            }

            if (app.backend.backendType === 'webgl2') {
              const gl = (app.backend as WebGl2Backend).context;
              const debug = gl.getExtension('WEBGL_debug_renderer_info');

              return {
                backend: 'webgl2' as const,
                source: debug === null ? ('unavailable' as const) : ('webgl-debug-renderer-info' as const),
                vendor: debug === null ? '' : String(gl.getParameter(debug.UNMASKED_VENDOR_WEBGL)),
                renderer: debug === null ? '' : String(gl.getParameter(debug.UNMASKED_RENDERER_WEBGL)),
                architecture: '',
                device: '',
                fallback: null,
              };
            }

            const info = (app.backend as WebGpuBackend).device.adapterInfo;

            return {
              backend: 'webgpu' as const,
              source: 'webgpu-device-adapter-info' as const,
              vendor: info.vendor,
              renderer: info.description,
              architecture: info.architecture,
              device: info.device,
              fallback: (info as GPUAdapterInfo & { isFallbackAdapter?: boolean }).isFallbackAdapter ?? null,
            };
          });
          result['adapter'] = identity;
          result['adapterVerification'] = verifyVfxAdapter(identity, values['expect-adapter'], values.software);
          assert(values.software || verifyVfxAdapter(identity, values['expect-adapter'], false).verified, 'Unexpected adapter.');
          assert.equal(identity.backend, backend, 'The requested backend did not become active.');

          if (benchmark !== undefined) {
            if (values['direct-only']) {
              await switchLanternLighting(page, 'Direct only');
            }

            const cdp = benchmark === 'allocation' ? await context.newCDPSession(page) : null;

            try {
              await cdp?.send('HeapProfiler.startSampling', {
                samplingInterval: 32768,
                includeObjectsCollectedByMajorGC: true,
                includeObjectsCollectedByMinorGC: true,
              });
              const observation = await page.evaluate(
                ([discard, count, gpu]) => (window as CaptureWindow).__NATIVE_CONTENT_MEASURE__!(discard, count, gpu),
                [warmup, frames, benchmark === 'gpu'] as const,
              );
              result['observation'] = observation;

              if (cdp !== null) {
                const profile = await cdp.send('HeapProfiler.stopSampling');
                result['allocation'] = { warmupIncluded: true, samplingInterval: 32768, ...profile };
              }

              assert.equal(observation.samples.length, frames, 'Missing application samples.');
              assert.equal(observation.gpu?.errors.length ?? 0, 0, observation.gpu?.errors.join('\n'));
              result['status'] = 'passed';
            } finally {
              await cdp?.detach();
            }

            continue;
          }

          captures.push(await snapshot(page, directory, '01-initial'));

          if (example === 'imported-character') {
            await page.mouse.click(850, 610);
            let baseState = 'Idle';
            let faceState = 'faceNeutral';
            let upperEnabled = false;
            let previousBase: AnimationStateInfo | null = null;

            for (const [key, label, expected] of [
              ['2', '02-walk', ['Walk']],
              ['u', '03-walk-upper-body', ['Walk', 'Upper body: on']],
              ['s', '04-smile', ['Walk', 'Upper body: on', 'Smile: on']],
              ['b', '05-blink', ['Walk', 'Upper body: on', 'Smile: on', 'Blink: on']],
              ['c', '06-crowd', ['Walk', 'Upper body: on', 'Crowd: 49']],
              ['3', '07-run', ['Run', 'Upper body: on']],
              ['4', '08-action', ['A friendly wave']],
              ['u', '09-upper-body-off', ['A friendly wave', 'Upper body: off']],
            ] as const) {
              baseState = key === '2' ? 'Walk' : key === '3' ? 'Run' : key === '4' ? 'Action' : baseState;
              faceState = key === 's' ? 'faceSmile' : key === 'b' ? 'faceSmileBlink' : faceState;
              upperEnabled = key === 'u' ? !upperEnabled : upperEnabled;
              const frameBeforeInput = await page.evaluate(() => (window as CaptureWindow).__NATIVE_CONTENT_APP__!.frameCount);
              await page.keyboard.press(key, { delay: 80 });
              // Native input is consumed on application frames; a fixed wall-clock delay can finish before a slow frame processes it.
              await page.waitForFunction(
                ({ baseState, faceState, upperState, expected, frameBeforeInput }) => {
                  const app = (window as CaptureWindow).__NATIVE_CONTENT_APP__;
                  const scene = app?.scenes.currentScene;

                  if (app === undefined || scene === undefined || scene === null || app.frameCount <= frameBeforeInput) {
                    return false;
                  }

                  const world = (scene as unknown as { spatialRoot?: Node3D }).spatialRoot;
                  const hero = world?.children.find(node => node.name === 'Wayfarer / lead performer');
                  const animation = hero?.components.find(
                    component => typeof (component as unknown as Partial<AnimationController>).info === 'function',
                  ) as AnimationController | undefined;

                  if (
                    animation?.info('base')?.name !== baseState ||
                    animation.info('face')?.name !== faceState ||
                    (animation.info('upper')?.name ?? null) !== upperState
                  ) {
                    return false;
                  }

                  const ui: string[] = [];
                  const pending = [scene.ui as unknown as CaptureNode];

                  while (pending.length > 0) {
                    const node = pending.pop()!;

                    if (typeof node.text === 'string') {
                      ui.push(node.text);
                    }

                    if (typeof node.label === 'string') {
                      ui.push(node.label);
                    }

                    if (node.children !== undefined) {
                      pending.push(...node.children);
                    }
                  }

                  return expected.every(state => ui.some(value => value === state || value.startsWith(`${state} / `)));
                },
                { baseState, faceState, upperState: upperEnabled ? 'upperAction' : null, expected, frameBeforeInput },
                { timeout: 90_000 },
              );
              const capture = await snapshot(page, directory, label);
              captures.push(capture);

              for (const state of expected) {
                assert(
                  (capture['ui'] as string[]).some(value => value === state || value.startsWith(`${state} / `)),
                  `Native UI did not confirm ${state}.`,
                );
              }

              const animation = capture['animation'] as Record<string, AnimationStateInfo | null> | null;
              const base = animation?.['base'];
              assert.equal(base?.name, baseState, 'Native base animation state did not match the selected motion.');
              assert.equal(animation?.['face']?.name, faceState, 'Native facial layer did not match its controls.');
              assert.equal(
                animation?.['upper']?.name ?? null,
                upperEnabled ? 'upperAction' : null,
                'Native upper-body layer did not match its toggle.',
              );

              if (upperEnabled && previousBase?.name === baseState && (baseState === 'Walk' || baseState === 'Run')) {
                assert(base !== null && base !== undefined);
                assert(
                  base.loops + base.progress > previousBase.loops + previousBase.progress,
                  'Base locomotion stopped while the masked upper-body action was active.',
                );
              }

              previousBase = base ?? null;
            }
          } else if (example === 'material-environment') {
            await page.mouse.click(1180, 252);
            captures.push(await snapshot(page, directory, '02-roughness'));
            await page.mouse.click(1002, 539);
            captures.push(await snapshot(page, directory, '03-environment-only'));
            await page.mouse.click(1170, 467);
            captures.push(await snapshot(page, directory, '04-environment-rotation'));
            await page.mouse.click(970, 686);
            await page.waitForTimeout(1500);
          } else if (example === 'lantern-relay') {
            await switchLanternLighting(page, 'Direct only');
            const direct = await snapshot(page, directory, '02-direct-light');
            captures.push(direct);
            assert((direct['ui'] as string[]).includes('Direct only'), 'Native lighting toggle did not run.');
            await switchLanternLighting(page, 'Indirect on');
            await page.waitForTimeout(3500);
            const lifecycle = await bounded(
              page.evaluate(() => (window as CaptureWindow).__NATIVE_CONTENT_RECREATE__!()),
              'scene replacement and application recreation',
            );
            result['lifecycle'] = lifecycle;
            assert(lifecycle.replacedScene && lifecycle.recreatedApp, 'The combined example did not recreate both lifetimes.');
            const recreated = await snapshot(page, directory, '03-recreated');
            captures.push(recreated);
            assert((recreated['ui'] as string[]).includes('Courtyard overview'), 'The recreated secondary view is unavailable.');
          } else {
            await page.mouse.click(1045, 550);
            captures.push(await snapshot(page, directory, '02-duplicate'));
            await page.mouse.click(1160, 550);
            captures.push(await snapshot(page, directory, '03-unloaded'));
            await page.mouse.click(1160, 550);
            captures.push(await snapshot(page, directory, '04-reloaded'));
            await page.mouse.click(110, 142);
            captures.push(await snapshot(page, directory, '05-gltf-inspection'));
          }

          await page.mouse.move(640, 380);
          await page.mouse.down({ button: 'right' });
          await page.mouse.move(745, 402, { steps: 12 });
          await page.mouse.up({ button: 'right' });
          captures.push(await snapshot(page, directory, example === 'imported-character' ? '10-camera' : '08-camera'));
          assert.equal(errors.length, 0, errors.join('\n'));
          result['status'] = 'passed';
        } catch (error) {
          fail(error);
          await page?.screenshot({ path: join(directory, 'failure.png') }).catch(() => undefined);
        } finally {
          try {
            if (page !== undefined && !page.isClosed()) {
              const teardown = await bounded(
                page.evaluate(async () => {
                  const app = (window as CaptureWindow).__NATIVE_CONTENT_APP__;

                  if (app === undefined) {
                    return null;
                  }

                  await app.destroy();

                  return { status: app.destroyOutcome?.status, errors: app.destroyOutcome?.errors.map(error => String(error)) };
                }),
                'Application teardown',
              );
              result['teardown'] = teardown;
              assert.equal(teardown?.status, 'completed', 'Native application teardown did not complete cleanly.');
            }
          } catch (error) {
            fail(error);
          }

          let contextClosed = false;

          try {
            if (context !== undefined) {
              await bounded(context.close(), 'Browser context close');
              contextClosed = true;
            }
          } catch (error) {
            fail(error);
          }

          if (benchmark === undefined) {
            try {
              assert(contextClosed, 'Video unavailable because its context did not close.');
              const recording = page?.video();
              assert(recording !== null && recording !== undefined, 'Missing motion recorder.');
              const video = await bounded(recording.path(), 'Motion recording finalization');
              assert(video !== undefined && existsSync(video), 'Missing native motion recording.');
              result['video'] = { file: video, sha256: hash(readFileSync(video)) };
            } catch (error) {
              fail(error);
            }
          }

          if (errors.length > 0) {
            fail(new Error(errors.join('\n')));
          }

          writeFileSync(join(directory, 'capture.json'), JSON.stringify(result, null, 2));
          save();
          console.log(`${result['status']}: ${backend}/${example}`);
        }
      }
    } finally {
      await bounded(browser.close(), 'Browser close');
    }
  }

  for (const [file, digest] of Object.entries(inputs)) {
    assert.equal(hash(readFileSync(resolve(root, file))), digest, `Source moved during capture: ${file}`);
  }

  assert.equal(git('rev-parse', 'HEAD'), report['head'], 'Source revision moved during capture.');
  report['status'] = results.every(result => result['status'] === 'passed') ? 'passed' : 'failed';
} catch (error) {
  report['status'] = 'failed';
  report['failure'] = error instanceof Error ? error.message : String(error);
} finally {
  await new Promise<void>((resolve, reject) => server.close(error => (error ? reject(error) : resolve())));
  report['finishedAt'] = new Date().toISOString();
  save();

  if (report['status'] !== 'passed') {
    process.exitCode = 1;
  }

  console.log(`${report['status']}: ${output}`);
}
