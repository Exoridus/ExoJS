/** Production spatial VFX workloads, raw repeated observations and explicit physical-adapter qualification. */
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

import { coreSourceRoots, hashSourceTree } from '../../source-hash.ts';
import { type AdapterVerification, getVfxLaunchArgs, verifyVfxAdapter } from '../vfx-performance-report.ts';
import { type Observation, type QualificationWindow, SCENARIOS, type Settings, summarize } from './contracts.ts';

const repository = resolve(import.meta.dirname, '../../..');
const { values } = parseArgs({
  options: {
    output: { type: 'string' },
    backends: { type: 'string', default: 'webgl2,webgpu' },
    executions: { type: 'string', default: 'auto' },
    scenarios: { type: 'string', default: 'dense,sparse,churn' },
    counts: { type: 'string', default: '1024,16384,65536,262144,1048576' },
    resolutions: { type: 'string', default: '720p,1080p,1440p' },
    emitters: { type: 'string', default: '64' },
    repeats: { type: 'string', default: '3' },
    warmup: { type: 'string', default: '60' },
    frames: { type: 'string', default: '180' },
    'particle-size': { type: 'string', default: '0.03' },
    'timeout-ms': { type: 'string', default: '180000' },
    'expect-adapter': { type: 'string', default: 'RTX 5070 Ti' },
    'executable-path': { type: 'string' },
    software: { type: 'boolean', default: false },
    'software-vulkan': { type: 'boolean', default: false },
    source: { type: 'boolean', default: false },
    'allow-dirty': { type: 'boolean', default: false },
    headless: { type: 'boolean', default: false },
    'disable-gpu-timing': { type: 'boolean', default: false },
    record: { type: 'boolean', default: false },
    help: { type: 'boolean', default: false },
  },
});

if (values.help) {
  console.log(`Native spatial VFX qualification
node --import tsx scripts/qualification/spatial-vfx/run.ts [options]

--backends webgl2,webgpu --executions auto|cpu|gpu (comma-separated)
--scenarios ${SCENARIOS.join(',')} (or all)
--counts 1024,16384,65536,262144,1048576 --resolutions 720p,1080p,1440p
--emitters 64 --particle-size 0.03 --warmup 60 --frames 180 --repeats 3
--expect-adapter "RTX 5070 Ti" --executable-path <Chromium> --headless
--output <new directory> --record --timeout-ms 180000 --disable-gpu-timing
--software --source --allow-dirty [--software-vulkan]

Physical runs require clean source and fresh distribution; adapter identity must match.
Software flags enable diagnostic runs, never physical throughput qualification.
Each cell preserves raw frames, startup, diagnostics, GPU errors, PNG and served bytes.
CPU update, submission, native GPU timing, RAF and queue completion are separate.
WebGPU GPU timing includes native particle compute and rendering, not queue uploads. See README.md.`);
  process.exit(0);
}

const integer = (value: string, label: string, min: number, max: number): number => {
  const parsed = Number(value);
  assert(Number.isInteger(parsed) && parsed >= min && parsed <= max, `${label} must be an integer in [${min}, ${max}].`);

  return parsed;
};

const select = <T extends string>(value: string, allowed: readonly T[], label: string): T[] => {
  const selected = value.split(',').map(item => item.trim());
  assert(selected.length > 0 && selected.every(item => allowed.includes(item as T)), `Unknown ${label}: ${value}.`);
  assert(new Set(selected).size === selected.length, `Duplicate ${label}.`);

  return selected as T[];
};

