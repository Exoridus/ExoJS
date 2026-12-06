// @vitest-environment node
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { setImmediate } from 'node:timers/promises';
import { Worker as NodeWorker } from 'node:worker_threads';

import { build } from 'esbuild';
import { afterAll, afterEach, beforeAll, describe, expect, test, vi } from 'vitest';

import { BasisKtx2Runtime } from '#assets/factories/BasisKtx2Runtime';
import { parseKtx2Descriptor } from '#assets/factories/ktx2Descriptor';

import { transcodeBasisReference } from './basis-reference';

interface Reply {
  readonly kind: string;
  readonly id?: number;
  readonly message?: string;
  readonly levels?: Uint8Array[];
  readonly processedBlocks?: number;
}

const read = (file: string): Uint8Array<ArrayBuffer> => Uint8Array.from(readFileSync(file));
const ordinary = 'test/fixtures/basis-native/corpus/detail-64x64-uastc.ktx2';

/** A larger valid image made only by repeating an authored UASTC block. */
const repeatedBlockImage = (side: number): Uint8Array<ArrayBuffer> => {
  const template = read(ordinary);
  const original = new DataView(template.buffer);
  const descriptor = parseKtx2Descriptor(template.buffer, ordinary);
  const dfdOffset = original.getUint32(48, true);
  const dfdLength = original.getUint32(52, true);
  const dataOffset = Math.ceil((104 + dfdLength) / 16) * 16;
  const dataLength = side * side;
  const bytes = new Uint8Array(dataOffset + dataLength);
  const view = new DataView(bytes.buffer);
  bytes.set(template.subarray(0, 80));
  bytes.set(template.subarray(dfdOffset, dfdOffset + dfdLength), 104);
  view.setUint32(20, side, true);
  view.setUint32(24, side, true);
  view.setUint32(40, 1, true);
  view.setUint32(44, 0, true);
  view.setUint32(48, 104, true);

  for (const offset of [56, 60, 64, 68, 72, 76]) {
    view.setUint32(offset, 0, true);
  }

  view.setBigUint64(80, BigInt(dataOffset), true);
  view.setBigUint64(88, BigInt(dataLength), true);
  view.setBigUint64(96, BigInt(dataLength), true);
  const first = descriptor.levels[0]!;
  const block = template.subarray(first.offset, first.offset + 16);

  for (let offset = dataOffset; offset < bytes.length; offset += 16) {
    bytes.set(block, offset);
  }

  return bytes;
};

const request = (bytes: Uint8Array<ArrayBuffer>, id: number, target = 13) => {
  const descriptor = parseKtx2Descriptor(bytes.buffer, 'worker security test');

  return {
    kind: 'transcode',
    id,
    buffer: bytes.buffer,
    target,
    width: descriptor.pixelWidth,
    height: descriptor.pixelHeight,
    levelCount: descriptor.levelCount,
    hasAlpha: descriptor.dfd.hasAlpha === true,
    mode: descriptor.universal,
  };
};

class ControlledChannel {
  public static pending: Array<() => void> = [];
  public readonly port1: { onmessage?: () => void } = {};
  public readonly port2 = {
    postMessage: (): void => {
      ControlledChannel.pending.push(() => this.port1.onmessage?.());
    },
  };
}

/** `clockStep` advances the worker clock per reading; the default makes every codec checkpoint a task turn. */
const controlledWorker = async (clockStep = 1000) => {
  const replies: Reply[] = [];
  const transfers: Array<readonly Transferable[]> = [];
  let clock = 0;
  vi.spyOn(performance, 'now').mockImplementation(() => (clock += clockStep));
  vi.resetModules();
  vi.stubGlobal('MessageChannel', ControlledChannel);
  vi.stubGlobal('onmessage', undefined);
  vi.stubGlobal('postMessage', (data: Reply, transfer: readonly Transferable[] = []) => {
    replies.push(data);
    transfers.push(transfer);
  });
  await import('#assets/factories/basis/native/ktx2Native.worker');
  const installed = globalThis.onmessage as (event: MessageEvent) => void;

  return {
    replies,
    transfers,
    send(data: unknown): void {
      installed({ data } as MessageEvent);
    },
    async turn(): Promise<void> {
      expect(ControlledChannel.pending).toHaveLength(1);
      ControlledChannel.pending.shift()!();
      await setImmediate();
    },
    async drain(): Promise<void> {
      for (let turns = 0; ControlledChannel.pending.length > 0; turns++) {
        expect(turns, 'bounded worker task count').toBeLessThan(1024);
        expect(ControlledChannel.pending, 'one scheduled task per active request').toHaveLength(1);
        ControlledChannel.pending.shift()!();
        await setImmediate();
      }
    },
  };
};

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  ControlledChannel.pending = [];
});

