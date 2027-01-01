import { checkAbort, GLTF_LIMITS, integer, requireGltfValue } from '#importers/gltf/gltfChecks';
import { MeshoptBatchError } from '#importers/gltf/gltfMeshopt';

import { type GltfMeshoptBuffer, type GltfMeshoptDecoder, validateMeshoptBuffer } from './meshoptCodec';

/** Limits concurrent decoder workers and the combined compressed and decoded bytes in flight. Defaults to two workers and 128 MiB. */
export interface MeshoptWorkerPoolOptions {
  /** Concurrent module workers, from one to four. Defaults to two. */
  readonly workers?: number;
  /** Total compressed and decoded payloads reserved across all outstanding requests. Defaults to 128 MiB. */
  readonly maxBytes?: number;
  /** Override the sibling worker location when deploying a bundled application. */
  readonly workerUrl?: URL;
}

interface Packet {
  readonly start: number;
  readonly buffer: ArrayBuffer;
  readonly views: GltfMeshoptBuffer[];
}

interface Request {
  readonly packets: Packet[];
  readonly outputs: Uint8Array[];
  readonly bytes: number;
  readonly signal: AbortSignal | undefined;
  readonly cancel: () => void;
  readonly resolve: (outputs: Uint8Array[]) => void;
  readonly reject: (error: Error) => void;
  next: number;
  remaining: number;
}

interface Job {
  readonly request: Request;
  readonly packet: Packet;
  readonly id: number;
}

interface Slot {
  readonly worker: Worker;
  ready: boolean;
  timer?: ReturnType<typeof setTimeout>;
  active: Job | null;
  /** Same-owner packet already posted so the worker continues without waiting on a busy main thread. */
  queued: Job | null;
}

type Reply =
  | { kind: 'ready' }
  | { kind: 'decoded'; id: number; outputs: Uint8Array[] }
  | { kind: 'error'; id: number; index: number; message: string };

const cost = (view: GltfMeshoptBuffer): number => view.source.byteLength + view.count * view.stride;

// Take one exact-sized snapshot per packet. A borrowed view can cover any part of a shared GLB.
const pack = (views: readonly GltfMeshoptBuffer[]): Packet[] => {
  const packets: Packet[] = [];
  let start = 0;

  while (start < views.length) {
    let end = start;
    let size = 0;
    let bytes = 0;

    while (end < views.length && end - start < 64) {
      const view = requireGltfValue(views[end]);

      if (end > start && size + cost(view) > 256 * 1024) {
        break;
      }

      size += cost(view);
      bytes += view.source.byteLength;
      ++end;
    }

    const data = new Uint8Array(bytes);
    const slices: GltfMeshoptBuffer[] = [];
    let offset = 0;

    for (let i = start; i < end; i++) {
      const { count, stride, mode, filter, source } = requireGltfValue(views[i]);
      data.set(source, offset);
      slices.push({ count, stride, mode, filter, source: data.subarray(offset, offset + source.byteLength) });
      offset += source.byteLength;
    }

    packets.push({ start, buffer: data.buffer, views: slices });
    start = end;
  }

  return packets;
};

/** Application-owned native decoder for streaming. A worker failure rejects the load without inline execution. */
export class MeshoptWorkerPool implements GltfMeshoptDecoder {
  public readonly supported = true;
  private readonly _limit: number;
  private readonly _maxBytes: number;
  private readonly _url: string | undefined;
  private readonly _slots = new Set<Slot>();
  private readonly _requests = new Set<Request>();
  private _bytes = 0;
  private _views = 0;
  private _id = 0;
  private _destroyed = false;

  public constructor(options: MeshoptWorkerPoolOptions = {}) {
    this._limit = integer(options.workers ?? 2, 'meshopt.workers', 1, 4);
    this._maxBytes = integer(
      options.maxBytes ?? 128 * 1024 * 1024,
      'meshopt.maxBytes',
      1,
      GLTF_LIMITS.bufferBytes + GLTF_LIMITS.decodedBytes,
    );
    this._url = options.workerUrl?.href;
  }

  /** Queued, active and completed payloads still waiting for the rest of their model. */
  public get pendingBytes(): number {
    return this._bytes;
  }

  public async decodeGltfBufferAsync(
    count: number,
    stride: number,
    source: Uint8Array,
    mode: string,
    filter = 'NONE',
    signal?: AbortSignal,
  ): Promise<Uint8Array> {
    const outputs = await this.decodeGltfBuffersAsync([{ count, stride, source, mode, filter }], signal);

    return requireGltfValue(outputs[0]);
  }

