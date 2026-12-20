/** CPU/transfer measurements in real Node workers; no browser, GPU or physical-device qualification. */
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { arch, cpus, platform, release } from 'node:os';
import { dirname, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import { Worker as NodeWorker } from 'node:worker_threads';

import { build } from 'esbuild';

import type { BasisKtx2Runtime } from '../../src/assets/factories/BasisKtx2Runtime.ts';
import type { Ktx2Descriptor } from '../../src/assets/factories/ktx2Descriptor.ts';
import { nodeBasisWorkerUrl } from './native-basis-node-build.ts';

interface Fixture {
  readonly file: string;
  readonly width: number;
  readonly height: number;
  readonly mode: string;
  readonly sha256: string;
  readonly alpha: boolean;
}

interface Input {
  readonly fixture: Fixture;
  readonly bytes: Uint8Array<ArrayBuffer>;
  readonly descriptor: Ktx2Descriptor;
}

interface Measurement {
  readonly receivedAt?: number;
  readonly completedAt: number;
  readonly memory?: NodeJS.MemoryUsage;
  readonly checkpointPosts?: number;
}

interface Reply {
  readonly kind: string;
  readonly id?: number;
  readonly buffer?: ArrayBuffer;
  readonly levels?: readonly Uint8Array[];
  readonly measurement?: Measurement;
}

interface Receipt {
  readonly kind: string;
  readonly id?: number;
  readonly arrivedAt: number;
  readonly outputBytes: number;
  readonly measurement?: Measurement;
}

const clock = (): number => performance.timeOrigin + performance.now();
const hash = (bytes: Uint8Array): string => createHash('sha256').update(bytes).digest('hex');

const levelHash = (levels: readonly Uint8Array[]): string => {
  const digest = createHash('sha256');

  for (const level of levels) {
    digest.update(String(level.byteLength));
    digest.update(level);
  }

  return digest.digest('hex');
};

class WorkerClient {
  public onmessage: ((event: MessageEvent) => void) | null = null;
  public onerror: ((event: ErrorEvent) => void) | null = null;
  public onmessageerror: (() => void) | null = null;
  public readonly receipts: Receipt[] = [];
  public readonly sent = new Map<number, { at: number; postMessageMs: number }>();
  public readonly thread: NodeWorker;
  public stopped: Promise<number> | undefined;
  public lastRequestId = 0;
  public captureNextMemory = false;
  private readonly _listeners = new Set<(receipt: Receipt) => void>();

  public constructor(bootstrap: string, entry: string, observeCheckpoints: boolean) {
    this.thread = new NodeWorker(bootstrap, {
      execArgv: [],
      workerData: {
        entry: pathToFileURL(entry).href,
        wasmPath: resolve('src/assets/factories/basis/basis_transcoder.wasm'),
        observeCheckpoints,
      },
    });
    this.thread.on('message', (data: Reply) => {
      const receipt: Receipt = {
        kind: data.kind,
        id: data.id,
        arrivedAt: clock(),
        outputBytes: data.buffer?.byteLength ?? data.levels?.reduce((sum, level) => sum + level.byteLength, 0) ?? 0,
        measurement: data.measurement,
      };
      this.receipts.push(receipt);
      this.onmessage?.({ data } as MessageEvent);

      for (const listener of this._listeners) {
        listener(receipt);
      }
    });
    this.thread.on('error', (error: Error) => this.onerror?.({ message: error.message, preventDefault: () => undefined } as ErrorEvent));
    this.thread.on('messageerror', () => this.onmessageerror?.());
  }

  public postMessage(
    data: { readonly kind: string; readonly id?: number; readonly buffer?: ArrayBuffer },
    transfer: ArrayBuffer[] = [],
  ): void {
    const at = clock();
    const started = performance.now();
    this.thread.postMessage(this.captureNextMemory && data.kind === 'transcode' ? { ...data, captureMemory: true } : data, transfer);
    const postMessageMs = performance.now() - started;

    if (data.id !== undefined && (data.kind === 'transcode' || data.kind === 'echo')) {
      this.sent.set(data.id, { at, postMessageMs });
    }

    if (data.kind === 'transcode' && data.id !== undefined) {
      this.lastRequestId = data.id;
      this.captureNextMemory = false;
    }

    if (transfer.some(buffer => buffer.byteLength !== 0)) {
      throw new Error('Node transfer failed to detach a dispatched buffer.');
    }
  }

  public terminate(): void {
    this.stopped ??= this.thread.terminate();
  }

  public async wait(kinds: readonly string[], id?: number): Promise<Receipt> {
    const matches = (receipt: Receipt): boolean => kinds.includes(receipt.kind) && (id === undefined || receipt.id === id);
    const existing = this.receipts.find(matches);

    if (existing !== undefined) {
      return existing;
    }

    return new Promise((resolveReceipt, reject) => {
      const timer = setTimeout(() => {
        this._listeners.delete(listener);
        reject(new Error(`Worker did not send ${kinds.join('/')} for request ${id ?? ''}.`));
      }, 120000);

      const listener = (receipt: Receipt): void => {
        if (matches(receipt)) {
          clearTimeout(timer);
          this._listeners.delete(listener);
          resolveReceipt(receipt);
        }
      };

      timer.unref();
      this._listeners.add(listener);
    });
  }

  public phases(receipt: Receipt) {
    const sent = receipt.id === undefined ? undefined : this.sent.get(receipt.id);
    const worker = receipt.measurement;

    return {
      postMessageMs: sent?.postMessageMs,
      dispatchToWorkerMs: sent === undefined || worker?.receivedAt === undefined ? undefined : worker.receivedAt - sent.at,
      workerUntilReplyMs: worker?.receivedAt === undefined ? undefined : worker.completedAt - worker.receivedAt,
      returnDeliveryMs: worker === undefined ? undefined : receipt.arrivedAt - worker.completedAt,
      outputBytes: receipt.outputBytes,
    };
  }
}

const { values } = parseArgs({
  options: {
    inputs: { type: 'string', default: 'test/fixtures/basis-native/corpus' },
    files: { type: 'string', default: '' },
    targets: { type: 'string', default: '6,13' },
    output: { type: 'string', default: '.workspace/native-basis-worker-performance.json' },
    repetitions: { type: 'string', default: '5' },
    warmups: { type: 'string', default: '2' },
    queue: { type: 'string', default: '8' },
    'verify-only': { type: 'boolean', default: false },
    'cancellation-only': { type: 'boolean', default: false },
  },
});
const repetitions = Number(values.repetitions);
const warmups = Number(values.warmups);
const queueCount = Number(values.queue);
const targets = values.targets.split(',').map(Number);

if (
  !Number.isInteger(repetitions) ||
  repetitions < 3 ||
  repetitions > 31 ||
  !Number.isInteger(warmups) ||
  warmups < 0 ||
  warmups > 8 ||
  !Number.isInteger(queueCount) ||
  queueCount < 1 ||
  queueCount > 8 ||
  targets.some(target => ![0, 1, 2, 3, 6, 10, 13].includes(target))
) {
  throw new Error('Use 3..31 repetitions, 0..8 warmups, 1..8 queued textures and supported Basis targets.');
}

const directory = resolve('.workspace/native-basis-worker-harness');
mkdirSync(directory, { recursive: true });
const buildOptions = {
  bundle: true,
  platform: 'node' as const,
  format: 'esm' as const,
  target: 'node24',
  minify: true,
  conditions: ['@codexo/exojs-source'],
  define: { __DEV__: 'false' },
};
const entries = {
  native: resolve(directory, 'native.mjs'),
  reference: resolve(directory, 'reference.mjs'),
};
const bootstrap = resolve(directory, 'bootstrap.mjs');
const parentEntry = resolve(directory, 'parent.mjs');
await Promise.all([
  build({ ...buildOptions, entryPoints: ['src/assets/factories/basis/native/ktx2Native.worker.ts'], outfile: entries.native }),
  build({ ...buildOptions, entryPoints: ['src/assets/factories/basis/ktx2.worker.ts'], outfile: entries.reference }),
  build({ ...buildOptions, entryPoints: ['scripts/qualification/native-basis-node-worker.ts'], outfile: bootstrap }),
  build({
    ...buildOptions,
    plugins: [nodeBasisWorkerUrl],
    stdin: {
      contents:
        "export { BasisKtx2Runtime } from '#assets/factories/BasisKtx2Runtime'; export { parseKtx2Descriptor } from '#assets/factories/ktx2Descriptor';",
      resolveDir: process.cwd(),
      sourcefile: 'basis-worker-parent.ts',
    },
    outfile: parentEntry,
  }),
]);
const parent = (await import(pathToFileURL(parentEntry).href)) as {
  readonly BasisKtx2Runtime: new (createWorker: () => Worker) => BasisKtx2Runtime;
  readonly parseKtx2Descriptor: (buffer: ArrayBuffer, source: string) => Ktx2Descriptor;
};
const inputDirectory = resolve(values.inputs);
const manifest = JSON.parse(readFileSync(resolve(inputDirectory, 'manifest.json'), 'utf8')) as { fixtures: Fixture[] };
const selected = values.files === '' ? undefined : new Set(values.files.split(','));
const inputs: Input[] = manifest.fixtures
  .filter(fixture => selected === undefined || selected.has(fixture.file))
  .map(fixture => {
    const bytes = Uint8Array.from(readFileSync(resolve(inputDirectory, fixture.file)));

    if (hash(bytes) !== fixture.sha256) {
      throw new Error(`Fixture hash mismatch: ${fixture.file}.`);
    }

    return { fixture, bytes, descriptor: parent.parseKtx2Descriptor(bytes.buffer, fixture.file) };
  });

if (inputs.length === 0 || (selected !== undefined && inputs.length !== selected.size)) {
  throw new Error('Every requested input must exist in the fixture manifest.');
}

if (!inputs.some(input => targets.some(target => !input.fixture.alpha || (target !== 0 && target !== 2)))) {
  throw new Error('No requested source/target pair can retain the authored alpha.');
}

type Implementation = keyof typeof entries;
const implementations: readonly Implementation[] = ['native', 'reference'];

const startSession = (implementation: Implementation) => {
  const client = new WorkerClient(bootstrap, entries[implementation], values['cancellation-only']);
  const runtime = new parent.BasisKtx2Runtime(() => client as unknown as Worker);

  return {
    client,
    runtime,
    async close(): Promise<void> {
      runtime.destroy();
      client.terminate();
      await client.stopped;
    },
  };
};

type Session = ReturnType<typeof startSession>;
const send = (session: Session, input: Input, target: number, signal?: AbortSignal): Promise<readonly Uint8Array[]> =>
  session.runtime.transcode(input.bytes.buffer, input.descriptor, { id: target }, signal);

const timed = async <T>(action: () => Promise<T>) => {
  let maxGapMs = 0;
  let timerSamples = 0;
  let last = performance.now();
  const timer = setInterval(() => {
    const now = performance.now();
    maxGapMs = Math.max(maxGapMs, now - last);
    timerSamples++;
    last = now;
  }, 1);
  const started = performance.now();

  try {
    const pending = action();
    const synchronousSubmitMs = performance.now() - started;
    const result = await pending;
    const ended = performance.now();
    maxGapMs = Math.max(maxGapMs, ended - last);

    return {
      result,
      timing: {
        startedAtMs: performance.timeOrigin + started,
        endedAtMs: performance.timeOrigin + ended,
        totalMs: ended - started,
        synchronousSubmitMs,
        maxMainThreadTimerGapMs: maxGapMs,
        mainThreadTimerSamples: timerSamples,
      },
    };
  } finally {
    clearInterval(timer);
  }
};

const cold: Array<Record<string, unknown>> = [];
const warm: Array<Record<string, unknown>> = [];
const queued: Array<Record<string, unknown>> = [];
const transfers: Array<Record<string, unknown>> = [];
const cancellation: Array<Record<string, unknown>> = [];
const memory: Array<Record<string, unknown>> = [];
const output = resolve(values.output);
mkdirSync(dirname(output), { recursive: true });
const report = {
  schema: 1,
  status: 'in-progress',
  createdAt: new Date().toISOString(),
  completedAt: null as string | null,
  failure: null as string | null,
  provenance: {
    commit: execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim(),
    dirty: execFileSync('git', ['status', '--porcelain'], { encoding: 'utf8' }).trim().length > 0,
    node: process.version,
    v8: process.versions.v8,
    platform: platform(),
    release: release(),
    arch: arch(),
    cpu: cpus()[0]?.model,
    logicalCpus: cpus().length,
    workerSha256: Object.fromEntries(Object.entries(entries).map(([name, path]) => [name, hash(readFileSync(path))])),
    runnerSha256: hash(readFileSync('scripts/qualification/native-basis-worker-performance.ts')),
    bridgeSourceSha256: hash(readFileSync('scripts/qualification/native-basis-node-worker.ts')),
    parentBundleSha256: hash(readFileSync(parentEntry)),
    fixtureManifestSha256: hash(readFileSync(resolve(inputDirectory, 'manifest.json'))),
    bootstrapSha256: hash(readFileSync(bootstrap)),
    referenceWasmSha256: hash(readFileSync('src/assets/factories/basis/basis_transcoder.wasm')),
    inputs: inputs.map(input => input.fixture),
  },
  method: {
    scope: 'Real Node worker_threads with the unmodified browser worker sources behind a Node file/port bridge. No browser or GPU.',
    repetitions,
    warmups,
    queueCount,
    targets,
    cancellationOnly: values['cancellation-only'],
    correctness: 'Every warm source/target output is hashed against the independent reference worker before and after timing.',
    cold: 'Fresh worker threads and module/WASM instantiation for every sample. OS filesystem caches are not cleared.',
    scheduling:
      'Worker-until-reply timestamps include native batch yields and instrumentation. They precede reference KTX2File close/delete. Reference WASM yields between complete mips.',
    transfer: 'Synthetic filled ArrayBuffers; copy time and transferable round trip are measured separately.',
    mainThread: 'Observed gaps of a nominal 1 ms Node interval, including scheduler noise and synchronous source copying.',
    memory:
      'Separate untimed snapshots immediately before posting the result, before reference KTX2File close/delete, not peak memory. RSS is process-wide; other counters are worker-local.',
  },
  cold,
  warm,
  queued,
  transfers,
  cancellation,
  memory,
};
const save = (): void => writeFileSync(output, `${JSON.stringify(report, null, 2)}\n`);
const first = inputs[0]!;

const runQualification = async (): Promise<void> => {
  if (!values['verify-only']) {
    save();
  }

  if (!values['verify-only'] && !values['cancellation-only']) {
    for (let repetition = 0; repetition < repetitions; repetition++) {
      for (const implementation of repetition % 2 === 0 ? implementations : [...implementations].reverse()) {
        const startedAt = clock();
        let session: Session | undefined;

        try {
          const run = await timed(() => {
            session = startSession(implementation);

            return send(session, first, 13);
          });

          if (session === undefined) {
            throw new Error('Cold worker session was not created.');
          }

          const ready = await session.client.wait(['ready']);
          const result = await session.client.wait(['result'], session.client.lastRequestId);
          cold.push({
            implementation,
            repetition,
            file: first.fixture.file,
            target: 13,
            initializationMs: ready.arrivedAt - startedAt,
            firstTextureFromWorkerCreationMs: result.arrivedAt - startedAt,
            ...run.timing,
            ...session.client.phases(result),
            outputSha256: levelHash(run.result),
          });
        } finally {
          await session?.close();
        }
      }
    }

    if (new Set(cold.map(sample => sample['outputSha256'])).size !== 1) {
      throw new Error('Fresh-worker output hashes disagree.');
    }

    save();
  }

  const sessions = { native: startSession('native'), reference: startSession('reference') };
  const expectedHashes = new Map<string, string>();

  try {
    for (const input of inputs) {
      for (const target of targets) {
        if (input.fixture.alpha && (target === 0 || target === 2)) {
          continue;
        }

        const key = `${input.fixture.file}/${target}`;
        const expected = levelHash(await send(sessions.reference, input, target));
        expectedHashes.set(key, expected);

        if (levelHash(await send(sessions.native, input, target)) !== expected) {
          throw new Error(`Native worker output differs from reference for ${key}.`);
        }

        if (values['verify-only']) {
          console.info(`Verified both real workers: ${key}.`);
          continue;
        }

        if (values['cancellation-only']) {
          for (let warmup = 0; warmup < warmups; warmup++) {
            for (const implementation of implementations) {
              if (levelHash(await send(sessions[implementation], input, target)) !== expected) {
                throw new Error(`Cancellation warmup output changed for ${implementation}/${key}.`);
              }
            }
          }

          continue;
        }

        for (let repetition = -warmups; repetition < repetitions; repetition++) {
          for (const implementation of repetition % 2 === 0 ? implementations : [...implementations].reverse()) {
            const session = sessions[implementation];
            const run = await timed(() => send(session, input, target));
            const receipt = await session.client.wait(['result'], session.client.lastRequestId);

            if (levelHash(run.result) !== expected) {
              throw new Error(`Measured output changed for ${implementation}/${key}.`);
            }

            if (repetition >= 0) {
              warm.push({
                implementation,
                repetition,
                file: input.fixture.file,
                target,
                ...run.timing,
                ...session.client.phases(receipt),
              });
            }
          }
        }

        for (const implementation of implementations) {
          const session = sessions[implementation];
          session.client.captureNextMemory = true;

          if (levelHash(await send(session, input, target)) !== expected) {
            throw new Error(`Memory-probe output changed for ${implementation}/${key}.`);
          }

          const receipt = await session.client.wait(['result'], session.client.lastRequestId);
          memory.push({
            implementation,
            file: input.fixture.file,
            target,
            sampledAtMs: receipt.measurement?.completedAt,
            outputBytes: receipt.outputBytes,
            ...receipt.measurement?.memory,
          });
        }

        save();
        console.info(`Measured real worker latency: ${key}.`);
      }
    }

    if (!values['verify-only']) {
      if (!values['cancellation-only']) {
        const queueInputs = Array.from({ length: queueCount }, (_, index) => inputs[index % inputs.length]!);

        if (queueInputs.reduce((sum, input) => sum + input.bytes.byteLength, 0) > 256 * 1024 * 1024) {
          throw new Error('Selected throughput queue exceeds the runtime input budget; reduce --queue.');
        }

        for (let repetition = 0; repetition < repetitions; repetition++) {
          for (const implementation of repetition % 2 === 0 ? implementations : [...implementations].reverse()) {
            const session = sessions[implementation];
            const run = await timed(() => Promise.all(queueInputs.map(input => send(session, input, 13))));

            for (const [index, result] of run.result.entries()) {
              const input = queueInputs[index]!;
              const key = `${input.fixture.file}/13`;
              let expected = expectedHashes.get(key);

              if (expected === undefined) {
                expected = levelHash(await send(sessions.reference, input, 13));
                expectedHashes.set(key, expected);
              }

              if (levelHash(result) !== expected) {
                throw new Error(`Queued output differs for ${implementation}/${key}.`);
              }
            }

            queued.push({
              implementation,
              repetition,
              files: queueInputs.map(input => input.fixture.file),
              target: 13,
              ...run.timing,
              texturesPerSecond: (1000 * queueInputs.length) / run.timing.totalMs,
            });
          }
        }

        let echoId = -1;

        for (const bytes of [0, 65536, 1048576, 16777216]) {
          const source = new Uint8Array(bytes).fill(0x6d).buffer;

          for (let repetition = -warmups; repetition < repetitions; repetition++) {
            const client = sessions.native.client;
            const copyStarted = performance.now();
            const transferable = source.slice(0);
            const copyMs = performance.now() - copyStarted;
            const id = echoId--;
            const started = performance.now();
            client.postMessage({ kind: 'echo', id, buffer: transferable }, [transferable]);
            const receipt = await client.wait(['echo'], id);

            if (receipt.outputBytes !== bytes) {
              throw new Error('Transfer round trip returned the wrong byte length.');
            }

            if (repetition >= 0) {
              transfers.push({
                bytes,
                repetition,
                startedAtMs: performance.timeOrigin + started,
                endedAtMs: receipt.arrivedAt,
                copyMs,
                roundTripMs: performance.now() - started,
                ...client.phases(receipt),
              });
            }
          }
        }
      }

      const large = inputs.reduce((best, input) => (input.bytes.byteLength > best.bytes.byteLength ? input : best));

      for (let repetition = 0; repetition < repetitions; repetition++) {
        for (const implementation of repetition % 2 === 0 ? implementations : [...implementations].reverse()) {
          const session = sessions[implementation];
          const controller = new AbortController();
          const job = send(session, large, 13, controller.signal).then(
            () => ({ status: 'completed', at: clock() }),
            (error: unknown) => {
              if (!(error instanceof Error) || error.name !== 'AbortError') {
                throw error;
              }

              return { status: 'aborted', at: clock() };
            },
          );
          const id = session.client.lastRequestId;
          await session.client.wait(['started'], id);
          await delay(10);
          const abortedAt = clock();
          controller.abort();
          const outcome = await job;
          const terminal = await session.client.wait(['cancelled', 'result', 'error'], id);
          const cancelReceived = outcome.status === 'aborted' ? await session.client.wait(['cancel-received'], id) : undefined;
          const receivedAt = cancelReceived?.measurement?.receivedAt;
          cancellation.push({
            implementation,
            repetition,
            file: large.fixture.file,
            target: 13,
            status: outcome.status,
            workerTerminal: terminal.kind,
            abortedAtMs: abortedAt,
            workerTerminalAtMs: terminal.arrivedAt,
            abortToRejectMs: outcome.status === 'aborted' ? outcome.at - abortedAt : null,
            abortToWorkerCleanupMs: terminal.kind === 'cancelled' ? terminal.arrivedAt - abortedAt : null,
            abortToWorkerCancelReceiptMs: receivedAt === undefined ? null : receivedAt - abortedAt,
            cancelReceiptToWorkerCleanupMs:
              terminal.kind === 'cancelled' && receivedAt !== undefined && terminal.measurement !== undefined
                ? terminal.measurement.completedAt - receivedAt
                : null,
            checkpointPostsAtCancelReceipt: cancelReceived?.measurement?.checkpointPosts,
            checkpointPostsAtCleanup: terminal.measurement?.checkpointPosts,
            completedBeforeAbort: outcome.status === 'completed',
          });
          // A fresh successful request proves cancellation did not poison the reusable worker.
          const recovered = await send(session, first, 13);
          const key = `${first.fixture.file}/13`;
          const expected = expectedHashes.get(key) ?? levelHash(await send(sessions.reference, first, 13));

          if (levelHash(recovered) !== expected) {
            throw new Error('Worker output changed after cancellation.');
          }
        }
      }

      save();
    }
  } finally {
    await Promise.all(Object.values(sessions).map(session => session.close()));
  }

  if (!values['verify-only']) {
    report.status = 'complete';
    report.completedAt = new Date().toISOString();
    save();
  }

  console.info(
    values['verify-only'] ? 'Native/reference Node worker verification passed.' : `Node worker measurements written to ${output}.`,
  );
};

try {
  await runQualification();
} catch (error) {
  if (!values['verify-only']) {
    report.status = 'failed';
    report.completedAt = new Date().toISOString();
    report.failure = error instanceof Error ? (error.stack ?? error.message) : String(error);
    save();
  }

  throw error;
}