const hash = (data: string | Uint8Array): string => createHash('sha256').update(data).digest('hex');
const git = (args: readonly string[]): string => execFileSync('git', [...args], { cwd: repository, encoding: 'utf8' }).trim();
const errorMessage = (error: unknown): string => (error instanceof Error ? `${error.name}: ${error.message}` : String(error));
const backends = select(values.backends, ['webgl2', 'webgpu'] as const, 'backend');
const executions = select(values.executions, ['auto', 'cpu', 'gpu'] as const, 'execution');
assert(
  !(backends.includes('webgl2') && executions.includes('gpu')),
  'Explicit GPU execution requires --backends webgpu. WebGL2 uses auto/cpu.',
);
assert(
  values.software || (!values.source && !values['allow-dirty'] && !values['software-vulkan']),
  'Source/dirty/software-Vulkan options require --software.',
);
const scenarios = values.scenarios === 'all' ? [...SCENARIOS] : select(values.scenarios, SCENARIOS, 'scenario');
const counts = values.counts.split(',').map(value => integer(value, 'count', 1, 1_048_576));
assert(new Set(counts).size === counts.length, 'Duplicate counts.');
const resolutions = select(values.resolutions, ['720p', '1080p', '1440p'] as const, 'resolution');
const sizes = { '720p': [1280, 720], '1080p': [1920, 1080], '1440p': [2560, 1440] } as const;
const repeats = integer(values.repeats, 'repeats', 1, 20);
const warmup = integer(values.warmup, 'warmup', 1, 3600);
const frames = integer(values.frames, 'frames', 2, 3600);
const emitters = integer(values.emitters, 'emitters', 1, 4096);
const timeout = integer(values['timeout-ms'], 'timeout', 1000, 900000);
const particleSize = Number(values['particle-size']);
assert(Number.isFinite(particleSize) && particleSize > 0 && particleSize <= 10, 'Particle size must be finite in (0, 10].');
const output = resolve(
  values.output ?? join(repository, '.workspace/spatial-vfx-qualification', new Date().toISOString().replaceAll(/[:.]/g, '-')),
);
assert(!existsSync(output), 'Output exists; choose a new directory to retain every attempt.');
mkdirSync(output, { recursive: true });

interface Cell {
  readonly id: string;
  readonly settings: Settings;
  readonly repeat: number;
  status: 'running' | 'passed' | 'failed';
  failure: string | null;
  failureKind: 'infrastructure-or-timeout' | 'qualification' | null;
  observation: Observation | null;
  summary: ReturnType<typeof summarize> | null;
  adapterVerification: AdapterVerification | null;
  pageErrors: string[];
  consoleErrors: string[];
  screenshot: string | null;
  screenshotSha256: string | null;
  video: string | null;
}
const cells: Cell[] = [];
const report: Record<string, unknown> = {
  schema: 1,
  status: 'preparing',
  startedAt: new Date().toISOString(),
  settings: values,
  command: [process.execPath, ...process.execArgv, ...process.argv.slice(1)],
  physicalGpuQualified: false,
  qualificationClass: values.software ? 'software-diagnostic' : 'physical-adapter-required',
  measurementMode: values.source ? 'production-source-diagnostic' : 'production-distribution',
  host: { platform: platform(), release: release(), cpus: cpus().map(cpu => cpu.model), totalMemory: totalmem(), node: process.version },
  timing: {
    cpu: 'Native frame, authoring, population.update and draw submission are independently observed.',
    gpu: 'Latest available native timer may repeat and is not frame-aligned. WebGPU sums particle compute and coordinated render passes; queue uploads remain excluded. Separate compute-only timing is unavailable.',
    completion: 'One asynchronous queue/fence completion after measured frames; includes scheduling and is not GPU execution time.',
    presentation: 'Unavailable. RAF intervals do not measure presentation latency.',
    memory: 'Engine-accounted buffers/textures and JS heap; not physical driver VRAM.',
    readback: 'No mandatory particle-state readback; final diagnostics are outside measured frames.',
  },
  cells,
};
const save = (): void => writeFileSync(join(output, 'report.json'), JSON.stringify(report, null, 2));
let bundle: Uint8Array = new Uint8Array();
const server = createServer((request, response) => {
  if (request.url === '/benchmark.js') {
    response.writeHead(200, { 'content-type': 'text/javascript', 'cache-control': 'no-store' });
    response.end(bundle);
  } else if (request.url === '/') {
    response.writeHead(200, { 'content-type': 'text/html', 'cache-control': 'no-store' });
    response.end(
      '<!doctype html><meta charset="utf-8"><style>html,body{margin:0;background:#030810}canvas{display:block}</style><script type="module" src="/benchmark.js"></script>',
    );
  } else if (request.url === '/favicon.ico') {
    response.writeHead(204);
    response.end();
  } else {
    response.writeHead(404);
    response.end();
  }
});

