/**
 * Matched fluid pressure-solver benchmark (engineering diagnostic, not reportable qualification).
 * Build first (`pnpm build`), then for example:
 *   node scripts/perf/fluid-pressure-benchmark.ts --dist ./dist --output fluid-pressure.json
 * Optional --sizes 64,128,256,512, --repetitions 7, --projections 20, --browser-args '["--use-webgpu-adapter=swiftshader"]'.
 * Reports the divergence residual after one stepped projection, passes, CPU submission and queue-completion wall time
 * per projection for each strategy at equal sweep budgets. Wall time includes submission overlap; no GPU timestamps.
 */
import { createHash } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { dirname, extname, resolve, sep } from 'node:path';
import { parseArgs } from 'node:util';

import { chromium } from 'playwright';
import ts from 'typescript';

import { automatedBrowserOptions } from '../ci/browser-profiles.ts';
import type { FluidPressureCellOptions } from './fluidPressureCell.ts';

const { values } = parseArgs({
  options: {
    dist: { type: 'string', default: 'dist' },
    output: { type: 'string', default: '.workspace/fluid-pressure.json' },
    browser: { type: 'string' },
    'browser-args': { type: 'string', default: '[]' },
    sizes: { type: 'string', default: '64,128,256,512' },
    repetitions: { type: 'string', default: '7' },
    projections: { type: 'string', default: '20' },
  },
});

const root = resolve(values.dist);
const sizes = values.sizes.split(',').map(Number);
const repetitions = Number(values.repetitions);
const projections = Number(values.projections);
const extraArgs: unknown = JSON.parse(values['browser-args']);

if (!Array.isArray(extraArgs) || extraArgs.some(value => typeof value !== 'string')) {
  throw new Error('--browser-args must be a JSON string array.');
}

const cellSource = await readFile(new URL('./fluidPressureCell.ts', import.meta.url), 'utf8');
const cellModule = ts.transpileModule(cellSource, {
  compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext, verbatimModuleSyntax: true },
}).outputText;
const server = createServer(async (request, response) => {
  try {
    const path = new URL(request.url ?? '/', 'http://localhost').pathname;

    if (path === '/') {
      response.setHeader('content-type', 'text/html');
      response.end('<!doctype html><title>Fluid pressure diagnostic</title>');

      return;
    }

    if (path === '/benchmark/fluid-pressure-cell.js') {
      response.setHeader('content-type', 'text/javascript');
      response.end(cellModule);

      return;
    }

    const file = resolve(root, ...path.slice(1).split('/'));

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

await new Promise<void>(listening => server.listen(0, '127.0.0.1', listening));
const args = ['--enable-unsafe-webgpu', '--ignore-gpu-blocklist', ...(extraArgs as string[])];
const browser = await chromium.launch(
  automatedBrowserOptions('chromium', {
    headless: true,
    ...(values.browser ? { executablePath: resolve(values.browser) } : { channel: 'chromium' }),
    args,
  }),
);
const strategies: Array<Omit<FluidPressureCellOptions, 'size' | 'projections' | 'repetitions'>> = [
  { strategy: 'fragment-jacobi', iterations: 32 },
  { strategy: 'fragment-jacobi', iterations: 64 },
  { strategy: 'multigrid', iterations: 32 },
  { strategy: 'fused', iterations: 32, sweepsPerDispatch: 1 },
  { strategy: 'fused', iterations: 32, sweepsPerDispatch: 2 },
  { strategy: 'fused', iterations: 32, sweepsPerDispatch: 4 },
  { strategy: 'fused', iterations: 64, sweepsPerDispatch: 4 },
];
const report = {
  generatedAt: new Date().toISOString(),
  label: 'engineering diagnostic, not reportable qualification',
  browser: await browser.version(),
  launchArguments: args,
  repetitions,
  projections,
  cellSourceSha256: createHash('sha256').update(cellSource).digest('hex'),
  cells: [] as unknown[],
};

await mkdir(dirname(resolve(values.output)), { recursive: true });

try {
  const page = await browser.newPage();

  await page.goto(`http://127.0.0.1:${(server.address() as AddressInfo).port}/`);

  for (const size of sizes) {
    for (const strategy of strategies) {
      const result = await page.evaluate(
        async (options: FluidPressureCellOptions) => {
          const modulePath = '/benchmark/fluid-pressure-cell.js';
          const cell = (await import(modulePath)) as typeof import('./fluidPressureCell.ts');

          return cell.runFluidPressureCell(options);
        },
        { ...strategy, size, projections, repetitions },
      );

      report.cells.push(result);
      process.stdout.write(
        `${size} ${strategy.strategy} it=${strategy.iterations} S=${strategy.sweepsPerDispatch ?? '-'}: residual ${result.divergenceResidual.toExponential(2)}, ${result.passesPerProjection} passes, cpu ${result.medianCpuSubmissionMs.toFixed(3)} ms, wall ${result.medianWallMsPerProjection.toFixed(3)} ms\n`,
      );
    }
  }
} finally {
  await writeFile(resolve(values.output), `${JSON.stringify(report, null, 2)}\n`);
  await browser.close();
  await new Promise<void>(closed => server.close(() => closed()));
}
