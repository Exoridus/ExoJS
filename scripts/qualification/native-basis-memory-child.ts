/** One plain-Node process, one source/target, one implementation, one actual worker. */
import { pathToFileURL } from 'node:url';
import { Worker as NodeWorker } from 'node:worker_threads';

import { BasisKtx2Runtime } from '#assets/factories/BasisKtx2Runtime';
import { parseKtx2Descriptor } from '#assets/factories/ktx2Descriptor';

import {
  type MemoryCase,
  type MemoryChildResult,
  memoryHash,
  type MemorySnapshot,
  memorySnapshot,
  readMemoryInput,
  summarizeMemoryOutput,
} from './native-basis-memory-common.ts';

interface Reply {
  readonly kind: string;
  readonly id?: number;
  readonly memorySnapshot?: MemorySnapshot;
}

const snapshots: MemorySnapshot[] = [memorySnapshot('parent-startup-before-input')];
const serialized = process.argv[2];

if (serialized === undefined) {
  throw new Error('Memory child requires a serialized case from its controller.');
}

const specification = JSON.parse(serialized) as MemoryCase;
const source = readMemoryInput(specification.input, specification.fixture.byteLength);
const inputSha256Before = memoryHash(source);

if (inputSha256Before !== specification.fixture.sha256) {
  throw new Error('Memory input hash disagrees with the immutable fixture manifest.');
}

const descriptor = parseKtx2Descriptor(source.buffer, specification.fixture.file);
const mode = descriptor.universal === 'etc1s' ? 'etc1s' : descriptor.supercompressionScheme === 2 ? 'uastc-zstd' : 'uastc';

if (
  descriptor.universal === undefined ||
  descriptor.pixelWidth !== specification.fixture.width ||
  descriptor.pixelHeight !== specification.fixture.height ||
  mode !== specification.fixture.mode ||
  (descriptor.dfd.hasAlpha === true) !== specification.fixture.alpha ||
  (descriptor.dfd.transferFunction === 2) !== specification.fixture.srgb
) {
  throw new Error('Memory fixture metadata contradicts its parsed KTX2 descriptor.');
}

snapshots.push(memorySnapshot('parent-source-validated-before-worker'));
let afterFinallyResolve: (() => void) | undefined;
const afterFinally = new Promise<void>(resolve => {
  afterFinallyResolve = resolve;
});
let transferDetached = false;
let thread: NodeWorker | undefined;
let termination: Promise<number> | undefined;

const runtime = new BasisKtx2Runtime(() => {
  const worker = new NodeWorker(specification.wrapper, {
    execArgv: [],
    workerData: {
      bootstrap: pathToFileURL(specification.bootstrap).href,
      entry: pathToFileURL(specification.entry).href,
      wasmPath: specification.wasm,
      observeCheckpoints: false,
    },
  });
  thread = worker;
  const adapter = {
    onmessage: null as ((event: MessageEvent) => void) | null,
    onerror: null as ((event: ErrorEvent) => void) | null,
    onmessageerror: null as (() => void) | null,
    postMessage(data: { readonly kind: string }, transfer: ArrayBuffer[] = []): void {
      worker.postMessage(data, transfer);

      if (data.kind === 'transcode') {
        transferDetached = transfer.length === 1 && transfer[0]?.byteLength === 0;

        if (!transferDetached) {
          throw new Error('The real runtime did not transfer and detach its dispatched source copy.');
        }

        snapshots.push(memorySnapshot('parent-after-source-copy-and-transfer'));
      }
    },
    terminate(): void {
      termination ??= worker.terminate();
    },
  };
  worker.on('message', (data: Reply) => {
    if (data.memorySnapshot !== undefined) {
      snapshots.push(data.memorySnapshot);
    }

    if (data.kind === 'ready') {
      // Capture before the actual runtime's ready handler copies and dispatches input.
      snapshots.push(memorySnapshot('parent-worker-ready-before-input-dispatch'));
    } else if (data.kind === 'result') {
      snapshots.push(memorySnapshot('parent-result-received-before-output-hash'));
    } else if (data.kind === 'memory-after-finally') {
      afterFinallyResolve?.();

      return;
    }

    adapter.onmessage?.({ data } as MessageEvent);
  });
  worker.on('error', (error: Error) => adapter.onerror?.({ message: error.message, preventDefault: () => undefined } as ErrorEvent));
  worker.on('messageerror', () => adapter.onmessageerror?.());

  return adapter as unknown as Worker;
});

