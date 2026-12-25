import { execFileSync, spawn, type ChildProcess } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { createWriteStream } from 'node:fs';
import { cp, lstat, mkdir, readFile, writeFile } from 'node:fs/promises';
import { createServer } from 'node:net';
import { dirname, isAbsolute, join, parse, relative, resolve, sep } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';

import { chromium, type Browser } from 'playwright';

import { runConsumers } from './consumer-browser.ts';
import {
  hashInventory,
  inventoryTree,
  isOutputInsideInput,
  sha256File,
  validatePackagingManifest,
  verifyCefRuntime,
} from './runtime-artifacts.ts';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '../../..');
const origin = 'https://app.exo.invalid';
const fixtures = ['minimal', 'advanced2d', 'spatial', 'vfx', 'content'];

/** Refuses links in the supplied path; inventoryTree separately checks every descendant. */
const realDirectory = async (directory: string): Promise<void> => {
  let current = parse(directory).root;
  for (const component of relative(current, directory).split(sep).filter(Boolean)) {
    current = join(current, component);
    const info = await lstat(current);
    if (!info.isDirectory() || info.isSymbolicLink()) throw new Error(`Expected a directory without links: ${current}`);
  }
};

const allocatePort = async (): Promise<number> => {
  const listener = createServer();
  listener.listen(0, '127.0.0.1');
  await once(listener, 'listening');
  const address = listener.address();
  if (!address || typeof address === 'string') throw new Error('Cannot allocate a loopback debugger port.');
  await new Promise<void>((complete, reject) => listener.close(error => (error ? reject(error) : complete())));
  return address.port;
};

const waitForExit = async (child: ChildProcess, timeout: number): Promise<void> => {
  const deadline = Date.now() + timeout;
  while (child.exitCode === null && child.signalCode === null && Date.now() < deadline) await delay(50);
};

