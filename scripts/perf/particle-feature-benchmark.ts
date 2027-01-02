/** Native production CPU feature costs. Build first; no renderer, GPU timing or frame-rate claim. */
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdir, readdir, readFile, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { dirname, relative, resolve, sep } from 'node:path';
import { parseArgs } from 'node:util';

import { chromium } from 'playwright';

import { automatedBrowserOptions } from '../ci/browser-profiles.ts';
import { type ParticleFeature, runParticleFeatureCell } from './particleFeatureCell.ts';

const { values } = parseArgs({
  options: {
    dist: { type: 'string', default: 'dist' },
    output: { type: 'string', default: 'particle-feature-costs.json' },
    browser: { type: 'string' },
    repetitions: { type: 'string', default: '5' },
    features: { type: 'string' },
    smoke: { type: 'boolean', default: false },
  },
});
const root = resolve(values.dist);
const output = resolve(values.output);
const repetitions = values.smoke ? 1 : Number(values.repetitions);

if (!Number.isSafeInteger(repetitions) || repetitions < 1) {
  throw new Error('Repetitions must be a positive integer.');
}

const files: Array<{ path: string; bytes: number; sha256: string }> = [];

const visit = async (directory: string): Promise<void> => {
  for (const entry of await readdir(directory, { withFileTypes: true })) {
    const path = resolve(directory, entry.name);

    if (entry.isDirectory()) {
      await visit(path);
    } else if (entry.name.endsWith('.js')) {
      const bytes = await readFile(path);
      files.push({
        path: relative(root, path).split(sep).join('/'),
        bytes: bytes.byteLength,
        sha256: createHash('sha256').update(bytes).digest('hex'),
      });
    }
  }
};

await visit(resolve(root, 'esm'));
files.sort((a, b) => a.path.localeCompare(b.path));
const build = {
  revision: execFileSync('git', ['rev-parse', 'HEAD'], { cwd: root, encoding: 'utf8' }).trim(),
  dirty: execFileSync('git', ['status', '--porcelain'], { cwd: root, encoding: 'utf8' }).trim().length > 0,
  esmSha256: createHash('sha256')
    .update(files.map(file => `${file.path}\0${file.bytes}\0${file.sha256}\n`).join(''))
    .digest('hex'),
  files,
};
await mkdir(dirname(output), { recursive: true });
const server = createServer(async (request, response) => {
  response.setHeader('cross-origin-opener-policy', 'same-origin');
  response.setHeader('cross-origin-embedder-policy', 'require-corp');
  const path = new URL(request.url ?? '/', 'http://localhost').pathname;

  if (path === '/') {
    response.setHeader('content-type', 'text/html');
    response.end('<!doctype html><title>Particle feature costs</title>');

    return;
  }

  const file = resolve(root, path.slice(1));

  if (!file.startsWith(`${root}${sep}`)) {
    response.writeHead(403);
    response.end();

    return;
  }

  try {
    response.setHeader('content-type', 'text/javascript');
    response.end(await readFile(file));
  } catch {
    response.writeHead(404);
    response.end();
  }
});
await new Promise<void>(ready => server.listen(0, '127.0.0.1', ready));
const browser = await chromium
  .launch(automatedBrowserOptions('chromium', { headless: true, ...(values.browser ? { executablePath: resolve(values.browser) } : {}) }))
  .catch(async (error: unknown) => {
    await new Promise<void>(closed => server.close(() => closed()));

    throw error;
  });
const report = {
  generatedAt: new Date().toISOString(),
  status: 'running' as 'running' | 'complete' | 'failed',
  completedAt: undefined as string | undefined,
  error: undefined as string | undefined,
  browser: await browser.version(),
  browserExecutable: values.browser ?? 'Playwright default',
  node: process.version,
  build,
  repetitions,
  purpose: values.smoke ? 'Functional smoke only; timings under load are not reportable.' : 'CPU feature cost measurement.',
  methodology:
    'Candidate production CPU costs, no renderer or GPU device. Deterministic fixtures; warmup before every case; setup cells time one constructor/sampling call, update cells average the recorded batch. All raw repetitions and structural checks retained. Memory formulas count declared typed-array payload only, not measured process memory. No baseline speedup or FPS claim.',
  cells: [] as Array<Awaited<ReturnType<typeof runParticleFeatureCell>>>,
};
const scenarios: Array<{ feature: ParticleFeature; counts: number[] }> = [
  ...(
    [
      'sample-pixels',
      'sample-path',
      'sample-triangles',
      'correspondence-index',
      'correspondence-spatial',
      'correspondence-shuffle',
      'cpu-integrate',
      'morph-update',
    ] as const
  ).map(feature => ({ feature, counts: [1000, 10000, 100000] })),
  ...(['periodic-events', 'distance-events'] as const).map(feature => ({ feature, counts: [1000, 10000] })),
  { feature: 'particle-trail', counts: [100, 1000] },
  { feature: 'swept-trail', counts: [128] },
];
const selected = values.features?.split(',');

try {
  if (selected?.some(name => !scenarios.some(scenario => scenario.feature === name))) {
    throw new Error('Unknown feature selection.');
  }

  const page = await browser.newPage();
  await page.goto(`http://127.0.0.1:${(server.address() as AddressInfo).port}/`);

  for (const { feature, counts } of scenarios) {
    if (selected && !selected.includes(feature)) {
      continue;
    }

    for (const count of counts) {
      const cell = await page.evaluate(runParticleFeatureCell, { feature, count, repetitions });
      report.cells.push(cell);
      await writeFile(output, `${JSON.stringify(report, null, 2)}\n`);
      process.stdout.write(`${feature} ${count}: median ${cell.medianMs.toFixed(4)}ms, p95 ${cell.p95Ms.toFixed(4)}ms per operation\n`);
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
  await new Promise<void>(closed => server.close(() => closed()));
}
