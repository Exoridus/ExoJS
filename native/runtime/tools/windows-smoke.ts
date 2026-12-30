import { spawn, execFileSync, type ChildProcess } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { createWriteStream } from 'node:fs';
import { access, mkdir, open, readFile, stat, writeFile } from 'node:fs/promises';
import { createServer } from 'node:net';
import { isAbsolute, join, relative, resolve, sep } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';

interface ProtocolResponse {
  id?: number;
  method?: string;
  params?: Record<string, unknown>;
  result?: Record<string, unknown>;
  error?: { message?: string };
}
interface PendingCommand {
  method: string;
  resolve(value: Record<string, unknown>): void;
  reject(error: Error): void;
  timeout: ReturnType<typeof setTimeout>;
}
interface HostRun {
  child: ChildProcess;
  error?: string;
  cdp?: Cdp;
  log: string;
  started: number;
  forcedCleanup: boolean;
}

class Cdp {
  public readonly events: ProtocolResponse[] = [];
  private readonly pending = new Map<number, PendingCommand>();
  private sequence = 0;
  private readonly socket: WebSocket;

  private constructor(socket: WebSocket) {
    this.socket = socket;
    socket.addEventListener('message', event => {
      try {
        const reply = JSON.parse(String(event.data)) as ProtocolResponse;
        if (reply.id === undefined) {
          if (this.events.length < 1000 && (reply.method === 'Runtime.exceptionThrown' || reply.method === 'Log.entryAdded')) {
            this.events.push(reply);
          }
          return;
        }
        const pending = this.pending.get(reply.id);
        if (!pending) return;
        this.pending.delete(reply.id);
        clearTimeout(pending.timeout);
        if (reply.error) pending.reject(new Error(`${pending.method}: ${reply.error.message ?? 'Native debugger command failed.'}`));
        else pending.resolve(reply.result ?? {});
      } catch (error) {
        this.rejectAll(error instanceof Error ? error : new Error(String(error)));
      }
    });
    socket.addEventListener('close', () => this.rejectAll(new Error('Native debugger disconnected.')));
    socket.addEventListener('error', () => this.rejectAll(new Error('Native debugger socket failed.')));
  }

  public static async connect(url: string): Promise<Cdp> {
    const socket = new WebSocket(url);
    await new Promise<void>((resolveConnection, reject) => {
      const timeout = setTimeout(() => {
        socket.close();
        reject(new Error('Native debugger connection timed out.'));
      }, 5000);
      socket.addEventListener(
        'open',
        () => {
          clearTimeout(timeout);
          resolveConnection();
        },
        { once: true },
      );
      socket.addEventListener(
        'error',
        () => {
          clearTimeout(timeout);
          reject(new Error('Native debugger connection failed.'));
        },
        { once: true },
      );
    });
    return new Cdp(socket);
  }

  public request(method: string, params: Record<string, unknown> = {}, milliseconds = 30000): Promise<Record<string, unknown>> {
    if (this.socket.readyState !== WebSocket.OPEN) return Promise.reject(new Error('Native debugger is not connected.'));
    return new Promise((resolveCommand, reject) => {
      const id = ++this.sequence;
      const timeout = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`Native debugger command timed out: ${method}`));
      }, milliseconds);
      this.pending.set(id, { method, resolve: resolveCommand, reject, timeout });
      try {
        this.socket.send(JSON.stringify({ id, method, params }));
      } catch (error) {
        clearTimeout(timeout);
        this.pending.delete(id);
        reject(error);
      }
    });
  }

  public async evaluate<T>(expression: string, milliseconds = 30000): Promise<T> {
    const reply = await this.request(
      'Runtime.evaluate',
      { expression, awaitPromise: true, returnByValue: true, userGesture: true },
      milliseconds,
    );
    if (reply.exceptionDetails) throw new Error(`Native page evaluation failed: ${JSON.stringify(reply.exceptionDetails)}`);
    const value = reply.result as { value?: T; subtype?: string; description?: string } | undefined;
    if (value?.subtype === 'error') throw new Error(value.description ?? 'Native page evaluation failed.');
    return value?.value as T;
  }

  public close(): void {
    this.socket.close();
  }
  private rejectAll(error: Error): void {
    for (const command of this.pending.values()) {
      clearTimeout(command.timeout);
      command.reject(error);
    }
    this.pending.clear();
  }
}

const argument = (name: string): string => {
  const index = process.argv.indexOf(name);
  const value = index < 0 ? undefined : process.argv[index + 1];
  if (!value || value.startsWith('--')) throw new Error(`Missing ${name}. Use --host EXE --runtime DIR --output DIR.`);
  return resolve(value);
};

const freePort = async (): Promise<number> => {
  const server = createServer();
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('Cannot allocate a debugger port.');
  await new Promise<void>((resolveClose, reject) => server.close(error => (error ? reject(error) : resolveClose())));
  return address.port;
};

const waitForExit = async (run: HostRun, milliseconds: number): Promise<void> => {
  const deadline = Date.now() + milliseconds;
  while (run.child.exitCode === null && run.child.signalCode === null && !run.error && Date.now() < deadline) await delay(50);
};

