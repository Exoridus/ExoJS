/** Matched native spatial/2D and independent renderer qualification. No GPU waits inside measured frames. */
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { cpus, freemem, loadavg, platform, release, totalmem } from 'node:os';
import { join, resolve } from 'node:path';
import { parseArgs } from 'node:util';

import { createBuildDefinesFromRepo } from '@codexo/exojs-config/build-defines';
import { buildSync, type Metafile } from 'esbuild';
import { chromium } from 'playwright';

import { getVfxLaunchArgs, verifyVfxAdapter } from '../vfx-performance-report.ts';
import { planArms, type QualificationArm, unchangedSpatialWorld } from './campaign.ts';
import { compareCells, summarizeComparisons } from './comparisons.ts';
import {
  assertNoUncapturedGpuErrors,
  type BrowserObservation,
  type BrowserSettings,
  CORE2D_SCENARIOS,
  type QualificationBackend,
  type QualificationScenario,
  SPATIAL_SCENARIOS,
  summarizeFrames,
} from './contracts.ts';
import { summarizeCpuProfile } from './cpu-profile.ts';
import type { CpuFrameInterval } from './frame-profile.ts';

const repository = resolve(import.meta.dirname, '../../..');
const { values } = parseArgs({
  options: {
    candidate: { type: 'string', default: repository },
    baseline: { type: 'string' },
    'previous-candidate': { type: 'string' },
    output: { type: 'string' },
    backends: { type: 'string', default: 'webgl2,webgpu' },
    scenarios: { type: 'string', default: SPATIAL_SCENARIOS.join(',') },
    counts: { type: 'string', default: '1000,10000' },
    width: { type: 'string', default: '960' },
    height: { type: 'string', default: '600' },
    repeats: { type: 'string', default: '3' },
    warmup: { type: 'string', default: '60' },
    frames: { type: 'string', default: '180' },
    'timeout-ms': { type: 'string', default: '180000' },
    'expect-adapter': { type: 'string', default: 'RTX 5070 Ti' },
    'executable-path': { type: 'string' },
    'three-module': { type: 'string' },
    visibility: { type: 'string', default: 'auto' },
    software: { type: 'boolean', default: false },
    'software-vulkan': { type: 'boolean', default: false },
    source: { type: 'boolean', default: false },
    'allow-dirty': { type: 'boolean', default: false },
    headless: { type: 'boolean', default: false },
    'gpu-timing': { type: 'boolean', default: true },
    'disable-gpu-timing': { type: 'boolean', default: false },
    'allocation-profile': { type: 'boolean', default: false },
    'cpu-profile': { type: 'boolean', default: false },
    help: { type: 'boolean', default: false },
  },
});

if (values.help) {
  console.log(`Production spatial qualification
node --import tsx scripts/qualification/spatial/run.ts [options]

--candidate <checkout>        Production candidate (default this checkout)
--baseline <checkout>         Independent built baseline; adds matched spatial and 2D cells
--previous-candidate <path>   Independent earlier candidate; adds a third native arm
--scenarios <comma-list|all>  ${[...SPATIAL_SCENARIOS, ...CORE2D_SCENARIOS].join(',')}
--counts 1000,10000 --width 960 --height 600 --repeats 3 --warmup 60 --frames 180
--backends webgl2,webgpu --expect-adapter "RTX 5070 Ti"
--software                   Software diagnostic; never physical qualification
--software-vulkan            Software Vulkan canvas recipe for WebGPU
--source --allow-dirty        Source diagnostic only; requires --software
--three-module <module>       Optional pinned Three.js reference, WebGL2 only
--visibility auto|cpu|gpu     Requested explicit-population strategy; baseline capability is recorded
--disable-gpu-timing          Diagnostic isolation; report unavailable GPU samples
--allocation-profile         Separate CDP sampled allocation run (timing perturbed)
--cpu-profile                Separate CDP sampled CPU profile (timing perturbed)
--output <new directory>      Preserve raw samples, browser errors, PNGs, bundles/maps
--executable-path <chromium> --headless --timeout-ms 180000

Retained hierarchy diagnostics include graph-full-dynamic, hierarchy-static,
hierarchy-sparse (1% of 128-leaf parents), hierarchy-deep (64 ancestors), and
hierarchy-deep-static. multi-view-shadows renders two cameras with one light.
Run --counts 100000 separately for large-population diagnostics; instanced cells
preallocate that capacity, while graph cells construct the recorded node hierarchy.

Physical mode requires fresh distributions and clean checkouts. Actual adapter labels,
source identities, compiled/served hashes and failures are recorded. No failed check
is converted into a skipped or passing result. Queue completion is probed once after
the measured frames; it is not GPU execution time or presentation latency.`);
  process.exit(0);
}

