import type { BasisTarget } from './basisTargets';
import type { Ktx2Descriptor } from './ktx2Descriptor';

interface PendingRequest {
  buffer: ArrayBuffer | undefined;
  readonly message: {
    readonly kind: 'transcode';
    readonly id: number;
    readonly target: number;
    readonly width: number;
    readonly height: number;
    readonly levelCount: number;
    readonly hasAlpha: boolean;
    readonly mode: Ktx2Descriptor['universal'];
  };
  readonly resolve: (levels: readonly Uint8Array[]) => void;
  readonly reject: (error: Error) => void;
  readonly cleanup: () => void;
}

const inputBudget = 256 * 1024 * 1024;
const pendingLimit = 32;

/** Loader-owned, lazy Basis worker. Input buffers remain owned by the source cache. */
export class BasisKtx2Runtime {
  private _worker: Worker | undefined;
  private _ready = false;
  private _destroyed: Error | undefined;
  private _nextId = 1;
  private _activeId: number | undefined;
  private _activeBytes = 0;
  private _queuedBytes = 0;
  private readonly _pending = new Map<number, PendingRequest>();
  private readonly _startupWaiters = new Set<(error?: Error) => void>();

  /** The worker override is internal differential-qualification plumbing, not an asset-loading option. */
  public constructor(private readonly _createWorker?: () => Worker) {}

  /** Tests this factory's actual module worker, sharing it with subsequent decodes. */
  public async supportsTranscoding(signal?: AbortSignal): Promise<boolean> {
    signal?.throwIfAborted();

    if (this._destroyed !== undefined) {
      throw this._destroyed;
    }

    if (this._ready) {
      return true;
    }

    if (this._createWorker === undefined && typeof Worker !== 'function') {
      return false;
    }

    try {
      await new Promise<void>((resolve, reject) => {
        const done = (error?: Error): void => {
          this._startupWaiters.delete(done);
          signal?.removeEventListener('abort', abort);

          if (error === undefined) {
            resolve();
          } else {
            reject(error);
          }
        };

        const abort = (): void => done(new DOMException('The operation was aborted.', 'AbortError'));

        this._startupWaiters.add(done);
        signal?.addEventListener('abort', abort, { once: true });

        try {
          this._initialize();
        } catch (error) {
          this._stop(error instanceof Error || error instanceof DOMException ? error : new Error(String(error)));
        }
      });
    } catch (error) {
      // Generic worker errors can indicate a broken script or build, so they must surface.
      if (error instanceof DOMException && (error.name === 'SecurityError' || error.name === 'NotSupportedError')) {
        return false;
      }

      throw error;
    }

    return true;
  }

  public transcode(
    buffer: ArrayBuffer,
    descriptor: Pick<Ktx2Descriptor, 'pixelWidth' | 'pixelHeight' | 'levelCount' | 'dfd' | 'universal'>,
    target: BasisTarget,
    signal?: AbortSignal,
  ): Promise<readonly Uint8Array[]> {
    if (signal?.aborted === true) {
      return Promise.reject(new DOMException('The operation was aborted.', 'AbortError'));
    }

    if (this._destroyed !== undefined) {
      return Promise.reject(this._destroyed);
    }

    if (this._pending.size >= pendingLimit || this._queuedBytes + this._activeBytes + buffer.byteLength > inputBudget) {
      return Promise.reject(new Error('Basis worker queue exceeds 32 requests or its 256 MiB input budget.'));
    }

    const id = this._nextId++;

    return new Promise((resolve, reject) => {
      const abort = (): void => {
        this._settle(id, new DOMException('The operation was aborted.', 'AbortError'));

        if (this._activeId === id) {
          try {
            this._worker?.postMessage({ kind: 'cancel', id });
          } catch (error) {
            this._stop(error instanceof Error ? error : new Error(String(error)));
          }
        }
      };

      this._pending.set(id, {
        buffer,
        message: {
          kind: 'transcode',
          id,
          target: target.id,
          width: descriptor.pixelWidth,
          height: descriptor.pixelHeight,
          levelCount: descriptor.levelCount,
          hasAlpha: descriptor.dfd.hasAlpha === true,
          mode: descriptor.universal,
        },
        resolve,
        reject,
        cleanup: () => signal?.removeEventListener('abort', abort),
      });
      this._queuedBytes += buffer.byteLength;
      signal?.addEventListener('abort', abort, { once: true });

      if (signal?.aborted === true) {
        abort();
      }

      if (!this._pending.has(id)) {
        return;
      }

      try {
        this._initialize();
        this._drain();
      } catch (error) {
        this._stop(error instanceof Error ? error : new Error(String(error)));
      }
    });
  }

