import { execFile, spawn, type ChildProcess } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdir, readFile, readdir, rename, writeFile } from 'node:fs/promises';
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { setTimeout as delay } from 'node:timers/promises';
import { promisify } from 'node:util';

type RecordValue = Record<string, unknown>;
interface FileDigest {
  path: string;
  bytes: number;
  sha256: string;
}
interface ChildExit {
  code: number | null;
  signal: NodeJS.Signals | null;
  error?: RecordValue;
}
interface ManagedChild {
  process: ChildProcess;
  exited: Promise<ChildExit>;
  result?: ChildExit;
}
interface BuildSnapshot {
  manifest: RecordValue;
  served: FileDigest[];
  servedFingerprint: string;
  distInputs: FileDigest[];
  distInputErrors: RecordValue[];
  distInputFingerprint: string;
}
interface Options {
  port: number;
  startupTimeout: number;
  args: string[];
  out?: string;
  help: boolean;
  list: boolean;
}

const root = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const site = join(root, '.workspace/spatial/site');
const execFileAsync = promisify(execFile);
const maxLogBytes = 4 * 1024 * 1024;
const usage = `Spatial research build/server/measurement wrapper

node --import tsx experiments/spatial/run.ts --out .workspace/spatial/run-01 [measurement options]

  --port <n>             Owned loopback server port, default 4178 (1..65535)
  --startup-timeout <ms>  Bounded build/server readiness, default 45000 (1000..60000)
  --help                 Print wrapper and measurement help without starting a server
  --list                 Forward cell enumeration without building or starting a server/browser

All other options are forwarded to measure.ts. --url is not accepted: this wrapper
owns the server and supplies its loopback URL. --out is resolved from the caller's
working directory. Use a fresh ignored or external evidence directory.

The server and measurement children share this process's execution environment.
Only the owned server is stopped. Server logs, child exit statuses, served build
manifest, served artifact hashes and referenced dist hashes are retained with the
measurement evidence; SHA256SUMS.json is refreshed after wrapper finalization.
`;

function parseOptions(argv: string[]): Options {
  const options: Options = { port: 4178, startupTimeout: 45_000, args: [], help: argv.includes('--help'), list: argv.includes('--list') };
  const integer = (text: string | undefined, flag: string, minimum: number, maximum: number): number => {
    const value = Number(text);
    if (!Number.isSafeInteger(value) || value < minimum || value > maximum)
      throw new Error(`${flag} must be an integer in ${minimum}..${maximum}.`);
    return value;
  };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]!;
    if (arg === '--port') options.port = integer(argv[++i], arg, 1, 65535);
    else if (arg === '--startup-timeout') options.startupTimeout = integer(argv[++i], arg, 1000, 60_000);
    else if (arg === '--url' || arg.startsWith('--url='))
      throw new Error('run.ts owns its server URL; use --port or call measure.ts directly.');
    else if (arg === '--out') {
      const path = argv[++i];
      if (path === undefined || path.startsWith('--')) throw new Error('--out needs a path.');
      options.out = resolve(path);
      options.args.push(arg, options.out);
    } else options.args.push(arg);
  }
  if (!options.help && !options.list && options.out === undefined) throw new Error('--out is required.');
  return options;
}

function errorInfo(error: unknown): RecordValue {
  return error instanceof Error ? { name: error.name, message: error.message, stack: error.stack } : { message: String(error) };
}
function digest(value: string | Uint8Array): string {
  return createHash('sha256').update(value).digest('hex');
}
function json(value: unknown): string {
  return `${JSON.stringify(value, null, 2)}\n`;
}
async function saveJson(path: string, value: unknown): Promise<void> {
  await writeFile(`${path}.tmp`, json(value));
  await rename(`${path}.tmp`, path);
}
function exitCode(result: ChildExit): number {
  if (result.code !== null) return result.code;
  if (result.signal === 'SIGINT') return 130;
  if (result.signal === 'SIGTERM') return 143;
  if (result.signal === 'SIGKILL') return 137;
  return 1;
}

function startChild(args: string[], onOutput?: (kind: 'stdout' | 'stderr', chunk: Buffer) => void): ManagedChild {
  const child = spawn(process.execPath, args, { cwd: root, stdio: ['ignore', 'pipe', 'pipe'] });
  const managed = { process: child } as ManagedChild;
  let spawnError: RecordValue | undefined;
  child.stdout?.on('data', (chunk: Buffer) => {
    process.stdout.write(chunk);
    onOutput?.('stdout', chunk);
  });
  child.stderr?.on('data', (chunk: Buffer) => {
    process.stderr.write(chunk);
    onOutput?.('stderr', chunk);
  });
  child.on('error', (error: Error) => {
    spawnError = errorInfo(error);
  });
  managed.exited = new Promise(resolveExit => {
    child.once('close', (code, signal) => {
      managed.result = { code, signal, ...(spawnError === undefined ? {} : { error: spawnError }) };
      resolveExit(managed.result);
    });
  });
  return managed;
}

