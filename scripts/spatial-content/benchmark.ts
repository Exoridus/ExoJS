/** Native content qualification. Keeps raw samples and failures; physical mode requires the actual requested adapter. */
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { dirname, extname, join, relative, resolve, sep } from 'node:path';
import { parseArgs } from 'node:util';

import { createBuildDefinesFromRepo } from '@codexo/exojs-config/build-defines';
import { buildSync } from 'esbuild';
import { type Browser, type BrowserContext, chromium, type Page } from 'playwright';

import { getVfxLaunchArgs, verifyVfxAdapter } from '../qualification/vfx-performance-report.ts';
import { CONTENT_SCENARIOS, type ContentResult, type ContentScenario, type ContentSettings, type ContentWindow } from './benchmarkTypes.ts';

const root = resolve(import.meta.dirname, '../..');
const { values } = parseArgs({
  options: {
    output: { type: 'string' },
    asset: { type: 'string', default: 'examples/assets/models/wayfarer.glb' },
    'pose-mode': { type: 'string', default: 'off' },
    scenarios: { type: 'string', default: 'characters,morph,shadows,multi-view,unlit,lit,pbr,environment' },
    backends: { type: 'string', default: 'webgl2,webgpu' },
    counts: { type: 'string', default: '1,10,100,500,1000' },
    resolutions: { type: 'string', default: '1280x720,1920x1080,2560x1440' },
    warmup: { type: 'string', default: '30' },
    frames: { type: 'string', default: '120' },
    repeats: { type: 'string', default: '3' },
    'executable-path': { type: 'string' },
    'expect-adapter': { type: 'string', default: 'RTX 5070 Ti' },
    software: { type: 'boolean', default: false },
    'software-vulkan': { type: 'boolean', default: false },
    source: { type: 'boolean', default: false },
    'allow-dirty': { type: 'boolean', default: false },
    headless: { type: 'boolean', default: false },
    video: { type: 'boolean', default: false },
    'timeout-ms': { type: 'string', default: '240000' },
    help: { type: 'boolean', default: false },
  },
});

if (values.help) {
  console.log(
    `Native spatial content qualification\n\nnode --import tsx scripts/spatial-content/benchmark.ts --output <new directory> [options]\n\n--asset <GLB or glTF path>  --backends webgl2,webgpu\n--pose-mode off|individual|atlas (instrument character preparation)\n--scenarios ${CONTENT_SCENARIOS.join(',')}\n--counts 1,10,100,500,1000  --resolutions 1280x720,1920x1080,2560x1440\n--warmup 30 --frames 120 --repeats 3 --expect-adapter "RTX 5070 Ti"\n--executable-path <Chromium> --headless --video\n--software --source --allow-dirty are explicit diagnostic settings.\n\nModel loading reports aggregate CPU readiness and first-frame preparation separately.\nGPU timestamps are asynchronous native frame queries; queue completion is a separate final probe.\nRaw samples, adapter/browser identities, source and served asset hashes, captures and every failure are retained.`,
  );
  process.exit(0);
}

const integer = (text: string, label: string, min: number, max: number): number => {
  const value = Number(text);
  assert(Number.isInteger(value) && value >= min && value <= max, `${label} must be ${min}..${max}`);

  return value;
};