  /** Terminates the worker and rejects queued, active and future work. */
  public destroy(): void {
    this._destroyed ??= new Error('Basis worker runtime was destroyed.');
    this._stop(this._destroyed);
  }

  private _initialize(): void {
    if (this._worker !== undefined) {
      return;
    }

    if (this._createWorker === undefined && typeof Worker !== 'function') {
      throw new Error('Basis KTX2 requires an available module Worker.');
    }

    const worker =
      this._createWorker?.() ??
      new Worker(new URL('basis/native/ktx2Native.worker.ts', import.meta.url), {
        type: 'module',
        name: 'ExoJS Basis KTX2',
      });
    this._worker = worker;

    worker.onmessage = ({ data }: MessageEvent<{ kind: string; id: number; message: string; levels: Uint8Array[] }>) => {
      if (this._worker !== worker) {
        return;
      }

      if (data.kind === 'ready') {
        this._ready = true;

        for (const done of this._startupWaiters) {
          done();
        }

        this._drain();
      } else if (data.kind === 'fatal') {
        this._stop(new Error(data.message));
      } else if (data.id === this._activeId && (data.kind === 'result' || data.kind === 'error' || data.kind === 'cancelled')) {
        this._activeId = undefined;
        this._activeBytes = 0;
        this._settle(data.id, data.kind === 'result' ? undefined : new Error(data.message || 'Basis request was cancelled.'), data.levels);
        this._drain();
      }
    };

    worker.onerror = event => {
      event.preventDefault();

      if (this._worker === worker) {
        this._stop(new Error(event.message || 'Basis worker failed.'));
      }
    };

    worker.onmessageerror = () => {
      if (this._worker === worker) {
        this._stop(new Error('Basis worker message decoding failed.'));
      }
    };

    worker.postMessage({ kind: 'init' });
  }

  private _drain(): void {
    if (!this._ready || this._activeId !== undefined || this._worker === undefined) {
      return;
    }

    const request = this._pending.values().next().value;

    if (request?.buffer === undefined) {
      return;
    }

    const { id } = request.message;

    try {
      // Copy only when the worker is free. The source cache retains its undetached buffer.
      const transferable = request.buffer.slice(0, request.buffer.byteLength);
      this._queuedBytes -= request.buffer.byteLength;
      request.buffer = undefined;
      this._activeBytes = transferable.byteLength;
      this._activeId = id;
      this._worker.postMessage({ ...request.message, buffer: transferable }, [transferable]);
    } catch (error) {
      this._activeId = undefined;
      this._activeBytes = 0;
      this._settle(id, error instanceof Error ? error : new Error(String(error)));
      this._drain();
    }
  }

  private _settle(id: number, error?: Error, levels: readonly Uint8Array[] = []): void {
    const request = this._pending.get(id);

    if (request === undefined) {
      return;
    }

    this._pending.delete(id);
    this._queuedBytes -= request.buffer?.byteLength ?? 0;
    request.buffer = undefined;
    request.cleanup();

    if (error === undefined) {
      request.resolve(levels);
    } else {
      request.reject(error);
    }
  }

  private _stop(error: Error): void {
    this._worker?.terminate();
    this._worker = undefined;
    this._ready = false;
    this._activeId = undefined;
    this._activeBytes = 0;

    for (const done of this._startupWaiters) {
      done(error);
    }

    for (const id of this._pending.keys()) {
      this._settle(id, error);
    }
  }
}