const connectHost = async (run: HostRun, port: number): Promise<Cdp> => {
  const deadline = Date.now() + 40000;
  while (Date.now() < deadline) {
    if (run.error || run.child.exitCode !== null || run.child.signalCode !== null) {
      throw new Error(`Host exited during initialization: ${run.error ?? run.child.exitCode ?? run.child.signalCode}`);
    }
    try {
      const response = await fetch(`http://127.0.0.1:${port}/json/list`, { signal: AbortSignal.timeout(1000) });
      if (response.ok) {
        const targets = (await response.json()) as { type: string; url: string; webSocketDebuggerUrl?: string }[];
        const target = targets.find(
          value => value.type === 'page' && value.url.startsWith('https://app.exo.invalid/') && value.webSocketDebuggerUrl,
        );
        if (target?.webSocketDebuggerUrl) return await Cdp.connect(target.webSocketDebuggerUrl);
      }
    } catch {
      /* Startup remains bounded, and process failure is checked on every iteration. */
    }
    await delay(100);
  }
  throw new Error('The local application did not expose its expected debugger page.');
};

const waitForDocument = async (run: HostRun, cdp: Cdp): Promise<void> => {
  const deadline = Date.now() + 15000;
  while (Date.now() < deadline) {
    if (run.error || run.child.exitCode !== null || run.child.signalCode !== null) {
      throw new Error(`Host exited while its document was initializing: ${run.error ?? run.child.exitCode ?? run.child.signalCode}`);
    }
    try {
      const state = await cdp.evaluate<{ origin: string; ready: string }>(
        '({ origin: location.origin, ready: document.readyState })',
        2000,
      );
      if (state.origin === 'https://app.exo.invalid' && (state.ready === 'interactive' || state.ready === 'complete')) return;
    } catch (error) {
      // CDP lists a newly navigating target before its default V8 context is
      // available. Retry only that observed startup transition; a failed
      // host, disconnected debugger or unrelated protocol error remains fatal.
      if (
        !(error instanceof Error) ||
        !/Runtime\.evaluate: (?:Cannot find default execution context|Execution context was destroyed)/u.test(error.message)
      ) {
        throw error;
      }
    }
    await delay(50);
  }
  throw new Error('Packaged page did not reach an initialized document within 15 seconds.');
};

