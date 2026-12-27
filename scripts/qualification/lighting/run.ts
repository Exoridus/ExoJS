/** Matched native lighting qualification. Source/dirty/software results never qualify physical GPU performance. */
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { cpus, platform, release, totalmem } from 'node:os';
import { join, resolve } from 'node:path';
import { parseArgs } from 'node:util';

import { createBuildDefinesFromRepo } from '@codexo/exojs-config/build-defines';
import { buildSync } from 'esbuild';
import { chromium } from 'playwright';

import { acquireBenchmarkLease } from '../../../packages/exojs-bench/src/shared/benchmarkLock.ts';
import { getVfxLaunchArgs, summarizeVfxSamples, verifyVfxAdapter } from '../vfx-performance-report.ts';
import {
  type LightingArm,
  type LightingObservation,
  type LightingScenario,
  lightingScenarioKind,
  lightingScenarios,
  type LightingSettings,
  lightLayouts,
  summarizeLighting,
} from './contracts.ts';

const repository = resolve(import.meta.dirname, '../../..');
const { values } = parseArgs({
  options: {
    candidate: { type: 'string', default: repository },
    baseline: { type: 'string' },
    output: { type: 'string' },
    backends: { type: 'string', default: 'webgl2,webgpu' },
    scenarios: { type: 'string', default: 'interior-static,interior-camera,radiance-mixed' },
    resolutions: { type: 'string', default: '1920x1080' },
    qualities: { type: 'string', default: 'balanced' },
    scales: { type: 'string', default: '0.5' },
    lights: { type: 'string', default: '1,8,32' },
    'compare-lists': { type: 'boolean', default: false },
    'light-layout': { type: 'string', default: 'uniform' },
    occluders: { type: 'string', default: '24,144' },
    'shadow-filler': { type: 'string', default: 'cpu' },
    sprites: { type: 'string', default: '2000' },
    repeats: { type: 'string', default: '3' },
    warmup: { type: 'string', default: '60' },
    frames: { type: 'string', default: '180' },
    'expect-adapter': { type: 'string', default: 'RTX 5070 Ti' },
    'executable-path': { type: 'string' },
    'timeout-ms': { type: 'string', default: '300000' },
    software: { type: 'boolean', default: false },
    'software-vulkan': { type: 'boolean', default: false },
    source: { type: 'boolean', default: false },
    'allow-dirty': { type: 'boolean', default: false },
    'compile-only': { type: 'boolean', default: false },
    'record-motion': { type: 'boolean', default: false },
    'cpu-profile': { type: 'boolean', default: false },
    headless: { type: 'boolean', default: false },
    help: { type: 'boolean', default: false },
  },
});

if (values.help) {
  console.log(`Native lighting qualification
node --import tsx scripts/qualification/lighting/run.ts --baseline <independent built checkout> [options]
--scenarios all|${lightingScenarios.join(',')}
--resolutions 1280x720,1920x1080,2560x1440 --qualities balanced,high --scales 0.5,1
--lights 1,8,32 --occluders 24,144 --sprites 2000 --backends webgl2,webgpu
--shadow-filler cpu|gpu           Lightmap shadow rows from the CPU walk or the experimental GPU march (default cpu)
  (direct-forward ignores occluders: Forward lighting casts no shadows;
   direct-transmission turns every Lightmap occluder into a colored transmission sheet
   and skips occluder counts above the 64-sheet limit)
--compare-lists                     Only linear, clustered and auto arms of interior-many-lights
--light-layout ${lightLayouts.join('|')}  Point-light placement of interior-many-lights (default uniform)
--repeats 3 --warmup 60 --frames 180 --expect-adapter "RTX 5070 Ti"
--software --source --allow-dirty   Explicit diagnostic only
--compile-only                    Compile fixtures without launching a browser; diagnostic only
--record-motion                   Additional uninstrumented video run per cell; not a timing sample
--cpu-profile                     Additional V8 CPU and allocation profiles per cell (.cpuprofile, .heapprofile);
                                  not a timing sample; summarize with cpu-profile-summary.ts
--executable-path <chromium> --headless --output <new directory>

Spatial arms share one scene: direct, ray-march, visibility-bitmask. The incremental
GI comparison includes surface capture, gather/AO, reconstruction/composition and
extra resource operations. GPU queue spans include submission gaps; pass sums do
not include uploads. Neither is presentation latency. WebGL2 reports whole-frame
GPU spans only. Spatial GI is stateless; Radiance bounce retains its native history. Physical target assessment still
requires separate visual acceptance, no missing timestamps and exact source evidence.`);
  process.exit(0);
}

