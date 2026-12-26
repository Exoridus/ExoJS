import { spawn, execFileSync, type ChildProcess } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { createWriteStream } from 'node:fs';
import { access, mkdir, readFile, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { createServer as createPortServer } from 'node:net';
import { dirname, join, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';

import { chromium, type Browser } from 'playwright';

interface Target {
  id: string;
  type: string;
  url: string;
  title?: string;
  webSocketDebuggerUrl?: string;
}

const argument = (name: string): string => {
  const index = process.argv.indexOf(name);
  const value = index < 0 ? undefined : process.argv[index + 1];
  if (!value || value.startsWith('--')) throw new Error('Use --host COMPARATOR.exe --output FRESH_DIRECTORY.');
  return resolve(value);
};

const allocatePort = async (): Promise<number> => {
  const server = createPortServer();
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('Cannot allocate a comparison debugger port.');
  await new Promise<void>((resolveClose, reject) => server.close(error => (error ? reject(error) : resolveClose())));
  return address.port;
};

async function main(): Promise<void> {
  if (process.platform !== 'win32') throw new Error('The CEF bootstrap integration must execute on Windows.');
  const executable = argument('--host');
  const output = argument('--output');
  await access(executable);
  await mkdir(dirname(output), { recursive: true });
  await mkdir(output);
  const profile = join(output, 'profile');
  await mkdir(profile);
  const token = randomUUID();
  const fixture = createServer((request, response) => {
    response.setHeader('Cache-Control', 'no-store');
    response.setHeader('X-Content-Type-Options', 'nosniff');
    response.setHeader('Cross-Origin-Opener-Policy', 'same-origin');
    response.setHeader('Cross-Origin-Embedder-Policy', 'require-corp');
    response.setHeader('Cross-Origin-Resource-Policy', 'same-origin');
    response.setHeader('Content-Security-Policy', "default-src 'self'; script-src 'self'; object-src 'none'; frame-src 'none'");
    if (request.url === `/?cell=${token}`) {
      response.setHeader('Content-Type', 'text/html; charset=utf-8');
      response.end(
        '<!doctype html><meta charset="utf-8"><title>ExoJS CEF native smoke</title><h1>CEF windowed comparison</h1><p>Sandbox bootstrap and public debugger attachment.</p><script type="module" src="/entry.js"></script>',
      );
    } else if (request.url === '/entry.js') {
      response.setHeader('Content-Type', 'text/javascript; charset=utf-8');
      response.end(
        `globalThis.__exoCefSmoke = { token: ${JSON.stringify(token)}, ready: true, secure: isSecureContext, isolated: crossOriginIsolated, frameAt: null }; requestAnimationFrame(() => { globalThis.__exoCefSmoke.frameAt = performance.now(); });`,
      );
    } else if (request.url === '/favicon.ico') {
      response.writeHead(204).end();
    } else {
      response.writeHead(404).end();
    }
  });
  fixture.listen(0, '127.0.0.1');
  await once(fixture, 'listening');
  const fixtureAddress = fixture.address();
  if (!fixtureAddress || typeof fixtureAddress === 'string') throw new Error('Fixture listener has no loopback address.');
  const url = `http://127.0.0.1:${fixtureAddress.port}/?cell=${token}`;
  const port = await allocatePort();
  const hostLog = join(output, 'host.jsonl');
  const args = ['--comparison', '--url', url, '--debug-port', String(port), '--user-data', profile, '--log-file', hostLog];
  const started = performance.now();
  const child: ChildProcess = spawn(executable, args, { stdio: ['ignore', 'pipe', 'pipe'], windowsHide: false });
  let spawnError: string | undefined;
  child.once('error', error => {
    spawnError = String(error);
  });
  const childLog = createWriteStream(join(output, 'process.log'));
  child.stdout?.pipe(childLog, { end: false });
  child.stderr?.pipe(childLog, { end: false });
  child.once('close', () => childLog.end());
  let browser: Browser | undefined;
  const result: Record<string, unknown> = {
    schemaVersion: 1,
    status: 'failed',
    sourceCommit: execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim(),
    qualification:
      'Actual Windows CEF windowed comparison bootstrap and public Playwright CDP attachment; no physical GPU or latency qualification',
    executable,
    arguments: args,
    processId: child.pid,
    nodeVersion: process.version,
    sandboxPolicy:
      'Host requires official bootstrap sandbox_info, passes it to CefExecuteProcess and CefInitialize, and permits no sandbox-disabling option',
    sandboxTokenInspection: false,
    playwrightAttachment: 'chromium.connectOverCDP with noDefaults:true; no private environment switches',
  };
  const targetSnapshots: { elapsedMs: number; targets: Target[] }[] = [];
  const waitForExit = async (timeout: number): Promise<void> => {
    const deadline = Date.now() + timeout;
    while (child.exitCode === null && child.signalCode === null && !spawnError && Date.now() < deadline) await delay(50);
  };
  try {
    const deadline = Date.now() + 40000;
    let target: Target | undefined;
    while (Date.now() < deadline && !target) {
      if (spawnError || child.exitCode !== null || child.signalCode !== null) {
        throw new Error(`CEF exited during startup: ${spawnError ?? child.exitCode ?? child.signalCode}`);
      }
      try {
        const reply = await fetch(`http://127.0.0.1:${port}/json/list`, { signal: AbortSignal.timeout(1000) });
        if (reply.ok) {
          const targets = (await reply.json()) as Target[];
          targetSnapshots.push({ elapsedMs: performance.now() - started, targets });
          // Keep the actual target type. Some CEF versions use "other"; this
          // harness must prove whether public Playwright can attach to it.
          target = targets.find(value => value.url === url);
        }
      } catch {
        /* The launch deadline and native process state remain authoritative. */
      }
      if (!target) await delay(100);
    }
    if (!target) throw new Error('CEF did not expose the requested application target.');
    result.applicationTarget = target;
    browser = await chromium.connectOverCDP(`http://127.0.0.1:${port}`, { noDefaults: true, timeout: 15000 });
    const pageDeadline = Date.now() + 10000;
    let page = browser
      .contexts()
      .flatMap(context => context.pages())
      .find(value => value.url() === url);
    while (!page && Date.now() < pageDeadline) {
      await delay(100);
      page = browser
        .contexts()
        .flatMap(context => context.pages())
        .find(value => value.url() === url);
    }
    result.playwrightPages = browser
      .contexts()
      .flatMap(context => context.pages())
      .map(value => value.url());
    if (!page) throw new Error(`Public Playwright did not discover the CEF ${target.type} target as a page.`);
    await page.waitForFunction('globalThis.__exoCefSmoke?.ready === true', undefined, { polling: 50, timeout: 10000 });
    const snapshot = await page.evaluate(() => {
      const state = globalThis as typeof globalThis & {
        __exoCefSmoke?: { token: string; ready: boolean; secure: boolean; isolated: boolean; frameAt: number | null };
      };
      return {
        smoke: state.__exoCefSmoke,
        viewport: { width: innerWidth, height: innerHeight, dpr: devicePixelRatio },
        nativeBridgePresent: '__EXO_DESKTOP__' in globalThis,
        userAgent: navigator.userAgent,
        webgpuApiPresent: 'gpu' in navigator,
      };
    });
    if (snapshot.smoke?.token !== token || !snapshot.smoke.ready || snapshot.nativeBridgePresent)
      throw new Error('CEF executed an unexpected fixture or exposed an unintended native bridge.');
    result.page = snapshot;
    result.applicationReadyElapsedMs = performance.now() - started;
    result.startupBoundary =
      'Node spawn invocation through public Playwright evaluation of the loaded fixture; not a physical presentation measurement';
    await page.screenshot({ path: join(output, 'page.png') });
    const session = await browser.newBrowserCDPSession();
    result.browserVersion = await session.send('Browser.getVersion');
    try {
      await session.send('Browser.close');
      result.browserCloseAcknowledged = true;
    } catch (error) {
      result.browserCloseAcknowledged = false;
      result.browserCloseError = String(error);
    }
    // Browser-level CDP shutdown does not own every embedded native window.
    // Keep its observed behavior, then exercise the ordinary WM_CLOSE path.
    await waitForExit(1000);
    result.browserCloseExitedNativeProcess = child.exitCode !== null || child.signalCode !== null;
    if (!spawnError && child.exitCode === null && child.signalCode === null && child.pid !== undefined) {
      result.nativeWindowClose = JSON.parse(
        execFileSync(
          'pwsh',
          ['-NoProfile', '-File', fileURLToPath(new URL('./close-window.ps1', import.meta.url)), '-TargetProcessId', String(child.pid)],
          { encoding: 'utf8', windowsHide: true, timeout: 15000 },
        ),
      ) as Record<string, unknown>;
    }
    await waitForExit(15000);
    if (spawnError || child.exitCode !== 0)
      throw new Error(`CEF did not complete native window shutdown: ${spawnError ?? child.exitCode ?? 'timeout'}`);
    const log = (await readFile(hostLog, 'utf8'))
      .trim()
      .split(/\r?\n/u)
      .map(line => JSON.parse(line) as Record<string, unknown>);
    const exit = [...log].reverse().find(value => value.event === 'host.exit');
    if (!exit || exit.code !== 0 || exit.cefShutdownReturned !== true)
      throw new Error('CEF process exited without its owned CefShutdown completion record.');
    result.hostLog = log;
    result.status = 'passed';
  } catch (error) {
    result.error = error instanceof Error ? error.stack : String(error);
    throw error;
  } finally {
    result.exitCodeBeforeCleanup = child.exitCode;
    result.forcedCleanup = false;
    if (!spawnError && child.exitCode === null && child.signalCode === null && child.pid !== undefined) {
      result.forcedCleanup = true;
      try {
        execFileSync('taskkill.exe', ['/PID', String(child.pid), '/T', '/F'], { stdio: 'pipe', timeout: 5000 });
      } catch {
        /* A cleanup failure never turns the integration cell into a pass. */
      }
      await waitForExit(2000);
    }
    await browser?.close().catch(() => undefined);
    fixture.closeAllConnections();
    await new Promise<void>(resolveClose => fixture.close(() => resolveClose()));
    result.exitCode = child.exitCode;
    result.spawnError = spawnError;
    await writeFile(join(output, 'targets.json'), `${JSON.stringify(targetSnapshots, null, 2)}\n`);
    await writeFile(join(output, 'results.json'), `${JSON.stringify(result, null, 2)}\n`);
    console.log(JSON.stringify({ status: result.status, results: join(output, 'results.json'), physicalGpuQualified: false }));
  }
}

await main();