  /** Admit a complete model or reject it before copying. Results follow input order. */
  public async decodeGltfBuffersAsync(views: readonly GltfMeshoptBuffer[], signal?: AbortSignal): Promise<Uint8Array[]> {
    checkAbort(signal);

    if (this._destroyed) {
      throw new Error('Meshopt worker pool was destroyed.');
    }

    if (views.length === 0) {
      return [];
    }

    if (typeof Worker !== 'function') {
      throw new Error('Meshopt streaming requires module workers.');
    }

    if (this._requests.size >= 64 || views.length > GLTF_LIMITS.bufferViews - this._views) {
      throw new RangeError('Meshopt worker queue is full.');
    }

    let bytes = 0;

    for (const view of views) {
      validateMeshoptBuffer(view.count, view.stride, view.source, view.mode, view.filter);
      bytes += cost(view);
    }

    if (bytes > this._maxBytes - this._bytes) {
      throw new RangeError('Meshopt worker byte budget exceeded.');
    }

    const packets = pack(views);

    return new Promise((resolve, reject) => {
      const request: Request = {
        packets,
        outputs: new Array<Uint8Array>(views.length),
        bytes,
        signal,
        resolve,
        reject,
        next: 0,
        remaining: packets.length,
        cancel: () => this._finish(request, new DOMException('Meshopt decoding was cancelled.', 'AbortError')),
      };
      this._requests.add(request);
      this._bytes += bytes;
      this._views += views.length;
      signal?.addEventListener('abort', request.cancel, { once: true });
      this._dispatch();
    });
  }

  /** Immediately terminate active work and reject pending and future requests. */
  public destroy(): void {
    this._destroyed = true;

    for (const request of this._requests) {
      this._finish(request, new Error('Meshopt worker pool was destroyed.'));
    }

    for (const slot of this._slots) {
      this._retire(slot);
    }
  }

  private _nextRequest(): Request | undefined {
    for (const request of this._requests) {
      if (request.next < request.packets.length) {
        return request;
      }
    }

    return undefined;
  }

  // Prefetch consumes the same turn as a dispatch to an idle worker.
  private _takeJob(request: Request): Job {
    const packet = requireGltfValue(request.packets[request.next++]);

    if (this._requests.size > 1 && request.next < request.packets.length) {
      this._requests.delete(request);
      this._requests.add(request);
    }

    return { request, packet, id: ++this._id };
  }

  private _dispatch(): void {
    for (;;) {
      const request = this._nextRequest();

      if (!request) {
        return;
      }

      let slot: Slot | undefined;

      for (const candidate of this._slots) {
        if (!candidate.active) {
          slot = candidate;
          break;
        }
      }

      if (!slot && this._slots.size === this._limit) {
        // Defer prefetch by a microtask so back-to-back synchronous model submissions are visible first.
        queueMicrotask(() => {
          if (!this._destroyed) {
            this._prefetch();
          }
        });

        return;
      }

      try {
        slot ??= this._spawn();
        slot.active = this._takeJob(request);

        if (slot.ready) {
          this._send(slot, slot.active, true);
        }
      } catch (error) {
        this._finish(request, error instanceof Error ? error : new Error(String(error)));
      }
    }
  }

  private _spawn(): Slot {
    const worker =
      this._url === undefined
        ? new Worker(new URL('meshopt.worker.js', import.meta.url), { type: 'module', name: 'ExoJS meshopt' })
        : new Worker(this._url, { type: 'module', name: 'ExoJS meshopt' });
    const slot: Slot = { worker, ready: false, active: null, queued: null };
    this._slots.add(slot);
    worker.onmessage = ({ data }: MessageEvent<Reply>) => this._receive(slot, data);
    worker.onmessageerror = () => this._failed(slot, 'Meshopt worker message could not be deserialized.');
    worker.onerror = event => this._failed(slot, event.message || 'Meshopt worker failed. Check module URL and worker-src policy.');
    slot.timer = setTimeout(() => this._failed(slot, 'Meshopt worker startup timed out.'), 10000);

    return slot;
  }

  private _send(slot: Slot, { id, packet }: Job, watch: boolean): void {
    if (watch) {
      this._watch(slot);
    }

    slot.worker.postMessage({ id, views: packet.views }, [packet.buffer]);
  }