const integer = (text: string, label: string, minimum: number, maximum: number): number => {
  const number = Number(text);
  assert(Number.isInteger(number) && number >= minimum && number <= maximum, `${label} must be ${minimum}..${maximum}.`);

  return number;
};

const select = <T extends string>(text: string, allowed: readonly T[], label: string): T[] => {
  const list = text.split(',').map(value => value.trim());
  assert(list.length > 0 && list.every(value => allowed.includes(value as T)), `Invalid ${label}: ${text}`);
  assert(new Set(list).size === list.length, `Duplicate ${label}.`);

  return list as T[];
};

const hash = (bytes: string | Uint8Array): string => createHash('sha256').update(bytes).digest('hex');
const git = (root: string, args: string[]): string => execFileSync('git', args, { cwd: root, encoding: 'utf8' }).trim();
const message = (error: unknown): string => (error instanceof Error ? `${error.name}: ${error.message}` : String(error));
const candidate = realpathSync(values.candidate);
const baseline = values.baseline === undefined ? null : realpathSync(values.baseline);
const previous = values['previous-candidate'] === undefined ? null : realpathSync(values['previous-candidate']);
assert(candidate !== baseline, 'Baseline and candidate must be independent checkouts.');
assert(previous === null || (previous !== candidate && previous !== baseline), 'The previous candidate must be an independent checkout.');
assert(!(values['cpu-profile'] && values['allocation-profile']), 'Run CPU and allocation sampling separately.');
assert(
  values.software || (!values.source && !values['allow-dirty'] && !values['software-vulkan']),
  'Diagnostic source/dirty/software flags require --software.',
);
const allScenarios = [...SPATIAL_SCENARIOS, ...CORE2D_SCENARIOS] as const;
const scenarios = values.scenarios === 'all' ? [...allScenarios] : select(values.scenarios, allScenarios, 'scenarios');
const backends = select(values.backends, ['webgl2', 'webgpu'] as const, 'backends');
const visibility = select(values.visibility, ['auto', 'cpu', 'gpu'] as const, 'visibility');
assert(visibility.length === 1, 'Select one visibility strategy per capture.');
const counts = values.counts.split(',').map(value => integer(value, 'count', 1, 1_000_000));
assert(new Set(counts).size === counts.length, 'Duplicate counts.');
const repeats = integer(values.repeats, 'repeats', 1, 20);
const warmup = integer(values.warmup, 'warmup', 1, 3600);
const frames = integer(values.frames, 'frames', 2, 3600);
const width = integer(values.width, 'width', 64, 7680);
const height = integer(values.height, 'height', 64, 4320);
const timeout = integer(values['timeout-ms'], 'timeout-ms', 1000, 900000);
const output = resolve(
  values.output ?? join(candidate, '.workspace/spatial-qualification', new Date().toISOString().replaceAll(/[:.]/g, '-')),
);
assert(!existsSync(output), 'Evidence output already exists. Choose a new directory to preserve every attempt.');
mkdirSync(output, { recursive: true });

const threeModule = values['three-module'] === undefined ? null : realpathSync(values['three-module']);

