import { type ChildProcess, execFileSync, spawn } from 'node:child_process';
import { once } from 'node:events';
import { createWriteStream } from 'node:fs';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { createServer } from 'node:net';
import { dirname, join, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';

import { type Browser, chromium, type Page } from 'playwright';

import { automatedBrowserOptions } from '../../../scripts/ci/browser-profiles.ts';
import { admitPhysicalAdapter, type ConsumerSnapshot, summarizeConsumer } from './comparison-metrics.ts';
import { sha256File } from './runtime-artifacts.ts';

interface Host {
  name: string;
  type: 'webview2' | 'cef' | 'electron' | 'chromium';
  executable: string;
  manifest?: string;
  application?: string;
  arguments?: string[];
}
interface Configuration {
  url: string;
  hosts: Host[];
  repetitions: number;
  fixtures?: string[];
  warmup?: number;
  samples?: number;
  population?: number;
  expectedAdapter?: string;
  presentmon?: string;
}
declare global {
  var __EXO_CONSUMER__:
    | { ready: boolean; complete: boolean; snapshot(): ConsumerSnapshot; destroy(): Promise<void>; startMeasurement(): void }
    | undefined;
  var __EXO_DESKTOP__: { endpoint: string } | undefined;
}
interface CellResult {
  schemaVersion: number;
  sourceCommit: string;
  sourceDirty: boolean;
  measurement: string;
  repeat: number;
  fixture: string;
  backend: string;
  host: string;
  executable: string;
  arguments: string[];
  startupBoundary: string;
  status: 'failed' | 'passed';
  error?: string;
  snapshot?: ConsumerSnapshot;
  admission?: ReturnType<typeof admitPhysicalAdapter>;
  shutdown?: { clean: boolean; exitCode?: number | null; error?: string };
  [key: string]: unknown;
}
const spawnErrors = new WeakMap<ChildProcess, string>();
const startProcess = (executable: string, args: string[], cwd?: string): ChildProcess => {
  const child = spawn(executable, args, { ...(cwd === undefined ? {} : { cwd }), windowsHide: false, stdio: ['ignore', 'pipe', 'pipe'] });
  child.once('error', error => spawnErrors.set(child, String(error)));
  return child;
};
const waitForExit = async (child: ChildProcess, timeout: number): Promise<void> => {
  const deadline = Date.now() + timeout;
  while (child.exitCode === null && child.signalCode === null && !spawnErrors.has(child) && Date.now() < deadline) await delay(100);
};

const root = resolve(dirname(fileURLToPath(import.meta.url)), '../../..');
const argument = (name: string): string | undefined => {
  const index = process.argv.indexOf(name);

  return index < 0 ? undefined : process.argv[index + 1];
};
const configPath = argument('--config');

if (configPath === undefined) {
  throw new Error(
    'Usage: node native/runtime/tools/compare-hosts.ts --config PATH [--output DIR] [--measurement timing|memory|presentation|visual]',
  );
}

const config = JSON.parse(await readFile(resolve(configPath), 'utf8')) as Configuration;
const output = resolve(argument('--output') ?? '.workspace/runtime/windows-comparison');
const measurement = argument('--measurement') ?? 'timing';

if (process.platform !== 'win32' || !['timing', 'memory', 'presentation', 'visual'].includes(measurement)) {
  throw new Error('The physical native host comparison must run on Windows with an explicit supported measurement mode.');
}

if (!Array.isArray(config.hosts) || config.hosts.length === 0 || !Number.isInteger(config.repetitions) || config.repetitions < 3) {
  throw new Error('Comparison configuration needs hosts and at least three repetitions.');
}

const origin = new URL(config.url);

if (origin.protocol !== 'http:' || !['127.0.0.1', 'localhost', '[::1]'].includes(origin.hostname)) {
  throw new Error('Comparison fixtures must use an explicit local development-server URL.');
}

await mkdir(output, { recursive: true });
const sourceCommit = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: root, encoding: 'utf8' }).trim();
const sourceStatus = execFileSync('git', ['status', '--porcelain'], { cwd: root, encoding: 'utf8' }).trim();
const results: { label: string; status: string; error?: string; admission?: ReturnType<typeof admitPhysicalAdapter> }[] = [];
const binaryHashes = new Map<string, string>();
const canvasGeometry = new Map<string, { width: number; height: number; displayScale: number }>();
for (const host of config.hosts) binaryHashes.set(host.name, await sha256File(resolve(host.executable)));