async function stopChild(child: ManagedChild): Promise<ChildExit> {
  if (child.result !== undefined) return child.result;
  child.process.kill('SIGTERM');
  const graceful = await Promise.race([child.exited, delay(5000, undefined, { ref: false }).then(() => null)]);
  if (graceful !== null) return graceful;
  child.process.kill('SIGKILL');
  const forced = await Promise.race([child.exited, delay(5000, undefined, { ref: false }).then(() => null)]);
  if (forced === null) throw new Error(`Owned child ${child.process.pid ?? 'unknown'} did not exit after SIGKILL.`);
  return forced;
}

async function prepareOutput(directory: string): Promise<void> {
  const local = relative(root, directory);
  if (local === '' || (!local.startsWith(`..${sep}`) && !isAbsolute(local))) {
    if (!local) throw new Error('Output cannot be the repository root.');
    try {
      await execFileAsync('git', ['check-ignore', '--quiet', '--', `${local.replaceAll(sep, '/')}/probe.json`], { cwd: root });
    } catch {
      throw new Error('Output inside the repository must be ignored, for example .workspace/spatial/run-01.');
    }
  }
  await mkdir(directory, { recursive: true });
  if ((await readdir(directory)).length > 0) throw new Error('Output directory is not empty; choose a fresh path.');
}

async function fetchBytes(url: string, timeout: number): Promise<Buffer> {
  const response = await fetch(url, { signal: AbortSignal.timeout(timeout), cache: 'no-store' });
  if (!response.ok) throw new Error(`HTTP ${response.status}: ${url}`);
  return Buffer.from(await response.arrayBuffer());
}

async function waitReady(
  server: ManagedChild,
  url: string,
  timeout: number,
  isListening: () => boolean,
  isInterrupted: () => boolean,
): Promise<void> {
  const deadline = performance.now() + timeout;
  let lastError: unknown;
  while (performance.now() < deadline) {
    if (isInterrupted()) throw new Error('Interrupted while waiting for the owned server.');
    if (server.result !== undefined) throw new Error(`Owned server exited before readiness: ${json(server.result).trim()}`);
    // The marker is emitted by this cli.ts child only after its own listen call.
    // This prevents a different pre-existing server on the port satisfying the probe.
    if (isListening()) {
      try {
        const remaining = Math.max(1, Math.min(1000, Math.ceil(deadline - performance.now())));
        const manifest = JSON.parse((await fetchBytes(`${url}/build-manifest.json`, remaining)).toString()) as RecordValue;
        if (typeof manifest['revision'] === 'string' && typeof manifest['metafile'] === 'object' && manifest['metafile'] !== null) return;
        throw new Error('Readiness response is not a spatial build manifest.');
      } catch (error) {
        lastError = error;
      }
    }
    await delay(Math.min(200, Math.max(1, deadline - performance.now())));
  }
  throw new Error(
    `Owned build/server did not become ready in ${timeout} ms.${lastError === undefined ? '' : ` Last probe: ${String(lastError)}`}`,
  );
}

