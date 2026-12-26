import { execFileSync, spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { cp, mkdir, readFile, stat, writeFile } from 'node:fs/promises';
import { createServer } from 'node:net';
import { basename, dirname, join, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';

import { hashInventory, inventoryTree, sha256File, stagePortable } from './runtime-artifacts.ts';

const argument = (name: string) => {
  const index = process.argv.indexOf(name);
  if (index < 0 || !process.argv[index + 1] || process.argv[index + 1].startsWith('--')) throw new Error('Missing ' + name);
  return resolve(process.argv[index + 1]);
};

async function exerciseInstalled(canary: number) {
  // This function also runs as a standalone browser module.
  const page = globalThis as typeof globalThis & {
    __EXO_CONSUMER__?: {
      complete: boolean;
      snapshot(): {
        errors: string[];
        features: { name: string; status: string }[];
        backendObserved: string;
        metrics: { drawCalls: number[] };
      };
    };
  };
  history.replaceState(null, '', '?fixture=content&warmup=10&samples=30');
  const main = './modules/main.js';
  await import(main);
  const deadline = Date.now() + 45000;
  while (!page.__EXO_CONSUMER__?.complete && Date.now() < deadline) {
    await new Promise(resolveFrame => setTimeout(resolveFrame, 50));
  }
  const consumer = page.__EXO_CONSUMER__?.snapshot();
  if (
    !consumer ||
    !page.__EXO_CONSUMER__?.complete ||
    consumer.errors.length ||
    consumer.features.some(check => check.status === 'fail') ||
    consumer.metrics.drawCalls.length !== 30 ||
    consumer.metrics.drawCalls.some(count => count <= 0)
  ) {
    throw new Error('The installed ExoJS content fixture did not complete successfully.');
  }
  const externalFetch = await fetch('http://127.0.0.1:' + canary + '/offline-canary', {
    mode: 'no-cors',
    signal: AbortSignal.timeout(3000),
  }).then(
    () => false,
    () => true,
  );
  const externalSocket = await new Promise<boolean>(resolveSocket => {
    try {
      const socket = new WebSocket('ws://127.0.0.1:' + canary + '/offline-canary');
      const timer = setTimeout(() => {
        socket.close();
        resolveSocket(false);
      }, 3000);
      socket.onerror = () => {
        clearTimeout(timer);
        resolveSocket(true);
      };
      socket.onopen = () => {
        clearTimeout(timer);
        socket.close();
        resolveSocket(false);
      };
    } catch {
      resolveSocket(true);
    }
  });
  return { consumer, externalFetch, externalSocket, secure: isSecureContext && crossOriginIsolated };
}

if (process.platform !== 'win32' || process.arch !== 'x64') throw new Error('Package execution requires Windows x64.');
const host = argument('--host');
const consumer = argument('--consumer');
const out = argument('--output');
const localAppData = process.env.LOCALAPPDATA;
if (!localAppData || !process.env.SystemRoot) throw new Error('The Windows qualification account must have LocalAppData and SystemRoot.');
await mkdir(dirname(out), { recursive: true });
await mkdir(out);

const token = randomUUID();
const executableName = 'ExoPackage-' + token.slice(0, 8) + '.exe';
const content = join(out, 'fixture');
const manifest = join(out, 'application.json');
const archive = join(out, 'application.zip');
const packagePath = join(out, 'package');
const extracted = join(out, 'Extracted ExoJS ä');
const logPath = join(out, 'installed-host.jsonl');
const result: Record<string, unknown> = {
  status: 'failed',
  sourceCommit: execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim(),
  host,
  consumer,
  executableName,
  networkAdapterChanges: false,
  debuggerAttached: false,
};
let sawNetwork = false;
const listener = createServer(socket => {
  sawNetwork = true;
  socket.destroy();
});
listener.listen(0, '127.0.0.1');
await once(listener, 'listening');
let child: ReturnType<typeof spawn> | undefined;
try {
  const canary = listener.address();
  if (!canary || typeof canary === 'string') throw new Error('Cannot bind the network canary.');
  const configuration = JSON.parse(await readFile(join(consumer, 'application.json'), 'utf8'));
  configuration.id = 'org.exojs.desktop.cef-package.' + token;
  configuration.profile = 'release';
  configuration.entry = 'Package Smoke.html';
  configuration.runtime = { distribution: 'cef', rendering: 'webgl2' };
  const consumerBuild = JSON.parse(await readFile(join(consumer, 'consumer-build.json'), 'utf8'));
  if (consumerBuild.dirty !== false || consumerBuild.sourceCommit !== result.sourceCommit) {
    throw new Error('Portable smoke requires a clean consumer build from this source head.');
  }
  await writeFile(manifest, JSON.stringify(configuration));
  await cp(join(consumer, 'game'), content, { recursive: true, errorOnExist: true, force: false });
  const html = await readFile(join(content, 'index.html'), 'utf8');
  const entry = '<script type="module" src="./modules/main.js"></script>';
  if (!html.includes(entry)) throw new Error('Cannot find the built consumer entry tag.');
  await writeFile(join(content, configuration.entry), html.replace(entry, '<script type="module" src="./package-smoke.js"></script>'));
  const probe = [
    'const report = { status: "failed" };',
    'try {',
    '  Object.assign(report, await (' + exerciseInstalled.toString() + ')(' + canary.port + '));',
    '  report.status = "passed";',
    '} catch (error) { report.error = String(error); }',
    'const options = { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify(report) };',
    'const written = await fetch("/__exo/fs/saves/qualification/installed.json", options);',
    'if (!written.ok) throw new Error("Cannot write the installed application report: " + written.status);',
    'await fetch("/__exo/control", { method: "POST", headers: options.headers, body: \'{"action":"quit"}\' });',
  ].join('\n');
  await writeFile(join(content, 'package-smoke.js'), probe);
  const staged = await stagePortable({ host, manifest, runtime: dirname(host), content, out: packagePath, executableName });
  const { host: stagedHost } = JSON.parse(await readFile(staged.artifact, 'utf8'));
  if (
    stagedHost.bootstrapSha256 !== (await sha256File(host)) ||
    stagedHost.iconSha256 !== (await sha256File(join(dirname(host), 'exo-cef.ico'))) ||
    stagedHost.sha256 === stagedHost.bootstrapSha256 ||
    stagedHost.sha256 !== (await sha256File(staged.executable))
  ) {
    throw new Error('CEF icon staging did not preserve the pinned bootstrap identity and record the branded executable.');
  }
  result.executableBranding = stagedHost;
  execFileSync('tar.exe', ['-a', '-cf', archive, '-C', packagePath, '.'], { timeout: 120000 });
  await mkdir(extracted);
  execFileSync('tar.exe', ['-xf', archive, '-C', extracted], { timeout: 120000 });
  const tree = hashInventory(await inventoryTree(packagePath));
  if (tree !== hashInventory(await inventoryTree(extracted))) throw new Error('ZIP extraction changed the staged tree.');
  const executable = join(extracted, basename(staged.executable));
  const args = ['--log-file', logPath];
  result.archive = { bytes: (await stat(archive)).size, sha256: await sha256File(archive), tree };
  result.staged = staged;
  result.extractedExecutable = executable;
  result.arguments = args;
  for (const rejected of [
    ['--debug-port', '9222'],
    ['--comparison', '--url', 'http://127.0.0.1:' + canary.port],
  ]) {
    let code: number | undefined;
    try {
      execFileSync(executable, rejected, { cwd: out, timeout: 5000, stdio: 'pipe' });
    } catch (error) {
      code = (error as { status?: number }).status;
    }
    if (code !== 70) throw new Error('Extracted release did not explicitly reject ' + rejected[0]);
  }
  result.developmentOptionsRejected = true;
  const started = performance.now();
  child = spawn(executable, args, {
    cwd: out,
    env: { ...process.env, PATH: join(process.env.SystemRoot, 'System32') },
    stdio: 'ignore',
  });
  const ended = once(child, 'exit');
  const exit = await Promise.race([ended, delay(65000, null, { ref: false })]);
  result.elapsedToExitMs = performance.now() - started;
  result.exit = exit;
  if (exit?.[0] !== 0) throw new Error('Extracted CEF application did not exit cleanly.');
  const report = JSON.parse(await readFile(join(localAppData, 'ExoJS', configuration.id, 'saves/qualification/installed.json'), 'utf8'));
  result.application = report;
  const logs = (await readFile(logPath, 'utf8'))
    .trim()
    .split(/\r?\n/u)
    .map(line => JSON.parse(line));
  result.hostEvents = logs;
  const start = logs.find(event => event.event === 'host.start');
  const final = logs.at(-1);
  const owned = execFileSync('tasklist.exe', ['/fi', 'IMAGENAME eq ' + executableName, '/fo', 'csv', '/nh'], { encoding: 'utf8' });
  if (
    report.status !== 'passed' ||
    !report.secure ||
    !report.externalFetch ||
    !report.externalSocket ||
    sawNetwork ||
    start?.sourceCommit !== result.sourceCommit ||
    start?.profile !== 'release' ||
    start?.debugPort !== 0 ||
    final?.code !== 0 ||
    !final.cefShutdownReturned ||
    final.pendingRequests !== 0 ||
    owned.toLowerCase().includes('"' + executableName.toLowerCase() + '"')
  ) {
    throw new Error('The extracted package failed production-profile, network policy or shutdown qualification.');
  }
  result.status = 'passed';
} catch (error) {
  result.error = error instanceof Error ? error.message : String(error);
  process.exitCode = 1;
} finally {
  result.networkCanaryConnected = sawNetwork;
  result.forcedCleanup = false;
  if (child?.pid && child.exitCode === null && child.signalCode === null) {
    result.forcedCleanup = true;
    try {
      execFileSync('taskkill.exe', ['/pid', String(child.pid), '/t', '/f'], { timeout: 5000 });
    } catch (error) {
      result.cleanupError = String(error);
    }
  }
  listener.close();
  await writeFile(join(out, 'results.json'), JSON.stringify(result, null, 2));
}
console.log(JSON.stringify({ status: result.status, results: join(out, 'results.json') }));