const compile = (): void => {
  const source = values.source;
  const modules = ['particles', 'spatial', 'vfx', 'physics', 'lighting', 'animation', 'skeleton'];
  const alias: Record<string, string> = {
    '@codexo/exojs': join(repository, source ? 'src/index.ts' : 'dist/esm/index.js'),
    '@codexo/exojs/renderer-sdk': join(repository, source ? 'src/renderer-sdk.ts' : 'dist/esm/renderer-sdk.js'),
  };

  for (const name of modules) {
    alias[`@codexo/exojs/${name}`] = join(repository, source ? `packages/exojs-${name}/src/index.ts` : `dist/esm/${name}/index.js`);
  }

  const built = buildSync({
    absWorkingDir: repository,
    entryPoints: [join(import.meta.dirname, 'browser.ts')],
    outfile: join(output, 'benchmark.js'),
    bundle: true,
    minify: true,
    platform: 'browser',
    format: 'esm',
    target: 'es2022',
    write: false,
    metafile: true,
    sourcemap: 'external',
    alias,
    conditions: source
      ? ['@codexo/exojs-source', '@codexo/exojs-spatial-source', '@codexo/exojs-particles-source', '@codexo/exojs-vfx-source']
      : [],
    define: createBuildDefinesFromRepo({ mode: 'production', packageDir: repository, cwd: repository }),
    loader: { '.vert': 'text', '.frag': 'text', '.wgsl': 'text' },
    logLevel: 'silent',
  });

  for (const file of built.outputFiles) {
    writeFileSync(file.path, file.contents);

    if (file.path.endsWith('benchmark.js')) {
      bundle = file.contents;
    }
  }

  assert(bundle.byteLength > 0, 'No production workload bundle emitted.');
  writeFileSync(join(output, 'metafile.json'), JSON.stringify(built.metafile, null, 2));
  const inputs = Object.keys(built.metafile.inputs).map(path => ({ path, sha256: hash(readFileSync(resolve(repository, path))) }));
  report['bundle'] = { bytes: bundle.byteLength, sha256: hash(bundle), inputHashes: inputs };
};

const validate = (cell: Cell): void => {
  const observed = cell.observation;
  assert(observed?.status === 'complete', observed?.error ?? 'Incomplete browser workload.');
  assert(observed.samples.length === frames, 'Measured frame count differs from the request.');
  assert(observed.adapter !== null, 'Active adapter identity is unavailable.');
  cell.adapterVerification = verifyVfxAdapter(observed.adapter, values['expect-adapter'], values.software);
  assert(values.software || cell.adapterVerification.verified, cell.adapterVerification.reason);
  assert(observed.gpuErrors.length === 0, `GPU validation errors: ${observed.gpuErrors.join('; ')}`);
  assert(cell.pageErrors.length === 0, `Browser page errors: ${cell.pageErrors.join('; ')}`);
  assert(observed.diagnostics.length > 0, 'No final population diagnostics.');
  assert(
    observed.diagnostics.reduce((sum, value) => sum + value.capacity, 0) === cell.settings.capacity,
    'Population capacities do not match the cell.',
  );

  for (const sample of observed.samples) {
    assert(Number.isFinite(sample.cpuFrameMs) && sample.cpuFrameMs >= 0, 'Invalid CPU frame duration.');
    assert(sample.downloadedBytes === 0, 'Measured frame performed an unexpected GPU readback.');
  }

  for (const diagnostics of observed.diagnostics) {
    assert(diagnostics.alive + diagnostics.free === diagnostics.capacity, 'Live/free population partition is invalid.');
    assert(cell.settings.execution !== 'gpu' || diagnostics.execution === 'gpu', 'Explicit GPU execution did not use a GPU population.');
  }

  cell.summary = summarize(observed.samples);
};

