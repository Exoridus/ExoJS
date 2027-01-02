/**
 * Engineering diagnostic for GpuParticleAdaptation: the same scene rendered with the policies off and on.
 * node --import tsx scripts/perf/gpu-particle-adaptive-benchmark.ts --candidate dist
 * Optional --systems 32 --capacity 4096 --frames 120 --repetitions 3 --browser-args '["--use-webgpu-adapter=swiftshader"]'.
 * Half of the systems sit inside the 800x600 view and half far outside it. Arms: off, cull (draw culling),
 * hidden (reduced-rate simulation while outside, which also culls the draw). Each frame updates every system and submits one
 * render; wallMsPerFrame drains the queue after the measured frames, so it includes GPU execution.
 * --all-visible puts every system in view, which isolates the cost of a policy that culls nothing.
 * Medians of repetitions; not a reportable qualification or a rendered frame-pacing measurement.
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
    candidate: { type: 'string', default: 'dist' },
    output: { type: 'string', default: '.workspace/particle-adaptive.json' },
    systems: { type: 'string', default: '32' },
    capacity: { type: 'string', default: '4096' },
    frames: { type: 'string', default: '120' },
    repetitions: { type: 'string', default: '3' },
    'all-visible': { type: 'boolean', default: false },
    'browser-args': { type: 'string', default: '[]' },
  },
});

const root = resolve(values.candidate);
const server = createServer(async (request, response) => {
  const path = new URL(request.url ?? '/', 'http://localhost').pathname;

  if (path === '/') {
    response.setHeader('content-type', 'text/html');
    response.end('<!doctype html><title>Particle adaptation</title>');

    return;
  }

  const file = resolve(root, ...path.slice(1).split('/'));

  if (!file.startsWith(`${root}${sep}`)) {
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
  await page.addInitScript('globalThis.__name = target => target;');
  await page.goto(`http://127.0.0.1:${(server.address() as AddressInfo).port}/`);

  for (const arm of ['off', 'cull', 'hidden']) {
    const cell = await page.evaluate(
      async ({ arm, systems, capacity, frames, repetitions, allVisible }) => {
        const dist = '/esm';
        const core = (await import(`${dist}/index.js`)) as typeof import('@codexo/exojs');
        const rendering = (await import(`${dist}/rendering/public.js`)) as typeof import('@codexo/exojs/rendering');
        const particles = (await import(`${dist}/vfx/index.js`)) as typeof import('@codexo/exojs/vfx');
        const canvas = document.createElement('canvas');

        document.body.append(canvas);
        const app = new core.Application({
          canvas: { element: canvas, width: 800, height: 600, pixelRatio: 1 },
          backend: { type: 'webgpu' },
          clearColor: core.Color.black,
          hello: false,
          extensions: [particles.particlesExtension],
        });

        await app.start();
        app.stop();
        const { device } = app.backend as unknown as { readonly device: GPUDevice };
        const info = device.adapterInfo;
        const errors: string[] = [];

        device.addEventListener('uncapturederror', event => errors.push((event as GPUUncapturedErrorEvent).error.message));
        const program = new particles.GpuParticleProgram({
          stages: [{ lifetime: 1000, velocityX: [-20, 20], velocityY: [-20, 20], scaleX: 4, scaleY: 4 }],
        });
        const root = new rendering.Container();
        const list: Array<InstanceType<typeof particles.ParticleSystem>> = [];

        for (let index = 0; index < systems; index++) {
          const adaptation =
            arm === 'off'
              ? undefined
              : new particles.GpuParticleAdaptation({
                  cull: arm === 'cull',
                  ...(arm === 'hidden' ? { hidden: { interval: 0.25 } } : {}),
                });
          const system = new particles.ParticleSystem({
            capacity,
            device,
            gpuProgram: program,
            ...(adaptation && { gpuAdaptation: adaptation }),
          });
          const visible = allVisible || index % 2 === 0;

          system.setPosition(visible ? 100 + ((index / 2) % 8) * 80 : 6000 + index * 50, 100 + Math.floor(index / 16) * 60);
          system.emitGpu(capacity / 2, { seed: index });
          root.addChild(system);
          list.push(system);
        }

        const frame = (): void => {
          for (const system of list) {
            system.update(core.Time.seconds(1 / 60));
          }

          app.rendering.render(root);
        };

        for (let warm = 0; warm < 40; warm++) {
          frame();

          if (warm % 5 === 4) {
            await device.queue.onSubmittedWorkDone();
          }
        }

        await device.queue.onSubmittedWorkDone();
        const cpu: number[] = [];
        const wall: number[] = [];

        for (let repetition = 0; repetition < repetitions; repetition++) {
          const times: number[] = [];
          const start = performance.now();

          for (let index = 0; index < frames; index++) {
            const begin = performance.now();

            frame();
            times.push(performance.now() - begin);

            // A real application yields every frame; measurement readbacks land during the yield.
            await new Promise<void>(resolve => {
              const channel = new MessageChannel();

              channel.port1.onmessage = () => resolve();
              channel.port2.postMessage(0);
            });
          }

          await device.queue.onSubmittedWorkDone();
          wall.push((performance.now() - start) / frames);
          cpu.push(times.sort((a, b) => a - b)[times.length >> 1]!);
        }

        const alive = (await list[0]!.readGpuDiagnostics()).alive;
        const stats = list.map(system => system.gpuAdaptation?.stats ?? null);
        const hidden = list.filter(system => system.gpuAdaptation?.hidden === true).length;
        const culled = list.filter(system => system.cullable && system.cullArea !== null).length;

        for (const system of list) {
          system.destroy();
        }

        await app.destroy();
        const median = (values: number[]) => values.sort((a, b) => a - b)[values.length >> 1]!;

        return {
          arm,
          allVisible,
          systems,
          capacity,
          frames,
          adapter: `${info.vendor} ${info.architecture} ${info.description}`.trim(),
          fallbackAdapter: info.isFallbackAdapter,
          cpuMsPerFrame: median(cpu),
          wallMsPerFrame: median(wall),
          visibleAlive: alive,
          hiddenSystems: hidden,
          cullAreaSystems: culled,
          skippedSteps: stats.reduce((sum, item) => sum + (item?.skippedSteps ?? 0), 0),
          errors,
        };
      },
      {
        arm,
        systems: Number(values.systems),
        capacity: Number(values.capacity),
        frames: Number(values.frames),
        repetitions: Number(values.repetitions),
        allVisible: values['all-visible'],
      },
    );

    cells.push(cell);
    process.stdout.write(`${JSON.stringify(cell)}\n`);
  }
} finally {
  await mkdir(dirname(resolve(values.output)), { recursive: true });
  await writeFile(
    resolve(values.output),
    `${JSON.stringify({ generatedAt: new Date().toISOString(), browser: browser.version(), cells }, null, 2)}\n`,
  );
  await browser.close();
  server.close();
}
