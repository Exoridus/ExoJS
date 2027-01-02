/** Serial matched source-revision probe; timings are not physical-GPU claims. */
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

const root = resolve(flag('root', '.'));
const output = resolve(flag('out', '.workspace/graphics-strokes/benchmark'));
const kind = flag('backend', 'webgl2');
const directory = dirname(fileURLToPath(import.meta.url));
const executablePath = flag('chromium', process.env['EXOJS_CHROMIUM_BINARY'] ?? '') || chromium.executablePath();
const browserArguments = [...(kind === 'webgpu' ? CHROMIUM_WEBGPU_ARGS : CHROMIUM_WEBGL2_ARGS)];
const frames = Number(flag('frames', '60'));
const warmup = Number(flag('warmup', '24'));
const repeats = Number(flag('repeats', '1'));
const counts = flag('counts', 'default')
  .split(',')
  .map(value => (value === 'default' ? undefined : Number(value)));
const workloadNames = flag(
  'workloads',
  'static-grid,debug-lines,moving-polylines,dashed-curves,complex-outlines,zoom-grid,incremental-paths,mixed-fill-stroke',
).split(',');
const availableWorkloads = new Set([
  'static-grid',
  'debug-lines',
  'moving-polylines',
  'dashed-curves',
  'complex-outlines',
  'zoom-grid',
  'incremental-paths',
  'mixed-fill-stroke',
  'static-lines',
  'zoom-lines',
  'affine-lines',
  'affine-polylines',
  'closed-polylines',
  'transparent-polylines',
  'curved-outlines',
  'circles',
  'transparent-overlap',
]);
const modes = flag('modes', 'local,screen').split(',');
const measureGpu = args.includes('--gpu');
const measureHeap = args.includes('--heap');
const measureProfile = args.includes('--profile');
const measureRaf = args.includes('--raf');
const headless = !args.includes('--headed');

if (
  !['webgl2', 'webgpu'].includes(kind) ||
  ![frames, repeats].every(value => Number.isSafeInteger(value) && value > 0) ||
  !Number.isSafeInteger(warmup) ||
  warmup < 0 ||
  counts.some(value => value !== undefined && (!Number.isSafeInteger(value) || value <= 0)) ||
  modes.some(value => !['local', 'screen'].includes(value)) ||
  workloadNames.some(value => !availableWorkloads.has(value))
) {
  throw new Error(
    'Invalid backend, workload, mode, frame/warmup/repeat count, or population. --counts accepts positive integers or default.',
  );
}

const hashSources = (): string => {
  const hash = createHash('sha256');
  const files = execFileSync('git', ['ls-files', '--cached', '--others', '--exclude-standard', 'src'], { cwd: root, encoding: 'utf8' })
    .trim()
    .split('\n')
    .sort();

  for (const path of files) {
    hash.update(path).update(readFileSync(resolve(root, path)));
  }

  return hash.digest('hex');
};

const sourceHash = hashSources();

const hashHarness = (): string => {
  const hash = createHash('sha256');

  for (const path of [
    'benchmark.ts',
    'benchmarkScene.ts',
    '../graphics/bufferTrafficCounters.ts',
    '../graphics/observerMethods.ts',
    '../graphics/packCacheCounters.ts',
    '../../../scripts/ci/browser-profiles.ts',
  ]) {
    hash.update(path).update(readFileSync(resolve(directory, path)));
  }

  return hash.digest('hex');
};

