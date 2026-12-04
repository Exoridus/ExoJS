/** Serial matched source-revision probe; timings are not physical-GPU claims. */
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { createShaderPlugin } from '@codexo/exojs-build';
import { chromium } from 'playwright';
import { createServer } from 'vite';

import { CHROMIUM_WEBGL2_ARGS, CHROMIUM_WEBGPU_ARGS } from '../../../scripts/ci/browser-profiles.ts';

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
  resolve: { alias: [{ find: /^#(.*)$/, replacement: `${root}/src/$1` }] },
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
  const workloadNames = flag(
    'workloads',
    'static-grid,debug-lines,moving-polylines,dashed-curves,complex-outlines,zoom-grid,incremental-paths,mixed-fill-stroke',
  ).split(',');
  const modes = flag('modes', 'local,screen').split(',');

  for (const workload of workloadNames) {
    for (const mode of modes) {
      const browser = await chromium.launch({ headless: true, executablePath, args: browserArguments });

      try {
        const version = browser.version();

        if (browserVersion !== '' && browserVersion !== version) {
          throw new Error('Browser version changed between benchmark cases');
        }

        browserVersion = version;
        const page = await browser.newPage();
        page.on('pageerror', error => errors.push(`${workload}/${mode}: ${error.message}`));
        page.on('crash', () => errors.push(`${workload}/${mode}: Browser page crashed`));
        page.on('console', message => {
          if (message.type() === 'error') {
            errors.push(`${workload}/${mode}: ${message.text()}`);
          }
        });
        const cdp = await page.context().newCDPSession(page);
        await page.goto(`${server.resolvedUrls!.local[0]}stroke-benchmark.html?backend=${kind}`);
        await page.waitForFunction(() => window.strokeBenchmark !== undefined);
        const currentEnvironment = await page.evaluate(() => window.strokeBenchmark.environment());

        if (environment !== undefined && JSON.stringify(environment) !== JSON.stringify(currentEnvironment)) {
          throw new Error('Renderer environment changed between benchmark cases');
        }

        environment = currentEnvironment;
        const options = { workload, screen: mode === 'screen', frames: Number(flag('frames', '60')), observe: false };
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
          options,
        );
        const sample = await cdp.send('HeapProfiler.stopSampling');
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
        records.push({
          timing,
          allocation: {
            ...allocation,
            sampledBytes: attributed,
            samplingInterval: 16384,
            includesCollectedObjects: true,
            scope: 'Whole run including setup, warmup and teardown; source-URL attribution is sampled, not an exact allocation census',
          },
          counters,
        });
        writeFileSync(resolve(output, 'records.json'), `${JSON.stringify({ sourceHash, environment, records, errors }, null, 2)}\n`);
        console.log(
          `${kind} ${workload} ${mode}: CPU p50 ${timing.cpuMs.p50.toFixed(3)} ms, ${timing.drawCallsPerFrame.toFixed(1)} draws, ${counters.geometryVariantBuilds} geometry variants`,
        );
      } finally {
        await browser.close();
      }

      if (errors.length > 0) {
        throw new Error(errors.join('\n'));
      }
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
        environment,
        limitations: [
          'Source modules transformed by Vite with production defines; not the minified distribution bundle.',
          'Synchronized time includes CPU and queue completion, plus blocking 1px readback for WebGL2; no physical GPU clock claim.',
          'API buffer bytes count requested calls; native upload telemetry remains partial on WebGPU.',
          'Parent screen/styling rows are unsupported controls, not matched-output speed comparisons.',
          'Variant counts and returned array bytes are hook observations, not a census of geometry work or allocations.',
          'Geometry work timings include cache checks. Projected update contains variant creation; do not sum overlapping timings.',
          'Each workload/mode starts a fresh browser. Timing, allocation and counters run as separate passes within that case.',
          'GPU memory is the live backend estimate at measurement end; it is not an allocation or peak-memory census.',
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