describe('native worker task boundaries', () => {
  test('cancels after a partial mip and acknowledges cleanup before accepting the next image', async () => {
    const worker = await controlledWorker();
    worker.send({ kind: 'init' });
    expect(worker.replies).toEqual([{ kind: 'ready' }]);
    worker.send(request(repeatedBlockImage(128), 1));
    await worker.turn();
    await worker.turn(); // A 128x128 mip has 1024 blocks; the first batch processes only 256.
    expect(worker.replies).toHaveLength(1);
    worker.send({ kind: 'cancel', id: 1 });
    await worker.turn();
    expect(worker.replies).toEqual([{ kind: 'ready' }, { kind: 'cancelled', id: 1 }]);
    expect(ControlledChannel.pending).toHaveLength(0);

    const bytes = read(ordinary);
    worker.send(request(bytes, 2, 6));
    await worker.drain();
    const result = worker.replies.at(-1)!;
    expect(result.kind).toBe('result');
    expect(result.id).toBe(2);
    expect(result.levels).toEqual(await transcodeBasisReference(bytes, 6));
    expect(worker.transfers.at(-1)).toEqual(result.levels!.map(level => level.buffer));
    expect(new Set(result.levels!.map(level => level.buffer)).size).toBe(result.levels!.length);
  });

  test('coalesces codec checkpoints into one task turn per yield interval', async () => {
    const worker = await controlledWorker(0);
    worker.send({ kind: 'init' });
    const bytes = repeatedBlockImage(128);
    worker.send(request(bytes, 1));
    await setImmediate();
    // Without elapsed time no checkpoint yields, so all 1024 blocks finish in the first task.
    expect(ControlledChannel.pending).toHaveLength(0);
    expect(worker.replies.at(-1)).toMatchObject({ kind: 'result', id: 1 });
    expect(worker.replies.at(-1)!.levels).toEqual(await transcodeBasisReference(bytes, 13));
  });

  test('bounds coalesced checkpoints by count when the clock does not advance', async () => {
    const worker = await controlledWorker(0);
    worker.send({ kind: 'init' });
    worker.send(request(repeatedBlockImage(1024), 1));
    await setImmediate();
    // 65536 blocks reach 256 checkpoints; a turn is forced after every 64 of them.
    expect(ControlledChannel.pending).toHaveLength(1);
    worker.send({ kind: 'cancel', id: 1 });
    await worker.turn();
    expect(worker.replies).toEqual([{ kind: 'ready' }, { kind: 'cancelled', id: 1 }]);
  });

  test.each(['width', 'height', 'levelCount', 'hasAlpha', 'mode', 'target'] as const)(
    'rejects a contradictory %s and remains usable',
    async field => {
      const worker = await controlledWorker();
      const bytes = read(ordinary);
      const bad = { ...request(bytes, 1) };

      if (field === 'hasAlpha') {
        bad.hasAlpha = !bad.hasAlpha;
      } else if (field === 'mode') {
        bad.mode = 'etc1s';
      } else {
        bad[field] += 100;
      }

      worker.send(bad);
      await setImmediate();
      expect(worker.replies).toHaveLength(1);
      expect(worker.replies[0]).toMatchObject({ kind: 'error', id: 1 });
      expect(ControlledChannel.pending).toHaveLength(0);
      worker.send(request(bytes, 2));
      await worker.drain();
      expect(worker.replies.at(-1)).toMatchObject({ kind: 'result', id: 2 });
      expect(worker.replies.at(-1)!.levels).toEqual(await transcodeBasisReference(bytes, 13));
    },
  );

  test('a malformed block after an earlier successful batch cannot publish partial GPU data', async () => {
    const worker = await controlledWorker();
    const bytes = repeatedBlockImage(128);
    const descriptor = parseKtx2Descriptor(bytes.buffer, 'malformed block');
    bytes[descriptor.levels[0]!.offset + 256 * 16] = 0x45; // Reserved UASTC mode code.
    worker.send(request(bytes, 1));
    await worker.drain();
    expect(worker.replies).toEqual([{ kind: 'error', id: 1, message: expect.stringMatching(/mode/) }]);
    expect(worker.transfers).toEqual([[]]);

    const valid = read(ordinary);
    worker.send(request(valid, 2));
    await worker.drain();
    expect(worker.replies.at(-1)!.levels).toEqual(await transcodeBasisReference(valid, 13));
  });
});