// This function executes in the real hosted renderer. Its source is serialized
// after Node's type stripping; it does not depend on closures or Node globals.
async function exercisePage(round: number, expectedProfile: 'debug' | 'release' = 'debug'): Promise<Record<string, unknown>> {
  const checks: string[] = [];
  const expect = (condition: boolean, name: string): void => {
    if (!condition) throw new Error(name);
    checks.push(name);
  };
  const deadline = performance.now() + 5000;
  const page = globalThis as typeof globalThis & {
    __EXO_DESKTOP__?: { endpoint: string; protocolVersion?: number };
    __exoSmokeModule?: { answer: number; readyAt: number };
    __exoSmokeEvidence?: Record<string, unknown>;
  };
  const partial: Record<string, unknown> = { round, expectedProfile, checks };
  page.__exoSmokeEvidence = partial;
  while (!page.__exoSmokeModule && performance.now() < deadline) await new Promise(resolveWait => setTimeout(resolveWait, 20));
  expect(page.__exoSmokeModule?.answer === 42, 'ES modules, dynamic imports and relative imports execute from installed content');
  expect(page.__EXO_DESKTOP__?.protocolVersion === 1, 'Trusted main document receives the versioned bootstrap');
  expect(isSecureContext && location.origin === 'https://app.exo.invalid', 'Packaged application uses its secure virtual origin');
  expect(crossOriginIsolated && typeof SharedArrayBuffer === 'function', 'Cross-origin isolation enables SharedArrayBuffer');
  const metadataStarted = performance.now();
  const metadataResponse = await fetch('/__exo/runtime');
  const metadata = (await metadataResponse.json()) as {
    protocolVersion: number;
    profile: string;
    host: { name: string; browserVersion: string };
    capabilities: { cancellation: boolean; shutdown: boolean };
  };
  const metadataElapsedMs = performance.now() - metadataStarted;
  partial.metadata = metadata;
  partial.metadataElapsedMs = metadataElapsedMs;
  expect(
    metadataResponse.ok && metadata.protocolVersion === 1 && metadata.host.browserVersion.length > 0,
    'Runtime metadata comes from the live browser environment',
  );
  expect(metadata.profile === expectedProfile, 'The running host uses the expected application profile');
  expect(
    metadata.capabilities.cancellation && metadata.capabilities.shutdown,
    'Native cancellation and cooperative shutdown are advertised',
  );
  const control = (action: string, enabled?: boolean) =>
    fetch('/__exo/control', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ action, ...(enabled === undefined ? {} : { enabled }) }),
    });
  window.addEventListener(
    'exo:shutdown',
    () => {
      void control('shutdown.complete');
    },
    { once: true },
  );

  const head = await fetch('/__exo/fs/content/data.bin', { method: 'HEAD' });
  expect(
    head.status === 200 && head.headers.get('Content-Length') === '262144' && (await head.arrayBuffer()).byteLength === 0,
    'HEAD preserves size without returning a body',
  );
  const installedHead = await fetch('/data.bin', { method: 'HEAD' });
  const installedEtag = installedHead.headers.get('ETag');
  expect(
    installedHead.status === 200 && installedEtag !== null && /^"[^"]+"$/.test(installedEtag),
    'Installed content exposes a strong ETag',
  );
  const conditionalRange = await fetch('/data.bin', { headers: { Range: 'bytes=12-15', 'If-Match': installedEtag ?? '' } });
  const conditionalBytes = new Uint8Array(await conditionalRange.arrayBuffer());
  expect(
    conditionalRange.status === 206 &&
      conditionalRange.headers.get('ETag') === installedEtag &&
      conditionalBytes.length === 4 &&
      conditionalBytes[0] === 12 &&
      conditionalBytes[3] === 15,
    'Version-bound conditional range returns exact bytes',
  );
  const mismatched = await fetch('/data.bin', { headers: { 'If-Match': '"stale"' } });
  expect(mismatched.status === 412, 'Mismatched If-Match is rejected');
  await mismatched.arrayBuffer();
  const packRange = await fetch('/content.exopack', { headers: { Range: 'bytes=0-7' } });
  const packBytes = new Uint8Array(await packRange.arrayBuffer());
  expect(
    packRange.status === 206 &&
      packRange.headers.get('Content-Type') === 'application/vnd.exojs.pack' &&
      packBytes.length === 8 &&
      packBytes[0] === 69 &&
      packBytes[7] === 0,
    'ExoPack content type and range are served correctly',
  );
  const range = await fetch('/__exo/fs/content/data.bin', { headers: { Range: 'bytes=4096-8191' } });
  const rangeBytes = new Uint8Array(await range.arrayBuffer());
  expect(
    range.status === 206 &&
      range.headers.get('Content-Range') === 'bytes 4096-8191/262144' &&
      rangeBytes.length === 4096 &&
      rangeBytes[0] === 80,
    'Native range responses preserve offsets and binary bytes',
  );
  expect(
    (await fetch('/__exo/fs/content/data.bin', { headers: { Range: 'bytes=999999-1000000' } })).status === 416,
    'Unsatisfiable ranges fail explicitly',
  );
  expect(!(await fetch('/__exo/fs/content/%2e%2e%2fapplication.json')).ok, 'Encoded traversal cannot escape the content root');
  expect(
    (await fetch('/__exo/fs/content/data.bin', { method: 'PUT', body: 'forbidden' })).status === 403,
    'Installed application content remains read-only',
  );
  expect(
    (await fetch('/__exo/fs/config/unauthorized.bin', { method: 'PUT', body: 'forbidden' })).status === 403,
    'Undeclared storage capabilities are denied',
  );
  const large = await fetch('/__exo/fs/content/large.bin', { headers: { Range: 'bytes=5368709120-5368709124' } });
  expect(
    large.status === 206 &&
      large.headers.get('Content-Range') === 'bytes 5368709120-5368709124/5368709125' &&
      (await large.text()) === 'LARGE',
    'Browser-to-native ranges preserve offsets beyond four GiB',
  );
  const concurrent = await Promise.all(
    Array.from({ length: 8 }, async (_, index) => {
      const response = await fetch('/__exo/fs/content/data.bin', { headers: { Range: `bytes=${index}-${index}` } });
      return response.status === 206 && new Uint8Array(await response.arrayBuffer())[0] === index;
    }),
  );
  expect(concurrent.every(Boolean), 'Concurrent resource streams have independent positions');

  if (round > 1) {
    const previous = await fetch('/__exo/fs/saves/probe/state.bin');
    expect(previous.ok && new Uint8Array(await previous.arrayBuffer())[0] === round - 1, 'Native save data persists across host processes');
  }
  const saved = new Uint8Array(65536);
  saved.fill(round);
  const write = await fetch('/__exo/fs/saves/probe/state.bin', {
    method: 'PUT',
    headers: { 'Content-Type': 'application/octet-stream' },
    body: saved,
  });
  expect(
    write.ok,
    write.ok ? 'Native asynchronous binary writes complete' : `Native write rejected: ${write.status} ${await write.text()}`,
  );
  const savedBytes = new Uint8Array(await (await fetch('/__exo/fs/saves/probe/state.bin')).arrayBuffer());
  expect(savedBytes.length === saved.length && savedBytes.every(value => value === round), 'Native binary writes preserve payloads');

  const database = await new Promise<IDBDatabase>((resolveDatabase, reject) => {
    const request = indexedDB.open('exo-native-smoke', 1);
    request.onupgradeneeded = () => request.result.createObjectStore('state');
    request.onsuccess = () => resolveDatabase(request.result);
    request.onerror = () => reject(request.error);
  });
  const previous = await new Promise<unknown>((resolveRead, reject) => {
    const request = database.transaction('state', 'readonly').objectStore('state').get('launch');
    request.onsuccess = () => resolveRead(request.result);
    request.onerror = () => reject(request.error);
  });
  expect(previous === (round === 1 ? undefined : round - 1), 'IndexedDB preserves ordinary persistent profile semantics');
  await new Promise<void>((resolveWrite, reject) => {
    const transaction = database.transaction('state', 'readwrite');
    transaction.oncomplete = () => resolveWrite();
    transaction.onerror = () => reject(transaction.error);
    transaction.objectStore('state').put(round, 'launch');
  });
  database.close();

  const workerResult = await new Promise<unknown>((resolveWorker, reject) => {
    const worker = new Worker('/worker.js', { type: 'module' });
    const timeout = setTimeout(() => {
      worker.terminate();
      reject(new Error('Module worker timed out.'));
    }, 5000);
    worker.onmessage = event => {
      clearTimeout(timeout);
      worker.terminate();
      resolveWorker(event.data);
    };
    worker.onerror = event => {
      clearTimeout(timeout);
      worker.terminate();
      reject(new Error(event.message));
    };
  });
  expect(workerResult === 49, 'Module workers load imports and fetch native content');
  if (metadata.host.name === 'exo-cef') {
    const readWorker = (send: (port: MessagePort) => void): Promise<number> =>
      new Promise((resolveWorker, reject) => {
        const channel = new MessageChannel();
        const timeout = setTimeout(() => {
          channel.port1.close();
          reject(new Error('Worker resource read timed out.'));
        }, 5000);
        channel.port1.onmessage = event => {
          clearTimeout(timeout);
          channel.port1.close();
          resolveWorker(event.data);
        };
        send(channel.port2);
      });
    const shared = new SharedWorker('/shared-worker.js', { type: 'module' });
    try {
      expect(
        (await readWorker(port => shared.port.postMessage(null, [port]))) === 49,
        'Shared workers fetch ranges through the persistent request context',
      );
    } finally {
      shared.port.close();
    }
    const workerScript = await fetch('/service-worker.js');
    expect(
      workerScript.ok && workerScript.headers.get('Content-Type')?.startsWith('text/javascript') === true,
      'The installed origin serves the service worker module as JavaScript',
    );
    const registration = await navigator.serviceWorker.register('/service-worker.js').catch(error => {
      if (!(error instanceof TypeError) || !error.message.includes('An unknown error occurred when fetching the script')) throw error;
      // CEF can send the registration fetch directly to Chromium's network loader.
      partial.serviceWorker = { status: 'registration-unavailable', message: error.message };
      return null;
    });
    if (registration) {
      try {
        const deadline = Date.now() + 5000;
        while (registration.active?.state !== 'activated' && Date.now() < deadline) {
          await new Promise(resolveActivation => setTimeout(resolveActivation, 25));
        }
        const active = registration.active;
        if (!active) throw new Error('CEF service worker did not activate.');
        expect(
          (await readWorker(port => active.postMessage(null, [port]))) === 49,
          'Service workers fetch ranges without a browser-frame request',
        );
        partial.serviceWorker = { status: 'passed' };
      } finally {
        await registration.unregister();
      }
    }
  }
  const wasmResponse = await fetch('/answer.wasm');
  expect(wasmResponse.headers.get('Content-Type') === 'application/wasm', 'WASM MIME type is correct');
  const wasm = await WebAssembly.instantiateStreaming(wasmResponse);
  const answer = wasm.instance.exports.answer;
  expect(typeof answer === 'function' && answer() === 42, 'Streaming WASM instantiation succeeds');
  const audio = new OfflineAudioContext(1, 128, 48000);
  await audio.audioWorklet.addModule('/worklet.js');
  new AudioWorkletNode(audio, 'exo-smoke').connect(audio.destination);
  expect((await audio.startRendering()).length === 128, 'AudioWorklet modules execute in an offline context');
  expect((await crypto.subtle.digest('SHA-256', new Uint8Array([1, 2, 3]))).byteLength === 32, 'Web Crypto remains available');
  expect(
    (await control('window.fullscreen', true)).ok && (await control('window.fullscreen', false)).ok,
    'Native borderless fullscreen controls complete',
  );
  expect(
    (await fetch('/__exo/control', { method: 'POST', body: '{"action":"quit"}' })).status === 415,
    'Controls reject simple cross-origin-compatible body types',
  );

  const cancel = async (id: string): Promise<{ requested: boolean }> => {
    const response = await fetch('/__exo/cancel', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Exo-Request-Id': id },
      body: '{}',
    });
    if (!response.ok) throw new Error(`Cancellation endpoint failed: ${response.status}`);
    const value = (await response.json()) as { ok: boolean; requested: boolean };
    if (!value.ok || typeof value.requested !== 'boolean') throw new Error('Cancellation acknowledgement has an invalid shape.');
    return value;
  };
  expect(!(await cancel(crypto.randomUUID())).requested, 'Unknown cancellation never fabricates an active request');
  const cancellationObservations: {
    requested: boolean;
    bodyCompleted: boolean;
    expectedBytes: number;
    receivedBytes?: number;
    responseStatus?: number;
    error?: string;
    fullRequestedRangeReceived: boolean;
  }[] = [];
  partial.cancellationObservations = cancellationObservations;
  for (let attempt = 0; attempt < 4; attempt++) {
    const id = crypto.randomUUID();
    const body: Promise<{ bodyCompleted: boolean; receivedBytes?: number; responseStatus?: number; error?: string }> = fetch(
      '/__exo/fs/content/large.bin',
      { headers: { Range: 'bytes=0-16777215', 'X-Exo-Request-Id': id } },
    )
      .then(async response => {
        const bytes = await response.arrayBuffer();
        return { bodyCompleted: response.ok, receivedBytes: bytes.byteLength, responseStatus: response.status };
      })
      .catch(error => ({ bodyCompleted: false, error: String(error) }));
    const cancelled = await cancel(id);
    const observed = await body;
    cancellationObservations.push({
      requested: cancelled.requested,
      ...observed,
      expectedBytes: 16777216,
      fullRequestedRangeReceived: observed.bodyCompleted && observed.receivedBytes === 16777216,
    });
  }
  checks.push('Native cancellation requests have explicit observable acknowledgements');
  if (metadata.host.name === 'exo-cef') {
    expect(
      cancellationObservations.some(value => value.requested && !value.fullRequestedRangeReceived),
      'CEF cancels an active binary read before the full range reaches the page',
    );
  }

  const nativeReadElapsedMs: number[] = [];
  partial.nativeReadElapsedMs = nativeReadElapsedMs;
  for (let index = 0; index < 100; index++) {
    const offset = (index % 64) * 4096;
    const started = performance.now();
    const response = await fetch('/__exo/fs/content/data.bin', { headers: { Range: `bytes=${offset}-${offset + 4095}` } });
    const bytes = new Uint8Array(await response.arrayBuffer());
    const elapsed = performance.now() - started;
    if (response.status !== 206 || bytes.length !== 4096 || bytes[0] !== offset % 251)
      throw new Error('A timed native read returned mismatched data.');
    nativeReadElapsedMs.push(elapsed);
  }
  expect(nativeReadElapsedMs.length === 100, 'One hundred complete native range-read samples retain matched payload validation');
  return {
    round,
    expectedProfile,
    checks,
    metadata,
    metadataElapsedMs,
    cancellationObservations,
    serviceWorker: partial.serviceWorker,
    activeCancellationObserved: cancellationObservations.some(value => value.requested),
    incompleteCancelledReadsObserved: cancellationObservations.filter(value => value.requested && !value.fullRequestedRangeReceived).length,
    nativeReadElapsedMs,
    nativeReadBoundary: 'performance.now before fetch through complete arrayBuffer materialization; 4096 bytes; sequential; warm OS cache',
    entryReadyAtMs: page.__exoSmokeModule?.readyAt,
    navigationTimeOrigin: performance.timeOrigin,
    secureContext: isSecureContext,
    crossOriginIsolated,
    webgpuApiPresent: 'gpu' in navigator,
    devicePixelRatio,
    userAgent: navigator.userAgent,
    audioQualification: 'offline AudioWorklet processing only',
    physicalGpuQualification: false,
  };
}