if (sourceStatus !== '') {
  throw new Error('Physical qualification requires a clean committed source tree in its own worktree.');
}

const allocatePort = async () => {
  const server = createServer();
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const address = server.address();
  if (address === null || typeof address === 'string') throw new Error('Could not allocate a loopback port.');
  const port = address.port;
  await new Promise<void>((resolveClose, reject) => server.close(error => (error ? reject(error) : resolveClose())));

  return port;
};

const waitForCdp = async (port: number, child: ChildProcess) => {
  const deadline = Date.now() + 30000;

  while (Date.now() < deadline) {
    if (child.exitCode !== null || child.signalCode !== null || spawnErrors.has(child)) {
      throw new Error(`Host exited during startup: ${spawnErrors.get(child) ?? child.exitCode ?? child.signalCode}`);
    }

    try {
      const response = await fetch(`http://127.0.0.1:${port}/json/version`, { signal: AbortSignal.timeout(1000) });

      if (response.ok) {
        return;
      }
    } catch {
      // Startup polling is bounded; it never reclassifies a failed run as a pass.
    }

    await delay(100);
  }

  throw new Error('Native debugger endpoint did not become available.');
};

const appendLog = (child: ChildProcess, path: string) => {
  const log = createWriteStream(path);
  child.stdout?.pipe(log, { end: false });
  child.stderr?.pipe(log, { end: false });
  child.once('close', () => log.end());
};

const closeProcess = async (child: ChildProcess, browser: Browser | undefined, page: Page | undefined, hostType: Host['type']) => {
  if (page && !page.isClosed()) {
    await page
      .evaluate(async () => {
        await globalThis.__EXO_CONSUMER__?.destroy();

        if (globalThis.__EXO_DESKTOP__) {
          await fetch(`${globalThis.__EXO_DESKTOP__.endpoint}/__exo/control`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ action: 'quit' }),
          });
        }
      })
      .catch(() => undefined);
  }

  let nativeWindowClose: Record<string, unknown> | undefined;
  let closeRequestError: string | undefined;
  if (hostType === 'cef' && child.exitCode === null && child.signalCode === null && child.pid !== undefined) {
    try {
      nativeWindowClose = JSON.parse(
        execFileSync(
          'pwsh',
          ['-NoProfile', '-File', fileURLToPath(new URL('./close-window.ps1', import.meta.url)), '-TargetProcessId', String(child.pid)],
          { encoding: 'utf8', windowsHide: true, timeout: 15000 },
        ),
      ) as Record<string, unknown>;
    } catch (error) {
      closeRequestError = String(error);
    }
  } else if (child.exitCode === null && browser && hostType !== 'webview2') {
    const session = await browser.newBrowserCDPSession().catch(() => null);
    await session?.send('Browser.close').catch(() => undefined);
    await session?.detach().catch(() => undefined);
  }

  await waitForExit(child, 15000);
  const clean = child.exitCode === 0 && !spawnErrors.has(child) && closeRequestError === undefined;

  if (child.exitCode === null && child.signalCode === null && child.pid !== undefined && !spawnErrors.has(child)) {
    // Terminate only the exact child tree created for this failed cell.
    execFileSync('taskkill', ['/PID', String(child.pid), '/T', '/F'], { stdio: 'ignore' });
  }

  await browser?.close().catch(() => undefined);

  return {
    clean,
    exitCode: child.exitCode,
    ...(nativeWindowClose ? { nativeWindowClose } : {}),
    ...(closeRequestError ? { closeRequestError } : {}),
    ...(spawnErrors.has(child) ? { error: spawnErrors.get(child)! } : {}),
  };
};

