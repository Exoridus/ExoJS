/**
 * Matched production particle submission benchmark. Build both checkouts first.
 * Example: node scripts/perf/gpu-particle-population-benchmark.ts --baseline ../baseline/dist --candidate ./dist --output particle-populations.json
 * Optional --browser /path/to/chromium, --counts 128,4096,32768,131072,
 * --modes webgpu and --repetitions 5. Software adapters are labeled.
 * --baseline-device runs the device-owned program in both arms (population strategy A/B).
 * Hardware qualification adds --require-hardware and --expected-adapter "5070 Ti".
 * CPU submission, asynchronous completion waits and optional compute-pass GPU timestamps are reported separately. No rendering/frame pacing measurement.
 */
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdir, readdir, readFile, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { dirname, extname, relative, resolve, sep } from 'node:path';
import { parseArgs } from 'node:util';

import { chromium } from 'playwright';
import ts from 'typescript';

import { automatedBrowserOptions } from '../ci/browser-profiles.ts';
import type { ParticlePopulationCellOptions, runParticlePopulationCell } from './particlePopulationCell.ts';

const { values } = parseArgs({
  options: {
    baseline: { type: 'string' },
    candidate: { type: 'string', default: 'dist' },
    output: { type: 'string', default: '.workspace/particle-populations.json' },
    browser: { type: 'string' },
    'browser-args': { type: 'string', default: '[]' },
    counts: { type: 'string', default: '128,4096,32768,131072' },
    modes: { type: 'string', default: 'webgpu' },
    repetitions: { type: 'string', default: '5' },
    'require-hardware': { type: 'boolean', default: false },
    'expected-adapter': { type: 'string' },
    'baseline-device': { type: 'boolean', default: false },
  },
});

if (!values.baseline) {
  throw new Error('--baseline must identify a freshly built baseline dist directory.');
}

const counts = values.counts.split(',').map(Number);
const repetitions = Number(values.repetitions);

if (counts.some(count => !Number.isSafeInteger(count) || count < 4) || !Number.isSafeInteger(repetitions) || repetitions < 1) {
  throw new Error('Counts and repetitions must be positive integers (counts at least four).');
}

const roots = { baseline: resolve(values.baseline), candidate: resolve(values.candidate) };

const fingerprint = async (root: string) => {
  const entries: Array<{ path: string; bytes: number; sha256: string }> = [];

  const visit = async (directory: string): Promise<void> => {
    for (const entry of await readdir(directory, { withFileTypes: true })) {
      const path = resolve(directory, entry.name);

      if (entry.isDirectory()) {
        await visit(path);
      } else if (entry.name.endsWith('.js')) {
        const contents = await readFile(path);
        entries.push({
          path: relative(root, path).split(sep).join('/'),
          bytes: contents.byteLength,
          sha256: createHash('sha256').update(contents).digest('hex'),
        });
      }
    }
  };

  await visit(resolve(root, 'esm'));
  entries.sort((a, b) => a.path.localeCompare(b.path));

  return {
    revision: execFileSync('git', ['rev-parse', 'HEAD'], { cwd: root, encoding: 'utf8' }).trim(),
    dirty: execFileSync('git', ['status', '--porcelain'], { cwd: root, encoding: 'utf8' }).trim().length > 0,
    esmSha256: createHash('sha256')
      .update(entries.map(entry => `${entry.path}\0${entry.bytes}\0${entry.sha256}\n`).join(''))
      .digest('hex'),
    totalBytes: entries.reduce((sum, entry) => sum + entry.bytes, 0),
    files: entries,
  };
};

const [baselineBuild, candidateBuild] = await Promise.all([fingerprint(roots.baseline), fingerprint(roots.candidate)]);
const cellSource = await readFile(new URL('./particlePopulationCell.ts', import.meta.url), 'utf8');
// Serve the browser callback as a native module. Serializing a tsx-transformed function can omit its compiler helpers.
const cellModule = ts.transpileModule(cellSource, {
  compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext, verbatimModuleSyntax: true },
}).outputText;
const output = resolve(values.output);
await mkdir(dirname(output), { recursive: true });
const server = createServer(async (request, response) => {
  response.setHeader('cross-origin-opener-policy', 'same-origin');
  response.setHeader('cross-origin-embedder-policy', 'require-corp');

  try {
    const path = new URL(request.url ?? '/', 'http://localhost').pathname;

    if (path === '/') {
      response.setHeader('content-type', 'text/html');
      response.end('<!doctype html><title>Particle transfer qualification</title>');

      return;
    }

    if (path === '/benchmark/particle-population-cell.js') {
      response.setHeader('content-type', 'text/javascript');
      response.end(cellModule);

      return;
    }

    const [version, ...parts] = path.slice(1).split('/');
    const root = roots[version as keyof typeof roots];

    if (!root) {
      response.writeHead(404);
      response.end();

      return;
    }

    const file = resolve(root, ...parts);

    if (!file.startsWith(`${root}${sep}`)) {
      response.writeHead(403);
      response.end();

      return;
    }

    response.setHeader('content-type', extname(file) === '.js' ? 'text/javascript' : 'application/octet-stream');
    response.end(await readFile(file));
  } catch {
    response.writeHead(404);
    response.end();
  }
});
await new Promise<void>(resolveListening => server.listen(0, '127.0.0.1', resolveListening));
const extraArgs: unknown = JSON.parse(values['browser-args']);