interface Cell {
  readonly arm: QualificationArm;
  readonly backend: QualificationBackend;
  readonly scenario: QualificationScenario;
  readonly count: number;
  readonly repeat: number;
  status: 'running' | 'passed' | 'failed';
  error: string | null;
  observation: BrowserObservation | null;
  summary: ReturnType<typeof summarizeFrames> | null;
  adapterVerification: ReturnType<typeof verifyVfxAdapter> | null;
  screenshot: string | null;
  screenshotSha256: string | null;
  readonly pageErrors: string[];
  readonly consoleErrors: string[];
  allocationProfile: string | null;
  cpuProfile: string | null;
  cpuProfileSummary: string | null;
  cpuProfileClock: { navigationStartUs: number; timestampUs: number; pageNowMs: number } | null;
  readonly hostActivityBefore: { loadAverage: number[]; freeMemory: number };
  hostActivityAfter: { loadAverage: number[]; freeMemory: number } | null;
}
const cells: Cell[] = [];
const bundles = new Map<string, Uint8Array>();
const bundleInfo: Array<{ arm: string; kind: string; sha256: string; bytes: number; metafile: Metafile }> = [];
const harnessFiles = readdirSync(import.meta.dirname)
  .filter(file => file.endsWith('.ts'))
  .sort()
  .map(path => ({ path, sha256: hash(readFileSync(join(import.meta.dirname, path))) }));
const report: Record<string, unknown> = {
  schema: 2,
  startedAt: new Date().toISOString(),
  status: 'running',
  settings: values,
  physicalGpuQualified: false,
  measurementMode: values.source ? 'production-source-diagnostic' : 'production-distribution',
  qualificationClass: values.software ? 'software-diagnostic' : 'physical-adapter-required',
  timingPerturbedByAllocationSampling: values['allocation-profile'],
  timingPerturbedByCpuSampling: values['cpu-profile'],
  cpuSamplingIntervalUs: values['cpu-profile'] ? 100 : null,
  runnerSha256: hash(readFileSync(import.meta.filename)),
  harness: { sha256: hash(JSON.stringify(harnessFiles)), files: harnessFiles },
  host: { platform: platform(), release: release(), cpus: cpus().map(cpu => cpu.model), totalMemory: totalmem(), node: process.version },
  cells,
  bundles: bundleInfo,
};
const save = (): void => writeFileSync(join(output, 'report.json'), JSON.stringify(report, null, 2));

const provenance = (root: string): Record<string, unknown> => {
  assert(realpathSync(git(root, ['rev-parse', '--show-toplevel'])) === root, 'Each arm must name a Git checkout root.');
  const status = git(root, ['status', '--porcelain=v1', '--untracked-files=normal']);
  assert(values['allow-dirty'] || status === '', `Checkout is dirty: ${root}. Use --software --allow-dirty for diagnostics.`);

  if (!values.source) {
    execFileSync(process.execPath, ['--import', 'tsx', 'scripts/check-dist-fresh.ts'], { cwd: root, stdio: 'pipe' });
  }

  const transform = readFileSync(join(root, 'src/rendering/TransformBuffer.ts'), 'utf8');
  const floats = Number(/TRANSFORM_FLOATS_PER_ROW\s*=\s*(\d+)/.exec(transform)?.[1]);
  const tint = Number(/TRANSFORM_TINT_BYTES_PER_ROW\s*=\s*(\d+)/.exec(transform)?.[1]);
  assert(floats === 8 && tint === 4, 'The existing 2D GPU layout must remain 32 transform bytes plus 4 tint bytes.');

  return {
    root,
    head: git(root, ['rev-parse', 'HEAD']),
    tree: git(root, ['rev-parse', 'HEAD^{tree}']),
    status,
    trackedDiffSha256: hash(execFileSync('git', ['diff', '--binary', 'HEAD'], { cwd: root })),
    packageSha256: hash(readFileSync(join(root, 'package.json'))),
    lockSha256: hash(readFileSync(join(root, 'pnpm-lock.yaml'))),
    transformSourceSha256: hash(transform),
    transformFloats: floats,
    tintBytes: tint,
    combined2dTransformBytes: floats * 4 + tint,
    sourceStamp: existsSync(join(root, 'dist/source-stamp.json'))
      ? JSON.parse(readFileSync(join(root, 'dist/source-stamp.json'), 'utf8'))
      : null,
  };
};