const markdown = (): string => {
  const rows = cells.map(cell => {
    const median = (key: string): string => cell.summary?.[key]?.median.toFixed(3) ?? 'n/a';
    const alive = cell.observation?.diagnostics.reduce((sum, value) => sum + value.alive, 0) ?? 'n/a';

    return `| ${cell.id} | ${cell.status} | ${alive} | ${median('simulationUpdateMs')} | ${median('drawSubmissionMs')} | ${median('cpuFrameMs')} | ${median('latestNativeGpuMs')} |`;
  });

  return `# Native spatial VFX qualification\n\n${values.software ? 'Software diagnostic only. These observations do not establish physical GPU throughput.' : `Requested physical adapter: ${values['expect-adapter']}. Per-cell verification is recorded in report.json.`}\n\n| Cell | Status | Final alive | Update ms | Draw submission ms | Native CPU frame ms | Latest native GPU ms |\n| --- | --- | ---: | ---: | ---: | ---: | ---: |\n${rows.join('\n')}\n\nUpdate means CPU simulation for CPU populations and CPU compute submission for GPU populations. The asynchronous WebGPU native timer sums particle compute and coordinated render passes, excluding queue uploads. Separate compute-only execution time remains unavailable. Its values may repeat and are not frame-aligned. No missing timing value is estimated. RAF scheduling, queue completion, final diagnostic readback, exact source/served-byte identities, adapter details, raw repetitions, overflows and all failures remain in report.json. Engine-accounted memory is not driver VRAM. Screenshots document the native workload, not artistic visual acceptance.\n`;
};