class NodeWorkerBridge {
  public onmessage: ((event: MessageEvent) => void) | null = null;
  public onerror: ((event: ErrorEvent) => void) | null = null;
  public onmessageerror: (() => void) | null = null;
  public readonly replies: Reply[] = [];
  public readonly events: string[] = [];
  public readonly inputTransfers: ArrayBuffer[] = [];
  public readonly thread: NodeWorker;
  public holdResults = false;
  public stopped: Promise<number> | undefined;
  private readonly _held: Reply[] = [];
  private readonly _listeners = new Set<(data: Reply) => void>();

  public constructor(file: string, gateCheckpoint = false) {
    this.thread = new NodeWorker(file, { execArgv: [], workerData: { gateCheckpoint } });
    this.thread.on('message', (data: Reply) => {
      this.replies.push(data);
      this.events.push(`receive ${data.kind} ${data.id ?? ''}`);

      if (this.holdResults && data.kind === 'result') {
        this._held.push(data);
      } else {
        this.onmessage?.({ data } as MessageEvent);
      }

      for (const listener of this._listeners) {
        listener(data);
      }
    });
    this.thread.on('error', (error: Error) => {
      this.onerror?.({ message: error.message, preventDefault() {} } as ErrorEvent);
    });
    this.thread.on('messageerror', () => this.onmessageerror?.());
  }

  public postMessage(data: { readonly kind: string; readonly id?: number }, transfer: ArrayBuffer[] = []): void {
    this.events.push(`send ${data.kind} ${data.id ?? ''}`);
    this.thread.postMessage(data, transfer);
    this.inputTransfers.push(...transfer);
  }

  public terminate(): void {
    this.stopped = this.thread.terminate();
  }

  public releaseResults(): void {
    this.holdResults = false;

    for (const data of this._held.splice(0)) {
      this.onmessage?.({ data } as MessageEvent);
    }
  }

  public async wait(kind: string, id?: number): Promise<Reply> {
    const matches = (reply: Reply): boolean => reply.kind === kind && (id === undefined || reply.id === id);
    const existing = this.replies.find(matches);

    if (existing !== undefined) {
      return existing;
    }

    return new Promise((resolveReply, reject) => {
      const timer = setTimeout(() => {
        this._listeners.delete(listener);
        reject(new Error(`Node worker did not send ${kind} ${id ?? ''}. Events: ${this.events.join('; ')}`));
      }, 10000);

      const listener = (reply: Reply): void => {
        if (matches(reply)) {
          clearTimeout(timer);
          this._listeners.delete(listener);
          resolveReply(reply);
        }
      };

      this._listeners.add(listener);
    });
  }
}