const compile = (root: string, arm: 'baseline' | 'previous' | 'candidate', kind: 'core' | 'spatial'): void => {
  const entry = join(import.meta.dirname, kind === 'core' ? 'core2d-browser.ts' : 'spatial-browser.ts');
  const source = values.source;
  const gpuEntry = join(root, source ? 'packages/exojs-spatial/src/gpu.ts' : 'dist/esm/spatial/gpu.js');
  const alias: Record<string, string> = {
    '@codexo/exojs': join(root, source ? 'src/index.ts' : 'dist/esm/index.js'),
    '@codexo/exojs/renderer-sdk': join(root, source ? 'src/renderer-sdk.ts' : 'dist/esm/renderer-sdk.js'),
    '@codexo/exojs/spatial': join(root, source ? 'packages/exojs-spatial/src/index.ts' : 'dist/esm/spatial/index.js'),
    '@codexo/exojs/spatial/gpu': existsSync(gpuEntry) ? gpuEntry : join(import.meta.dirname, 'gpu-unavailable.ts'),
    '@codexo/exojs/physics': join(root, source ? 'packages/exojs-physics/src/index.ts' : 'dist/esm/physics/index.js'),
    '@codexo/exojs/vfx': join(root, source ? 'packages/exojs-vfx/src/index.ts' : 'dist/esm/vfx/index.js'),
    '@codexo/exojs/particles': join(root, source ? 'packages/exojs-particles/src/index.ts' : 'dist/esm/particles/index.js'),
  };
  const name = `${arm}-${kind}.js`;
  const built = buildSync({
    absWorkingDir: root,
    entryPoints: [entry],
    outfile: join(output, name),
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
      ? ['@codexo/exojs-source', '@codexo/exojs-spatial-source', '@codexo/exojs-particles-source', '@codexo/exojs-vfx-source']
      : [],
    define: {
      ...createBuildDefinesFromRepo({ mode: 'production', packageDir: root, cwd: root }),
      __EXO_SPATIAL_CPU_PROFILE__: String(values['cpu-profile']),
    },
    loader: { '.vert': 'text', '.frag': 'text', '.wgsl': 'text' },
    logLevel: 'silent',
  });

  for (const file of built.outputFiles) {
    writeFileSync(file.path, file.contents);

    if (file.path.endsWith(name)) {
      bundles.set(`/${name}`, file.contents);
    }
  }

  const bytes = bundles.get(`/${name}`);
  assert(bytes !== undefined);

  if (kind === 'core') {
    const emitted = Object.values(built.metafile.outputs).flatMap(value => Object.entries(value.inputs));
    assert(
      !emitted.some(([path, value]) => value.bytesInOutput > 0 && /(?:^|\/)(?:packages\/exojs-spatial\/|dist\/esm\/spatial\/)/.test(path)),
      'Spatial code leaked into the pure 2D emitted bundle.',
    );
  }

  bundleInfo.push({ arm, kind, sha256: hash(bytes), bytes: bytes.byteLength, metafile: built.metafile });
};