try {
  assert(realpathSync(git(['rev-parse', '--show-toplevel'])) === realpathSync(repository), 'Runner must be inside the selected checkout.');
  const dirty = git(['status', '--porcelain=v1', '--untracked-files=normal']);
  assert(values['allow-dirty'] || dirty === '', 'Dirty checkout; diagnostics require --software --allow-dirty.');

  if (!values.source) {
    execFileSync(process.execPath, ['--import', 'tsx', 'scripts/check-dist-fresh.ts'], { cwd: repository, stdio: 'pipe' });
  }

  report['source'] = {
    head: git(['rev-parse', 'HEAD']),
    tree: git(['rev-parse', 'HEAD^{tree}']),
    dirty,
    trackedDiffSha256: hash(execFileSync('git', ['diff', '--binary', 'HEAD'], { cwd: repository })),
    sourceHash: hashSourceTree(coreSourceRoots(repository)),
    lockSha256: hash(readFileSync(join(repository, 'pnpm-lock.yaml'))),
    runnerSha256: hash(readFileSync(import.meta.filename)),
  };
  compile();
  await new Promise<void>((ready, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', ready);
  });
  const address = server.address();
  assert(address !== null && typeof address !== 'string');
  report['status'] = 'running';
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
        const rotated = scenarios.slice((repeat - 1) % scenarios.length).concat(scenarios.slice(0, (repeat - 1) % scenarios.length));

        for (const scenario of rotated) {
          for (const capacity of counts) {
            for (const resolution of resolutions) {
              for (const execution of executions) {
                const [width, height] = sizes[resolution];
                const id = `${backend}-${execution}-${scenario}-${capacity}-${resolution}-r${repeat}`;
                const settings: Settings = {
                  backend,
                  execution,
                  scenario,
                  capacity,
                  emitters,
                  width,
                  height,
                  warmup,
                  frames,
                  particleSize,
                  gpuTiming: !values['disable-gpu-timing'],
                };
                const cell: Cell = {
                  id,
                  settings,
                  repeat,
                  status: 'running',
                  failure: null,
                  failureKind: null,
                  observation: null,
                  summary: null,
                  adapterVerification: null,
                  pageErrors: [],
                  consoleErrors: [],
                  screenshot: null,
                  screenshotSha256: null,
                  video: null,
                };
                cells.push(cell);
                save();
                console.log(`Running ${id}`);
                const context = await browser.newContext({
                  viewport: { width, height },
                  deviceScaleFactor: 1,
                  ...(values.record ? { recordVideo: { dir: join(output, 'video'), size: { width, height } } } : {}),
                });
                const page = await context.newPage();
                page.on('pageerror', error => cell.pageErrors.push(error.message));
                page.on('console', message => {
                  if (message.type() === 'error') {
                    const { url } = message.location();
                    cell.consoleErrors.push(url ? `${url}: ${message.text()}` : message.text());
                  }
                });

                try {
                  await page.addInitScript(config => {
                    (window as unknown as QualificationWindow).__EXO_SPATIAL_VFX_SETTINGS__ = config;
                  }, settings);
                  await page.goto(`http://127.0.0.1:${address.port}/`, { timeout });
                  await page.waitForFunction(
                    () => {
                      const state = (window as unknown as QualificationWindow).__EXO_SPATIAL_VFX_OBSERVATION__;

                      return state?.status === 'complete' || state?.status === 'failed';
                    },
                    undefined,
                    { timeout },
                  );
                  cell.observation = await page.evaluate(() => (window as unknown as QualificationWindow).__EXO_SPATIAL_VFX_OBSERVATION__);
                  validate(cell);
                  const screenshot = await page.locator('canvas').first().screenshot({ timeout });
                  cell.screenshot = `${id}.png`;
                  cell.screenshotSha256 = hash(screenshot);
                  writeFileSync(join(output, cell.screenshot), screenshot);
                  cell.status = 'passed';
                } catch (error) {
                  cell.status = 'failed';
                  cell.failure = errorMessage(error);
                  cell.failureKind = /timeout|browser.*closed|target.*closed|crash|connection/i.test(cell.failure)
                    ? 'infrastructure-or-timeout'
                    : 'qualification';

                  try {
                    cell.observation = await page.evaluate(
                      () => (window as unknown as QualificationWindow).__EXO_SPATIAL_VFX_OBSERVATION__,
                    );
                  } catch {
                    /* A crashed page has no remaining state. */
                  }
                } finally {
                  try {
                    await page.evaluate(async () => {
                      await (window as unknown as QualificationWindow).__EXO_SPATIAL_VFX_DESTROY__?.();
                    });
                  } catch (error) {
                    cell.status = 'failed';
                    cell.failure ??= `Teardown: ${errorMessage(error)}`;
                    cell.failureKind ??= 'qualification';
                    cell.consoleErrors.push(`Teardown: ${errorMessage(error)}`);
                  }

                  await context.close();
                  const video = page.video();

                  if (video !== null) {
                    cell.video = await video.path();
                  }

                  save();
                  console.log(`${cell.status}: ${id}${cell.failure === null ? '' : `: ${cell.failure}`}`);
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

  report['status'] = cells.every(cell => cell.status === 'passed') ? 'passed' : 'failed';
  report['physicalGpuQualified'] =
    !values.software && cells.length > 0 && cells.every(cell => cell.status === 'passed' && cell.adapterVerification?.verified === true);
} catch (error) {
  report['status'] = 'failed';
  report['failure'] = errorMessage(error);
} finally {
  report['finishedAt'] = new Date().toISOString();
  report['sourceHashAfterRun'] = hashSourceTree(coreSourceRoots(repository));
  report['sourceChangedDuringRun'] =
    report['sourceHashAfterRun'] !== (report['source'] as Record<string, unknown> | undefined)?.['sourceHash'];

  if (!values.software && report['sourceChangedDuringRun']) {
    report['status'] = 'failed';
    report['physicalGpuQualified'] = false;
    report['failure'] = 'Source changed during the physical qualification run.';
  }

  save();
  writeFileSync(join(output, 'summary.md'), markdown());
  server.close();
  console.log(`Evidence: ${output}`);

  if (report['status'] !== 'passed') {
    process.exitCode = 1;
  }
}