const hash = (bytes: string | Uint8Array): string => createHash('sha256').update(bytes).digest('hex');
const git = (root: string, args: string[]): string => execFileSync('git', args, { cwd: root, encoding: 'utf8' }).trim();

const integer = (text: string, name: string, min: number, max: number): number => {
  const value = Number(text);
  assert(Number.isInteger(value) && value >= min && value <= max, `${name}: expected integer ${min}..${max}`);

  return value;
};

const select = <T extends string>(input: string, allowed: readonly T[]): T[] => {
  const list = input.split(',');
  assert(
    list.length > 0 && list.every(value => allowed.includes(value as T)) && new Set(list).size === list.length,
    `Invalid selection: ${input}`,
  );

  return list as T[];
};

const candidate = realpathSync(values.candidate);
const baseline = values.baseline === undefined ? null : realpathSync(values.baseline);
assert(candidate !== baseline, 'Use independent baseline and candidate checkouts.');
assert(
  values.software || (!values.source && !values['allow-dirty'] && !values['compile-only'] && !values['software-vulkan']),
  'Diagnostic flags require --software.',
);
const scenarios = values.scenarios === 'all' ? [...lightingScenarios] : select(values.scenarios, lightingScenarios);
const backends = select(values.backends, ['webgl2', 'webgpu'] as const);
const qualities = select(values.qualities, ['low', 'balanced', 'high'] as const);
const resolutions = values.resolutions.split(',').map(value => {
  const match = /^(\d+)x(\d+)$/.exec(value);
  assert(match !== null, `Invalid resolution ${value}`);

  return [integer(match[1], 'width', 64, 7680), integer(match[2], 'height', 64, 4320)] as const;
});
const scales = values.scales.split(',').map(Number);
assert(
  scales.every(value => value >= 0.25 && value <= 1),
  'Resolution scales must be in [0.25, 1].',
);
const lights = values.lights.split(',').map(value => integer(value, 'lights', 1, 4096));
assert(
  !scenarios.some(scenario => scenario.startsWith('radiance-')) || lights.every(count => count <= 64),
  'Radiance scenarios accept at most 64 lights.',
);
assert(
  !scenarios.some(scenario => scenario.startsWith('direct-')) || lights.every(count => count <= 256),
  'Direct 2D scenarios accept at most 256 lights.',
);
const [lightLayout] = select(values['light-layout'], lightLayouts);
assert(lightLayout !== undefined && !values['light-layout'].includes(','), 'Choose one --light-layout.');
const occluders = values.occluders.split(',').map(value => integer(value, 'occluders', 1, 1024));
const shadowFiller = values['shadow-filler'];
assert(shadowFiller === 'cpu' || shadowFiller === 'gpu', 'Choose --shadow-filler cpu or gpu.');
// One Lightmap accepts at most 64 transmission sheets (maxTransmissionSegments); larger counts would throw in the fixture.
const casterCounts = (scenario: LightingScenario): number[] =>
  scenario === 'direct-transmission' ? occluders.filter(count => count <= 64) : occluders;

if (scenarios.includes('direct-transmission') && casterCounts('direct-transmission').length < occluders.length) {
  console.log('direct-transmission skips occluder counts above the 64-sheet Lightmap limit.');
}