async function captureBuild(url: string): Promise<BuildSnapshot> {
  const manifestBytes = await fetchBytes(`${url}/build-manifest.json`, 10_000);
  const manifest = JSON.parse(manifestBytes.toString()) as RecordValue;
  const metafile = manifest['metafile'] as { inputs?: Record<string, unknown>; outputs?: Record<string, unknown> } | undefined;
  if (metafile?.inputs === undefined || metafile.outputs === undefined)
    throw new Error('Build manifest has no esbuild input/output identity.');
  const paths = new Set(['index.html', 'native.html', 'lab.css', 'build-manifest.json']);
  for (const output of Object.keys(metafile.outputs)) {
    const path = relative(site, resolve(root, output));
    if (!path || path.startsWith(`..${sep}`) || isAbsolute(path)) throw new Error(`Build output is outside the owned site: ${output}`);
    paths.add(path.replaceAll(sep, '/'));
  }
  const served: FileDigest[] = [];
  for (const path of [...paths].sort()) {
    const bytes = path === 'build-manifest.json' ? manifestBytes : await fetchBytes(`${url}/${path}`, 10_000);
    served.push({ path, bytes: bytes.length, sha256: digest(bytes) });
  }
  const distInputs: FileDigest[] = [];
  const distInputErrors: RecordValue[] = [];
  for (const input of Object.keys(metafile.inputs).sort()) {
    const path = input.replaceAll('\\', '/');
    if (!/(^|\/)dist\//.test(path)) continue;
    try {
      const bytes = await readFile(resolve(root, input));
      distInputs.push({ path, bytes: bytes.length, sha256: digest(bytes) });
    } catch (error) {
      distInputErrors.push({ path, ...errorInfo(error) });
    }
  }
  return {
    manifest,
    served,
    servedFingerprint: digest(json(served)),
    distInputs,
    distInputErrors,
    distInputFingerprint: digest(json(distInputs)),
  };
}

async function outputDigests(directory: string, prefix = ''): Promise<FileDigest[]> {
  const result: FileDigest[] = [];
  for (const entry of (await readdir(join(directory, prefix), { withFileTypes: true })).sort((a, b) => a.name.localeCompare(b.name))) {
    const path = prefix ? `${prefix}/${entry.name}` : entry.name;
    if (entry.isDirectory()) result.push(...(await outputDigests(directory, path)));
    else if (entry.isFile() && path !== 'SHA256SUMS.json') {
      const bytes = await readFile(join(directory, path));
      result.push({ path, bytes: bytes.length, sha256: digest(bytes) });
    }
  }
  return result;
}

async function main(): Promise<void> {
  const options = parseOptions(process.argv.slice(2));
  if (options.help) {
    process.stdout.write(usage);
    process.exitCode = exitCode(await startChild(['--import', 'tsx', 'experiments/spatial/measure.ts', '--help']).exited);
    return;
  }
  if (options.list) {
    process.exitCode = exitCode(await startChild(['--import', 'tsx', 'experiments/spatial/measure.ts', ...options.args]).exited);
    return;
  }
  // Validate forwarded options before building or occupying a port. Enumeration
  // is a no-browser path and does not create the evidence directory.
  try {
    await execFileAsync(process.execPath, ['--import', 'tsx', 'experiments/spatial/measure.ts', ...options.args, '--list'], {
      cwd: root,
      maxBuffer: 8 * 1024 * 1024,
      timeout: 15_000,
    });
  } catch (error) {
    const detail = error as Error & { stderr?: string; stdout?: string; code?: number };
    process.stderr.write(detail.stderr || detail.message);
    process.exitCode = typeof detail.code === 'number' ? detail.code : 1;
    return;
  }
  const out = options.out!;
  await prepareOutput(out);
  const url = `http://127.0.0.1:${options.port}`;
  const serverArgs = ['--import', 'tsx', 'experiments/spatial/cli.ts', 'serve', '--port', String(options.port)];
  const measurementArgs = ['--import', 'tsx', 'experiments/spatial/measure.ts', '--url', url, ...options.args];
  const record: RecordValue = {
    schema: 'exojs-spatial-wrapper-v1',
    startedAt: new Date().toISOString(),
    status: 'starting',
    command: [process.execPath, '--import', 'tsx', 'experiments/spatial/run.ts', ...process.argv.slice(2)],
    url,
    startupTimeoutMs: options.startupTimeout,
    serverCommand: [process.execPath, ...serverArgs],
    measurementCommand: [process.execPath, ...measurementArgs],
    executableIdentityPolicy:
      'Served HTTP response bytes are hashed independently of source identity. Referenced dist inputs are hashed separately; no inference that rebuilding source produces identical dist is made.',
  };
  let server: ManagedChild | undefined;
  let measurement: ManagedChild | undefined;
  let before: BuildSnapshot | undefined;
  let after: BuildSnapshot | undefined;
  let signal: NodeJS.Signals | undefined;
  let listening = false;
  let cleanup = false;
  let serverLog = '';
  let logBytes = 0;
  let logTruncated = false;
  let markerTail = '';
  let finalCode = 1;
  const onSignal = (received: NodeJS.Signals): void => {
    if (signal !== undefined) {
      measurement?.process.kill('SIGKILL');
      server?.process.kill('SIGKILL');
      return;
    }
    signal = received;
    if (measurement !== undefined && measurement.result === undefined) measurement.process.kill(received);
    else if (server !== undefined && server.result === undefined) server.process.kill(received);
  };
  process.on('SIGINT', onSignal);
  process.on('SIGTERM', onSignal);
  try {
    server = startChild(serverArgs, (kind, chunk) => {
      const text = chunk.toString();
      if (kind === 'stdout') {
        markerTail = `${markerTail}${text}`.slice(-8192);
        if (markerTail.includes(`Spatial lab ${url}`)) listening = true;
      }
      if (logBytes < maxLogBytes) {
        const available = maxLogBytes - logBytes;
        const kept = chunk.subarray(0, available);
        serverLog += `[${kind}] ${kept.toString()}`;
        logBytes += kept.length;
        if (kept.length < chunk.length) logTruncated = true;
      } else logTruncated = true;
    });
    record['serverPid'] = server.process.pid;
    await waitReady(
      server,
      url,
      options.startupTimeout,
      () => listening,
      () => signal !== undefined,
    );
    record['readyAt'] = new Date().toISOString();
    before = await captureBuild(url);
    if (signal !== undefined) throw new Error('Interrupted before measurement.');
    record['status'] = 'measuring';
    measurement = startChild(measurementArgs);
    record['measurementPid'] = measurement.process.pid;
    void server.exited.then(result => {
      if (!cleanup && measurement !== undefined && measurement.result === undefined) {
        record['unexpectedServerExit'] = result;
        measurement.process.kill('SIGTERM');
      }
    });
    const measured = await measurement.exited;
    record['measurementExit'] = measured;
    finalCode = exitCode(measured);
    if (server.result === undefined) after = await captureBuild(url);
    else record['unexpectedServerExit'] = server.result;
    const stable = after !== undefined && before.servedFingerprint === after.servedFingerprint;
    record['servedArtifactsStable'] = stable;
    record['distInputsStable'] = after !== undefined && before.distInputFingerprint === after.distInputFingerprint;
    if (!stable || record['unexpectedServerExit'] !== undefined) finalCode = finalCode || 1;
    record['status'] =
      signal !== undefined ? 'interrupted' : !stable ? 'invalid-served-artifacts' : finalCode === 0 ? 'complete' : 'failed';
  } catch (error) {
    record['error'] = errorInfo(error);
    record['status'] = signal !== undefined ? 'interrupted' : 'failed';
    if (measurement?.result !== undefined) finalCode = exitCode(measurement.result) || 1;
    else if (server?.result !== undefined) finalCode = exitCode(server.result) || 1;
  } finally {
    cleanup = true;
    if (measurement !== undefined && measurement.result === undefined) {
      try {
        record['measurementExit'] = await stopChild(measurement);
      } catch (error) {
        record['measurementCleanupError'] = errorInfo(error);
        finalCode = finalCode || 1;
      }
    }
    if (server !== undefined) {
      record['serverStopRequested'] = server.result === undefined;
      try {
        record['serverExit'] = await stopChild(server);
      } catch (error) {
        record['serverCleanupError'] = errorInfo(error);
        finalCode = finalCode || 1;
      }
    }
    process.off('SIGINT', onSignal);
    process.off('SIGTERM', onSignal);
    if (signal !== undefined) {
      record['signal'] = signal;
      finalCode = signal === 'SIGINT' ? 130 : 143;
    }
    if (finalCode !== 0 && record['status'] === 'complete') record['status'] = 'failed';
    record['finishedAt'] = new Date().toISOString();
    record['exitCode'] = finalCode;
    record['serverLogTruncated'] = logTruncated;
    if (before !== undefined) {
      await saveJson(join(out, 'served-build-manifest.json'), before.manifest);
      await saveJson(join(out, 'served-artifacts-before.json'), { url, files: before.served, fingerprint: before.servedFingerprint });
      await saveJson(join(out, 'dist-inputs-before.json'), {
        files: before.distInputs,
        errors: before.distInputErrors,
        fingerprint: before.distInputFingerprint,
      });
    }
    if (after !== undefined) {
      await saveJson(join(out, 'served-build-manifest-after.json'), after.manifest);
      await saveJson(join(out, 'served-artifacts-after.json'), { url, files: after.served, fingerprint: after.servedFingerprint });
      await saveJson(join(out, 'dist-inputs-after.json'), {
        files: after.distInputs,
        errors: after.distInputErrors,
        fingerprint: after.distInputFingerprint,
      });
    }
    await writeFile(join(out, 'server.log'), serverLog);
    await saveJson(join(out, 'wrapper.json'), record);
    let readme = '';
    try {
      readme = await readFile(join(out, 'README.md'), 'utf8');
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    }
    await writeFile(
      join(out, 'README.md'),
      `${readme}\n## Owned build and measurement wrapper\n\nWrapper status: ${String(record['status'])}; exit code: ${finalCode}. See [wrapper.json](wrapper.json) for child exits and integrity decisions, [server.log](server.log) for build/server output, served-artifacts-before/after.json for actual HTTP response hashes, and dist-inputs-before/after.json for referenced built inputs. The wrapper result supplements the measurement run; changed served artifacts invalidate the run even if a measurement summary is complete.\n`,
    );
    await saveJson(join(out, 'SHA256SUMS.json'), { algorithm: 'sha256', files: await outputDigests(out) });
    process.stdout.write(`Wrapper evidence: ${out}\nWrapper status: ${String(record['status'])}, exit ${finalCode}\n`);
    process.exitCode = finalCode;
  }
}

main().catch((error: unknown) => {
  process.stderr.write(json(errorInfo(error)));
  process.exitCode = 1;
});
