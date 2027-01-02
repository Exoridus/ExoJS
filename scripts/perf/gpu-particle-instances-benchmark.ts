/**
 * Many-instance device population benchmark: N independent systems sharing one GpuParticleProgram.
 * node --import tsx scripts/perf/gpu-particle-instances-benchmark.ts --baseline ../baseline/dist --candidate dist
 * Optional --instances 64,256,1024 --capacity 256 --repetitions 5 --browser-args '["--use-webgpu-adapter=swiftshader"]'.
 * Startup covers construction, the first update and its queue wait on a fresh device; steady samples
 * cover CPU submission of one update for every instance plus the queue wait. No frame-rate claim.
 * --shared runs the same particles as N emitters of one population with N times the capacity; emitters
 * start 16 per step so the baseline's per-step command limit applies to both arms.
 */
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { dirname, extname, resolve, sep } from 'node:path';
import { parseArgs } from 'node:util';

import { chromium } from 'playwright';

import { automatedBrowserOptions } from '../ci/browser-profiles.ts';

const { values } = parseArgs({
  options: {
    baseline: { type: 'string' },
    candidate: { type: 'string', default: 'dist' },
    output: { type: 'string', default: '.workspace/particle-instances.json' },
    instances: { type: 'string', default: '64,256,1024' },
    capacity: { type: 'string', default: '256' },
    repetitions: { type: 'string', default: '5' },
    'browser-args': { type: 'string', default: '[]' },
    shared: { type: 'boolean', default: false },
  },
});

if (!values.baseline) {
  throw new Error('--baseline must identify a freshly built baseline dist directory.');
}

const roots = { baseline: resolve(values.baseline), candidate: resolve(values.candidate) };
const server = createServer(async (request, response) => {
  const path = new URL(request.url ?? '/', 'http://localhost').pathname;

  if (path === '/') {
    response.setHeader('content-type', 'text/html');
    response.end('<!doctype html><title>Particle instances</title>');

    return;
  }

  const [version, ...parts] = path.slice(1).split('/');
  const root = roots[version as keyof typeof roots];
  const file = root === undefined ? '' : resolve(root, ...parts);

  if (root === undefined || !file.startsWith(`${root}${sep}`)) {
    response.writeHead(404);
    response.end();

    return;
  }

  try {
    response.setHeader('content-type', extname(file) === '.js' ? 'text/javascript' : 'application/octet-stream');
    response.end(await readFile(file));
  } catch {
    response.writeHead(404);
    response.end();
  }
});
await new Promise<void>(done => server.listen(0, '127.0.0.1', done));
const browser = await chromium.launch(
  automatedBrowserOptions('chromium', {
    headless: true,
    channel: 'chromium',
    args: ['--enable-unsafe-webgpu', '--ignore-gpu-blocklist', ...(JSON.parse(values['browser-args']) as string[])],
  }),
);
const cells: unknown[] = [];

try {
  const page = await browser.newPage();
  // tsx compiles the serialized callback with esbuild's __name helper, which the page lacks.
  await page.addInitScript('globalThis.__name = target => target;');
  await page.goto(`http://127.0.0.1:${(server.address() as AddressInfo).port}/`);
  let pair = 0;

  for (const instances of values.instances.split(',').map(Number)) {
    const versions = pair++ % 2 === 0 ? ['baseline', 'candidate'] : ['candidate', 'baseline'];

    for (const version of versions) {
      const cell = await page.evaluate(
        async ({ version, instances, capacity, repetitions, shared }) => {
          const core = await import(`/${version}/esm/index.js`);
          const particles = await import(`/${version}/esm/particles/index.js`);
          const adapter = await navigator.gpu.requestAdapter();
          const device = await adapter!.requestDevice();
          const errors: string[] = [];
          device.addEventListener('uncapturederror', event => errors.push((event as GPUUncapturedErrorEvent).error.message));
          const program = new particles.GpuParticleProgram({ stages: [{ lifetime: 10, velocityX: [-20, 20], velocityY: [-20, 20] }] });
          const startupStart = performance.now();
          const systems = shared
            ? [new particles.ParticleSystem({ capacity: capacity * instances, device, gpuProgram: program })]
            : Array.from({ length: instances }, () => new particles.ParticleSystem({ capacity, device, gpuProgram: program }));

          if (shared) {
            for (let emitter = 0; emitter < instances; emitter++) {
              systems[0]!.emitGpu(capacity / 4, { x: emitter, seed: emitter });

              if (emitter % 16 === 15 || emitter === instances - 1) {
                systems[0]!.update(core.Time.seconds(0));
              }
            }
          } else {
            for (const system of systems) {
              system.emitGpu(capacity / 4, { seed: 7 });
              system.update(core.Time.seconds(0));
            }
          }

          (systems[0]!.gpuPopulation as { publish?: () => void } | null)?.publish?.();
          await device.queue.onSubmittedWorkDone();
          const startupMs = performance.now() - startupStart;
          const update: number[] = [];
          const wait: number[] = [];

          for (let sample = -1; sample < repetitions; sample++) {
            const start = performance.now();

            for (const system of systems) {
              system.update(core.Time.seconds(1 / 60));
            }

            (systems[0]!.gpuPopulation as { publish?: () => void } | null)?.publish?.();
            const submitted = performance.now();
            await device.queue.onSubmittedWorkDone();

            if (sample >= 0) {
              update.push(submitted - start);
              wait.push(performance.now() - submitted);
            }
          }

          const alive = (await systems[0]!.readGpuDiagnostics()).alive;
          const destroyStart = performance.now();

          for (const system of systems) {
            system.destroy();
          }

          const destroyMs = performance.now() - destroyStart;
          device.destroy();

          if (errors.length > 0 || alive !== (shared ? instances : 1) * (capacity / 4)) {
            throw new Error(`Instance benchmark correctness failed: alive ${alive}; ${errors.join('; ')}`);
          }

          const median = (list: number[]) => list.sort((a, b) => a - b)[list.length >> 1]!;

          return {
            version,
            mode: shared ? 'shared' : 'separate',
            instances,
            capacity,
            adapter: `${adapter!.info.vendor} ${adapter!.info.architecture} ${adapter!.info.description}`.trim(),
            fallbackAdapter: adapter!.info.isFallbackAdapter,
            startupMs,
            medianUpdateSubmitMs: median(update),
            medianQueueWaitMs: median(wait),
            destroyMs,
          };
        },
        { version, instances, capacity: Number(values.capacity), repetitions: Number(values.repetitions), shared: values.shared },
      );
      cells.push(cell);
      process.stdout.write(`${JSON.stringify(cell)}\n`);
    }
  }
} finally {
  await mkdir(dirname(resolve(values.output)), { recursive: true });
  await writeFile(
    resolve(values.output),
    `${JSON.stringify({ generatedAt: new Date().toISOString(), browser: browser.version(), roots, cells }, null, 2)}\n`,
  );
  await browser.close();
  server.close();
}