const compileThree = (): void => {
  assert(threeModule !== null);
  report['threeReference'] = {
    module: threeModule,
    moduleSha256: hash(readFileSync(threeModule)),
    package: JSON.parse(readFileSync(resolve(threeModule, '../../package.json'), 'utf8')),
  };

  for (const name of ['three-browser.js', 'three-reference.js']) {
    const options =
      name === 'three-browser.js'
        ? { entryPoints: [join(import.meta.dirname, 'three-browser.ts')] }
        : {
            stdin: {
              contents: `export * from ${JSON.stringify(threeModule)};`,
              resolveDir: candidate,
              sourcefile: 'three-reference-entry.js',
            },
          };
    const built = buildSync({
      ...options,
      absWorkingDir: candidate,
      outfile: join(output, name),
      bundle: true,
      minify: true,
      platform: 'browser',
      format: 'esm',
      target: 'es2022',
      write: false,
      metafile: true,
      sourcemap: 'external',
      define: { __EXO_SPATIAL_CPU_PROFILE__: String(values['cpu-profile']) },
      logLevel: 'silent',
    });

    for (const file of built.outputFiles) {
      writeFileSync(file.path, file.contents);

      if (file.path.endsWith(name)) {
        bundles.set(`/${name}`, file.contents);
      }
    }

    const bytes = bundles.get(`/${name}`);
    assert(bytes !== undefined);
    bundleInfo.push({ arm: 'three', kind: name, sha256: hash(bytes), bytes: bytes.byteLength, metafile: built.metafile });
  }
};

const html = (bundle: string): string =>
  `<!doctype html><meta charset="utf-8"><style>html,body{margin:0;background:#101827}canvas{display:block}</style><script type="module" src="/${bundle}"></script>`;
const server = createServer((request, response) => {
  const url = new URL(request.url ?? '/', 'http://localhost');
  const script = bundles.get(url.pathname);

  if (script !== undefined) {
    response.writeHead(200, { 'content-type': 'text/javascript', 'cache-control': 'no-store' });
    response.end(script);

    return;
  }

  if (url.pathname === '/') {
    const bundle = url.searchParams.get('bundle') ?? '';

    if (!bundles.has(`/${bundle}`)) {
      response.writeHead(404);
      response.end();

      return;
    }

    response.writeHead(200, { 'content-type': 'text/html', 'cache-control': 'no-store' });
    response.end(html(bundle));

    return;
  }

  response.writeHead(404);
  response.end();
});

const validate = (cell: Cell): void => {
  const observed = cell.observation;
  assert(observed !== null && observed.status === 'complete', observed?.error ?? 'Incomplete browser observation.');
  assertNoUncapturedGpuErrors(observed.metadata);
  assert(observed.samples.length === frames, 'The requested number of measured frames was not recorded.');
  assert(observed.adapter !== null, 'The active backend adapter identity is missing.');
  cell.adapterVerification = verifyVfxAdapter(observed.adapter, values['expect-adapter'], values.software);
  assert(values.software || cell.adapterVerification.verified, cell.adapterVerification.reason);
  assert(cell.pageErrors.length === 0, `Browser page errors: ${cell.pageErrors.join('; ')}`);

  for (const sample of observed.samples) {
    assert(Number.isFinite(sample.cpuFrameMs) && sample.cpuFrameMs >= 0, 'Invalid CPU frame duration.');
    assert(sample.downloadBytes === 0, 'Steady-state benchmark unexpectedly performed a GPU readback.');

    if (!cell.arm.startsWith('three-') && unchangedSpatialWorld(cell.scenario)) {
      assert(sample.spatial?.instanceUploadedBytes === 0, 'Unchanged spatial world transforms were uploaded after warmup.');
    }
  }

  if (!cell.arm.startsWith('three-') && unchangedSpatialWorld(cell.scenario)) {
    assert(
      new Set(observed.samples.map(value => value.preparationCount)).size === 1,
      'An unchanged world was re-prepared during measurement.',
    );
  }

  if (cell.arm.startsWith('three-')) {
    assert(
      observed.metadata['lastRenderedTrianglesIncludingComposition'] === cell.count * 12 + 6,
      'The reference did not draw the full matched population plus composition/UI.',
    );

    if (cell.scenario === 'static' || cell.scenario === 'camera') {
      assert(
        observed.samples.every(sample => sample.bufferUploadBytes === 0),
        'Static Three.js instances unexpectedly uploaded matrices.',
      );
    }
  }

  cell.summary = summarizeFrames(observed.samples);
};