  private _watch(slot: Slot): void {
    clearTimeout(slot.timer);
    slot.timer = setTimeout(() => this._failed(slot, 'Meshopt worker decode timed out.'), 120000);
  }

  // Queue at most one same-owner packet per ready worker when no other model is waiting without a worker.
  private _prefetch(): void {
    if (this._requests.size === 0) {
      return;
    }

    if (this._requests.size > 1) {
      for (const candidate of this._requests) {
        if (candidate.next >= candidate.packets.length) {
          continue;
        }

        let running = false;

        for (const slot of this._slots) {
          if (slot.active?.request === candidate) {
            running = true;
            break;
          }
        }

        if (!running) {
          return;
        }
      }
    }

    for (const slot of this._slots) {
      const owner = slot.active?.request;

      if (slot.ready && owner && !slot.queued && owner === this._nextRequest()) {
        slot.queued = this._takeJob(owner);

        try {
          this._send(slot, slot.queued, false);
        } catch (error) {
          this._failed(slot, error instanceof Error ? error.message : String(error));
        }
      }
    }
  }

  private _receive(slot: Slot, reply: Reply | null | undefined): void {
    if (!this._slots.has(slot)) {
      return;
    }

    const job = slot.active;

    if (!job) {
      this._retire(slot);

      return;
    }

    const { request, packet, id } = job;

    if (!slot.ready && reply?.kind === 'ready') {
      slot.ready = true;

      try {
        this._send(slot, job, true);
      } catch (error) {
        this._failed(slot, String(error));

        return;
      }

      this._prefetch();

      return;
    }

    if (!slot.ready || reply === null || reply === undefined || reply.kind === 'ready' || reply.id !== id) {
      this._failed(slot, 'Unexpected meshopt worker reply.');

      return;
    }

    if (reply.kind === 'error') {
      if (!Number.isInteger(reply.index) || reply.index < 0 || reply.index >= packet.views.length || typeof reply.message !== 'string') {
        this._failed(slot, 'Unexpected meshopt worker error.');

        return;
      }

      if (!slot.queued) {
        slot.active = null;
        clearTimeout(slot.timer);
      }

      this._finish(request, new MeshoptBatchError(packet.start + reply.index, reply.message));

      return;
    }

    this._accept(slot, job, reply);
  }

  private _accept(slot: Slot, job: NonNullable<Slot['active']>, reply: Reply): void {
    const { request, packet } = job;

    if (reply.kind !== 'decoded' || !Array.isArray(reply.outputs) || reply.outputs.length !== packet.views.length) {
      this._failed(slot, 'Unexpected meshopt worker output count.');

      return;
    }

    const buffers = new Set<ArrayBuffer>();

    for (const [i, view] of packet.views.entries()) {
      const out = reply.outputs[i];

      if (
        !(out instanceof Uint8Array) ||
        !(out.buffer instanceof ArrayBuffer) ||
        out.byteLength !== view.count * view.stride ||
        out.buffer.byteLength !== out.byteLength ||
        buffers.has(out.buffer)
      ) {
        this._failed(slot, 'Invalid meshopt worker output.');

        return;
      }

      buffers.add(out.buffer);
      request.outputs[packet.start + i] = out;
    }

    slot.active = slot.queued;
    slot.queued = null;

    if (slot.active) {
      this._watch(slot);
    } else {
      clearTimeout(slot.timer);
    }

    if (--request.remaining === 0) {
      this._finish(request);
    } else {
      this._dispatch();
      this._prefetch();
    }
  }

  private _retire(slot: Slot): void {
    this._slots.delete(slot);
    clearTimeout(slot.timer);
    slot.active = null;
    slot.queued = null;
    slot.worker.terminate();
  }

  private _failed(slot: Slot, message: string): void {
    const request = slot.active?.request;
    this._retire(slot);

    if (request) {
      this._finish(request, new Error(message));
    }
  }

  private _finish(request: Request, error?: Error): void {
    if (!this._requests.delete(request)) {
      return;
    }

    request.signal?.removeEventListener('abort', request.cancel);
    this._bytes -= request.bytes;
    this._views -= request.outputs.length;

    if (error) {
      for (const slot of this._slots) {
        if (slot.active?.request === request) {
          this._retire(slot);
        }
      }

      request.reject(error);
    } else {
      request.resolve(request.outputs);
    }

    if (!this._destroyed && this._requests.size > 0) {
      queueMicrotask(() => this._dispatch());
    }
  }
}