const hash = (bytes: string | Uint8Array): string => createHash('sha256').update(bytes).digest('hex');
const git = (...args: string[]): string => execFileSync('git', args, { cwd: root, encoding: 'utf8' }).trim();
const scenarios = values.scenarios.split(',') as ContentScenario[];
assert(scenarios.length > 0 && scenarios.every(value => CONTENT_SCENARIOS.includes(value)), 'Invalid scenario.');
assert(new Set(scenarios).size === scenarios.length, 'Duplicate scenarios would overwrite cell evidence.');
const poseMode = values['pose-mode'];
assert(poseMode === 'off' || poseMode === 'individual' || poseMode === 'atlas', 'Invalid pose mode.');
assert(
  poseMode === 'off' || scenarios.every(s => ['characters', 'morph', 'shadows', 'multi-view', 'layers'].includes(s)),
  'Pose measurement requires visible characters.',
);
const backends = values.backends.split(',') as Array<'webgl2' | 'webgpu'>;
assert(
  backends.every(value => value === 'webgl2' || value === 'webgpu'),
  'Invalid backend.',
);
const counts = values.counts.split(',').map(value => integer(value, 'count', 1, 1000));
assert(new Set(backends).size === backends.length, 'Duplicate backends would overwrite cell evidence.');
assert(new Set(counts).size === counts.length, 'Duplicate counts would overwrite cell evidence.');
const resolutions = values.resolutions.split(',').map(value => {
  const pair = value.split('x');
  assert(pair.length === 2, 'Expected WIDTHxHEIGHT.');

  return { width: integer(pair[0], 'width', 64, 7680), height: integer(pair[1], 'height', 64, 4320) };
});
const frames = integer(values.frames, 'frames', 2, 3600);
assert(
  new Set(resolutions.map(value => `${value.width}x${value.height}`)).size === resolutions.length,
  'Duplicate resolutions would overwrite cell evidence.',
);
const warmup = integer(values.warmup, 'warmup', 1, 3600);
const repeats = integer(values.repeats, 'repeats', 1, 20);
const timeout = integer(values['timeout-ms'], 'timeout-ms', 1000, 900000);
assert(values.software || (!values.source && !values['allow-dirty']), 'Source and dirty diagnostics require --software.');
const status = git('status', '--porcelain=v1', '--untracked-files=normal');
assert(values['allow-dirty'] || status === '', 'Physical qualification requires a clean checkout.');

assert(values.output !== undefined, 'Provide --output <new directory>.');
const output = resolve(values.output);
assert(!existsSync(output), 'Evidence directory already exists; preserve the previous attempt.');
mkdirSync(output, { recursive: true });
const asset = resolve(root, values.asset);
const assetDirectory = dirname(asset);
const assetName = asset.slice(assetDirectory.length + 1);
const needsCharacter = scenarios.some(value =>
  ['assets', 'characters', 'morph', 'layers', 'hidden', 'shadows', 'multi-view'].includes(value),
);
const head = git('rev-parse', 'HEAD');
const trackedDiff = hash(git('diff', 'HEAD'));
const inputHashes: Record<string, string> = {};
const artifactHashes: Record<string, { bytes: number; sha256: string }> = {};
const servedAssets: Record<string, { bytes: number; sha256: string }> = {};
const assetFiles = new Map<string, { bytes: Buffer; sha256: string }>();
const cells: Array<Record<string, unknown>> = [];
const backendAttempts: Array<Record<string, unknown>> = [];
const report: Record<string, unknown> = {
  schema: 1,
  status: 'running',
  physicalGpuQualified: false,
  classification: values.software ? 'software-diagnostic' : 'physical-adapter-required',
  startedAt: new Date().toISOString(),
  settings: values,
  head,
  tree: git('rev-parse', 'HEAD^{tree}'),
  dirtyStatus: status,
  trackedDiffSha256: trackedDiff,
  harnessSha256: hash(readFileSync(import.meta.filename)),
  inputHashes,
  artifactHashes,
  servedAssets,
  cells,
  backendAttempts,
  expectedCells: backends.length * scenarios.length * counts.length * resolutions.length * repeats,
  timingBoundaries: {
    cpuFrameMs:
      'Native Application work from frame start through backend.flush; excludes postFrame sampling, RAF waiting and GPU completion.',
    animationMs:
      'ContentScene.update wall time: deterministic controller updates and optional morph edits; hidden characters still update.',
    submissionMs:
      'ContentScene.draw wall time around SpatialView.execute; includes spatial preparation and draw recording, excludes final Application flush.',
    instantiateMs: 'Scene.init construction: instances or procedural materials, optional environment baking, floor, cameras and views.',
    latestAvailableNativeGpuMs:
      'Raw last-available telemetry. A value can be repeated or belong to warmup; no query identity is exposed, so GPU quantiles and independent sample counts are not reported.',
    webgl2GpuTimer: 'EXT_disjoint_timer_query_webgl2 brackets the frame GL command stream, including uploads.',
    webgpuGpuTimer: 'Timestamp query sum of render-pass execution intervals; excludes queue uploads and separate mip-generation work.',
  },
  limitations: [
    'Model-ready time aggregates dependency fetching, decode and validation; no fabricated per-stage attribution.',
    'Queue drain wall time is not GPU execution or presentation time.',
    'Character definitions and keyframes are shared. Atlas mode groups compatible primitives and preserves individual controllers.',
    'WebGL2 and WebGPU GPU timer boundaries differ; raw values are not interchangeable cross-backend frame durations.',
  ],
};
const save = (): void => writeFileSync(join(output, 'report.json'), JSON.stringify(report, null, 2));
const errorText = (error: unknown): string => (error instanceof Error ? error.message : String(error));