try {
  report['candidate'] = provenance(candidate);

  if (baseline !== null) {
    report['baseline'] = provenance(baseline);
  }

  if (previous !== null) {
    report['previousCandidate'] = provenance(previous);
  }

  if (scenarios.some(scenario => scenario.startsWith('2d-'))) {
    compile(candidate, 'candidate', 'core');

    if (baseline !== null) {
      compile(baseline, 'baseline', 'core');
    }

    if (previous !== null) {
      compile(previous, 'previous', 'core');
    }
  }

  if (scenarios.some(scenario => !scenario.startsWith('2d-'))) {
    compile(candidate, 'candidate', 'spatial');

    if (baseline !== null) {
      compile(baseline, 'baseline', 'spatial');
    }

    if (previous !== null) {
      compile(previous, 'previous', 'spatial');
    }
  }

  if (threeModule !== null) {
    compileThree();
  }

  await new Promise<void>((ready, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', ready);
  });
  const address = server.address();
  assert(address !== null && typeof address !== 'string');
  save();

  for (const backend of backends) {
    const args = [
      ...new Set([
        ...getVfxLaunchArgs(backend, values.software, values['software-vulkan']),
        ...(values.software ? ['--use-angle=swiftshader', '--enable-unsafe-swiftshader'] : []),
        '--enable-precise-memory-info',
      ]),
    ];
    const browser = await chromium.launch({
      headless: values.software || values.headless,
      args,
      ...(values['executable-path'] === undefined ? { channel: 'chromium' } : { executablePath: values['executable-path'] }),
    });
    report[`browser-${backend}`] = { version: browser.version(), args };

    try {
      for (let repeat = 1; repeat <= repeats; repeat++) {
        const rotated = scenarios.slice(repeat % scenarios.length).concat(scenarios.slice(0, repeat % scenarios.length));

        for (const scenario of rotated) {
          for (const count of counts) {
            const { arms, threeComparison } = planArms(
              backend,
              scenario,
              repeat,
              baseline !== null,
              threeModule !== null,
              previous !== null,
            );

            for (const arm of arms) {
              const cell: Cell = {
                arm,
                backend,
                scenario,
                count,
                repeat,
                status: 'running',
                error: null,
                observation: null,
                summary: null,
                adapterVerification: null,
                screenshot: null,
                screenshotSha256: null,
                pageErrors: [],
                consoleErrors: [],
                allocationProfile: null,
                cpuProfile: null,
                cpuProfileSummary: null,
                cpuProfileClock: null,
                hostActivityBefore: { loadAverage: loadavg(), freeMemory: freemem() },
                hostActivityAfter: null,
              };
              cells.push(cell);
              save();
              const id = `${arm}-${backend}-${scenario}-${count}-r${repeat}`;
              const context = await browser.newContext({ viewport: { width, height }, deviceScaleFactor: 1 });
              const page = await context.newPage();
              page.on('pageerror', error => cell.pageErrors.push(message(error)));
              page.on('console', item => {
                if (item.type() === 'error') {
                  cell.consoleErrors.push(item.text());
                }
              });
              const cdp = values['allocation-profile'] || values['cpu-profile'] ? await context.newCDPSession(page) : null;

              try {
                if (cdp !== null && values['allocation-profile']) {
                  await cdp.send('HeapProfiler.startSampling', {
                    samplingInterval: 32768,
                    includeObjectsCollectedByMajorGC: true,
                    includeObjectsCollectedByMinorGC: true,
                  });
                }

                if (cdp !== null && values['cpu-profile']) {
                  await cdp.send('Performance.enable');
                  await cdp.send('Profiler.enable');
                  await cdp.send('Profiler.setSamplingInterval', { interval: 100 });
                  await cdp.send('Profiler.start');
                }

                const config: BrowserSettings = {
                  backend,
                  scenario,
                  count,
                  width,
                  height,
                  warmup,
                  frames,
                  gpuTiming: values['gpu-timing'] && !values['disable-gpu-timing'],
                  comparison: threeComparison,
                  referenceMode: arm === 'three-ranges' ? 'ranges' : 'idiomatic',
                  visibility: visibility[0],
                };
                await page.addInitScript({ content: `window.__EXO_SPATIAL_SETTINGS__=${JSON.stringify(config)};` });
                const servedBundle = arm.startsWith('three-')
                  ? 'three-browser.js'
                  : `${arm}-${scenario.startsWith('2d-') ? 'core' : 'spatial'}.js`;
                await page.goto(`http://127.0.0.1:${address.port}/?bundle=${servedBundle}`, { timeout });
                await page.waitForFunction("['complete','failed'].includes(window.__EXO_SPATIAL_BENCHMARK__?.status)", undefined, {
                  timeout,
                });
                cell.observation = await page.evaluate(
                  () => (window as unknown as { __EXO_SPATIAL_BENCHMARK__: BrowserObservation }).__EXO_SPATIAL_BENCHMARK__,
                );
                const png = await page
                  .locator('canvas')
                  .first()
                  .screenshot({ path: join(output, `${id}.png`) });
                cell.screenshot = `${id}.png`;
                cell.screenshotSha256 = hash(png);
                validate(cell);
                cell.status = 'passed';
              } catch (error) {
                cell.error = message(error);
                cell.status = 'failed';
                cell.observation ??= await page
                  .evaluate(
                    () => (window as unknown as { __EXO_SPATIAL_BENCHMARK__?: BrowserObservation }).__EXO_SPATIAL_BENCHMARK__ ?? null,
                  )
                  .catch(() => null);
              } finally {
                if (cdp !== null && values['allocation-profile']) {
                  try {
                    const profile = await cdp.send('HeapProfiler.stopSampling');
                    cell.allocationProfile = `${id}.allocation.json`;
                    writeFileSync(join(output, cell.allocationProfile), JSON.stringify(profile));
                  } catch (error) {
                    cell.error = `${cell.error ?? ''} allocation sampling: ${message(error)}`;
                    cell.status = 'failed';
                  }
                }

                if (cdp !== null && values['cpu-profile']) {
                  try {
                    const { metrics } = await cdp.send('Performance.getMetrics');
                    const navigationStart = metrics.find(metric => metric.name === 'NavigationStart')?.value;
                    const timestamp = metrics.find(metric => metric.name === 'Timestamp')?.value;
                    assert(navigationStart !== undefined && timestamp !== undefined, 'CPU profile monotonic clock metadata is missing.');
                    cell.cpuProfileClock = {
                      navigationStartUs: navigationStart * 1e6,
                      timestampUs: timestamp * 1e6,
                      pageNowMs: await page.evaluate(() => performance.now()),
                    };
                    const { profile } = await cdp.send('Profiler.stop');
                    cell.cpuProfile = `${id}.cpuprofile`;
                    writeFileSync(join(output, cell.cpuProfile), JSON.stringify(profile));
                    const measured = cell.observation?.metadata['cpuProfileFrames'] as CpuFrameInterval[] | undefined;
                    assert(Array.isArray(measured) && measured.length === frames, 'CPU profile measured frame windows are incomplete.');
                    const windows = measured.map(frame => ({ startMs: frame.startMs, endMs: frame.observationMs ?? frame.endMs }));
                    const phases = [...new Set(measured.flatMap(frame => frame.phases.map(phase => phase.name)))];
                    const summary = {
                      boundary: cell.observation?.metadata['cpuProfileBoundary'],
                      samplingIntervalUs: 100,
                      timingPerturbed: true,
                      frames: measured.length,
                      completeCapture: summarizeCpuProfile(profile),
                      measuredFrames: summarizeCpuProfile(profile, windows, cell.cpuProfileClock.navigationStartUs),
                      phases: Object.fromEntries(
                        phases.map(name => [
                          name,
                          summarizeCpuProfile(
                            profile,
                            measured.flatMap(frame => frame.phases.filter(phase => phase.name === name)),
                            cell.cpuProfileClock!.navigationStartUs,
                          ),
                        ]),
                      ),
                    };
                    cell.cpuProfileSummary = `${id}.cpu-summary.json`;
                    writeFileSync(join(output, cell.cpuProfileSummary), JSON.stringify(summary, null, 2));
                    assert(
                      summary.completeCapture.clock.status !== 'unreliable',
                      'CPU profile clock regression exceeds diagnostic tolerance.',
                    );
                  } catch (error) {
                    cell.error = `${cell.error ?? ''} CPU sampling: ${message(error)}`;
                    cell.status = 'failed';
                  }
                }

                cell.hostActivityAfter = { loadAverage: loadavg(), freeMemory: freemem() };
                await context.close();
                save();
                console.log(`${cell.status}: ${id}${cell.error === null ? '' : ` — ${cell.error}`}`);
              }
            }
          }
        }
      }
    } finally {
      await browser.close();
    }
  }

  const comparisons = compareCells(cells, output);
  report['comparisons'] = comparisons;
  report['comparisonSummary'] = summarizeComparisons(comparisons);
  assert(
    comparisons.every(row => row.pixelPass),
    'Matched output comparison failed; inspect retained PNGs and pixel metrics.',
  );
  report['status'] = cells.length > 0 && cells.every(cell => cell.status === 'passed') ? 'passed' : 'failed';
  report['physicalGpuQualified'] =
    !values.software && report['status'] === 'passed' && cells.every(cell => cell.adapterVerification?.verified === true);
} catch (error) {
  report['status'] = 'failed';
  report['error'] = message(error);
} finally {
  server.close();
  report['finishedAt'] = new Date().toISOString();
  save();
  const rows = cells.map(cell => {
    const metric = (key: string): string => cell.summary?.[key]?.median.toFixed(3) ?? 'n/a';

    return `| ${cell.arm} | ${cell.backend} | ${cell.scenario} | ${cell.count} | ${cell.repeat} | ${cell.status} | ${metric('cpuFrameMs')} | ${metric('sceneDrawSubmissionMs')} | ${metric('rawFrameDeltaMs')} | ${metric('instanceUploadedBytes')} |`;
  });
  writeFileSync(
    join(output, 'summary.md'),
    `# Spatial production qualification\n\nStatus: **${String(report['status'])}**.\n\n${values.software ? 'Software adapter diagnostics. No physical GPU qualification is claimed.' : 'Physical mode requests adapter verification for every cell; inspect each verification result.'}\n\nGPU timers: ${values['gpu-timing'] && !values['disable-gpu-timing'] ? 'requested when available' : 'disabled in all arms'}. Native timing is off by ordinary default. Enabled timer and upload-counter observer work is included in CPU measurements; the native and Three timer implementations have different polling and pending-query policies.\n\n| Arm | Backend | Workload | Count | Repeat | Status | CPU frame median ms | Draw callback median ms (scope differs) | RAF interval median ms | Native instance upload median bytes |\n| --- | --- | --- | ---: | ---: | --- | ---: | ---: | ---: | ---: |\n${rows.join('\n')}\n\nNative draw-callback timing ends inside Scene.draw; Three records its full render submission, including final output. Cross-engine submission ratios are null; use the full CPU-frame interval for those comparisons. Native baseline pairs retain matching Scene.draw comparisons. Ratios divide the candidate median by the reference median within one repetition; values above one mean higher candidate cost. Pixel qualification must pass before any performance comparison is valid.\n\nNative GPU observations are asynchronous and can repeat. WebGL2 covers its command stream; WebGPU sums coordinated render passes and excludes queue uploads. Queue-drain wall time is recorded only after measurement and includes scheduling/polling latency. Neither quantity establishes display presentation latency. Heap size includes engine and harness state; sampled allocation runs include startup/reporting and perturb timing. GPU memory is an engine accounting estimate, not physical VRAM. All failures and raw observations are retained in report.json.\n`,
  );

  if (report['status'] !== 'passed') {
    process.exitCode = 1;
  }

  console.log(`${String(report['status'])}: ${output}`);
}