const harnessHash = hashHarness();
mkdirSync(output, { recursive: true });
const server = await createServer({
  configFile: false,
  appType: 'custom',
  root,
  plugins: [
    createShaderPlugin(),
    {
      name: 'stroke-benchmark-page',
      configureServer(vite) {
        vite.middlewares.use('/stroke-benchmark.html', (_request, response) => {
          response.setHeader('content-type', 'text/html');
          response.end(
            `<html><head><title>Native stroke benchmark</title><link rel="icon" href="data:,"></head><body><script>globalThis.__DEV__=false;globalThis.__VERSION__='qualification';globalThis.__REVISION__='qualification';</script><script type="module" src="/@fs/${directory}/benchmarkScene.ts"></script></body></html>`,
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
          root,
          existsSync(resolve(root, 'src/core/extensions/materialize.ts'))
            ? 'src/core/extensions/materialize.ts'
            : 'src/extensions/materialize.ts',
        ),
      },
      { find: /^#(.*)$/, replacement: `${root}/src/$1` },
    ],
  },
  define: { __DEV__: 'false', __VERSION__: '"qualification"', __REVISION__: '"qualification"' },
  server: { host: '127.0.0.1', port: 0, hmr: false, fs: { allow: [root, directory] } },
  logLevel: 'error',
});
await server.listen();
const errors: string[] = [];
let browserVersion = '';
const records: unknown[] = [];
let environment: unknown;
let completed = false;

try {
  const cases: Array<{ workload: string; mode: string; count: number | undefined; repeat: number }> = [];

  for (let repeat = 1; repeat <= repeats; repeat++) {
    for (const count of counts) {
      for (const workload of workloadNames) {
        for (const mode of modes) {
          cases.push({ workload, mode, count, repeat });
        }
      }
    }
  }

  for (const [ordinal, { workload, mode, count, repeat }] of cases.entries()) {
    const id = `${kind}-${workload}-${mode}-${count ?? 'default'}-${repeat}`;
    const browser = await chromium.launch(automatedBrowserOptions('chromium', { headless, executablePath, args: browserArguments }));

    try {
      const version = browser.version();

      if (browserVersion !== '' && browserVersion !== version) {
        throw new Error('Browser version changed between benchmark cases');
      }

      browserVersion = version;
      const page = await browser.newPage();
      page.on('pageerror', error => errors.push(`${id}: ${error.message}`));
      page.on('crash', () => errors.push(`${id}: Browser page crashed`));
      page.on('console', message => {
        if (message.type() === 'error') {
          errors.push(`${id}: ${message.text()}`);
        }
      });
      const cdp = await page.context().newCDPSession(page);
      await page.exposeFunction('readStrokeHeapUsage', async () => {
        await cdp.send('HeapProfiler.collectGarbage');

        return cdp.send('Runtime.getHeapUsage');
      });
      await page.goto(`${server.resolvedUrls!.local[0]}stroke-benchmark.html?backend=${kind}`);
      await page.waitForFunction(() => window.strokeBenchmark !== undefined);
      const currentEnvironment = await page.evaluate(() => window.strokeBenchmark.environment());

      if (environment !== undefined && JSON.stringify(environment) !== JSON.stringify(currentEnvironment)) {
        throw new Error('Renderer environment changed between benchmark cases');
      }

      environment = currentEnvironment;
      const options = { workload, screen: mode === 'screen', frames, warmup, ...(count === undefined ? {} : { count }), observe: false };
      const timing = await page.evaluate(
        options => window.strokeBenchmark.run(options as Parameters<typeof window.strokeBenchmark.run>[0]),
        options,
      );
      await cdp.send('HeapProfiler.collectGarbage');
      await cdp.send('HeapProfiler.startSampling', {
        samplingInterval: 16384,
        includeObjectsCollectedByMajorGC: true,
        includeObjectsCollectedByMinorGC: true,
      });
      const allocation = await page.evaluate(
        options => window.strokeBenchmark.run(options as Parameters<typeof window.strokeBenchmark.run>[0]),
        { ...options, heap: measureHeap },
      );
      const sample = await cdp.send('HeapProfiler.stopSampling');
      const heapAfterTeardown = measureHeap ? await page.evaluate(() => window.readStrokeHeapUsage()) : null;
      const allocationProfileFile = measureHeap ? `${id}.heapprofile` : null;

      if (allocationProfileFile !== null) {
        writeFileSync(resolve(output, allocationProfileFile), `${JSON.stringify(sample.profile)}\n`);
      }

      const attributed = { wholePage: 0, engine: 0 };

      const visit = (node: { selfSize: number; callFrame: { url: string }; children: unknown[] }, inherited = false): void => {
        const engine = node.callFrame.url.length === 0 ? inherited : node.callFrame.url.includes('/src/');
        attributed.wholePage += node.selfSize;

        if (engine) {
          attributed.engine += node.selfSize;
        }

        for (const child of node.children) {
          visit(child as Parameters<typeof visit>[0], engine);
        }
      };

      visit(sample.profile.head);
      const counters = await page.evaluate(
        options => window.strokeBenchmark.run(options as Parameters<typeof window.strokeBenchmark.run>[0]),
        { ...options, observe: true },
      );
      const gpu = measureGpu
        ? await page.evaluate(options => window.strokeBenchmark.run(options as Parameters<typeof window.strokeBenchmark.run>[0]), {
            ...options,
            gpu: true,
            // WebGL query results become visible after control returns to the browser event loop.
            raf: kind === 'webgl2',
          })
        : null;
      const framePacing = measureRaf
        ? await page.evaluate(options => window.strokeBenchmark.run(options as Parameters<typeof window.strokeBenchmark.run>[0]), {
            ...options,
            raf: true,
          })
        : null;
      let profileFile: string | null = null;

      if (measureProfile) {
        await cdp.send('Profiler.enable');
        await cdp.send('Profiler.setSamplingInterval', { interval: 1000 });
        await cdp.send('Profiler.start');
        await page.evaluate(options => window.strokeBenchmark.run(options as Parameters<typeof window.strokeBenchmark.run>[0]), options);
        const profile = await cdp.send('Profiler.stop');
        await cdp.send('Profiler.disable');
        profileFile = `${id}.cpuprofile`;
        writeFileSync(resolve(output, profileFile), `${JSON.stringify(profile.profile)}\n`);
      }

      const record = {
        id,
        ordinal: ordinal + 1,
        repeat,
        timing,
        allocation: {
          ...allocation,
          heapAfterTeardown,
          profileFile: allocationProfileFile,
          sampledBytes: attributed,
          samplingInterval: 16384,
          includesCollectedObjects: true,
          scope: 'Whole run including setup, warmup and teardown; source-URL attribution is sampled, not an exact allocation census',
        },
        counters,
        gpu,
        framePacing,
        profileFile,
      };
      records.push(record);
      writeFileSync(resolve(output, `${id}.json`), `${JSON.stringify(record, null, 2)}\n`);
      writeFileSync(resolve(output, 'records.json'), `${JSON.stringify({ sourceHash, environment, records, errors }, null, 2)}\n`);
      console.log(
        `${id}: CPU p50/p95/p99 ${timing.cpuMs.p50.toFixed(3)}/${timing.cpuMs.p95.toFixed(3)}/${timing.cpuMs.p99.toFixed(3)} ms, ${timing.drawCallsPerFrame.toFixed(1)} draws, ${counters.geometryVariantBuilds} geometry variants`,
      );
    } finally {
      await browser.close();
    }

    if (errors.length > 0) {
      throw new Error(errors.join('\n'));
    }
  }

  if (errors.length > 0) {
    throw new Error(errors.join('\n'));
  }

  completed = true;
} catch (error) {
  errors.push(error instanceof Error ? error.message : String(error));

  throw error;
} finally {
  const finalSourceHash = hashSources();
  const finalHarnessHash = hashHarness();

  if (finalSourceHash !== sourceHash) {
    errors.push('Source changed during measurement; this run is invalid.');
    process.exitCode = 1;
  }

  if (finalHarnessHash !== harnessHash) {
    errors.push('Harness changed during measurement; this run is invalid.');
    process.exitCode = 1;
  }

  writeFileSync(
    resolve(output, 'records.json'),
    `${JSON.stringify(
      {
        schemaVersion: 2,
        sourceHead: execFileSync('git', ['rev-parse', 'HEAD'], { cwd: root, encoding: 'utf8' }).trim(),
        completed: completed && errors.length === 0,
        sourceHash,
        finalSourceHash,
        sourceStable: sourceHash === finalSourceHash,
        harnessHash,
        finalHarnessHash,
        harnessStable: harnessHash === finalHarnessHash,
        browser: browserVersion,
        browserExecutable: executablePath,
        browserArguments,
        headless,
        environment,
        settings: {
          frames,
          warmup,
          repeats,
          counts: counts.map(count => count ?? 'default'),
          workloads: workloadNames,
          modes,
          measureGpu,
          measureHeap,
          measureProfile,
          measureRaf,
        },
        limitations: [
          'Source modules transformed by Vite with production defines; not the minified distribution bundle.',
          'Synchronized time includes CPU and queue completion, plus blocking 1px readback for WebGL2; no physical GPU clock claim.',
          'API buffer bytes count requested calls; native upload telemetry remains partial on WebGPU.',
          'Parent screen/styling rows are unsupported controls, not matched-output speed comparisons.',
          'Variant counts and returned array bytes are hook observations, not a census of geometry work or allocations.',
          'Geometry work timings include cache checks. Projected update contains variant creation; do not sum overlapping timings.',
          'Variant creation wraps an already built geometry result; it is not the complete tessellation duration. Projected update also includes flattening and tessellation.',
          'Submission phase timers partition observed CPU work; geometry/authoring timers are nested diagnostics, never additive to those phases.',
          'Geometry hook availability is explicit; a missing hook is not evidence that the operation was eliminated.',
          'Each workload/mode/count/repeat starts a fresh browser. Timing, allocation, counters, optional GPU timers and CPU profiles run in separate passes.',
          'GPU memory is the live backend estimate at measurement end; it is not an allocation or peak-memory census.',
          'GPU records are latest resolved native timer values; they can lag or repeat. WebGPU covers render passes, not uploads; software adapter timestamps are not hardware qualification.',
          'Heap snapshots force GC outside frame timing and cover the whole page, JIT and test infrastructure. Window deltas are not exact engine allocations or leak measurements.',
          'CPU profiles sample a separate entire run including setup, warmup and teardown. Do not compare their timing to uninstrumented timing records.',
          'Synchronized completion wall times are not presentation frame intervals. Optional rAF pacing measures browser callback intervals around the offscreen workload, not actual display presentation.',
          'Repeats here run one source arm; alternate matched baseline/candidate invocations on an otherwise idle host to control arm order.',
        ],
        records,
        errors,
      },
      null,
      2,
    )}\n`,
  );
  await server.close();
}
