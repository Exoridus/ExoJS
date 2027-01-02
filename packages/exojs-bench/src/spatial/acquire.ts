import { execFileSync } from 'node:child_process';
import { copyFileSync, createReadStream, existsSync, mkdirSync, readdirSync, readFileSync } from 'node:fs';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { dirname, join, relative, resolve } from 'node:path';

import { type Browser, chromium } from 'playwright';

import { automatedBrowserOptions } from '../../../../scripts/ci/browser-profiles.ts';
import { acquireSegment, writeJson } from '../shared/acquisition';
import { withBenchmarkLock } from '../shared/benchmarkLock';
import { REPO_ROOT, sha256 } from '../shared/execution';
import { hostStamp } from '../shared/host';
import { parseNvidiaReading, startLoadMonitor } from '../shared/loadGuard';
import { buildBundles } from './bundles';
import { CPU_SAMPLE_INTERVAL_US, type CpuProfileReceipt } from './cpuProfile';
import { type AllocationReceipt, inspectVisual, loadPolicy, type Manifest, visualFrame, writeSpatialReport } from './evidence';
import { armKey, type Cell, parseSpatialOptions, scheduled } from './plan';
import type { Observation, Settings } from './types';
import { unsupported } from './workload';

const nvidia = (...args: string[]): string =>
  execFileSync('nvidia-smi', args, { encoding: 'utf8', windowsHide: true, timeout: 5000 }).trim();

const checkHost = (): void => {
  const processes = nvidia();

  if (/\b(?:UnrealEditor[^\\\s]*|blender)\.exe\b/i.test(processes)) {
    throw new Error('Unreal Editor or Blender is using the GPU. Wait for a controlled window.');
  }
};

const telemetry = () =>
  nvidia('--query-gpu=name,driver_version,pci.device_id,temperature.gpu,utilization.gpu,power.draw,pstate', '--format=csv');

const failedObservation = (error: unknown): Observation => ({
  identity: null,
  surface: null,
  error: String(error),
  status: 'failed',
  initializationMs: null,
  firstRenderMs: null,
  queueDrainMs: null,
  destructionMs: null,
  gpuSamples: [],
  gpuStatus: 'unavailable',
  samples: [],
  uploads: [],
});

