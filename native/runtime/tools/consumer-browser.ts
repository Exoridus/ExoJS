import { execFile, spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdir, readdir, readFile, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

import { type Browser, type CDPSession, chromium, type ConsoleMessage } from 'playwright';

import { automatedBrowserOptions } from '../../../scripts/ci/browser-profiles.ts';
import type { DesktopEnvironment } from '../typescript/src/desktopTypes.ts';

interface FeatureCheck {
  name: string;
  status: string;
  detail: string;
}
interface ConsumerSnapshot {
  adapter: Record<string, unknown> | null;
  host: DesktopEnvironment | null;
  backendObserved: string;
  backendHealth: { deviceLost: boolean; contextLost: boolean };
  metrics: Record<string, number[]>;
  features: FeatureCheck[];
  errors: string[];
  destroyed: boolean;
  [key: string]: unknown;
}
interface ConsumerSurface {
  ready: boolean;
  complete: boolean;
  snapshot(): ConsumerSnapshot;
  destroy(): Promise<void>;
  startMeasurement(): void;
}
export interface RunOptions {
  out?: string;
  backend?: string;
  fixtures?: string;
  repetitions?: string;
  samples?: string;
  warmup?: string;
  software?: boolean;
  allowSoftware?: boolean;
  'software-vulkan'?: boolean;
  capture?: boolean;
  headed?: boolean;
  manifest?: string;
  server?: string;
  browser?: string;
  url?: string;
  cdp?: string;
  population?: string;
  dpr?: string;
  'freeze-after-samples'?: boolean;
  'manual-start'?: boolean;
}
interface QualificationCell {
  label: string;
  fixture: string;
  backend: string;
  repetition: number;
  status: string;
  errors: string[];
  raw?: ConsumerSnapshot | null;
  afterInteraction?: ConsumerSnapshot;
  summaries?: Record<string, ReturnType<typeof summarize>>;
  adapterAdmission?: ReturnType<typeof admitAdapter>;
  destroyed?: boolean;
  [key: string]: unknown;
}
interface QualificationRecord extends Record<string, unknown> {
  status: string;
  cells: QualificationCell[];
  errors: string[];
  browserCommandLine: { arguments: string[] } | null;
}

const exec = promisify(execFile);
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');

export const summarize = (values: readonly number[]) => {
  if (values.length === 0) {
    return null;
  }

  const sorted = [...values].sort((a, b) => a - b);
  const quantile = (probability: number) => sorted[Math.max(0, Math.ceil(probability * sorted.length) - 1)];

  return { count: values.length, median: quantile(0.5), p95: quantile(0.95), p99: quantile(0.99), max: sorted.at(-1), min: sorted[0] };
};

export const admitAdapter = (
  adapter: Record<string, unknown> | null | undefined,
  softwareAllowed: boolean,
  allowHardwareAndSoftware = false,
) => {
  const text = adapter === null || adapter === undefined ? '' : JSON.stringify(adapter);
  const software = /swiftshader|llvmpipe|lavapipe|software adapter|microsoft basic|\bwarp\b/iu.test(text) || adapter?.fallback === true;
  const identified = /nvidia|geforce|radeon|amd|intel|apple|qualcomm|0x10de|0x1002|0x8086/iu.test(text);

  return {
    expectation: allowHardwareAndSoftware
      ? 'identified-adapter-correctness'
      : softwareAllowed
        ? 'software-correctness'
        : 'physical-hardware',
    software,
    identified,
    admitted: allowHardwareAndSoftware
      ? software || identified
      : softwareAllowed
        ? software
        : identified && !software && adapter?.fallback !== true,
    reason: allowHardwareAndSoftware
      ? software || identified
        ? 'An identified software or hardware adapter is admitted for functional correctness only.'
        : 'An unidentified adapter cannot enter functional correctness results.'
      : softwareAllowed
        ? software
          ? 'Named software adapter observed.'
          : 'The requested software path was not identified.'
        : identified && !software
          ? 'A named non-software adapter was observed; driver and display qualification remain separate.'
          : 'Fallback, software or unidentified adapter cannot enter physical results.',
  };
};

const startResourceServer = async (executable: string, manifest: string, userData: string, logPath: string) => {
  const child = spawn(executable, ['--manifest', manifest, '--user-data', userData, '--port', '0'], {
    stdio: ['ignore', 'pipe', 'pipe'],
    windowsHide: true,
  });
  let log = '';
  child.stderr.setEncoding('utf8');
  child.stderr.on('data', chunk => {
    log += chunk;
  });
  const ready = await new Promise<{ origin: string; port: number; pid: number }>((resolve, reject) => {
    const timer = setTimeout(() => {
      child.kill('SIGTERM');
      reject(new Error('Native resource test server did not start within 10 seconds.'));
    }, 10_000);
    let output = '';
    child.stdout.setEncoding('utf8');
    child.stdout.on('data', chunk => {
      output += chunk;
      const newline = output.indexOf('\n');

      if (newline !== -1) {
        clearTimeout(timer);

        try {
          resolve(JSON.parse(output.slice(0, newline)));
        } catch (error) {
          reject(error);
        }
      }
    });
    child.once('error', error => {
      clearTimeout(timer);
      reject(error);
    });
    child.once('exit', code => {
      clearTimeout(timer);
      reject(new Error(`Native resource test server exited ${code}: ${log}`));
    });
  });

  return {
    child,
    ready,
    async close() {
      child.kill('SIGTERM');
      await Promise.race([new Promise(resolve => child.once('exit', resolve)), new Promise(resolve => setTimeout(resolve, 3000))]);

      if (child.exitCode === null && child.signalCode === null) {
        child.kill('SIGKILL');
      }

      await writeFile(logPath, log);
    },
  };
};

const processTree = async (browserSession: CDPSession, resourceServerPid?: number) => {
  const cdp = await browserSession.send('SystemInfo.getProcessInfo').catch(() => null);
  const browserPid = cdp?.processInfo.find(process => process.type === 'browser')?.id;

  if (process.platform !== 'linux' || browserPid === undefined) {
    return { source: 'CDP-reported processes', processInfo: cdp?.processInfo ?? null, completeTreeMemory: null };
  }

  const { stdout } = await exec('ps', ['-eo', 'pid=,ppid=,rss=,vsz=,pcpu=,comm=']);
  const processes = stdout
    .trim()
    .split('\n')
    .map(line => {
      const [pid, parent, rss, virtual, cpu, ...command] = line.trim().split(/\s+/u);

      return {
        pid: Number(pid),
        parent: Number(parent),
        rssBytes: Number(rss) * 1024,
        virtualBytes: Number(virtual) * 1024,
        cpuPercentLifetimeAverage: Number(cpu),
        command: command.join(' '),
        pssBytes: null as number | null,
      };
    });
  const included = new Set([browserPid, ...(resourceServerPid === undefined ? [] : [resourceServerPid])]);

  for (;;) {
    const before = included.size;

    for (const process of processes) {
      if (included.has(process.parent)) {
        included.add(process.pid);
      }
    }

    if (included.size === before) {
      break;
    }
  }

  const selected = processes.filter(process => included.has(process.pid));

  for (const process of selected) {
    process.pssBytes = await readFile(`/proc/${process.pid}/smaps_rollup`, 'utf8')
      .then(text => Number(/^Pss:\s+(\d+) kB$/mu.exec(text)?.[1]) * 1024)
      .catch(() => null);

    if (!Number.isFinite(process.pssBytes)) {
      process.pssBytes = null;
    }
  }

  return {
    source: 'Linux process ancestry from CDP browser PID plus the native resource test server',
    processes: selected,
    totalRssBytes: selected.reduce((sum, process) => sum + process.rssBytes, 0),
    totalPssBytes: selected.every(process => process.pssBytes !== null)
      ? selected.reduce((sum, process) => sum + (process.pssBytes ?? 0), 0)
      : null,
    note: 'RSS sums double-count shared pages. PSS apportions shared pages when readable. CPU percentage is ps lifetime average, not instantaneous frame CPU.',
  };
};

export const runConsumers = async (options: RunOptions = {}) => {
  if (options.allowSoftware && (options.cdp === undefined || options.software)) {
    throw new Error('allowSoftware is a CDP-only functional policy and cannot be combined with software-only admission.');
  }

  const output = path.resolve(options.out ?? path.join(root, '.workspace/runtime/browser-results'));
  await mkdir(output, { recursive: true });

  if ((await readdir(output)).length !== 0) {
    throw new Error('Evidence output must be empty; choose a fresh --out directory to preserve previous results.');
  }

  const backends = options.backend === undefined || options.backend === 'both' ? ['webgl2', 'webgpu'] : [options.backend];
  const fixtures = (options.fixtures ?? 'minimal,advanced2d,spatial,vfx,content').split(',');
  const repeats = Number(options.repetitions ?? 1);
  const samples = Number(options.samples ?? 120);
  const warmup = Number(options.warmup ?? 30);

  if (options['software-vulkan'] && (!options.software || backends.length !== 1 || backends[0] !== 'webgpu')) {
    throw new Error('--software-vulkan requires --software --backend webgpu; keep this canvas diagnostic separate from other profiles.');
  }

  if (
    !backends.every(backend => ['webgl2', 'webgpu'].includes(backend)) ||
    !fixtures.every(fixture => ['minimal', 'advanced2d', 'spatial', 'vfx', 'content'].includes(fixture)) ||
    !Number.isInteger(repeats) ||
    repeats < 1 ||
    repeats > 30 ||
    !Number.isInteger(samples) ||
    samples < 1 ||
    samples > 20000 ||
    !Number.isInteger(warmup) ||
    warmup < 0 ||
    warmup > 6000
  ) {
    throw new Error('Invalid bounded qualification matrix.');
  }

  const record: QualificationRecord = {
    schemaVersion: 2,
    started: new Date().toISOString(),
    status: 'running',
    qualification: options.allowSoftware
      ? 'identified-adapter-correctness'
      : options.software
        ? 'software-correctness'
        : 'physical-admission-required',
    ...(options.allowSoftware ? { physicalGpuQualified: false } : {}),
    operatingSystem: {
      platform: process.platform,
      architecture: process.arch,
      release: os.release(),
      cpus: os.cpus().map(cpu => cpu.model),
      memoryBytes: os.totalmem(),
    },
    options,
    browserVersion: null,
    browserCommandLine: null,
    browserSystemInfo: null,
    cells: [],
    errors: [],
    limits: [
      'No physical display latency measurement.',
      'No independent presentation timing unless external traces are supplied.',
      'Navigation startup is distinct from native process startup.',
      'This runner does not qualify Windows when executed on Linux.',
    ],
  };
  let server: Awaited<ReturnType<typeof startResourceServer>> | undefined;
  let browser: Browser | undefined;
  let session: CDPSession | undefined;

  try {
    const [commit, changes] = await Promise.all([
      exec('git', ['rev-parse', 'HEAD'], { cwd: root }),
      exec('git', ['status', '--porcelain'], { cwd: root }),
    ]);
    record.harnessSource = { sourceCommit: commit.stdout.trim(), dirty: changes.stdout.trim().length !== 0 };
    let base = options.url;

    if (base === undefined) {
      const manifest = path.resolve(options.manifest ?? path.join(root, '.workspace/runtime/consumer/application.json'));
      const executable = path.resolve(options.server ?? path.join(root, '.workspace/runtime/build/exo-runtime-test-server'));
      const manifestBytes = await readFile(manifest);
      const receiptPath = path.join(path.dirname(manifest), 'consumer-build.json');
      const receiptBytes = await readFile(receiptPath).catch(() => null);
      const receipt = receiptBytes === null ? null : JSON.parse(receiptBytes.toString('utf8'));
      record.applicationBuild = {
        manifest,
        manifestSha256: createHash('sha256').update(manifestBytes).digest('hex'),
        receipt:
          receiptBytes === null
            ? null
            : {
                file: receiptPath,
                sha256: createHash('sha256').update(receiptBytes).digest('hex'),
                sourceCommit: receipt.sourceCommit,
                dirty: receipt.dirty,
                engineIdentity: receipt.engineIdentity,
                profile: receipt.profile,
              },
      };
      server = await startResourceServer(executable, manifest, path.join(output, 'user-data'), path.join(output, 'native-server.log'));
      base = `${server.ready.origin}/index.html`;
      record.nativeResourceService = server.ready;
    }

    const args =
      options.cdp === undefined && options.software
        ? ['--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--enable-unsafe-webgpu', '--ignore-gpu-blocklist']
        : [];

    if (options.cdp === undefined && options['software-vulkan']) {
      // Reuses the separately qualified ExoJS VFX canvas-presentation recipe.
      args.push('--use-vulkan=swiftshader', '--enable-features=Vulkan');
    }
    record.requestedBrowserFlags = args;
    const preservedDefaults = [
      '--disable-background-timer-throttling',
      '--disable-backgrounding-occluded-windows',
      '--disable-renderer-backgrounding',
      '--disable-ipc-flooding-protection',
      '--disable-hang-monitor',
      '--allow-pre-commit-input',
      '--unsafely-disable-devtools-self-xss-warnings',
      ...(options.software ? [] : ['--enable-unsafe-swiftshader']),
    ];
    record.removedAutomationFlags = options.cdp === undefined ? preservedDefaults : [];
    browser =
      options.cdp !== undefined
        ? await chromium.connectOverCDP(options.cdp, { noDefaults: true })
        : await chromium.launch(
            automatedBrowserOptions('chromium', {
              ...(options.browser === undefined ? {} : { executablePath: path.resolve(options.browser) }),
              headless: options.headed !== true,
              chromiumSandbox: true,
              ignoreDefaultArgs: preservedDefaults,
              args,
            }),
          );
    record.browserVersion = browser.version();
    session = await browser.newBrowserCDPSession();
    record.browserCommandLine = await session.send('Browser.getBrowserCommandLine').catch(() => null);
    record.browserSystemInfo = await session.send('SystemInfo.getInfo').catch(() => null);

    if (
      record.browserCommandLine?.arguments?.some(argument =>
        ['--no-sandbox', '--disable-web-security', '--ignore-certificate-errors'].includes(argument),
      )
    ) {
      throw new Error('Qualification refuses a browser with disabled sandbox, web security or certificate validation.');
    }

    for (let repetition = 0; repetition < repeats; repetition++) {
      const orderedBackends = repetition % 2 === 0 ? backends : [...backends].reverse();

      for (const backend of orderedBackends) {
        for (const fixture of fixtures) {
          const label = `${fixture}-${backend}-r${repetition + 1}`;
          const cell: QualificationCell = { label, fixture, backend, repetition: repetition + 1, status: 'running', errors: [] };
          record.cells.push(cell);
          const ownContext = options.cdp === undefined;
          const context = ownContext
            ? await browser.newContext({
                viewport: { width: 1280, height: 800 },
                deviceScaleFactor: 1,
                ...(options.capture && repetition === 0
                  ? { recordVideo: { dir: path.join(output, 'video'), size: { width: 1280, height: 800 } } }
                  : {}),
              })
            : browser.contexts()[0];

          if (context === undefined) {
            throw new Error('The CDP host exposes no browser context.');
          }

          if (server !== undefined) {
            await context.addInitScript(endpoint => {
              Object.defineProperty(globalThis, '__EXO_DESKTOP__', {
                value: Object.freeze({ protocolVersion: 1, endpoint }),
                configurable: false,
                writable: false,
              });
            }, server.ready.origin);
          }

          const page = ownContext ? await context.newPage() : context.pages()[0];

          if (page === undefined) {
            throw new Error('The CDP host exposes no application page.');
          }

          const onPageError = (error: Error) => cell.errors.push(error.message);
          const consoleMessages: Array<{ type: string; message: string }> = [];
          const onConsole = (message: ConsoleMessage): void => {
            if (['warning', 'error'].includes(message.type()) && consoleMessages.length < 100) {
              consoleMessages.push({ type: message.type(), message: message.text() });
            }
          };
          page.on('pageerror', onPageError);
          page.on('console', onConsole);
          const target = new URL(base!);
          target.search = new URLSearchParams({
            fixture,
            backend,
            samples: String(samples),
            warmup: String(warmup),
            population: options.population ?? '4000',
            deterministic: '1',
            freezeAfterSamples: options['freeze-after-samples'] ? '1' : '0',
            manualStart: options['manual-start'] ? '1' : '0',
            dpr: options.dpr ?? '1',
          }).toString();
          const navigationStart = performance.now();

          try {
            await page.goto(target.href, { waitUntil: 'domcontentloaded', timeout: 30_000 });
            await page.waitForFunction(
              () => (globalThis as unknown as { __EXO_CONSUMER__: ConsumerSurface }).__EXO_CONSUMER__?.ready === true,
              undefined,
              { timeout: 45_000 },
            );
            cell.navigationToReadyMs = performance.now() - navigationStart;
            cell.memoryAtReady = await processTree(session, server?.child.pid);

            if (options['manual-start']) {
              cell.manualGate = await page.evaluate(async () => {
                const consumer = (globalThis as unknown as { __EXO_CONSUMER__: ConsumerSurface }).__EXO_CONSUMER__;
                await new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve())));
                const before = consumer.snapshot();

                if (before.readyFrameCount !== 0 || before.measurementStarted !== false || before.metrics.callbackCpuMs.length !== 0) {
                  throw new Error('Manual measurement advanced before the explicit start command.');
                }

                consumer.startMeasurement();
                consumer.startMeasurement();

                return { beforeFrameCount: before.readyFrameCount, started: consumer.snapshot().measurementStarted };
              });
            }
            await page.waitForFunction(
              () => (globalThis as unknown as { __EXO_CONSUMER__: ConsumerSurface }).__EXO_CONSUMER__?.complete === true,
              undefined,
              { timeout: 120_000 },
            );
            cell.raw = await page.evaluate(() =>
              (globalThis as unknown as { __EXO_CONSUMER__: ConsumerSurface }).__EXO_CONSUMER__.snapshot(),
            );
            cell.renderedWork = cell.raw.metrics.drawCalls.every(value => value > 0);

            if (!cell.renderedWork || cell.raw.backendHealth.deviceLost || cell.raw.backendHealth.contextLost) {
              cell.errors.push('A healthy renderer with nonzero draw submission is required in every sampled frame.');
            }
            cell.adapterAdmission = admitAdapter(cell.raw.adapter, options.software === true, options.allowSoftware === true);

            if (options.allowSoftware) {
              cell.physicalGpuQualified = false;
            }
            cell.summaries = Object.fromEntries(Object.entries(cell.raw.metrics).map(([name, values]) => [name, summarize(values)]));
            cell.memoryAtMeasurementEnd = await processTree(session, server?.child.pid);
            cell.longCadenceOver33ms = cell.raw.metrics.rafCadenceMs.filter(value => value > 1000 / 30).length;

            if (fixture === 'content') {
              await page.click('#audio');
              await page.waitForFunction(
                () =>
                  (globalThis as unknown as { __EXO_CONSUMER__: ConsumerSurface }).__EXO_CONSUMER__
                    .snapshot()
                    .features.some(
                      check => check.name === 'Blob AudioWorklet' || (check.name === 'AudioWorklet' && check.status === 'fail'),
                    ),
                undefined,
                { timeout: 10_000 },
              );

              if (cell.raw.host?.capabilities.files.saves === true) {
                await page.click('#save');
                await page.waitForFunction(
                  () =>
                    (globalThis as unknown as { __EXO_CONSUMER__: ConsumerSurface }).__EXO_CONSUMER__
                      .snapshot()
                      .features.some(check => check.name === 'Native save round trip'),
                  undefined,
                  { timeout: 10_000 },
                );
              }
            }

            await page.locator('#game').click({ position: { x: 200, y: 180 } });
            await page.waitForTimeout(100);
            cell.afterInteraction = await page.evaluate(() =>
              (globalThis as unknown as { __EXO_CONSUMER__: ConsumerSurface }).__EXO_CONSUMER__.snapshot(),
            );

            if (options.capture && repetition === 0) {
              const filename = `${label}.png`;
              const screenshot = await page.screenshot({ path: path.join(output, filename), fullPage: true });
              cell.capture = {
                file: filename,
                sha256: createHash('sha256').update(screenshot).digest('hex'),
                frameExact: cell.raw.frozen === true && cell.raw.readyFrameCount === warmup + samples,
                readyFrameCount: cell.afterInteraction.readyFrameCount,
              };
            }

            await page.evaluate(() => (globalThis as unknown as { __EXO_CONSUMER__: ConsumerSurface }).__EXO_CONSUMER__.destroy());
            cell.destroyed = await page.evaluate(
              () => (globalThis as unknown as { __EXO_CONSUMER__: ConsumerSurface }).__EXO_CONSUMER__.snapshot().destroyed,
            );
            const failedFeatures = cell.afterInteraction.features.filter(feature => feature.status === 'fail');
            cell.status =
              cell.errors.length === 0 &&
              cell.raw.errors.length === 0 &&
              cell.afterInteraction.errors.length === 0 &&
              failedFeatures.length === 0 &&
              cell.destroyed &&
              cell.adapterAdmission.admitted &&
              cell.raw.backendObserved === backend
                ? 'passed'
                : 'failed';
            cell.failedFeatures = failedFeatures;
          } catch (error) {
            cell.status = 'failed';
            cell.errors.push(error instanceof Error ? error.message : String(error));
            cell.raw ??= await page
              .evaluate(() => (globalThis as unknown as { __EXO_CONSUMER__: ConsumerSurface }).__EXO_CONSUMER__?.snapshot() ?? null)
              .catch(() => null);
          } finally {
            page.off('pageerror', onPageError);
            page.off('console', onConsole);
            cell.console = consoleMessages;

            if (ownContext) {
              await context.close();

              const videoPath = await page.video()?.path();

              if (videoPath !== undefined) {
                cell.video = {
                  file: path.relative(output, videoPath),
                  sha256: createHash('sha256')
                    .update(await readFile(videoPath))
                    .digest('hex'),
                };
              }
            }

            await writeFile(path.join(output, `${label}.json`), `${JSON.stringify(cell, null, 2)}\n`);
            console.log(
              JSON.stringify({ label, status: cell.status, cpu: cell.summaries?.callbackCpuMs?.median ?? null, errors: cell.errors }),
            );
          }
        }
      }
    }

    record.status = record.cells.every(cell => cell.status === 'passed') ? 'passed' : 'failed';
  } catch (error) {
    record.status = 'blocked';
    record.errors.push(error instanceof Error ? error.message : String(error));
  } finally {
    await session?.detach().catch(() => undefined);
    await browser?.close().catch(() => undefined);
    await server?.close();
    record.finished = new Date().toISOString();
    await writeFile(path.join(output, 'run.json'), `${JSON.stringify(record, null, 2)}\n`);
  }

  return {
    output,
    status: record.status,
    cells: record.cells.map(cell => ({ label: cell.label, status: cell.status })),
    errors: record.errors,
  };
};

if (process.argv[1] !== undefined && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const options: Record<string, string | boolean> = {};
  const values = process.argv.slice(2);

  for (let index = 0; index < values.length; index++) {
    const flag = values[index];

    if (['--software', '--software-vulkan', '--capture', '--headed', '--freeze-after-samples', '--manual-start'].includes(flag)) {
      options[flag.slice(2)] = true;
    } else if (
      [
        '--out',
        '--backend',
        '--fixtures',
        '--samples',
        '--warmup',
        '--repetitions',
        '--manifest',
        '--server',
        '--browser',
        '--url',
        '--cdp',
        '--population',
        '--dpr',
      ].includes(flag) &&
      values[index + 1] !== undefined
    ) {
      options[flag.slice(2)] = values[++index];
    } else {
      throw new Error(`Unknown or incomplete qualification argument: ${flag}`);
    }
  }

  const result = await runConsumers(options as RunOptions);
  console.log(JSON.stringify(result, null, 2));
  process.exitCode = result.status === 'passed' ? 0 : 1;
}