try {
  const levels = await runtime.transcode(source.buffer, descriptor, { id: specification.target });
  let watchdog: ReturnType<typeof setTimeout> | undefined;

  try {
    await Promise.race([
      afterFinally,
      new Promise<void>((_, reject) => {
        watchdog = setTimeout(() => reject(new Error('Worker did not confirm its post-finally memory observation.')), 30000);
      }),
    ]);
  } finally {
    clearTimeout(watchdog);
  }

  const throughCleanup = memorySnapshot('parent-after-worker-finally-before-output-hash');
  snapshots.push(throughCleanup);

  if (levels.length !== descriptor.levelCount) {
    throw new Error('The memory worker returned the wrong mip count.');
  }

  for (const [level, bytes] of levels.entries()) {
    const width = Math.max(1, Math.floor(descriptor.pixelWidth / 2 ** level));
    const height = Math.max(1, Math.floor(descriptor.pixelHeight / 2 ** level));
    const expectedBytes = specification.target === 13 ? width * height * 4 : Math.ceil(width / 4) * Math.ceil(height / 4) * 16;

    if (bytes.byteLength !== expectedBytes) {
      throw new Error(`Memory output mip ${level} has invalid geometry.`);
    }
  }

  const output = summarizeMemoryOutput(levels);
  const inputSha256After = memoryHash(source);

  if (inputSha256After !== inputSha256Before) {
    throw new Error('The retained source cache buffer was mutated or detached.');
  }

  if (specification.expected !== null && JSON.stringify(output) !== JSON.stringify(specification.expected)) {
    throw new Error('Memory-probe output differs from the immutable, separately prepared reference oracle.');
  }

  snapshots.push(memorySnapshot('parent-after-output-and-source-verification'));
  runtime.destroy();

  if (termination === undefined) {
    throw new Error('The memory runtime did not terminate its actual worker.');
  }

  const workerExitCode = await termination;
  const throughTermination = memorySnapshot('parent-after-worker-termination-source-and-output-retained');
  snapshots.push(throughTermination);

  if (snapshots.some(snapshot => snapshot.maxRssBytes > throughTermination.maxRssBytes)) {
    throw new Error('The process high-water RSS decreased during the isolated case.');
  }

  // Keep the intended source/output owners observably alive through the final snapshot.
  if (
    source.byteLength !== specification.fixture.byteLength ||
    levels.reduce((sum, level) => sum + level.byteLength, 0) !== output.totalBytes
  ) {
    throw new Error('Source/output ownership changed before the final memory snapshot.');
  }

  const result: MemoryChildResult = {
    schema: 1,
    status: 'complete',
    pid: process.pid,
    implementation: specification.implementation,
    repetition: specification.repetition,
    file: specification.fixture.file,
    target: specification.target,
    inputBytes: source.byteLength,
    inputSha256Before,
    inputSha256After,
    output,
    snapshots,
    peakThroughCleanupKiB: throughCleanup.maxRssKiB,
    peakThroughCleanupBytes: throughCleanup.maxRssBytes,
    peakThroughTerminationKiB: throughTermination.maxRssKiB,
    peakThroughTerminationBytes: throughTermination.maxRssBytes,
    transferDetached,
    workerExitCode,
  };
  console.log(`MEMORY_RESULT ${JSON.stringify(result)}`);
} finally {
  runtime.destroy();
  termination ??= thread?.terminate();
  await termination;
}
