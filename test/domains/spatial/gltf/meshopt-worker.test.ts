import { afterEach, beforeEach, expect, test, vi } from 'vitest';

import type { GltfMeshoptBuffer } from '#importers/gltf/gltfMeshopt';
import { MeshoptWorkerPool } from '#importers/gltf/meshopt/MeshoptWorkerPool';

const workers: ModuleWorker[] = [];
const view = (value: number): GltfMeshoptBuffer => ({
  source: Uint8Array.of(0xd1, value),
  count: 1,
  stride: 2,
  mode: 'INDICES',
  filter: 'NONE',
});

class ModuleWorker {
  public onmessage!: (event: { data: unknown }) => void;
  public onerror!: (event: { message: string }) => void;
  public onmessageerror!: () => void;
  public terminate = vi.fn();
  public messages: Array<{ id: number; views: GltfMeshoptBuffer[] }> = [];

  public constructor(
    public url: URL | string,
    public options: WorkerOptions,
  ) {
    workers.push(this);
  }

  public get message(): { id: number; views: GltfMeshoptBuffer[] } {
    return this.messages[0]!;
  }

  public postMessage(data: { id: number; views: GltfMeshoptBuffer[] }, transfer: ArrayBuffer[]): void {
    this.messages.push(structuredClone(data, { transfer }));
    expect(transfer).toHaveLength(1);
    expect(transfer[0]!.byteLength).toBe(0);
  }

  public ready(): void {
    this.onmessage({ data: { kind: 'ready' } });
  }

  public complete(): void {
    const next = this.messages.shift();

    if (!next) {
      return;
    }

    const { id, views } = next;
    this.onmessage({ data: { kind: 'decoded', id, outputs: views.map(v => Uint8Array.from(v.source)) } });
  }
}