describe('native worker in Node worker_threads (CPU and transfer qualification)', () => {
  let temporary: string;
  let workerFile: string;
  const bridges: NodeWorkerBridge[] = [];
  const runtimes: BasisKtx2Runtime[] = [];

  beforeAll(async () => {
    temporary = mkdtempSync(join(tmpdir(), 'exojs-native-basis-worker-'));
    workerFile = join(temporary, 'worker.mjs');
    await build({
      stdin: {
        contents: `
import { parentPort, workerData } from 'node:worker_threads';
import { UastcTranscoder } from '#assets/factories/basis/native/uastc/UastcTranscoder';
if (parentPort === null) throw new Error('Node worker bootstrap requires a parent port.');
globalThis.postMessage = (data, transfer = []) => parentPort.postMessage(data, transfer);
let activeId;
let pausedId;
let releaseCheckpoint;
if (workerData.gateCheckpoint) {
  let processedBlocks = 0;
  let paused = false;
  const transcodeBlock = UastcTranscoder.prototype.transcodeBlock;
  UastcTranscoder.prototype.transcodeBlock = function(...args) {
    const result = transcodeBlock.apply(this, args);
    processedBlocks++;
    return result;
  };
  const NativeMessageChannel = globalThis.MessageChannel;
  globalThis.MessageChannel = class {
    constructor() {
      const channel = new NativeMessageChannel();
      const post = channel.port2.postMessage.bind(channel.port2);
      channel.port2.postMessage = (...args) => {
        if (!paused && processedBlocks > 0) {
          paused = true;
          pausedId = activeId;
          releaseCheckpoint = () => post(...args);
          parentPort.postMessage({ kind: 'paused', id: pausedId, processedBlocks });
        } else {
          post(...args);
        }
      };
      return channel;
    }
  };
}
await import('#assets/factories/basis/native/ktx2Native.worker');
parentPort.on('message', data => {
  if (data.kind === 'transcode') activeId = data.id;
  globalThis.onmessage({ data });
  if (data.kind === 'cancel' && data.id === pausedId && releaseCheckpoint !== undefined) {
    const resume = releaseCheckpoint;
    releaseCheckpoint = undefined;
    resume();
  }
});
`,
        resolveDir: resolve('.'),
        loader: 'js',
      },
      outfile: workerFile,
      bundle: true,
      platform: 'node',
      format: 'esm',
      conditions: ['@codexo/exojs-source'],
      logLevel: 'silent',
    });
  });

  afterEach(async () => {
    for (const runtime of runtimes.splice(0)) {
      runtime.destroy();
    }

    await Promise.all(
      bridges.splice(0).map(async bridge => {
        bridge.stopped ??= bridge.thread.terminate();
        await bridge.stopped;
      }),
    );
  });

  afterAll(() => {
    rmSync(temporary, { recursive: true, force: true });
  });

  const start = (gateCheckpoint = false) => {
    const bridge = new NodeWorkerBridge(workerFile, gateCheckpoint);
    const runtime = new BasisKtx2Runtime(() => bridge as unknown as Worker);
    bridges.push(bridge);
    runtimes.push(runtime);

    return { runtime, bridge };
  };

  test('runs concurrent source requests serially, transfers real buffers, and preserves every cached source', async () => {
    const { runtime, bridge } = start();
    const files = [
      ordinary,
      'test/fixtures/basis-native/corpus/atlas-64x64-etc1s.ktx2',
      'test/fixtures/basis-native/corpus/transparent-64x64-uastc-zstd.ktx2',
      'test/fixtures/basis/etc1s-opaque-linear.ktx2',
    ];
    const sources = files.map(read);
    const snapshots = sources.map(source => source.slice());
    const actual = await Promise.all(
      sources.map(source => runtime.transcode(source.buffer, parseKtx2Descriptor(source.buffer, 'Node worker'), { id: 6 })),
    );

    for (const [index, source] of sources.entries()) {
      expect(source).toEqual(snapshots[index]);
      expect(actual[index]).toEqual(await transcodeBasisReference(source, 6));
    }

    expect(bridge.inputTransfers).toHaveLength(sources.length);
    expect(bridge.inputTransfers.every(buffer => buffer.byteLength === 0)).toBe(true);
    const outputs = actual.flat();
    expect(new Set(outputs.map(level => level.buffer)).size).toBe(outputs.length);
    expect(outputs.every(level => level.byteLength > 0)).toBe(true);
    expect(bridge.events.filter(event => !event.includes('init') && !event.includes('ready'))).toEqual([
      'send transcode 1',
      'receive result 1',
      'send transcode 2',
      'receive result 2',
      'send transcode 3',
      'receive result 3',
      'send transcode 4',
      'receive result 4',
    ]);
  });

  test('acknowledges active cancellation before dispatching the next transferred input', async () => {
    const { runtime, bridge } = start(true);
    const controller = new AbortController();
    const large = repeatedBlockImage(1024);
    const aborted = runtime.transcode(large.buffer, parseKtx2Descriptor(large.buffer, 'cancellation'), { id: 13 }, controller.signal);
    const outcome = Promise.allSettled([aborted]);
    const bytes = read(ordinary);
    const next = runtime.transcode(bytes.buffer, parseKtx2Descriptor(bytes.buffer, ordinary), { id: 13 });
    // Ready only guarantees initialization: a fast worker can finish while the
    // parent is descheduled. Hold one real checkpoint after observed block work,
    // then forward cancellation before releasing that MessageChannel task.
    const paused = await bridge.wait('paused', 1);
    expect(paused.processedBlocks).toBeGreaterThan(0);
    expect(paused.processedBlocks).toBeLessThan((1024 * 1024) / 16);
    expect(bridge.inputTransfers).toHaveLength(1);
    controller.abort();
    expect(await outcome).toMatchObject([{ status: 'rejected', reason: { name: 'AbortError' } }]);
    await bridge.wait('cancelled', 1);
    expect(await next).toEqual(await transcodeBasisReference(bytes, 13));
    expect(bridge.replies.some(reply => reply.kind === 'result' && reply.id === 1)).toBe(false);
    expect(bridge.events.indexOf('send transcode 2')).toBeGreaterThan(bridge.events.indexOf('receive cancelled 1'));
    expect(large.byteLength).toBeGreaterThan(1024 * 1024);
  });

  test('a completed result arriving after main-thread abort releases the queue without publishing the cancelled output', async () => {
    const { runtime, bridge } = start();
    bridge.holdResults = true;
    const controller = new AbortController();
    const bytes = read(ordinary);
    const descriptor = parseKtx2Descriptor(bytes.buffer, ordinary);
    const outcome = Promise.allSettled([runtime.transcode(bytes.buffer, descriptor, { id: 6 }, controller.signal)]);
    const next = runtime.transcode(bytes.buffer, descriptor, { id: 6 });
    await bridge.wait('result', 1);
    controller.abort();
    expect(await outcome).toMatchObject([{ status: 'rejected', reason: { name: 'AbortError' } }]);
    expect(bridge.inputTransfers).toHaveLength(1);
    bridge.releaseResults();
    expect(await next).toEqual(await transcodeBasisReference(bytes, 6));
    expect(bridge.inputTransfers).toHaveLength(2);
  });

  test('a malformed input rejects once and the same worker successfully decodes the next texture', async () => {
    const { runtime, bridge } = start();
    const bytes = read(ordinary);
    const descriptor = parseKtx2Descriptor(bytes.buffer, ordinary);
    const invalid = bytes.slice(0, 120);
    const outcome = Promise.allSettled([runtime.transcode(invalid.buffer, descriptor, { id: 13 })]);
    const next = runtime.transcode(bytes.buffer, descriptor, { id: 13 });
    expect(await outcome).toMatchObject([{ status: 'rejected', reason: { message: expect.any(String) } }]);
    expect(await next).toEqual(await transcodeBasisReference(bytes, 13));
    expect(bridge.replies.filter(reply => reply.kind === 'error')).toHaveLength(1);
    expect(bridge.replies.filter(reply => reply.kind === 'ready')).toHaveLength(1);
    expect(bridge.inputTransfers.every(buffer => buffer.byteLength === 0)).toBe(true);
  });
});