async function main(): Promise<void> {
  if (process.platform !== 'win32') throw new Error('This harness executes the actual Windows host and must run on Windows.');
  const executable = argument('--host');
  const cef = process.argv.includes('--cef');
  const runtime = cef ? resolve(executable, '..') : argument('--runtime');
  const output = argument('--output');
  const runtimeRelative = relative(output, runtime);
  if (!cef && (!runtimeRelative || isAbsolute(runtimeRelative) || runtimeRelative.split(sep).includes('..'))) {
    throw new Error('Place the acquired Fixed Runtime inside the smoke output directory, for example OUTPUT/runtime.');
  }
  await access(executable);
  await access(join(runtime, cef ? 'libcef.dll' : 'msedgewebview2.exe'));
  await mkdir(output, { recursive: true });
  const game = join(output, 'game');
  await mkdir(game);
  await writeFile(
    join(game, 'index.html'),
    '<!doctype html><meta charset="utf-8"><title>ExoJS native host smoke</title><h1>ExoJS native host smoke</h1><p>Local modules, storage and browser integration.</p><script type="module" src="/entry.js"></script>',
  );
  await writeFile(join(game, 'helper.js'), 'export const answer = 42;');
  await writeFile(join(game, 'dynamic.js'), 'export const loaded = true;');
  await writeFile(
    join(game, 'entry.js'),
    'import { answer } from "./helper.js"; const { loaded } = await import("./dynamic.js"); globalThis.__exoSmokeModule = { answer: loaded ? answer : -1, readyAt: performance.now() };',
  );
  await writeFile(
    join(game, 'worker.js'),
    'import { answer } from "./helper.js"; const response = await fetch("/data.bin", {headers: {Range: "bytes=7-7"}}); postMessage(answer + new Uint8Array(await response.arrayBuffer())[0]);',
  );
  const workerRead =
    'fetch("/data.bin", {headers: {Range: "bytes=7-7"}}).then(async response => response.status === 206 ? 42 + new Uint8Array(await response.arrayBuffer())[0] : -1)';
  await writeFile(
    join(game, 'shared-worker.js'),
    'onconnect = event => { event.ports[0].onmessage = message => { void (' +
      workerRead +
      ').then(value => message.ports[0].postMessage(value)); }; };',
  );
  await writeFile(
    join(game, 'service-worker.js'),
    'self.addEventListener("install", event => event.waitUntil(self.skipWaiting())); self.addEventListener("message", event => event.waitUntil((' +
      workerRead +
      ').then(value => event.ports[0].postMessage(value))));',
  );
  await writeFile(
    join(game, 'worklet.js'),
    'class Probe extends AudioWorkletProcessor { process() { return false; } } registerProcessor("exo-smoke", Probe);',
  );
  await writeFile(
    join(game, 'data.bin'),
    Uint8Array.from({ length: 262144 }, (_, index) => index % 251),
  );
  await writeFile(join(game, 'content.exopack'), Uint8Array.from([69, 88, 79, 80, 65, 67, 75, 0, 1, 2, 3, 4, 5, 6, 7, 8]));
  await writeFile(
    join(game, 'answer.wasm'),
    new Uint8Array([
      0, 97, 115, 109, 1, 0, 0, 0, 1, 5, 1, 96, 0, 1, 127, 3, 2, 1, 0, 7, 10, 1, 6, 97, 110, 115, 119, 101, 114, 0, 0, 10, 6, 1, 4, 0, 65,
      42, 11,
    ]),
  );
  const largePath = join(game, 'large.bin');
  await writeFile(largePath, new Uint8Array());
  execFileSync('fsutil.exe', ['sparse', 'setflag', largePath], { stdio: 'pipe' });
  const large = await open(largePath, 'r+');
  try {
    await large.truncate(5368709125);
    await large.write(Buffer.from('LARGE'), 0, 5, 5368709120);
  } finally {
    await large.close();
  }
  const id = `org.exojs.smoke-${randomUUID()}`;
  const manifest = join(output, 'application.json');
  await writeFile(
    manifest,
    JSON.stringify(
      {
        formatVersion: 1,
        id,
        name: 'ExoJS native smoke',
        version: '0.1.0',
        entry: 'index.html',
        content: 'game',
        profile: 'debug',
        runtime: cef
          ? { distribution: 'cef', rendering: 'auto' }
          : { distribution: 'fixed', path: runtimeRelative.split(sep).join('/'), rendering: 'auto' },
        capabilities: { files: { saves: true }, window: { fullscreen: true } },
        window: { width: 800, height: 600, minWidth: 320, minHeight: 240 },
        crossOriginIsolation: true,
      },
      null,
      2,
    ),
  );
  const runs: HostRun[] = [];
  const evidence: Record<string, unknown> = {
    schemaVersion: 1,
    qualification: 'Windows hosted native integration; no physical GPU or display qualification',
    status: 'failed',
    sourceCommit: execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim(),
    platform: process.platform,
    architecture: process.arch,
    nodeVersion: process.version,
    applicationId: id,
    executable,
    runtime,
    argv: ['--app', manifest, '--debug-port', '<allocated loopback port>', '--log-file', '<cycle log>'],
    cycles: [],
  };
  const launchProcess = (label: string, arguments_: string[]): HostRun => {
    const log = join(output, `${label}-host.jsonl`);
    const started = performance.now();
    const child = spawn(executable, [...arguments_, '--log-file', log], {
      windowsHide: false,
      stdio: ['ignore', 'pipe', 'pipe'],
      cwd: output,
    });
    const run: HostRun = { child, log, started, forcedCleanup: false };
    child.once('error', error => {
      run.error = String(error);
    });
    const stream = createWriteStream(join(output, `${label}-process.log`));
    child.stdout?.pipe(stream, { end: false });
    child.stderr?.pipe(stream, { end: false });
    child.once('close', () => stream.end());
    runs.push(run);
    return run;
  };
  const launch = async (label: string): Promise<{ run: HostRun; port: number }> => {
    const port = await freePort();
    return { run: launchProcess(label, ['--app', manifest, '--debug-port', String(port)]), port };
  };
  try {
    for (let round = 1; round <= 2; round++) {
      const { run, port } = await launch(`cycle-${round}`);
      const cdp = await connectHost(run, port);
      run.cdp = cdp;
      const pageConnectedElapsedMs = performance.now() - run.started;
      await cdp.request('Runtime.enable');
      await cdp.request('Log.enable');
      await waitForDocument(run, cdp);
      const documentReadyElapsedMs = performance.now() - run.started;
      const viewportBeforeResize = await cdp.evaluate<{ width: number; height: number; dpr: number }>(
        '({ width: innerWidth, height: innerHeight, dpr: devicePixelRatio })',
      );
      const nativeWindowResize = JSON.parse(
        execFileSync(
          'pwsh',
          [
            '-NoProfile',
            '-File',
            fileURLToPath(new URL('./resize-window.ps1', import.meta.url)),
            '-TargetProcessId',
            String(run.child.pid),
            '-ClientWidth',
            String(Math.round(640 * viewportBeforeResize.dpr)),
            '-ClientHeight',
            String(Math.round(480 * viewportBeforeResize.dpr)),
          ],
          { encoding: 'utf8', windowsHide: true, timeout: 15000 },
        ),
      ) as Record<string, unknown>;
      const resizeDeadline = Date.now() + 5000;
      let resizedViewport = await cdp.evaluate<{ width: number; height: number; dpr: number }>(
        '({ width: innerWidth, height: innerHeight, dpr: devicePixelRatio })',
      );
      while ((resizedViewport.width !== 640 || resizedViewport.height !== 480) && Date.now() < resizeDeadline) {
        await delay(50);
        resizedViewport = await cdp.evaluate<{ width: number; height: number; dpr: number }>(
          '({ width: innerWidth, height: innerHeight, dpr: devicePixelRatio })',
        );
      }
      if (resizedViewport.width !== 640 || resizedViewport.height !== 480)
        throw new Error('Native window sizing did not produce the requested browser viewport.');
      const result = await cdp.evaluate<Record<string, unknown>>(`(${exercisePage.toString()})(${round})`);
      const cycle: Record<string, unknown> = {
        ...result,
        status: 'renderer-checks-passed',
        hostPid: run.child.pid,
        pageConnectedElapsedMs,
        documentReadyElapsedMs,
        viewportBeforeResize,
        nativeWindowResize,
        resizedViewport,
        startupBoundary: 'Node spawn invocation to first CDP connection for the packaged page; distinct from visible presentation',
      };
      (evidence.cycles as unknown[]).push(cycle);
      const screenshot = await cdp.request('Page.captureScreenshot', { format: 'png' });
      if (typeof screenshot.data !== 'string') throw new Error('The native page did not produce its evidence screenshot.');
      await writeFile(join(output, `cycle-${round}.png`), Buffer.from(screenshot.data, 'base64'));
      if (round === 1) {
        const duplicate = (await launch('duplicate-instance')).run;
        await waitForExit(duplicate, 5000);
        if (duplicate.error || duplicate.child.exitCode !== 70)
          throw new Error('A duplicate application identity was not rejected explicitly.');
        evidence.duplicateIdentityExitCode = duplicate.child.exitCode;
      }
      await cdp.request('Page.navigate', { url: 'https://example.invalid/' }).catch(() => undefined);
      await delay(100);
      if ((await cdp.evaluate<string>('location.origin')) !== 'https://app.exo.invalid')
        throw new Error('Remote navigation escaped the trusted application origin.');
      await cdp
        .evaluate(
          `fetch('/__exo/control', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{"action":"quit"}' }).then(response => response.status)`,
        )
        .catch(() => undefined);
      await waitForExit(run, 15000);
      if (run.error || run.child.exitCode !== 0)
        throw new Error(`Native shutdown did not finish cleanly: ${run.error ?? run.child.exitCode ?? 'timeout'}`);
      const log = (await readFile(run.log, 'utf8'))
        .trim()
        .split(/\r?\n/u)
        .map(line => JSON.parse(line) as Record<string, unknown>);
      const exit = [...log].reverse().find(value => value.event === 'host.exit');
      if (!exit || (cef ? exit.cefShutdownReturned : exit.browserExitObserved) !== true || exit.pendingRequests !== 0)
        throw new Error('Native shutdown lacks observed browser exit or retains pending requests.');
      if (!log.some(value => value.event === 'navigation.denied'))
        throw new Error('Remote navigation denial was not recorded by the host.');
      Object.assign(cycle, {
        status: 'passed',
        hostLog: log,
        exitCode: run.child.exitCode,
        browserDiagnostics: cdp.events,
      });
      cdp.close();
    }

    if (cef) {
      const early = launchProcess('early-close', ['--app', manifest, '--exit-after-ms', '1']);
      await waitForExit(early, 15000);
      const events = (await readFile(early.log, 'utf8'))
        .trim()
        .split(/\r?\n/u)
        .map(line => JSON.parse(line));
      evidence.earlyClose = { exitCode: early.child.exitCode, events };
      if (
        early.error ||
        early.child.exitCode !== 0 ||
        !events.some(event => event.event === 'host.shutdown-requested') ||
        events.at(-1)?.cefShutdownReturned !== true ||
        events.at(-1)?.pendingRequests !== 0
      ) {
        throw new Error('CEF closed during startup without completing owned browser teardown.');
      }
    }

    // The release application executes the same browser checks itself and
    // persists its report through the declared saves capability. No debugger,
    // development URL or profile override participates in this launch.
    const releaseManifest = join(output, 'release-application.json');
    const releaseConfiguration = JSON.parse(await readFile(manifest, 'utf8')) as Record<string, unknown>;
    releaseConfiguration.profile = 'release';
    releaseConfiguration.entry = 'release.html';
    await writeFile(releaseManifest, JSON.stringify(releaseConfiguration, null, 2));
    await writeFile(
      join(game, 'release.html'),
      '<!doctype html><meta charset="utf-8"><title>ExoJS release application smoke</title><h1>ExoJS release application smoke</h1><p>Installed local content with production runtime policy.</p><script type="module" src="/release-entry.js"></script>',
    );
    const releaseEntry = `
const report = { schemaVersion: 1, status: 'failed', execution: 'installed local content; no development server or debugger' };
try {
  await import('./entry.js');
  Object.assign(report, await (${exercisePage.toString()})(3, 'release'));
  report.status = 'passed';
} catch (error) {
  report.error = error instanceof Error ? error.stack : String(error);
  report.partial = globalThis.__exoSmokeEvidence;
}
const json = JSON.stringify(report);
if (new TextEncoder().encode(json).byteLength > 65536) throw new Error('Release report exceeds its bounded output size.');
const stored = await fetch('/__exo/fs/saves/probe/release-report.json', {
  method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: json
});
if (!stored.ok) throw new Error('Cannot persist release report: ' + stored.status);
document.querySelector('p').textContent = 'Release self-report: ' + report.status;
await fetch('/__exo/control', {
  method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{"action":"quit"}'
});
`;
    await writeFile(join(game, 'release-entry.js'), releaseEntry);
    const localAppData = process.env.LOCALAPPDATA;
    if (!localAppData) throw new Error('The Windows qualification account has no LocalAppData directory.');
    const persistedReport = join(localAppData, 'ExoJS', id, 'saves', 'probe', 'release-report.json');
    const releaseArguments = ['--app', releaseManifest];
    const release = launchProcess('release', releaseArguments);
    const releaseEvidence: Record<string, unknown> = {
      arguments: [...releaseArguments, '--log-file', release.log],
      hostPid: release.child.pid,
      debuggerAttached: false,
      networkIsolationApplied: false,
      persistedReport,
    };
    evidence.release = releaseEvidence;
    await waitForExit(release, 60000);
    releaseEvidence.elapsedToExitMs = performance.now() - release.started;
    releaseEvidence.exitCode = release.child.exitCode;
    let report: { status?: string; expectedProfile?: string; metadata?: { profile?: string } } | undefined;
    try {
      const reportInfo = await stat(persistedReport);
      if (!reportInfo.isFile() || reportInfo.size > 65536)
        throw new Error('Release application report is missing or exceeds its size limit.');
      const reportText = await readFile(persistedReport, 'utf8');
      await writeFile(join(output, 'release-report.json'), reportText);
      report = JSON.parse(reportText) as typeof report;
      releaseEvidence.report = report;
    } catch (error) {
      releaseEvidence.reportReadError = String(error);
    }
    if (release.error || release.child.exitCode !== 0)
      throw new Error(`Release application did not exit cleanly: ${release.error ?? release.child.exitCode ?? 'timeout'}`);
    if (report?.status !== 'passed' || report.expectedProfile !== 'release' || report.metadata?.profile !== 'release')
      throw new Error('The installed release application did not report successful production-profile checks.');
    const releaseLog = (await readFile(release.log, 'utf8'))
      .trim()
      .split(/\r?\n/u)
      .map(line => JSON.parse(line) as Record<string, unknown>);
    releaseEvidence.hostLog = releaseLog;
    const releaseStart = releaseLog.find(value => value.event === 'host.start');
    const releaseExit = [...releaseLog].reverse().find(value => value.event === 'host.exit');
    if (
      releaseStart?.profile !== 'release' ||
      releaseStart.debugPort !== 0 ||
      releaseStart.gpuDiagnostics !== false ||
      (cef ? releaseExit?.cefShutdownReturned : releaseExit?.browserExitObserved) !== true ||
      releaseExit?.pendingRequests !== 0
    )
      throw new Error('Release launch or browser shutdown lacks the required native policy evidence.');
    evidence.status = 'passed';
  } catch (error) {
    evidence.error = error instanceof Error ? error.stack : String(error);
    const active = [...runs].reverse().find(run => run.cdp && run.child.exitCode === null);
    if (active?.cdp) {
      evidence.partialPageEvidence = await active.cdp.evaluate('globalThis.__exoSmokeEvidence', 2000).catch(() => undefined);
      evidence.browserDiagnostics = active.cdp.events;
    }
    throw error;
  } finally {
    for (const run of runs) {
      run.cdp?.close();
      if (!run.error && run.child.exitCode === null && run.child.signalCode === null && run.child.pid !== undefined) {
        run.forcedCleanup = true;
        try {
          execFileSync('taskkill.exe', ['/PID', String(run.child.pid), '/T', '/F'], { stdio: 'pipe', timeout: 5000 });
        } catch {
          /* Preserve the original failure and explicitly report incomplete cleanup. */
        }
        await waitForExit(run, 2000);
      }
    }
    evidence.cleanup = runs.map(run => ({ pid: run.child.pid, exitCode: run.child.exitCode, error: run.error, forced: run.forcedCleanup }));
    await writeFile(join(output, 'results.json'), `${JSON.stringify(evidence, null, 2)}\n`);
    console.log(JSON.stringify({ status: evidence.status, results: join(output, 'results.json'), physicalGpuQualified: false }));
  }
}

await main();