const bounded = async <T>(operation: Promise<T>, stage: string, milliseconds = timeout): Promise<T> => {
  let timer: ReturnType<typeof setTimeout> | undefined;

  try {
    return await Promise.race([
      operation,
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error(`${stage} exceeded ${milliseconds}ms.`)), milliseconds);
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
};

const cleanupTimeout = Math.min(timeout, 30_000);

const artifact = (file: string): { file: string; bytes: number; sha256: string } => {
  assert(existsSync(file), `Expected capture/build artifact is missing: ${file}`);
  const bytes = readFileSync(file);
  assert(bytes.byteLength > 0, `Expected capture/build artifact is empty: ${file}`);
  const record = { file: relative(output, file), bytes: bytes.byteLength, sha256: hash(bytes) };
  artifactHashes[record.file] = { bytes: record.bytes, sha256: record.sha256 };

  return record;
};

let bundle = new Uint8Array();
const serverErrors: string[] = [];
report['serverErrors'] = serverErrors;
const server = createServer((request, response) => {
  try {
    const path = new URL(request.url ?? '/', 'http://localhost').pathname;

    if (path === '/benchmark.js') {
      response.setHeader('content-type', 'text/javascript');
      response.end(bundle);

      return;
    }

    if (path.startsWith('/model/')) {
      const file = resolve(assetDirectory, decodeURIComponent(path.slice(7)));

      if (file.startsWith(`${assetDirectory}${sep}`) && existsSync(file)) {
        let source = assetFiles.get(file);

        if (source === undefined) {
          const bytes = readFileSync(file);
          source = { bytes, sha256: hash(bytes) };
          assetFiles.set(file, source);
        }

        servedAssets[path] = { bytes: source.bytes.byteLength, sha256: source.sha256 };
        response.setHeader('content-type', extname(file) === '.gltf' ? 'model/gltf+json' : 'application/octet-stream');
        response.end(source.bytes);

        return;
      }

      response.writeHead(404).end();

      return;
    }

    if (path === '/favicon.ico') {
      response.writeHead(204).end();

      return;
    }

    if (path === '/') {
      response.setHeader('content-type', 'text/html');
      response.end(
        '<!doctype html><meta charset="utf-8"><style>html,body{margin:0;background:#101923;overflow:hidden}canvas{display:block}</style><script type="module" src="/benchmark.js"></script>',
      );

      return;
    }

    response.writeHead(404).end();
  } catch (error) {
    serverErrors.push(errorText(error));
    response.writeHead(500).end('Benchmark resource failure');
  }
});

const runCell = async (browser: Browser, url: string, settings: ContentSettings, repeat: number): Promise<void> => {
  const name = `${settings.backend}-${settings.scenario}-${settings.count}-${settings.width}x${settings.height}-${repeat}`;
  const directory = join(output, name);
  mkdirSync(directory);
  const errors: string[] = [];
  const failures: Array<{ stage: string; message: string }> = [];
  const captures: Array<{ file: string; bytes: number; sha256: string }> = [];
  const cell: Record<string, unknown> = { name, settings, status: 'running', errors, failures, captures };
  cells.push(cell);
  save();
  let context: BrowserContext | null = null;
  let page: Page | null = null;

  const failed = (stage: string, error: unknown): void => {
    const message = errorText(error);
    failures.push({ stage, message });
    cell['status'] = 'failed';
    cell['error'] ??= message;
  };

  try {
    const resolution = { width: settings.width, height: settings.height };
    context = await bounded(
      browser.newContext({
        viewport: resolution,
        ...(values.video ? { recordVideo: { dir: directory, size: resolution } } : {}),
      }),
      'Context creation',
    );
    page = await bounded(context.newPage(), 'Page creation');
    page.on('pageerror', error => errors.push(error.message));
    page.on('console', message => {
      if (message.type() === 'error') {
        errors.push(message.text());
      }
    });
    await page.addInitScript(settings => {
      (window as unknown as ContentWindow).__CONTENT_SETTINGS__ = settings;
    }, settings);
    await page.goto(url, { waitUntil: 'domcontentloaded', timeout });
    await page.waitForFunction(
      () => {
        const result = (window as unknown as ContentWindow).__CONTENT_RESULT__;

        return result?.adapter != null || result?.status === 'failed';
      },
      undefined,
      { timeout },
    );
    const initial = await bounded(
      page.evaluate(() => (window as unknown as ContentWindow).__CONTENT_RESULT__),
      'Initial observation',
    );
    cell['initialObservation'] = initial;
    assert(initial.adapter !== null, initial.error ?? 'Native backend failed before reporting its actual adapter.');
    const verification = verifyVfxAdapter(initial.adapter, values['expect-adapter'], values.software);
    cell['adapterVerification'] = verification;
    assert.equal(initial.adapter.backend, settings.backend, 'The requested backend did not become active.');
    assert(values.software || verification.verified, verification.reason);
    await page.waitForFunction(
      () => ['complete', 'failed'].includes((window as unknown as ContentWindow).__CONTENT_RESULT__?.status),
      undefined,
      { timeout },
    );
    const observation: ContentResult = await bounded(
      page.evaluate(() => (window as unknown as ContentWindow).__CONTENT_RESULT__),
      'Frame observations',
    );
    cell['observation'] = observation;
    assert(observation.status === 'complete', observation.error ?? 'Measurement did not complete.');
    assert(observation.samples.length === frames, 'Missing measured frames.');
    assert(errors.length === 0, errors.join('\n'));
    const summary: Record<string, { median: number; p95: number; samples: number }> = {};

    for (const key of [
      'cpuFrameMs',
      'animationMs',
      'skeletonMs',
      'paletteMs',
      'changedPoseTextures',
      'poseBytes',
      'submissionMs',
      'bufferUploadBytes',
      'textureUploadBytes',
      'drawCalls',
      'gpuMemoryBytes',
    ] as const) {
      const samples = observation.samples
        .map(sample => sample[key])
        .filter(Number.isFinite)
        .sort((a, b) => a - b);

      if (samples.length > 0) {
        summary[key] = {
          median: samples[Math.floor(samples.length / 2)],
          p95: samples[Math.min(samples.length - 1, Math.ceil(samples.length * 0.95) - 1)],
          samples: samples.length,
        };
      }
    }

    cell['summary'] = summary;
    cell['gpuTelemetry'] = {
      enabled: observation.gpuTiming,
      queryIdentityAvailable: false,
      summary: 'Raw last-available values only; independent GPU quantiles are unavailable.',
    };
    const screenshot = join(directory, 'native.png');
    await page.screenshot({ path: screenshot, timeout });
    captures.push(artifact(screenshot));
    cell['status'] = 'passed';
  } catch (error) {
    failed('measurement', error);

    if (page !== null) {
      try {
        const screenshot = join(directory, 'failure.png');
        await page.screenshot({ path: screenshot, timeout: cleanupTimeout });
        captures.push(artifact(screenshot));
      } catch (captureError) {
        failed('failure-screenshot', captureError);
      }
    } else {
      cell['captureUnavailable'] = 'Browser page creation did not complete.';
    }
  } finally {
    const video = page?.video() ?? null;

    if (page !== null) {
      try {
        const teardown = await bounded(
          page.evaluate(async () => {
            const host = window as unknown as ContentWindow;

            if (host.__CONTENT_DESTROY__ === undefined) {
              return { status: 'unavailable', error: host.__CONTENT_RESULT__?.error ?? null };
            }

            await host.__CONTENT_DESTROY__();

            return {
              status: 'destroyed',
              error: host.__CONTENT_RESULT__?.status === 'failed' ? host.__CONTENT_RESULT__.error : null,
              outcome: host.__CONTENT_RESULT__?.metadata['destroyOutcome'] ?? null,
            };
          }),
          'Application teardown',
          cleanupTimeout,
        );
        cell['teardown'] = teardown;
        assert(teardown.status === 'destroyed', 'Application teardown was unavailable.');
        assert(teardown.error === null, teardown.error ?? 'Application failed during teardown.');
      } catch (teardownError) {
        failed('application-teardown', teardownError);
      }
    } else {
      cell['teardown'] = { status: 'not-created' };
    }

    if (context !== null) {
      try {
        await bounded(context.close(), 'Context close', cleanupTimeout);
        cell['contextClose'] = 'closed';
      } catch (closeError) {
        failed('context-close', closeError);
      }
    } else {
      cell['contextClose'] = 'not-created';
    }

    if (values.video) {
      try {
        assert(video !== null, 'Requested video capture was not created.');
        assert(cell['contextClose'] === 'closed', 'Video finalization is unavailable because its context did not close.');
        cell['video'] = artifact(await bounded(video.path(), 'Video finalization', cleanupTimeout));
      } catch (videoError) {
        failed('video-capture', videoError);
      }
    }

    if (errors.length > 0) {
      failed('browser-errors', errors.join('\n'));
    }

    writeFileSync(join(directory, 'cell.json'), JSON.stringify(cell, null, 2));
    save();
    console.log(`${String(cell['status'])}: ${name}`);
  }
};

const verifyEvidence = (): void => {
  assert(
    git('rev-parse', 'HEAD') === head &&
      hash(git('diff', 'HEAD')) === trackedDiff &&
      git('status', '--porcelain=v1', '--untracked-files=normal') === status,
    'Source revision or working tree changed during measurement.',
  );

  for (const [path, expected] of Object.entries(inputHashes)) {
    assert(hash(readFileSync(resolve(root, path))) === expected, `Bundled input changed during measurement: ${path}`);
  }

  for (const [file, source] of assetFiles) {
    assert(hash(readFileSync(file)) === source.sha256, `Served model dependency changed during measurement: ${file}`);
  }

  for (const [file, expected] of Object.entries(artifactHashes)) {
    assert(existsSync(join(output, file)), `Recorded artifact is missing: ${file}`);
    assert(hash(readFileSync(join(output, file))) === expected.sha256, `Recorded artifact changed: ${file}`);
  }

  assert(serverErrors.length === 0, serverErrors.join('\n'));
  report['evidenceVerified'] = true;
};

save();

try {
  if (!values.source) {
    assert(process.env['EXOJS_SKIP_DIST_CHECK'] !== '1', 'Fresh-distribution qualification cannot bypass its freshness check.');
    execFileSync(process.execPath, ['--import', 'tsx', 'scripts/check-dist-fresh.ts'], { cwd: root, stdio: 'pipe' });
  }

  if (needsCharacter) {
    assert(existsSync(asset), 'Character fixture is missing. Run the Blender authoring script.');
  }

  const entryRoot = values.source ? 'packages/exojs-spatial/src' : 'dist/esm/spatial';
  const extension = values.source ? '.ts' : '.js';
  const built = buildSync({
    absWorkingDir: root,
    entryPoints: [join(import.meta.dirname, 'benchmarkBrowser.ts')],
    outfile: join(output, 'benchmark.js'),
    bundle: true,
    minify: true,
    sourcemap: 'external',
    metafile: true,
    format: 'esm',
    platform: 'browser',
    target: 'es2022',
    write: false,
    alias: {
      '@codexo/exojs': join(root, values.source ? 'src/index.ts' : 'dist/esm/index.js'),
      '@codexo/exojs/renderer-sdk': join(root, values.source ? 'src/renderer-sdk.ts' : 'dist/esm/renderer-sdk.js'),
      '@codexo/exojs/spatial': join(root, entryRoot, `index${extension}`),
      '@codexo/exojs/spatial/gltf': join(root, entryRoot, `gltf/index${extension}`),
      '@codexo/exojs/spatial/pbr': join(root, entryRoot, `pbr/index${extension}`),
      '@codexo/exojs/spatial/animation': join(root, entryRoot, `animation/index${extension}`),
    },
    conditions: values.source ? ['@codexo/exojs-source', '@codexo/exojs-spatial-source'] : [],
    define: createBuildDefinesFromRepo({ mode: 'production', packageDir: root, cwd: root }),
    loader: { '.vert': 'text', '.frag': 'text', '.wgsl': 'text' },
    logLevel: 'silent',
  });

  for (const file of built.outputFiles) {
    writeFileSync(file.path, file.contents);
    artifact(file.path);
  }

  const metafile = join(output, 'bundle-metafile.json');
  writeFileSync(metafile, JSON.stringify(built.metafile, null, 2));
  artifact(metafile);

  for (const path of Object.keys(built.metafile.inputs).sort()) {
    inputHashes[path] = hash(readFileSync(resolve(root, path)));
  }

  inputHashes[relative(root, import.meta.filename)] = hash(readFileSync(import.meta.filename));
  inputHashes['package.json'] = hash(readFileSync(join(root, 'package.json')));
  bundle = Uint8Array.from(readFileSync(join(output, 'benchmark.js')));
  report['bundleSha256'] = hash(bundle);
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  const address = server.address();
  assert(address !== null && typeof address !== 'string');
  const url = `http://127.0.0.1:${address.port}/`;
  save();

  for (const backend of backends) {
    let browser: Browser | null = null;
    const launch = {
      executablePath: values['executable-path'],
      headless: values.headless,
      args: getVfxLaunchArgs(backend, values.software, values['software-vulkan']),
    };
    const attempt: Record<string, unknown> = { backend, launch, status: 'running' };
    backendAttempts.push(attempt);
    save();

    try {
      browser = await chromium.launch(launch);
      attempt['browser'] = browser.version();

      for (const scenario of scenarios) {
        for (const count of counts) {
          for (const resolution of resolutions) {
            for (let repeat = 0; repeat < repeats; repeat++) {
              await runCell(
                browser,
                url,
                { backend, scenario, poseMode, count, ...resolution, warmup, frames, asset: `/model/${assetName}` },
                repeat,
              );
            }
          }
        }
      }

      attempt['status'] = 'complete';
    } catch (error) {
      attempt['status'] = 'failed';
      attempt['error'] = errorText(error);
    } finally {
      if (browser !== null) {
        try {
          await bounded(browser.close(), 'Browser close', cleanupTimeout);
          attempt['close'] = 'closed';
        } catch (error) {
          attempt['status'] = 'failed';
          attempt['closeError'] = errorText(error);
        }
      }

      save();
    }
  }

  verifyEvidence();
  report['status'] =
    cells.length === report['expectedCells'] &&
    cells.every(cell => cell['status'] === 'passed') &&
    backendAttempts.every(attempt => attempt['status'] === 'complete')
      ? 'passed'
      : 'failed';
  report['physicalGpuQualified'] = !values.software && report['status'] === 'passed';
} catch (error) {
  report['status'] = 'failed';
  report['error'] = errorText(error);
} finally {
  if (server.listening) {
    try {
      await new Promise<void>((resolve, reject) => server.close(error => (error ? reject(error) : resolve())));
    } catch (error) {
      report['status'] = 'failed';
      report['closeError'] = errorText(error);
    }
  }

  if (report['status'] !== 'passed') {
    report['physicalGpuQualified'] = false;
    process.exitCode = 1;
  }

  report['finishedAt'] = new Date().toISOString();
  save();
  console.log(`${String(report['status'])}: ${output}`);
}