async function main(): Promise<void> {
  if (process.platform !== 'win32' || process.arch !== 'x64') throw new Error('This smoke requires native Windows x64.');
  const cef = process.argv.includes('--cef');
  const values = process.argv.slice(2).filter(value => value !== '--cef');
  const arguments_: Record<string, string> = {};
  for (let index = 0; index < values.length; index += 2) {
    const key = values[index];
    const value = values[index + 1];
    if (
      !['--host', '--runtime', '--consumer', '--output', '--app-base', '--backend'].includes(key) ||
      !value ||
      value.startsWith('--') ||
      key in arguments_
    )
      throw new Error('Use --host EXE --runtime DIR --consumer BUILT_DIR --output FRESH_DIR [--app-base RUNTIME_PARENT].');
    arguments_[key] = key === '--backend' ? value : resolve(value);
  }
  for (const key of ['--host', '--runtime', '--consumer', '--output']) {
    if (!arguments_[key]) throw new Error(`Missing ${key}.`);
  }
  const executable = arguments_['--host'];
  const runtime = arguments_['--runtime'];
  const consumer = arguments_['--consumer'];
  const output = arguments_['--output'];
  const base = arguments_['--app-base'] ?? dirname(runtime);
  const backend = arguments_['--backend'] ?? 'webgl2';
  if (backend !== 'webgl2' && backend !== 'webgpu') throw new Error('Expected --backend webgl2 or webgpu.');
  const hostName = cef ? 'exo-cef' : 'exo-webview2';
  if (isOutputInsideInput(runtime, output) || isOutputInsideInput(consumer, output) || isOutputInsideInput(runtime, base))
    throw new Error('Evidence and companion application paths must not modify runtime or consumer inputs.');
  const runtimeRelative = relative(base, runtime);
  if (!cef && (!runtimeRelative || runtimeRelative === '..' || runtimeRelative.startsWith(`..${sep}`) || isAbsolute(runtimeRelative)))
    throw new Error('The complete runtime must be beneath --app-base; parent paths and links are not supported.');
  await mkdir(dirname(output), { recursive: true });
  await mkdir(output);
  const evidence: Record<string, unknown> = {
    schemaVersion: 1,
    status: 'failed',
    qualification:
      'Actual Windows native host executing built ExoJS consumers; named software adapters allowed; no physical GPU or display qualification',
    startedUtc: new Date().toISOString(),
    sourceCommit: execFileSync('git', ['rev-parse', 'HEAD'], { cwd: root, encoding: 'utf8' }).trim(),
    sourceDirty: execFileSync('git', ['status', '--porcelain'], { cwd: root, encoding: 'utf8' }).trim() !== '',
    platform: process.platform,
    architecture: process.arch,
    nodeVersion: process.version,
    executable,
    runtime,
    consumer,
    appBase: base,
    physicalGpuQualified: false,
    productionProfileQualified: false,
    limits: [
      'Debug profile and local debugger attachment; no software-enabling, sandbox-disabling or generic browser flags supplied.',
      'Existing renderer feature checks and native content serving are exercised; CI audio callbacks do not establish audible output.',
      'Thirty samples and ten warmup frames per fixture establish execution, not a rendering-performance comparison.',
      'Complete runtime reused in place; only the loose application content is copied. This is not a portable distribution artifact.',
    ],
    errors: [],
  };
  let child: ChildProcess | undefined;
  let spawnError: string | undefined;
  let browser: Browser | undefined;
  const hostLog = join(output, 'host.jsonl');
  try {
    if (evidence.sourceDirty !== false) throw new Error('Use a clean committed source checkout for native consumer evidence.');
    await Promise.all([realDirectory(base), realDirectory(runtime), realDirectory(consumer)]);
    const hostInfo = await lstat(executable);
    if (!hostInfo.isFile() || hostInfo.isSymbolicLink()) throw new Error('The native host must be a regular executable.');
    evidence.executableSha256 = await sha256File(executable);
    const pinned = JSON.parse(await readFile(join(root, 'native/runtime/dependencies.lock.json'), 'utf8')).webview2Fixed;
    let browserVersion: string = pinned.version;
    if (cef) {
      const identity = await verifyCefRuntime(runtime);
      browserVersion = identity.browserVersion;
      evidence.runtimeInventory = identity;
    } else {
      const runtimeFiles = await inventoryTree(runtime);
      const runtimeTree = {
        version: browserVersion,
        files: runtimeFiles.length,
        bytes: runtimeFiles.reduce((sum, file) => sum + file.bytes, 0),
        sha256: hashInventory(runtimeFiles),
      };
      evidence.runtimeInventory = runtimeTree;
      if (
        runtimeTree.files !== pinned.extractedFileCount ||
        runtimeTree.bytes !== pinned.extractedFileBytes ||
        runtimeTree.sha256 !== pinned.extractedTreeSha256
      )
        throw new Error('The reused Fixed runtime differs from the complete pinned distribution.');
    }
    const receipt = JSON.parse(await readFile(join(consumer, 'consumer-build.json'), 'utf8'));
    evidence.applicationBuild = receipt;
    if (receipt.sourceCommit !== evidence.sourceCommit || receipt.dirty !== false)
      throw new Error('The consumer must be built from this clean source checkpoint.');
    const sourceFiles = await inventoryTree(join(consumer, 'game'));
    const token = randomUUID();
    const contentName = `exo-game-${token}`;
    const manifest = join(base, `exo-consumer-${token}.json`);
    const configuration = JSON.parse(await readFile(join(consumer, 'application.json'), 'utf8'));
    configuration.id = `org.exojs.desktop.native-consumer.${token}`;
    configuration.profile = 'debug';
    configuration.entry = 'index.html';
    configuration.content = contentName;
    configuration.runtime = cef
      ? { distribution: 'cef', rendering: backend }
      : { distribution: 'fixed', rendering: backend, path: runtimeRelative.split(sep).join('/') };
    validatePackagingManifest(configuration);
    await cp(join(consumer, 'game'), join(base, contentName), { recursive: true, force: false, errorOnExist: true, dereference: false });
    const copiedFiles = await inventoryTree(join(base, contentName));
    if (hashInventory(copiedFiles) !== hashInventory(sourceFiles)) throw new Error('Copied consumer content failed identity verification.');
    await writeFile(manifest, `${JSON.stringify(configuration, null, 2)}\n`, { flag: 'wx' });
    await writeFile(join(output, 'application.json'), `${JSON.stringify(configuration, null, 2)}\n`);
    evidence.application = {
      manifest,
      id: configuration.id,
      content: join(base, contentName),
      files: copiedFiles.length,
      sha256: hashInventory(copiedFiles),
    };
    const port = await allocatePort();
    const args = ['--app', manifest, '--debug-port', String(port), '--log-file', hostLog];
    evidence.arguments = args;
    child = spawn(executable, args, { cwd: base, windowsHide: false, stdio: ['ignore', 'pipe', 'pipe'] });
    evidence.processId = child.pid;
    child.once('error', error => {
      spawnError = String(error);
    });
    const processLog = createWriteStream(join(output, 'process.log'));
    child.stdout?.pipe(processLog, { end: false });
    child.stderr?.pipe(processLog, { end: false });
    child.once('close', () => processLog.end());
    const cdp = `http://127.0.0.1:${port}`;
    const deadline = Date.now() + 40000;
    let targetFound = false;
    let initialNavigation: Record<string, unknown> | undefined;
    while ((!targetFound || !initialNavigation) && Date.now() < deadline) {
      if (spawnError || child.exitCode !== null || child.signalCode !== null)
        throw new Error(`Native host exited before exposing its page: ${spawnError ?? child.exitCode ?? child.signalCode}`);
      try {
        const reply = await fetch(`${cdp}/json/list`, { signal: AbortSignal.timeout(1000) });
        if (reply.ok) {
          const targets = (await reply.json()) as { type: string; url: string }[];
          targetFound = targets.some(
            target => (target.type === 'page' || (cef && target.type === 'other')) && new URL(target.url).origin === origin,
          );
        }
      } catch {
        /* The native process state and bounded startup deadline remain authoritative. */
      }
      const partialLog = await readFile(hostLog, 'utf8').catch(error => {
        if ((error as NodeJS.ErrnoException).code === 'ENOENT') return '';
        throw error;
      });
      // Only complete JSONL records are read while the native writer is active.
      // CDP discovery alone is too early to replace the first navigation.
      const events = partialLog
        .split(/\r?\n/u)
        .slice(0, -1)
        .filter(line => line.trim() !== '')
        .map(line => JSON.parse(line) as Record<string, unknown>);
      initialNavigation = events.find(event => event.event === 'page.navigation' && event.success === true);
      if (!targetFound || !initialNavigation) await delay(100);
    }
    if (!targetFound || !initialNavigation)
      throw new Error('Native local-content page did not complete navigation before the startup deadline.');
    evidence.initialNavigation = initialNavigation;
    // A native navigation-completed event precedes the application's async
    // asset startup. Finish and destroy that first engine instance before the
    // matrix replaces its document, so its aborted loads cannot become errors
    // attributed to the first measured fixture.
    browser = await chromium.connectOverCDP(cdp, { noDefaults: true, timeout: 15000 });
    const initialPage = browser
      .contexts()
      .flatMap(context => context.pages())
      .find(candidate => new URL(candidate.url()).origin === origin);
    if (!initialPage) throw new Error('The initial trusted application page disappeared.');
    const initialErrors: string[] = [];
    const initialError = (error: Error): void => {
      initialErrors.push(error.message);
    };
    initialPage.on('pageerror', initialError);
    try {
      await initialPage.waitForFunction(
        () => {
          const consumer = (
            globalThis as unknown as {
              __EXO_CONSUMER__?: { ready: boolean; snapshot(): { startup: { firstCompletedFrameMs: number } } };
            }
          ).__EXO_CONSUMER__;
          return consumer?.ready === true && consumer.snapshot().startup.firstCompletedFrameMs > 0;
        },
        undefined,
        { timeout: 45000 },
      );
      if (cef) {
        await initialPage.locator('#game').click();
        await initialPage.keyboard.press('Space');
        await initialPage.waitForFunction(() => {
          const page = globalThis as unknown as {
            __EXO_CONSUMER__?: { snapshot(): { input?: { pointerDown: number; keyDown: number } } };
          };
          const input = page.__EXO_CONSUMER__?.snapshot().input;
          return (input?.pointerDown ?? 0) > 0 && (input?.keyDown ?? 0) > 0;
        });
        await initialPage.locator('#audio').click();
        await initialPage.waitForFunction(() => document.querySelector('#status')?.textContent?.includes('AudioWorklet completed'));
        evidence.browserInputAndActivatedAudioWorklet = true;
      }
      const state = await initialPage.evaluate(() => {
        const consumer = (
          globalThis as unknown as {
            __EXO_CONSUMER__: {
              destroy(): Promise<void>;
              snapshot(): {
                errors: string[];
                backendObserved: string;
                backendHealth: { deviceLost: boolean; contextLost: boolean };
                metrics: { drawCalls: number[] };
                startup: { firstCompletedFrameMs: number };
                features: { status: string }[];
                destroyed: boolean;
              };
            };
          }
        ).__EXO_CONSUMER__;
        return consumer.snapshot();
      });
      const initial = { snapshot: state, destroyed: false, pageErrors: initialErrors };
      evidence.initialApplication = initial;
      initial.destroyed = await initialPage.evaluate(async () => {
        const consumer = (globalThis as unknown as { __EXO_CONSUMER__: { destroy(): Promise<void>; snapshot(): { destroyed: boolean } } })
          .__EXO_CONSUMER__;
        await consumer.destroy();
        return consumer.snapshot().destroyed;
      });
      if (
        initialErrors.length ||
        state.errors.length ||
        state.features.some(feature => feature.status === 'fail') ||
        state.backendObserved !== backend ||
        state.backendHealth.deviceLost ||
        state.backendHealth.contextLost ||
        !(state.startup.firstCompletedFrameMs > 0) ||
        !state.metrics.drawCalls.every(value => Number.isFinite(value) && value > 0) ||
        initial.destroyed !== true
      )
        throw new Error('The initial native ExoJS application did not become healthy and destroy cleanly before the fixture matrix.');
    } finally {
      initialPage.off('pageerror', initialError);
      evidence.initialPageErrors = initialErrors;
    }
    await browser.close();
    browser = undefined;
    const result = await runConsumers({
      out: join(output, 'consumers'),
      cdp,
      url: `${origin}/index.html`,
      backend,
      fixtures: fixtures.join(','),
      samples: '30',
      warmup: '10',
      repetitions: '1',
      population: '4000',
      capture: true,
      'freeze-after-samples': true,
      allowSoftware: true,
    });
    evidence.consumers = result;
    const details = JSON.parse(await readFile(join(output, 'consumers/run.json'), 'utf8'));
    const errors = evidence.errors as string[];
    if (result.status !== 'passed' || details.cells.length !== fixtures.length)
      errors.push('The complete five-fixture consumer matrix did not pass.');
    evidence.adapters = details.cells.map((cell: { label: string; raw?: { adapter?: unknown }; adapterAdmission?: unknown }) => ({
      label: cell.label,
      actualAdapter: cell.raw?.adapter,
      admission: cell.adapterAdmission,
    }));
    for (const fixture of fixtures) {
      const cell = details.cells.find((value: { fixture: string }) => value.fixture === fixture);
      const snapshot = cell?.raw;
      const draws: unknown = snapshot?.metrics?.drawCalls;
      if (
        !cell ||
        !Array.isArray(draws) ||
        draws.length !== 30 ||
        !draws.every(value => Number.isFinite(value) && value > 0) ||
        snapshot.backendObserved !== backend ||
        snapshot.backendHealth?.deviceLost !== false ||
        snapshot.backendHealth?.contextLost !== false ||
        snapshot.host?.host?.name !== hostName ||
        snapshot.host.host.platform !== 'windows' ||
        snapshot.host.profile !== 'debug' ||
        snapshot.host.host.browserVersion !== browserVersion ||
        cell.destroyed !== true ||
        !cell.capture?.file
      )
        errors.push(
          `${fixture}: expected actual native host, locked browser, healthy ${backend}, thirty nonzero draws, capture and destruction.`,
        );
    }
    // runConsumers disconnects its attached Playwright connection. The native
    // application remains owned here and closes through its trusted control.
    browser = await chromium.connectOverCDP(cdp, { noDefaults: true, timeout: 15000 });
    const page = browser
      .contexts()
      .flatMap(context => context.pages())
      .find(candidate => new URL(candidate.url()).origin === origin);
    if (!page) throw new Error('The trusted application page disappeared before cooperative shutdown.');
    evidence.finalConsumerDestroyed = await page.evaluate(async () => {
      const consumer = (globalThis as unknown as { __EXO_CONSUMER__?: { destroy(): Promise<void>; snapshot(): { destroyed: boolean } } })
        .__EXO_CONSUMER__;
      await consumer?.destroy();
      return consumer?.snapshot().destroyed === true;
    });
    if (evidence.finalConsumerDestroyed !== true) errors.push('The final application did not acknowledge engine destruction.');
    try {
      evidence.quitResponseStatus = await page.evaluate(async () => {
        if (location.origin !== 'https://app.exo.invalid') throw new Error('Unexpected shutdown origin.');
        const response = await fetch('/__exo/control', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'X-Exo-Request-Id': crypto.randomUUID() },
          body: '{"action":"quit"}',
        });
        return response.status;
      });
      if (evidence.quitResponseStatus !== 200) errors.push(`The native quit control returned ${evidence.quitResponseStatus}.`);
    } catch (error) {
      evidence.quitEvaluationError = String(error);
      if (!(error instanceof Error) || !/Target.*closed|Browser.*closed|Connection closed/iu.test(error.message))
        errors.push(String(error));
    }
    await waitForExit(child, 15000);
    if (spawnError || child.exitCode !== 0)
      errors.push(`Native application did not exit cleanly: ${spawnError ?? child.exitCode ?? 'timeout'}`);
    const log = (await readFile(hostLog, 'utf8'))
      .trim()
      .split(/\r?\n/u)
      .map(line => JSON.parse(line) as Record<string, unknown>);
    evidence.hostEvents = log;
    const start = log.find(event => event.event === 'host.start');
    const exit = [...log].reverse().find(event => event.event === 'host.exit');
    if (
      !start ||
      start.sourceCommit !== evidence.sourceCommit ||
      start.profile !== 'debug' ||
      start.debugPort !== port ||
      start.gpuDiagnostics !== false ||
      !log.some(event => event.event === 'host.shutdown-requested') ||
      !log.some(event => event.event === 'browser.exited') ||
      exit?.code !== 0 ||
      (cef ? exit.cefShutdownReturned : exit.browserExitObserved) !== true ||
      exit.pendingRequests !== 0
    )
      errors.push(
        'Native logs do not establish the expected profile, cooperative shutdown and observed browser exit with zero pending requests.',
      );
    if (errors.length > 0) throw new Error(errors.join('\n'));
    evidence.status = 'passed';
  } catch (error) {
    evidence.error = error instanceof Error ? error.stack : String(error);
    process.exitCode = 1;
  } finally {
    evidence.exitCodeBeforeCleanup = child?.exitCode ?? null;
    evidence.forcedCleanup = false;
    if (child && !spawnError && child.pid !== undefined && child.exitCode === null && child.signalCode === null) {
      evidence.forcedCleanup = true;
      try {
        execFileSync('taskkill.exe', ['/PID', String(child.pid), '/T', '/F'], { stdio: 'pipe', timeout: 5000 });
      } catch (error) {
        evidence.cleanupError = String(error);
      }
      await waitForExit(child, 2000);
    }
    await browser?.close().catch(() => undefined);
    evidence.exitCodeAfterCleanup = child?.exitCode ?? null;
    evidence.finishedUtc = new Date().toISOString();
    await writeFile(join(output, 'results.json'), `${JSON.stringify(evidence, null, 2)}\n`);
    console.log(JSON.stringify({ status: evidence.status, results: join(output, 'results.json'), physicalGpuQualified: false }));
  }
}

if (process.argv[1] !== undefined && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) await main();