export const runSpatial = async (args: readonly string[]): Promise<void> => {
  const { plan, values } = parseSpatialOptions(args);

  if (values['dry-run'] || values.list) {
    console.log(JSON.stringify({ plan, cells: scheduled(plan).length, unsupported }, null, 2));

    return;
  }

  if (plan.engines.includes('exojs') && (!values['exo-checkout'] || !values['exo-commit'])) {
    throw new Error('Select the frozen production engine with --exo-checkout and --exo-commit.');
  }

  const signal = new AbortController();
  const interrupt = (): void => signal.abort(new Error('Spatial acquisition interrupted.'));
  process.on('SIGINT', interrupt);
  process.on('SIGTERM', interrupt);

  try {
    await withBenchmarkLock(async () => {
      const out = resolve(
        values.out ?? join(REPO_ROOT, 'packages/exojs-bench/.runs', `spatial-${new Date().toISOString().replaceAll(':', '-')}`),
      );
      mkdirSync(dirname(out), { recursive: true });
      mkdirSync(out);
      const physical = plan.mode === 'physical';
      const reading = physical
        ? parseNvidiaReading(nvidia('--query-gpu=name,driver_version,utilization.gpu', '--format=csv,noheader,nounits'))
        : null;

      if (physical && (!reading || !/RTX 5070 Ti/i.test(reading.model))) {
        throw new Error('Physical mode requires the configured NVIDIA RTX 5070 Ti.');
      }

      const pci = physical ? /^0x([0-9a-f]{4})10de$/i.exec(nvidia('--query-gpu=pci.device_id', '--format=csv,noheader'))?.[1] : undefined;

      if (physical && !pci) {
        throw new Error('Cannot identify the NVIDIA PCI device.');
      }

      const hardware = reading && pci ? { model: reading.model, driver: reading.driver, device: pci } : null;

      if (physical) {
        checkHost();
        writeJson(join(out, 'host-before.json'), { telemetry: telemetry() });
      }

      const code = [
        ...readdirSync(import.meta.dirname, { recursive: true, encoding: 'utf8' })
          .filter(path => path.endsWith('.ts'))
          .map(path => join(import.meta.dirname, path)),
        join(import.meta.dirname, '../../../../scripts/qualification/spatial/pixel-evidence.ts'),
      ]
        .sort()
        .map(path => [relative(REPO_ROOT, path).replaceAll('\\', '/'), sha256(readFileSync(path))] as const);
      const dependencyLock = sha256(readFileSync(join(REPO_ROOT, 'pnpm-lock.yaml')));
      const production = await buildBundles(
        out,
        plan,
        values['exo-checkout'] ? resolve(values['exo-checkout']) : undefined,
        values['exo-commit'],
      );
      signal.signal.throwIfAborted();

      const served = new Map(production.bundles.flatMap(arm => arm.files).map(file => [`/${file.path}`, resolve(out, file.path)]));
      const entryPages = new Map(production.bundles.map(arm => [`/${arm.key}`, `/bundles/${arm.key}/main.js`]));
      const server = createServer((request, response) => {
        const path = request.url ?? '';
        const file = served.get(path);
        const entry = entryPages.get(path);

        if (file) {
          response.setHeader('content-type', 'text/javascript');
          createReadStream(file)
            .on('error', () => response.destroy())
            .pipe(response);
        } else if (entry) {
          response.setHeader('content-type', 'text/html');
          response.end(
            `<!doctype html><meta charset="utf-8"><style>html,body{margin:0;background:#000}canvas{display:block}</style><script type="module" src="${entry}"></script>`,
          );
        } else if (path === '/favicon.ico') {
          response.writeHead(204).end();
        } else {
          response.writeHead(404).end();
        }
      });
      const url = await new Promise<string>((resolveUrl, reject) => {
        server.once('error', reject);
        server.listen(0, '127.0.0.1', () => resolveUrl(`http://127.0.0.1:${(server.address() as AddressInfo).port}`));
      });

      const executable = resolve(values.executable ?? chromium.executablePath());
      const flags = physical
        ? ['--enable-webgpu-developer-features']
        : [
            '--use-angle=swiftshader',
            '--enable-unsafe-swiftshader',
            '--enable-unsafe-webgpu',
            '--enable-webgpu-developer-features',
            '--enable-features=Vulkan',
            '--use-vulkan=swiftshader',
          ];
      flags.push('--enable-automation');
      let browser: Browser | undefined;

      const closeBrowser = (): void => {
        void browser?.close().catch(() => undefined);
      };

      signal.signal.addEventListener('abort', closeBrowser, { once: true });

      try {
        browser = await chromium.launch(
          automatedBrowserOptions('chromium', {
            executablePath: executable,
            headless: !physical,
            args: flags,
            ...(physical && { ignoreDefaultArgs: ['--enable-unsafe-swiftshader'] }),
            timeout: 30_000,
          }),
        );
        signal.signal.throwIfAborted();
        const session = await browser.newBrowserCDPSession();
        const commandLine = await session.send('Browser.getBrowserCommandLine');
        await session.detach();
        const effectiveFlags = commandLine.arguments
          .filter(value => value.startsWith('--'))
          .map(value => (value.startsWith('--user-data-dir=') ? '--user-data-dir=<ephemeral>' : value));

        for (const [file, hash] of code) {
          const sourceFile = resolve(REPO_ROOT, file);
          const frozenFile = join(out, 'harness-source', file);
          mkdirSync(dirname(frozenFile), { recursive: true });
          copyFileSync(sourceFile, frozenFile);

          if (sha256(readFileSync(frozenFile)) !== hash) {
            throw new Error('Spatial harness source changed during freezing.');
          }
        }

        copyFileSync(join(REPO_ROOT, 'pnpm-lock.yaml'), join(out, 'harness-source/pnpm-lock.yaml'));

        if (sha256(readFileSync(join(out, 'harness-source/pnpm-lock.yaml'))) !== dependencyLock) {
          throw new Error('Dependency lock changed while building benchmark consumers.');
        }

        const manifest: Manifest = {
          kind: 'exojs-competitive-spatial',
          version: 1,
          plan,
          production,
          hardware,
          sourceLock: dependencyLock,
          workloadSource: sha256(JSON.stringify(code)),
          host: hostStamp(
            hardware
              ? {
                  driver: `${hardware.model}: NVIDIA ${hardware.driver}`,
                  background: 'Host-wide idle and load validation; no per-process utilization attribution.',
                }
              : undefined,
          ),
          browser: { version: browser.version(), sha256: sha256(readFileSync(executable)), flags, effectiveFlags, headless: !physical },
        };
        writeJson(join(out, 'benchmark.json'), manifest);
        writeJson(join(out, 'source-files.json'), code);

        const sample = async (cell: Cell, visual: boolean, directory: string) => {
          signal.signal.throwIfAborted();
          const context = await browser!.newContext({
            viewport: { width: cell.workload.width, height: cell.workload.height },
            deviceScaleFactor: 1,
          });
          const errors: string[] = [];
          const frame = visualFrame(cell);
          let observation: Observation;
          let hash: string | undefined;
          let allocation: AllocationReceipt | undefined;
          let cpuProfile: CpuProfileReceipt | undefined;

          try {
            const page = await context.newPage();
            page.on('pageerror', error => errors.push(error.stack ?? error.message));
            page.on('console', message => {
              if (message.type() === 'error') {
                errors.push(message.text());
              }
            });
            const settings: Settings = {
              workload: cell.workload,
              backend: cell.backend,
              warmup: plan.warmup,
              frames: visual ? frame : plan.frames,
              visual,
              instrumentation: visual ? 'timing' : plan.instrumentation,
            };
            await page.addInitScript(config => {
              globalThis.spatialSettings = config;
            }, settings);

            await page.goto(`${url}/${armKey(cell.engine, cell.backend)}`);

            try {
              const waitFor = async (target: Observation['status']): Promise<boolean> => {
                await page.waitForFunction(status => [status, 'failed'].includes(globalThis.spatialObservation?.status), target, {
                  timeout: 90_000,
                  polling: 100,
                });

                return page.evaluate(status => globalThis.spatialObservation.status === status, target);
              };

              const instrument = plan.instrumentation;

              if (!visual && (instrument === 'cpu-profile' || instrument === 'allocation')) {
                if (await waitFor('profile-ready')) {
                  const sampling = await context.newCDPSession(page);

                  if (instrument === 'cpu-profile') {
                    await sampling.send('Profiler.enable');
                    await sampling.send('Profiler.setSamplingInterval', { interval: CPU_SAMPLE_INTERVAL_US });
                    await sampling.send('Profiler.start');
                  } else {
                    await sampling.send('HeapProfiler.startSampling', {
                      samplingInterval: 32_768,
                      includeObjectsCollectedByMajorGC: true,
                      includeObjectsCollectedByMinorGC: true,
                    });
                  }

                  await page.evaluate(() => globalThis.beginSpatialProfile!());
                  const ready = await waitFor('ready');

                  if (instrument === 'cpu-profile') {
                    const { profile } = await sampling.send('Profiler.stop');
                    const file = `${cell.key}-r${cell.repetition}.cpuprofile`;
                    const path = join(directory, file);
                    writeJson(path, profile);
                    cpuProfile = { file, sha256: sha256(readFileSync(path)), samplingInterval: CPU_SAMPLE_INTERVAL_US };
                  } else {
                    const { profile } = await sampling.send('HeapProfiler.stopSampling');
                    const file = `${cell.key}-r${cell.repetition}.heap.json`;
                    const path = join(directory, file);
                    writeJson(path, profile);
                    allocation = { file, sha256: sha256(readFileSync(path)), samplingInterval: 32_768, scope: 'steady-state' };
                  }

                  if (ready) {
                    await page.evaluate(() => globalThis.finishSpatialCell!());
                  }
                }
              } else {
                await waitFor(visual ? 'ready' : 'complete');
              }

              if (visual && (await page.evaluate(() => globalThis.spatialObservation.status === 'ready'))) {
                const screenshot = await page.locator('canvas').screenshot({ path: join(directory, 'canvas.png'), timeout: 15_000 });
                hash = sha256(screenshot);
                await page.evaluate(() => globalThis.finishSpatialCell?.());
              }

              observation = await page.evaluate(() => globalThis.spatialObservation);
            } catch (error) {
              errors.push(String(error));
              observation =
                (await page.evaluate(() => globalThis.spatialObservation).catch(() => failedObservation(error))) ??
                failedObservation(error);
            }
          } catch (error) {
            observation = failedObservation(error);
          } finally {
            await context.close().catch(error => errors.push(String(error)));
          }

          return {
            observation,
            errors,
            ...(allocation && { allocation }),
            ...(cpuProfile && { cpuProfile }),
            ...(visual && { frame, sha256: hash }),
          };
        };

        const cells = scheduled(plan);
        const admitted = new Set<string>();

        for (const cell of cells.filter(row => row.repetition === 1 && row.unsupported === undefined)) {
          const directory = join(out, 'visual', cell.key);
          mkdirSync(directory, { recursive: true });
          const result = await sample(cell, true, directory);
          writeJson(join(directory, 'visual.json'), result);

          try {
            inspectVisual(out, cell, manifest);
            admitted.add(cell.key);
            console.log(`Visual admitted: ${cell.key}`);
          } catch (error) {
            console.log(`Visual failed: ${cell.key}: ${String(error)}`);
          }
        }

        if (admitted.size > 0) {
          if (physical) {
            checkHost();
          }

          const monitor = hardware ? startLoadMonitor(hardware) : undefined;
          const files: Record<string, string> = {};

          try {
            const [attempt] = await acquireSegment(
              out,
              {
                name: 'timing',
                run: async directory => {
                  const started = performance.now();

                  for (const cell of cells.filter(row => admitted.has(row.key))) {
                    const receipt = await sample(cell, false, directory);
                    const name = `${cell.key}-r${cell.repetition}.json`;
                    const file = join(directory, name);
                    writeJson(file, receipt);
                    files[name] = sha256(readFileSync(file));
                    console.log(`Recorded ${cell.key} repetition ${cell.repetition}: ${receipt.observation.status}`);
                  }

                  return { status: 0, signal: null, durationMs: performance.now() - started };
                },
                validate: () => {
                  if (Object.keys(files).length !== cells.filter(row => admitted.has(row.key)).length) {
                    throw new Error('Timing index is missing an attempted cell.');
                  }
                },
              },
              monitor && { monitor, policy: loadPolicy },
              signal.signal,
            );

            if (physical) {
              checkHost();
              writeJson(join(out, 'host-after.json'), { telemetry: telemetry() });
            }

            if (attempt?.status === 'accepted' || attempt?.status === 'unverified') {
              writeJson(join(out, 'timing-index.json'), { files, loadSha256: attempt.loadSha256 });
            }
          } finally {
            monitor?.close();
          }
        }
      } finally {
        signal.signal.removeEventListener('abort', closeBrowser);
        await browser?.close();
        await new Promise<void>((done, reject) => {
          server.close(error => (error ? reject(error) : done()));
        });
        const file = join(out, 'benchmark.json');

        if (existsSync(file)) {
          const report = writeSpatialReport(file);
          console.log(`Spatial evidence: ${file} (${report.status}).`);

          if (report.status === 'incomplete') {
            process.exitCode = 1;
          }
        }
      }
    });
  } finally {
    process.off('SIGINT', interrupt);
    process.off('SIGTERM', interrupt);
  }
};