const sprites = integer(values.sprites, 'sprites', 0, 100000);
const repeats = integer(values.repeats, 'repeats', 1, 20);
const warmup = integer(values.warmup, 'warmup', 1, 3600);
const frames = integer(values.frames, 'frames', 2, 3600);
const timeout = integer(values['timeout-ms'], 'timeout', 1000, 900000);
const output = resolve(
  values.output ?? join(candidate, '.workspace/lighting-qualification', new Date().toISOString().replaceAll(/[:.]/g, '-')),
);
assert(!existsSync(output), 'Choose a new output directory; earlier evidence is never overwritten.');
mkdirSync(output, { recursive: true });
interface Cell {
  id: string;
  settings: LightingSettings;
  repeat: number;
  workloadSha256: string;
  status: 'running' | 'passed' | 'failed';
  error: string | null;
  observation: LightingObservation | null;
  summary: ReturnType<typeof summarizeLighting> | null;
  errors: string[];
  screenshot: string | null;
  screenshotSha256: string | null;
  adapter: ReturnType<typeof verifyVfxAdapter> | null;
  motion: Record<string, unknown> | null;
  cpuProfile: Record<string, unknown> | null;
}
const cells: Cell[] = [];
const bundles = new Map<string, Uint8Array>();
const bundleInfo: Array<Record<string, unknown>> = [];
const comparisons: Array<Record<string, unknown>> = [];
const report: Record<string, unknown> = {
  schema: 1,
  status: 'running',
  startedAt: new Date().toISOString(),
  settings: values,
  qualificationClass: values.software ? 'software-diagnostic' : 'physical-adapter-required',
  physicalGpuQualified: false,
  visualAcceptance: 'pending',
  targetMs: 2,
  runnerSha256: hash(readFileSync(import.meta.filename)),
  host: { platform: platform(), release: release(), cpus: cpus().map(cpu => cpu.model), totalmem: totalmem(), node: process.version },
  cells,
  bundles: bundleInfo,
  comparisons,
};
const save = (): void => writeFileSync(join(output, 'report.json'), JSON.stringify(report, null, 2));

const provenance = (root: string): Record<string, unknown> => {
  assert(realpathSync(git(root, ['rev-parse', '--show-toplevel'])) === root, 'Checkout root required.');
  const status = git(root, ['status', '--porcelain=v1', '--untracked-files=normal']);
  assert(values['allow-dirty'] || status === '', `Dirty checkout ${root}; only --software --allow-dirty accepts diagnostics.`);

  if (!values.source) {
    execFileSync(process.execPath, ['--import', 'tsx', 'scripts/check-dist-fresh.ts'], { cwd: root, stdio: 'pipe' });
  }

  return {
    head: git(root, ['rev-parse', 'HEAD']),
    tree: git(root, ['rev-parse', 'HEAD^{tree}']),
    status,
    trackedDiffSha256: hash(execFileSync('git', ['diff', '--binary', 'HEAD'], { cwd: root })),
    lockSha256: hash(readFileSync(join(root, 'pnpm-lock.yaml'))),
    packageSha256: hash(readFileSync(join(root, 'package.json'))),
    sourceStamp: existsSync(join(root, 'dist/source-stamp.json'))
      ? JSON.parse(readFileSync(join(root, 'dist/source-stamp.json'), 'utf8'))
      : null,
  };
};