if (!Array.isArray(extraArgs) || extraArgs.some(value => typeof value !== 'string')) {
  throw new Error('--browser-args must be a JSON string array.');
}

const args = ['--enable-unsafe-webgpu', '--ignore-gpu-blocklist', ...(extraArgs as string[])];
const browser = await chromium
  .launch(
    automatedBrowserOptions('chromium', {
      headless: true,
      ...(values.browser ? { executablePath: resolve(values.browser) } : { channel: 'chromium' }),
      args,
    }),
  )
  .catch(async (error: unknown) => {
    await new Promise<void>(resolveClosed => server.close(() => resolveClosed()));

    throw error;
  });
const report = {
  generatedAt: new Date().toISOString(),
  status: 'running' as 'running' | 'complete' | 'failed',
  completedAt: undefined as string | undefined,
  error: undefined as string | undefined,
  browser: await browser.version(),
  browserExecutable: values.browser ?? 'Playwright default',
  launchArguments: args,
  roots,
  builds: { baseline: baselineBuild, candidate: candidateBuild },
  counts,
  repetitions,
  requireHardware: values['require-hardware'],
  expectedAdapter: values['expected-adapter'],
  deviceBaseline: values['baseline-device'],
  instrumentation: {
    sourceSha256: createHash('sha256').update(cellSource).digest('hex'),
    browserModuleSha256: createHash('sha256').update(cellModule).digest('hex'),
    typescriptVersion: ts.version,
  },
  methodology:
    "Fresh production modules, version order alternated per workload pair. One untimed warmup per cell, including timestamp resolution when supported; allocation instrumentation runs during startup only. Startup includes population construction, the initial zero-time update and its queue-completion wait, excluding timer resources. Baseline uses its host-authored WebGPU population; candidate uses an explicit device-owned program with constant velocity. Dense counts include initialization submission; sparse survivors occupy high baseline slots. CPU spawn and update submission timings exclude GPU completion waits, compilation, rendering and readbacks. Both arms request timestamp-query only when advertised. GPU duration is the median sum of compute-pass timestamp deltas for each measured update, excluding uploads, inter-pass copies, rendering, query resolution and readback. CPU update timings include per-pass timer wrapper/record creation overhead, which scales with each arm's observed pass count and is not subtracted; instrument setup and restoration are outside the timed interval. Raw pass pairs, invalid clock samples, query submission CPU time and query readback wait are retained separately. GPU duration is null without timestamp-query or a valid timestamp sample. No frame-rate or physical-GPU claim.",
  cells: [] as Array<Awaited<ReturnType<typeof runParticlePopulationCell>>>,
};

try {
  const page = await browser.newPage();
  await page.goto(`http://127.0.0.1:${(server.address() as AddressInfo).port}/`);
  let pair = 0;

  for (const mode of values.modes.split(',') as Array<ParticlePopulationCellOptions['mode']>) {
    if (!['webgpu'].includes(mode)) {
      throw new Error(`Unknown mode ${mode}`);
    }

    for (const count of counts) {
      for (const scenario of ['dense', 'sparse', 'expiry'] as const) {
        const versions = pair++ % 2 === 0 ? (['baseline', 'candidate'] as const) : (['candidate', 'baseline'] as const);

        for (const version of versions) {
          const result = await page.evaluate(
            async (options: ParticlePopulationCellOptions) => {
              const modulePath = '/benchmark/particle-population-cell.js';
              const cell = (await import(modulePath)) as typeof import('./particlePopulationCell.ts');

              return cell.runParticlePopulationCell(options);
            },
            {
              version,
              mode,
              count,
              scenario,
              repetitions,
              requireHardware: values['require-hardware'],
              expectedAdapter: values['expected-adapter'],
              deviceBaseline: values['baseline-device'],
            },
          );
          report.cells.push(result);
          await writeFile(output, `${JSON.stringify(report, null, 2)}\n`);
          process.stdout.write(
            `${version} ${mode} ${count} ${scenario}: spawn ${result.medianSpawnMs.toFixed(3)} ms, update ${result.medianUpdateMs.toFixed(3)} ms, compute GPU ${result.gpuDurationMs === null ? 'unavailable' : `${result.gpuDurationMs.toFixed(6)} ms`}, queue wait ${result.medianCompletionWaitMs.toFixed(3)} ms, ${result.structural.uploadCount} buffer uploads\n`,
          );
        }
      }
    }
  }

  report.status = 'complete';
} catch (error) {
  report.status = 'failed';
  report.error = error instanceof Error ? error.message : String(error);

  throw error;
} finally {
  report.completedAt = new Date().toISOString();
  await writeFile(output, `${JSON.stringify(report, null, 2)}\n`);
  await browser.close();
  await new Promise<void>(resolveClosed => server.close(() => resolveClosed()));
}

process.stdout.write(`Saved ${report.cells.length} measured cells to ${output}\n`);
