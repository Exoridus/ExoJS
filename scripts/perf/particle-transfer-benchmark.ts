/**
 * Matched production particle submission benchmark. Build both checkouts first.
 * Example: node scripts/perf/particle-transfer-benchmark.ts --baseline ../baseline/dist --candidate ./dist --output particle-transfers.json
 * Optional --browser /path/to/chromium, --counts 128,4096,32768,131072,
 * --modes cpu,webgl2,webgpu and --repetitions 5. Software adapters are labeled.
 * Hardware qualification adds --require-hardware and --expected-adapter "5070 Ti".
 * CPU submission timings exclude compilation, instrumentation, rendering and GPU completion waits.
 */
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdir, readdir, readFile, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { dirname, extname, relative, resolve, sep } from 'node:path';
import { parseArgs } from 'node:util';

import { chromium } from 'playwright';

import { automatedBrowserOptions } from '../ci/browser-profiles.ts';
import type { ParticleTransferCellOptions } from './particleTransferCell.ts';
import { runParticleTransferCell } from './particleTransferCell.ts';

const { values } = parseArgs({
  options: {
    baseline: { type: 'string' },
    candidate: { type: 'string', default: 'dist' },
    output: { type: 'string', default: '.workspace/particle-transfers.json' },
    browser: { type: 'string' },
    counts: { type: 'string', default: '128,4096,32768,131072' },
    modes: { type: 'string', default: 'cpu,webgl2,webgpu' },
    repetitions: { type: 'string', default: '5' },
    'require-hardware': { type: 'boolean', default: false },
    'expected-adapter': { type: 'string' },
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
const args = ['--enable-unsafe-webgpu', '--ignore-gpu-blocklist'];
const browser = await chromium
  .launch(
    automatedBrowserOptions('chromium', { headless: true, ...(values.browser ? { executablePath: resolve(values.browser) } : {}), args }),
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
  methodology:
    'Fresh production modules, version order alternated per workload pair. One untimed warmup and one separately instrumented structural sample per cell; timed repetitions have native buffer methods restored. CPU spawn and update submission timings exclude GPU completion waits, compilation, rendering and readbacks. No frame-rate or physical-GPU claim.',
  cells: [] as Array<Awaited<ReturnType<typeof runParticleTransferCell>>>,
};

try {
  const page = await browser.newPage();
  await page.goto(`http://127.0.0.1:${(server.address() as AddressInfo).port}/`);
  let pair = 0;

  for (const mode of values.modes.split(',') as Array<ParticleTransferCellOptions['mode']>) {
    if (!['cpu', 'webgl2', 'webgpu'].includes(mode)) {
      throw new Error(`Unknown mode ${mode}`);
    }

    for (const count of counts) {
      for (const scenario of ['dense', 'sparse', 'expiry'] as const) {
        const versions = pair++ % 2 === 0 ? (['baseline', 'candidate'] as const) : (['candidate', 'baseline'] as const);

        for (const version of versions) {
          const result = await page.evaluate(runParticleTransferCell, {
            version,
            mode,
            count,
            scenario,
            repetitions,
            requireHardware: values['require-hardware'],
            expectedAdapter: values['expected-adapter'],
          });
          report.cells.push(result);
          await writeFile(output, `${JSON.stringify(report, null, 2)}\n`);
          process.stdout.write(
            `${version} ${mode} ${count} ${scenario}: spawn ${result.medianSpawnMs.toFixed(3)} ms, update ${result.medianUpdateMs.toFixed(3)} ms, ${result.structural.uploadCount} buffer uploads\n`,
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