const compile = (root: string, arm: 'baseline' | 'candidate', kind: 'radiance' | 'spatial'): void => {
  const source = values.source;
  const entry = join(import.meta.dirname, `${kind}-browser.ts`);
  const publicEntries = {
    '': 'src/index.ts',
    '/renderer-sdk': 'src/renderer-sdk.ts',
    '/spatial': 'packages/exojs-spatial/src/index.ts',
    '/spatial/lighting': 'packages/exojs-spatial/src/lighting/index.ts',
    '/spatial/clustered-lights': 'packages/exojs-spatial/src/clustered-lights/index.ts',
    '/lighting': 'packages/exojs-lighting/src/index.ts',
    '/vfx': 'packages/exojs-vfx/src/index.ts',
    '/particles': 'packages/exojs-particles/src/index.ts',
    '/physics': 'packages/exojs-physics/src/index.ts',
  };
  const alias = Object.fromEntries(
    Object.entries(publicEntries).map(([name, path]) => [
      `@codexo/exojs${name}`,
      join(root, source ? path : `dist/esm${name === '' ? '' : name}/index.js`),
    ]),
  );
  alias['@codexo/exojs/renderer-sdk'] = join(root, source ? 'src/renderer-sdk.ts' : 'dist/esm/renderer-sdk.js');
  alias['@examples/runtime'] = join(repository, 'examples/shared/runtime.ts');
  const filename = `${arm}-${kind}.js`;
  const built = buildSync({
    absWorkingDir: root,
    entryPoints: [entry],
    outfile: join(output, filename),
    bundle: true,
    minify: true,
    format: 'esm',
    platform: 'browser',
    target: 'es2022',
    write: false,
    sourcemap: 'external',
    metafile: true,
    alias,
    conditions: source
      ? [
          '@codexo/exojs-source',
          '@codexo/exojs-spatial-source',
          '@codexo/exojs-lighting-source',
          '@codexo/exojs-vfx-source',
          '@codexo/exojs-particles-source',
        ]
      : [],
    define: createBuildDefinesFromRepo({ mode: 'production', packageDir: root, cwd: root }),
    loader: { '.vert': 'text', '.frag': 'text', '.wgsl': 'text' },
    logLevel: 'silent',
  });

  for (const file of built.outputFiles) {
    writeFileSync(file.path, file.contents);

    if (file.path.endsWith(filename)) {
      bundles.set(`/${filename}`, file.contents);
    }
  }

  const bytes = bundles.get(`/${filename}`)!;
  const inputs = Object.keys(built.metafile.inputs)
    .sort()
    .map(path => ({ path, sha256: hash(readFileSync(resolve(root, path))) }));
  bundleInfo.push({ arm, kind, filename, sha256: hash(bytes), bytes: bytes.byteLength, inputs, metafile: built.metafile });
};

const server = createServer((request, response) => {
  const url = new URL(request.url ?? '/', 'http://127.0.0.1');

  if (bundles.has(url.pathname)) {
    response.writeHead(200, { 'content-type': 'text/javascript', 'cache-control': 'no-store' });
    response.end(bundles.get(url.pathname));
  } else if (url.pathname === '/' && bundles.has(`/${url.searchParams.get('bundle')}`)) {
    response.writeHead(200, { 'content-type': 'text/html', 'cache-control': 'no-store' });
    response.end(
      `<!doctype html><meta charset="utf-8"><style>html,body{margin:0;background:#000;overflow:hidden}canvas{display:block}</style><script type="module" src="/${url.searchParams.get('bundle')}"></script>`,
    );
  } else if (url.pathname === '/favicon.ico') {
    response.writeHead(204);
    response.end();
  } else {
    response.writeHead(404);
    response.end();
  }
});
const kindOf = lightingScenarioKind;
// Physical timings share the host with other benchmark owners: hold the machine-wide lease for the whole run
// unless a parent process already holds it. Acquisition fails fast while another owner is measuring.
const lease = values.software || values['compile-only'] ? null : acquireBenchmarkLease();

if (lease !== null) {
  report['benchmarkLock'] = lease.path;
}