for (let repeat = 0; repeat < config.repetitions; repeat++) {
  const order = config.hosts.map((_, index) => config.hosts[(index + repeat) % config.hosts.length]!);

  for (const fixture of config.fixtures ?? ['minimal', 'advanced2d', 'spatial', 'vfx', 'content']) {
    for (const backend of ['webgl2', 'webgpu']) {
      for (const host of order) {
        const label = `${repeat + 1}-${fixture}-${backend}-${host.name}`;

        if (!/^[a-z0-9_-]+$/iu.test(label)) {
          throw new Error('Host names and fixture labels must be portable filenames.');
        }

        const cell = join(output, label);
        await mkdir(cell, { recursive: true });
        await mkdir(join(output, 'profiles', host.name), { recursive: true });
        const port = await allocatePort();
        const url = new URL(config.url);
        url.search = new URLSearchParams({
          fixture,
          backend,
          warmup: String(config.warmup ?? 180),
          samples: String(config.samples ?? 600),
          deterministic: '1',
          manualStart: '1',
          freezeAfterSamples: measurement === 'visual' ? '1' : '0',
          population: String(config.population ?? 4000),
          dpr: '1',
        }).toString();
        const baseArgs = host.arguments ?? [];

        if (!Array.isArray(baseArgs) || baseArgs.length !== 0) {
          throw new Error(
            'Admitted comparisons use only the explicit host arguments defined in this harness. Custom browser flags require a separately reviewed campaign.',
          );
        }

        const debug = [`--remote-debugging-port=${port}`, '--remote-debugging-address=127.0.0.1', '--enable-webgpu-developer-features'];
        let args: string[];

        if (host.type === 'webview2') {
          if (!host.manifest) throw new Error('WebView2 comparison requires its application manifest.');
          args = [
            ...baseArgs,
            '--app',
            resolve(host.manifest),
            '--url',
            url.href,
            '--debug-port',
            String(port),
            '--gpu-diagnostics',
            '--log-file',
            join(cell, 'host.jsonl'),
          ];
        } else if (host.type === 'cef') {
          args = [
            ...baseArgs,
            '--comparison',
            '--url',
            url.href,
            '--debug-port',
            String(port),
            '--gpu-diagnostics',
            '--log-file',
            join(cell, 'host.jsonl'),
            '--user-data',
            join(output, 'profiles', host.name),
          ];
        } else if (host.type === 'chromium') {
          args = [
            ...baseArgs,
            ...debug,
            '--no-first-run',
            '--no-default-browser-check',
            '--disable-component-update',
            '--disable-features=Translate',
            ...(automatedBrowserOptions('chromium', {}, 'permission').args ?? []),
            `--user-data-dir=${join(output, 'profiles', host.name)}`,
            '--window-size=1280,900',
            `--app=${url.href}`,
          ];
        } else if (host.type === 'electron') {
          if (!host.application) throw new Error('Electron comparison requires its isolated application directory.');
          args = [
            ...baseArgs,
            resolve(host.application),
            '--url',
            url.href,
            '--debug-port',
            String(port),
            '--gpu-diagnostics',
            '--user-data',
            join(output, 'profiles', host.name),
          ];
        } else {
          throw new Error('Unknown comparison host type.');
        }

        const started = performance.now();
        const child = startProcess(resolve(host.executable), args, root);
        appendLog(child, join(cell, 'process.log'));
        let browser: Browser | undefined;
        let page: Page | undefined;
        let monitor: ChildProcess | undefined;
        let presentmon: ChildProcess | undefined;
        const result: CellResult = {
          schemaVersion: 1,
          sourceCommit,
          sourceDirty: sourceStatus !== '',
          measurement,
          repeat: repeat + 1,
          fixture,
          backend,
          host: host.name,
          executable: resolve(host.executable),
          executableSha256: binaryHashes.get(host.name),
          arguments: args,
          startupBoundary:
            'New process with persistent per-host profile; first profile creation is distinguished by run order. OS file cache uncontrolled. Not a cold-boot measurement.',
          status: 'failed',
        };

        try {
          if (measurement === 'memory') {
            if (child.pid === undefined) throw new Error('No native process was started.');
            monitor = startProcess('pwsh', [
              '-NoProfile',
              '-File',
              join(root, 'native/runtime/tools/sample-process-tree.ps1'),
              '-RootProcessId',
              String(child.pid),
              '-Output',
              join(cell, 'process-tree.jsonl'),
            ]);
            appendLog(monitor, join(cell, 'process-monitor.log'));
          }

          await waitForCdp(port, child);
          result.debugEndpointReadyMs = performance.now() - started;
          browser = await chromium.connectOverCDP(`http://127.0.0.1:${port}`, { noDefaults: true });
          page = browser
            .contexts()
            .flatMap(context => context.pages())
            .find(candidate => candidate.url().startsWith(url.origin));

          if (!page) {
            const deadline = Date.now() + 15000;

            while (!page && Date.now() < deadline) {
              await delay(100);
              page = browser
                .contexts()
                .flatMap(context => context.pages())
                .find(candidate => candidate.url().startsWith(url.origin));
            }
          }

          if (!page) {
            throw new Error('The expected application page was not created.');
          }

          await page.bringToFront();
          await page.waitForFunction(() => globalThis.__EXO_CONSUMER__?.ready === true, null, { timeout: 60000 });
          result.applicationReadyObservedMs = performance.now() - started;
          const initialViewport = await page.evaluate(() => ({ innerWidth, innerHeight, devicePixelRatio }));
          result.initialViewport = initialViewport;
          if (child.pid === undefined || !Number.isFinite(initialViewport.devicePixelRatio) || initialViewport.devicePixelRatio <= 0)
            throw new Error('Cannot normalize a missing native window or invalid display scale.');
          let clientWidth = Math.round(1280 * initialViewport.devicePixelRatio);
          let clientHeight = Math.round(800 * initialViewport.devicePixelRatio);
          const normalization: unknown[] = [];
          result.windowNormalization = normalization;
          for (let attempt = 0; attempt < 3; attempt++) {
            const resizeOutput = execFileSync(
              'pwsh',
              [
                '-NoProfile',
                '-File',
                join(root, 'native/runtime/tools/resize-window.ps1'),
                '-TargetProcessId',
                String(child.pid),
                '-ClientWidth',
                String(clientWidth),
                '-ClientHeight',
                String(clientHeight),
              ],
              { encoding: 'utf8', timeout: 15000, windowsHide: true },
            );
            const resized = JSON.parse(resizeOutput) as { clientWidth: number; clientHeight: number };
            if (!Number.isSafeInteger(resized.clientWidth) || !Number.isSafeInteger(resized.clientHeight))
              throw new Error('Native window normalization returned invalid client dimensions.');
            await page.evaluate(
              () => new Promise<void>(resolveFrame => requestAnimationFrame(() => requestAnimationFrame(() => resolveFrame()))),
            );
            const observed = await page.evaluate(() => ({ innerWidth, innerHeight, devicePixelRatio }));
            normalization.push({ native: resized, browser: observed });
            if (observed.innerWidth === 1280 && observed.innerHeight === 800) break;
            // Chromium can draw its own non-page title area inside the Win32
            // client. Correct the actual window, never emulate a viewport.
            clientWidth = resized.clientWidth + Math.round((1280 - observed.innerWidth) * observed.devicePixelRatio);
            clientHeight = resized.clientHeight + Math.round((800 - observed.innerHeight) * observed.devicePixelRatio);
          }
          await page.waitForFunction(() => innerWidth === 1280 && innerHeight === 800, null, { timeout: 5000 });
          const viewport = await page.evaluate(() => {
            const canvas = document.querySelector('canvas');
            const box = canvas?.getBoundingClientRect();
            return {
              innerWidth,
              innerHeight,
              outerWidth,
              outerHeight,
              devicePixelRatio,
              canvas: canvas
                ? {
                    backingWidth: canvas.width,
                    backingHeight: canvas.height,
                    cssWidth: box?.width,
                    cssHeight: box?.height,
                    visible: box !== undefined && box.left >= 0 && box.top >= 0 && box.right <= innerWidth && box.bottom <= innerHeight,
                  }
                : null,
            };
          });
          result.viewport = viewport;
          if (viewport.canvas?.backingWidth !== 960 || viewport.canvas.backingHeight !== 600 || !viewport.canvas.visible)
            throw new Error('The initialized comparison must present a fully visible 960x600 canvas at dpr=1.');
          if (!viewport.canvas.cssWidth || !viewport.canvas.cssHeight)
            throw new Error('The initialized comparison canvas has no presentation rectangle.');
          const geometryKey = `${fixture}-${backend}`;
          const previousGeometry = canvasGeometry.get(geometryKey);
          if (
            previousGeometry &&
            (Math.abs(previousGeometry.width - viewport.canvas.cssWidth) > 0.01 ||
              Math.abs(previousGeometry.height - viewport.canvas.cssHeight) > 0.01 ||
              previousGeometry.displayScale !== viewport.devicePixelRatio)
          )
            throw new Error('Canvas CSS dimensions or display scale differ from the matched workload in this campaign.');
          const session = await browser.newBrowserCDPSession();
          result.browserVersion = await session.send('Browser.getVersion');
          const processInfo = await session.send('SystemInfo.getProcessInfo').catch(() => null);
          result.processes = processInfo;
          result.gpuSystemInfo = await session.send('SystemInfo.getInfo').catch(error => ({ unavailable: String(error) }));

          if (measurement === 'presentation') {
            const gpu = processInfo?.processInfo.find(process => process.type.toLowerCase() === 'gpu');

            if (!gpu || !config.presentmon) {
              throw new Error('Presentation capture requires a known GPU process ID and an explicit PresentMon executable.');
            }

            result.presentation = {
              selectedProcess: gpu,
              csv: 'presentmon.csv',
              interpretation: 'Raw ETW presentation data; review process/swapchain attribution and display timing. Not optical latency.',
            };
            presentmon = startProcess(resolve(config.presentmon), [
              '--process_id',
              String(gpu.id),
              '--output_file',
              join(cell, 'presentmon.csv'),
              '--timed',
              '20',
              '--terminate_after_timed',
              '--session_name',
              `ExoRuntime-${child.pid}`,
            ]);
            appendLog(presentmon, join(cell, 'presentmon.log'));
          }

          await page.evaluate(() => globalThis.__EXO_CONSUMER__!.startMeasurement());
          result.measurementStartedObservedMs = performance.now() - started;
          await page.waitForFunction(() => globalThis.__EXO_CONSUMER__?.complete === true, null, { timeout: 120000 });
          result.snapshot = await page.evaluate(() => globalThis.__EXO_CONSUMER__!.snapshot());
          result.admission = admitPhysicalAdapter(result.snapshot, config.expectedAdapter ?? 'RTX 5070 Ti');

          if (!result.admission.admitted) {
            throw new Error(result.admission.reason);
          }

          result.summary = summarizeConsumer(result.snapshot);
          canvasGeometry.set(geometryKey, {
            width: viewport.canvas.cssWidth,
            height: viewport.canvas.cssHeight,
            displayScale: viewport.devicePixelRatio,
          });
          const pageSession = await page.context().newCDPSession(page);
          await pageSession.send('Performance.enable');
          result.pageMetrics = await pageSession.send('Performance.getMetrics');
          await pageSession.detach();
          if (measurement === 'visual' && result.snapshot.frozen !== true)
            throw new Error('Visual capture did not freeze at the requested deterministic frame.');
          await page
            .locator('canvas')
            .first()
            .screenshot({ path: join(cell, 'application.png') });
          await page.locator('#audio').click();
          await page.waitForFunction(
            () => globalThis.__EXO_CONSUMER__!.snapshot().features.some(check => check.name === 'AudioWorklet' && check.status === 'pass'),
            null,
            { timeout: 10000 },
          );
          await page.mouse.click(220, 320);
          await page.waitForTimeout(100);
          const interactionSnapshot = await page.evaluate(() => globalThis.__EXO_CONSUMER__!.snapshot());
          summarizeConsumer(interactionSnapshot);
          result.interactionSnapshot = interactionSnapshot;
          if (presentmon) {
            await waitForExit(presentmon, 25000);
            if (presentmon.exitCode !== 0 || spawnErrors.has(presentmon))
              throw new Error(`PresentMon failed: ${spawnErrors.get(presentmon) ?? presentmon.exitCode}`);
            const csv = await readFile(join(cell, 'presentmon.csv'), 'utf8');
            if (csv.trim().split(/\r?\n/u).length < 3 || !/ProcessID|ProcessId/iu.test(csv.split(/\r?\n/u)[0]!))
              throw new Error('PresentMon did not produce attributable presentation samples.');
            result.presentationReview =
              'Capture complete; swapchain/process attribution and display timing still require review. No physical input latency claim.';
          }
          result.status = 'passed';
          await session.detach();
        } catch (error) {
          result.error = String(error);
        } finally {
          result.shutdown = await closeProcess(child, browser, page, host.type).catch(error => ({
            clean: false,
            error: String(error),
          }));

          if (!result.shutdown.clean) {
            result.status = 'failed';
          }

          if (monitor) {
            await waitForExit(monitor, 5000);
            try {
              if (monitor.exitCode !== 0 || spawnErrors.has(monitor))
                throw new Error(`Memory collector failed: ${spawnErrors.get(monitor) ?? monitor.exitCode}`);
              const rows = (await readFile(join(cell, 'process-tree.jsonl'), 'utf8'))
                .trim()
                .split(/\r?\n/u)
                .map(row => JSON.parse(row) as { rootObserved?: boolean; processCoverageComplete?: boolean; processes: unknown[] });
              const observed = rows.filter(row => row.rootObserved && row.processes.length > 0);
              if (observed.length < 2 || observed.some(row => row.processCoverageComplete !== true))
                throw new Error('Memory capture lacks complete process-tree samples.');
              result.memoryCapture = {
                samples: rows.length,
                observedSamples: observed.length,
                boundary: 'Separate instrumented process-tree pass; private commit and summed working set are different metrics.',
              };
            } catch (error) {
              result.status = 'failed';
              result.error = `${result.error ?? ''} ${String(error)}`.trim();
            }
            if (monitor.exitCode === null) monitor.kill();
          }

          if (presentmon) {
            if (presentmon.exitCode === null) presentmon.kill();
          }

          await writeFile(join(cell, 'result.json'), JSON.stringify(result, null, 2));
          results.push({
            label,
            status: result.status,
            ...(result.error ? { error: result.error } : {}),
            ...(result.admission ? { admission: result.admission } : {}),
          });
          await writeFile(join(output, 'index.json'), JSON.stringify({ schemaVersion: 1, sourceCommit, measurement, results }, null, 2));
          process.stdout.write(`${label}: ${result.status}\n`);
        }
      }
    }
  }
}

if (results.some(result => result.status !== 'passed')) {
  process.exitCode = 1;
}