beforeEach(() => {
  vi.stubGlobal('Worker', ModuleWorker);
  workers.length = 0;
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

test('batches small slices, transfers only snapshots, orders packets and reuses workers', async () => {
  const pool = new MeshoptWorkerPool();
  expect(workers).toHaveLength(0);
  const bytes = Uint8Array.of(33, 0xd1, 0, 44);
  const views = Array.from({ length: 65 }, (_, i) => view(i));
  views[0] = { ...view(0), source: bytes.subarray(1, 3) };
  const result = pool.decodeGltfBuffersAsync(views);
  expect(workers).toHaveLength(2);
  expect(workers[0]!.options.type).toBe('module');
  bytes[2] = 99;
  workers[1]!.ready();
  workers[1]!.complete();
  expect(pool.pendingBytes).toBe(65 * 4);
  workers[0]!.ready();
  expect(workers[0]!.message.views).toHaveLength(64);
  expect(workers[0]!.message.views[0]!.source.buffer.byteLength).toBe(128);
  workers[0]!.complete();
  expect((await result).map(v => v[1])).toEqual(views.map((_, i) => i));
  expect([...bytes]).toEqual([33, 0xd1, 99, 44]);
  const next = pool.decodeGltfBufferAsync(1, 2, view(9).source, 'INDICES');
  workers[0]!.complete();
  expect(await next).toEqual(view(9).source);
  expect(workers).toHaveLength(2);
  pool.destroy();
});

test('gives a later model a turn before draining a multi-packet request', async () => {
  const pool = new MeshoptWorkerPool({ workers: 1 });
  const views = Array.from({ length: 193 }, (_, i) => view(i));
  const large = pool.decodeGltfBuffersAsync(views);
  const small = pool.decodeGltfBuffersAsync([view(255)]);
  const worker = workers[0]!;
  worker.ready();
  worker.complete();
  worker.complete();
  expect(worker.message.views.map(v => v.source[1])).toEqual([255]);
  worker.complete();
  expect(await small).toEqual([view(255).source]);
  expect(pool.pendingBytes).toBe(views.length * 4);
  worker.complete();
  worker.complete();
  expect(await large).toEqual(views.map(v => v.source));
  expect(pool.pendingBytes).toBe(0);
  pool.destroy();
});

test('rejects excess work before dispatch and refunds cancelled queued and running requests', async () => {
  const pool = new MeshoptWorkerPool({ workers: 1, maxBytes: 8 });
  const a = new AbortController();
  const b = new AbortController();
  const first = pool.decodeGltfBuffersAsync([view(0)], a.signal);
  const queued = pool.decodeGltfBuffersAsync([view(1)], b.signal);
  await expect(pool.decodeGltfBuffersAsync([view(2)])).rejects.toThrow('budget');
  b.abort();
  await expect(queued).rejects.toMatchObject({ name: 'AbortError' });
  expect(pool.pendingBytes).toBe(4);
  expect(workers[0]!.terminate).not.toHaveBeenCalled();
  workers[0]!.ready();
  const next = pool.decodeGltfBuffersAsync([view(3)]);
  a.abort();
  await expect(first).rejects.toMatchObject({ name: 'AbortError' });
  expect(workers[0]!.terminate).toHaveBeenCalledOnce();
  workers[0]!.complete();
  workers[1]!.ready();
  workers[1]!.complete();
  expect(await next).toEqual([view(3).source]);
  expect(pool.pendingBytes).toBe(0);
  await expect(pool.decodeGltfBuffersAsync([view(0)], a.signal)).rejects.toMatchObject({ name: 'AbortError' });
  pool.destroy();
});

test('refunds a cancelled model at the aggregate view limit without retiring its peer', async () => {
  const pool = new MeshoptWorkerPool();
  const controller = new AbortController();
  const large = pool.decodeGltfBuffersAsync(
    Array.from({ length: 16_383 }, () => view(1)),
    controller.signal,
  );
  const small = pool.decodeGltfBuffersAsync([view(2)]);
  await expect(pool.decodeGltfBuffersAsync([view(3)])).rejects.toThrow('queue');
  const first = workers[0]!;
  const second = workers[1]!;
  first.ready();
  second.ready();
  first.complete();
  first.complete();
  controller.abort();
  await expect(large).rejects.toMatchObject({ name: 'AbortError' });
  expect(pool.pendingBytes).toBe(4);
  expect(second.terminate).toHaveBeenCalledOnce();
  expect(first.terminate).not.toHaveBeenCalled();
  second.complete();
  first.complete();
  expect(await small).toEqual([view(2).source]);
  expect(pool.pendingBytes).toBe(0);
  pool.destroy();
});

test.each([
  { index: 1n, message: 'invalid' },
  { index: 1, message: 'out of range' },
  { index: 0, message: {} },
])('retires a worker that reports a malformed error %o', async reply => {
  const pool = new MeshoptWorkerPool();
  const job = pool.decodeGltfBuffersAsync([view(0)]);
  const worker = workers[0]!;
  worker.ready();
  worker.onmessage({ data: { kind: 'error', id: worker.message.id, ...reply } });
  expect(worker.terminate).toHaveBeenCalledOnce();
  await expect(job).rejects.toThrow('Unexpected meshopt worker error');
  expect(pool.pendingBytes).toBe(0);
  pool.destroy();
});

test('bounds outstanding requests and rejects work at teardown', async () => {
  const pool = new MeshoptWorkerPool();
  const jobs = Array.from({ length: 64 }, () => pool.decodeGltfBuffersAsync([view(1)]));
  await expect(pool.decodeGltfBuffersAsync([view(1)])).rejects.toThrow('queue');
  pool.destroy();
  pool.destroy();
  await Promise.all(jobs.map(async job => expect(job).rejects.toThrow('destroyed')));
  expect(pool.pendingBytes).toBe(0);
  await expect(pool.decodeGltfBuffersAsync([view(2)])).rejects.toThrow('destroyed');
});

test('worker errors name the failed view and terminate sibling packets only', async () => {
  const pool = new MeshoptWorkerPool({ workers: 3 });
  const failed = pool.decodeGltfBuffersAsync(Array.from({ length: 66 }, (_, i) => view(i)));
  const other = pool.decodeGltfBuffersAsync([view(8)]);

  for (const worker of workers) {
    worker.ready();
  }

  workers[1]!.onmessage({ data: { kind: 'error', index: 1, id: workers[1]!.message.id, message: 'bad stream' } });
  await expect(failed).rejects.toMatchObject({ index: 65, message: 'bad stream' });
  expect(workers[0]!.terminate).toHaveBeenCalledOnce();
  workers[2]!.complete();
  expect(await other).toEqual([view(8).source]);
  pool.destroy();
});

test('does not execute inline if module workers are missing or blocked', async () => {
  const pool = new MeshoptWorkerPool();
  vi.stubGlobal('Worker', undefined);
  await expect(pool.decodeGltfBuffersAsync([view(0)])).rejects.toThrow('module workers');
  vi.stubGlobal(
    'Worker',
    class {
      public constructor() {
        throw new Error('CSP denied');
      }
    },
  );
  await expect(pool.decodeGltfBuffersAsync([view(0)])).rejects.toThrow('CSP denied');
  expect(pool.pendingBytes).toBe(0);
  expect(() => new MeshoptWorkerPool({ workers: 5 })).toThrow();
  expect(() => new MeshoptWorkerPool({ maxBytes: -1 })).toThrow();
  pool.destroy();
});

test.each(['startup', 'decode', 'error', 'clone', 'id', 'length', 'alias', 'send'])('retires a broken worker on %s', async failure => {
  vi.useFakeTimers();
  const url = new URL('https://example.org/codec.js');
  const pool = new MeshoptWorkerPool({ workerUrl: url });
  const job = pool.decodeGltfBuffersAsync([view(0), view(1)]);
  const worker = workers[0]!;
  expect(worker.url).toBe(url.href);

  if (failure === 'send') {
    worker.postMessage = () => {
      throw new Error('clone');
    };
  }

  if (failure !== 'startup') {
    worker.ready();
  }

  if (failure === 'startup' || failure === 'decode') {
    vi.advanceTimersByTime(120000);
  }

  if (failure === 'error') {
    worker.onerror({ message: 'network' });
  }

  if (failure === 'clone') {
    worker.onmessageerror();
  }

  if (failure === 'id') {
    worker.onmessage({ data: { kind: 'decoded', id: -1, outputs: [] } });
  }

  const bytes = new Uint8Array(2);

  if (failure === 'length' || failure === 'alias') {
    worker.onmessage({
      data: { kind: 'decoded', id: worker.message.id, outputs: [bytes, failure === 'alias' ? bytes : new Uint8Array(1)] },
    });
  }

  await expect(job).rejects.toThrow();
  expect(pool.pendingBytes).toBe(0);
  expect(worker.terminate).toHaveBeenCalledOnce();
  pool.destroy();
});

test('prefetches one same-owner packet without stalling a waiting peer and retires cleanly on error or cancel', async () => {
  const pool = new MeshoptWorkerPool({ workers: 1 });
  const views = Array.from({ length: 193 }, (_, i) => view(i));
  const first = pool.decodeGltfBuffersAsync(views);
  const worker = workers[0]!;
  worker.ready();
  // Lone multi-packet request pipelines one additional packet immediately after ready.
  expect(worker.messages).toHaveLength(2);
  worker.complete();
  expect(worker.messages).toHaveLength(2);
  worker.complete();
  worker.complete();
  worker.complete();
  expect((await first).map(v => v[1])).toEqual(views.map((_, i) => i));
  expect(pool.pendingBytes).toBe(0);

  // Error on active packet while a same-owner prefetched packet is queued retires the worker.
  const failing = pool.decodeGltfBuffersAsync(views);
  await Promise.resolve();
  expect(worker.messages).toHaveLength(2);
  const activeId = worker.message.id;
  worker.onmessage({ data: { kind: 'error', id: activeId, index: 3, message: 'corrupt' } });
  await expect(failing).rejects.toMatchObject({ index: 3, message: 'corrupt' });
  expect(worker.terminate).toHaveBeenCalledOnce();
  expect(pool.pendingBytes).toBe(0);

  // Cancellation while a same-owner prefetched packet is queued terminates and refunds cleanly.
  const controller = new AbortController();
  const cancelled = pool.decodeGltfBuffersAsync(views, controller.signal);
  const replacement = workers[1]!;
  replacement.ready();
  expect(replacement.messages).toHaveLength(2);
  controller.abort();
  await expect(cancelled).rejects.toMatchObject({ name: 'AbortError' });
  expect(replacement.terminate).toHaveBeenCalledOnce();
  expect(pool.pendingBytes).toBe(0);
  pool.destroy();
});

test('prefetch respects model turns when one worker is still decoding a long packet', async () => {
  const pool = new MeshoptWorkerPool({ workers: 2 });
  const a = Array.from({ length: 640 }, () => view(1));
  const b = Array.from({ length: 640 }, () => view(2));
  const results = Promise.all([pool.decodeGltfBuffersAsync(a), pool.decodeGltfBuffersAsync(b)]);
  const fast = workers[0]!;
  const slow = workers[1]!;
  fast.ready();
  slow.ready();
  fast.complete();
  slow.complete();

  // Both workers have one prefetched packet. Leave the second worker busy on B.
  expect(fast.messages.map(m => m.views[0]!.source[1])).toEqual([1, 1]);
  expect(slow.messages.map(m => m.views[0]!.source[1])).toEqual([2, 2]);
  fast.complete();
  fast.complete();
  fast.complete();
  expect(fast.message.views[0]!.source[1]).toBe(2);

  for (let i = 0; i < 20; ++i) {
    fast.complete();
    slow.complete();
  }

  expect(await results).toEqual([a.map(v => v.source), b.map(v => v.source)]);
  expect(pool.pendingBytes).toBe(0);
  pool.destroy();
});