try {
  report['candidate'] = provenance(candidate);

  if (baseline !== null) {
    report['baseline'] = provenance(baseline);
  }

  for (const kind of new Set(scenarios.map(kindOf))) {
    compile(candidate, 'candidate', kind);

    if (kind === 'radiance' && baseline !== null) {
      compile(baseline, 'baseline', kind);
    }
  }

  if (values['compile-only']) {
    report['status'] = 'compiled-only';
  } else {
    await new Promise<void>((ready, reject) => {
      server.once('error', reject);
      server.listen(0, '127.0.0.1', ready);
    });
    const address = server.address();
    assert(address !== null && typeof address !== 'string');

    for (const backend of backends) {
      const args = [...new Set([...getVfxLaunchArgs(backend, values.software, values['software-vulkan']), '--enable-precise-memory-info'])];
      const browser = await chromium.launch({
        headless: values.software || values.headless,
        args,
        ...(values['executable-path'] === undefined ? { channel: 'chromium' } : { executablePath: values['executable-path'] }),
      });
      report[`browser-${backend}`] = { version: browser.version(), args };

      try {
        for (let repeat = 1; repeat <= repeats; repeat++) {
          const ordered = scenarios.slice(repeat % scenarios.length).concat(scenarios.slice(0, repeat % scenarios.length));

          for (const scenario of ordered) {
            for (const [width, height] of resolutions) {
              const spatial = kindOf(scenario) === 'spatial';

              for (const quality of qualities) {
                for (const resolutionScale of scales) {
                  // Only interior-many-lights varies spatial point lights; other spatial scenes keep their three lamps.
                  for (const count of scenario === 'interior-many-lights' || !spatial ? lights : [3]) {
                    for (const casters of spatial ? [0] : casterCounts(scenario)) {
                      const arms: LightingArm[] =
                        scenario === 'interior-many-lights'
                          ? values['compare-lists']
                            ? ['linear', 'clustered', 'auto']
                            : ['fixed-list', 'clustered', 'auto', 'list-only']
                          : spatial
                            ? ['direct', 'ray-march', 'visibility-bitmask']
                            : baseline === null
                              ? ['candidate']
                              : ['baseline', 'candidate'];
                      const rotated = arms.slice(repeat % arms.length).concat(arms.slice(0, repeat % arms.length));

                      for (const arm of rotated) {
                        const settings: LightingSettings = {
                          backend,
                          scenario,
                          arm,
                          width,
                          height,
                          quality,
                          resolutionScale,
                          lights: count,
                          lightLayout,
                          occluders: casters,
                          sprites,
                          shadowFiller,
                          warmup,
                          frames,
                          timing: true,
                        };
                        const workload = { ...settings, arm: undefined, timing: undefined };
                        const id = `${String(cells.length + 1).padStart(4, '0')}-${backend}-${scenario}-${arm}-${width}x${height}-r${repeat}`;
                        const cell: Cell = {
                          id,
                          settings,
                          repeat,
                          workloadSha256: hash(JSON.stringify(workload)),
                          status: 'running',
                          error: null,
                          observation: null,
                          summary: null,
                          errors: [],
                          screenshot: null,
                          screenshotSha256: null,
                          adapter: null,
                          motion: null,
                          cpuProfile: null,
                        };
                        cells.push(cell);
                        save();
                        const bundle = `${arm === 'baseline' ? 'baseline' : 'candidate'}-${kindOf(scenario)}.js`;
                        const context = await browser.newContext({ viewport: { width, height }, deviceScaleFactor: 1 });

                        try {
                          const page = await context.newPage();
                          page.on('pageerror', error => cell.errors.push(error.message));
                          page.on('console', message => {
                            const type = message.type();
                            const detail = message.text();
                            const nativeFailure =
                              type === 'warning' &&
                              /\bGL_(?:INVALID_(?:OPERATION|FRAMEBUFFER_OPERATION|VALUE|ENUM)|OUT_OF_MEMORY)\b/.test(detail);

                            if (type === 'error' || nativeFailure) {
                              const { url } = message.location();
                              cell.errors.push(url ? `${url}: ${detail}` : detail);
                            }
                          });
                          await page.addInitScript(settings => {
                            (window as unknown as { __EXO_LIGHTING_SETTINGS__: LightingSettings }).__EXO_LIGHTING_SETTINGS__ = settings;
                          }, settings);
                          await page.goto(`http://127.0.0.1:${address.port}/?bundle=${bundle}`);
                          await page.waitForFunction(
                            () =>
                              ['complete', 'failed'].includes(
                                (window as unknown as { __EXO_LIGHTING_RESULT__?: LightingObservation }).__EXO_LIGHTING_RESULT__?.status ??
                                  '',
                              ),
                            undefined,
                            { timeout },
                          );
                          cell.observation = await page.evaluate(
                            () => (window as unknown as { __EXO_LIGHTING_RESULT__: LightingObservation }).__EXO_LIGHTING_RESULT__,
                          );
                          const observed = cell.observation;
                          assert(observed.status === 'complete', observed.error ?? 'Incomplete observation');
                          assert(cell.errors.length === 0 && observed.errors.length === 0, [...cell.errors, ...observed.errors].join('; '));
                          assert(observed.samples.length === frames, 'Missing CPU frame samples.');
                          assert(
                            JSON.stringify(observed.metadata['actualBackbuffer']) === JSON.stringify([width, height]),
                            'Actual output resolution differs.',
                          );
                          assert(
                            observed.samples.every(sample => sample.downloadBytes === 0),
                            'Unexpected ordinary-execution readback.',
                          );
                          assert(observed.adapter !== null, 'Adapter identity missing.');
                          cell.adapter = verifyVfxAdapter(observed.adapter, values['expect-adapter'], values.software);
                          assert(values.software || cell.adapter.verified, cell.adapter.reason);

                          if (!values.software) {
                            assert(
                              observed.gpuSamples.length === frames,
                              'Physical qualification requires a unique GPU timestamp sample for every measured frame.',
                            );
                            assert(
                              observed.gpuSamples.every(
                                sample => sample.queueSpanMs !== null && Number.isFinite(sample.queueSpanMs) && sample.queueSpanMs >= 0,
                              ),
                              'Invalid GPU timestamps.',
                            );
                          }

                          cell.summary = summarizeLighting(observed);
                          cell.screenshot = `${id}.png`;
                          const captured = /^data:image\/png;base64,([A-Za-z0-9+/=]+)$/.exec(observed.finalFramePng ?? '');
                          assert(captured !== null, 'Final native frame was not captured before scene teardown.');
                          const png = Buffer.from(captured[1], 'base64');
                          assert(png.readUInt32BE(16) === width && png.readUInt32BE(20) === height, 'Captured dimensions differ.');
                          writeFileSync(join(output, cell.screenshot), png);
                          cell.screenshotSha256 = hash(png);
                          observed.finalFramePng = null;
                          cell.status = 'passed';
                          console.log(`${id}: passed; queue median ${cell.summary['gpuQueueSpanMs']?.median ?? 'unavailable'}ms`);
                        } catch (error) {
                          cell.status = 'failed';
                          cell.error = error instanceof Error ? error.message : String(error);
                          console.error(`${id}: ${cell.error}`);
                        } finally {
                          await context.close();
                          save();
                        }

                        if (values['record-motion'] && cell.status === 'passed') {
                          const motionDirectory = join(output, `${id}-motion`);
                          mkdirSync(motionDirectory);
                          const motionContext = await browser.newContext({
                            viewport: { width, height },
                            deviceScaleFactor: 1,
                            recordVideo: { dir: motionDirectory, size: { width, height } },
                          });
                          const page = await motionContext.newPage();

                          try {
                            await page.addInitScript(
                              settings => {
                                (window as unknown as { __EXO_LIGHTING_SETTINGS__: LightingSettings }).__EXO_LIGHTING_SETTINGS__ = settings;
                              },
                              { ...settings, timing: false },
                            );
                            await page.goto(`http://127.0.0.1:${address.port}/?bundle=${bundle}`);
                            await page.waitForFunction(
                              () =>
                                ['complete', 'failed'].includes(
                                  (window as unknown as { __EXO_LIGHTING_RESULT__?: LightingObservation }).__EXO_LIGHTING_RESULT__
                                    ?.status ?? '',
                                ),
                              undefined,
                              { timeout },
                            );
                            const result = await page.evaluate(
                              () => (window as unknown as { __EXO_LIGHTING_RESULT__: LightingObservation }).__EXO_LIGHTING_RESULT__,
                            );
                            assert(result.status === 'complete', result.error ?? 'Motion run incomplete');
                            await motionContext.close();
                            const path = await page.video()!.path();
                            cell.motion = {
                              file: path,
                              sha256: hash(readFileSync(path)),
                              instrumentation: false,
                              presentation:
                                'Playwright video wall-clock capture; scene simulation steps fixed at1/60s, capture frames not deterministic',
                            };
                          } catch (error) {
                            cell.status = 'failed';
                            cell.error = String(error);
                            await motionContext.close();
                          }

                          save();
                        }

                        if (values['cpu-profile'] && cell.status === 'passed') {
                          const profileContext = await browser.newContext({ viewport: { width, height }, deviceScaleFactor: 1 });
                          const page = await profileContext.newPage();

                          try {
                            const session = await profileContext.newCDPSession(page);
                            await session.send('Profiler.enable');
                            await session.send('Profiler.setSamplingInterval', { interval: 100 });
                            await page.addInitScript(
                              settings => {
                                (window as unknown as { __EXO_LIGHTING_SETTINGS__: LightingSettings }).__EXO_LIGHTING_SETTINGS__ = settings;
                              },
                              { ...settings, timing: false },
                            );
                            const samplingInterval = 32768;
                            await session.send('HeapProfiler.startSampling', {
                              samplingInterval,
                              includeObjectsCollectedByMajorGC: true,
                              includeObjectsCollectedByMinorGC: true,
                            });
                            await session.send('Profiler.start');
                            await page.goto(`http://127.0.0.1:${address.port}/?bundle=${bundle}`);
                            await page.waitForFunction(
                              () =>
                                ['complete', 'failed'].includes(
                                  (window as unknown as { __EXO_LIGHTING_RESULT__?: LightingObservation }).__EXO_LIGHTING_RESULT__
                                    ?.status ?? '',
                                ),
                              undefined,
                              { timeout },
                            );
                            const { profile } = await session.send('Profiler.stop');
                            const allocations = await session.send('HeapProfiler.stopSampling');
                            const result = await page.evaluate(
                              () => (window as unknown as { __EXO_LIGHTING_RESULT__: LightingObservation }).__EXO_LIGHTING_RESULT__,
                            );
                            assert(result.status === 'complete', result.error ?? 'Profiled run incomplete');
                            const path = join(output, `${id}.cpuprofile`);
                            const heapPath = join(output, `${id}.heapprofile`);
                            writeFileSync(heapPath, JSON.stringify(allocations.profile));
                            writeFileSync(path, JSON.stringify(profile));
                            cell.cpuProfile = {
                              file: path,
                              sha256: hash(readFileSync(path)),
                              samplingIntervalUs: 100,
                              allocations: {
                                file: heapPath,
                                sha256: hash(readFileSync(heapPath)),
                                samplingIntervalBytes: samplingInterval,
                              },
                              scope:
                                'Includes load and warmup, GPU timing off. V8 allocation estimates include collected objects. Profiling perturbs timing.',
                            };
                          } catch (error) {
                            // Attribution only: a failed profile leaves the cell's timing result as it was.
                            cell.cpuProfile = { error: String(error) };
                          } finally {
                            await profileContext.close();
                          }

                          save();
                        }
                      }
                    }
                  }
                }
              }
            }
          }
        }
      } finally {
        await browser.close();
      }
    }

    for (const cell of cells.filter(
      value => value.status === 'passed' && ['ray-march', 'visibility-bitmask'].includes(value.settings.arm),
    )) {
      const direct = cells.find(
        value =>
          value.status === 'passed' &&
          value.settings.arm === 'direct' &&
          value.workloadSha256 === cell.workloadSha256 &&
          value.repeat === cell.repeat,
      );

      if (direct?.observation === null || direct === undefined || cell.observation === null) {
        continue;
      }

      const baselineFrames = new Map(direct.observation.gpuSamples.map(frame => [frame.frame, frame.queueSpanMs]));
      const delta = cell.observation.gpuSamples.flatMap(frame => {
        const before = baselineFrames.get(frame.frame);

        return before === null || before === undefined || frame.queueSpanMs === null ? [] : [frame.queueSpanMs - before];
      });
      comparisons.push({
        cell: cell.id,
        direct: direct.id,
        incrementalQueueSpanMs: summarizeVfxSamples(delta),
        scope:
          'Matched-frame complete GI+AO overhead including capture, all prerequisite/resource/composition work and GPU queue submission gaps; not exclusive shader execution time.',
        targetQualified: false,
        reason: 'Performance statistics do not replace independent visual acceptance and hardware qualification.',
      });
    }

    report['status'] = cells.some(cell => cell.status === 'failed') ? 'failed' : 'completed';

    if (report['status'] === 'failed') {
      process.exitCode = 1;
    }
  }
} catch (error) {
  report['status'] = 'failed';
  report['error'] = error instanceof Error ? `${error.name}: ${error.message}` : String(error);
  process.exitCode = 1;
} finally {
  server.close();
  lease?.release();
  report['finishedAt'] = new Date().toISOString();
  save();
}
