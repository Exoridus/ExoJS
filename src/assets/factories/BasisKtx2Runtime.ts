import basisWorkerUrl from './basis/native/ktx2Native.worker.ts?worker&url';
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
const startupDeadlineMs = 10_000;
const policyEventGraceMs = 100;

class BasisWorkerUnavailable extends Error {}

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
  private _clearStartup: (() => void) | undefined;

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

        const abort = (): void => {
          done(new DOMException('The operation was aborted.', 'AbortError'));
          this._abandonStartup();
        };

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
      if (error instanceof BasisWorkerUnavailable) {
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

        this._abandonStartup();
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

    const url = new URL(basisWorkerUrl, import.meta.url);
    let worker: Worker;

    try {
      worker =
        this._createWorker?.() ??
        new Worker(url, {
          type: 'module',
          name: 'ExoJS Basis KTX2',
        });
    } catch (error) {
      if (error instanceof DOMException && (error.name === 'SecurityError' || error.name === 'NotSupportedError')) {
        throw new BasisWorkerUnavailable('Basis module worker construction was denied.', { cause: error });
      }

      throw error;
    }

    this._worker = worker;
    this._watchStartup(worker, url.href);

    worker.onmessage = ({ data }: MessageEvent<{ kind: string; id: number; message: string; levels: Uint8Array[] }>) => {
      if (this._worker !== worker) {
        return;
      }

      if (data.kind === 'ready') {
        this._clearStartup?.();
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

    worker.onmessageerror = () => {
      if (this._worker === worker) {
        this._stop(new Error('Basis worker message decoding failed.'));
      }
    };

    worker.postMessage({ kind: 'init' });
  }

  private _watchStartup(worker: Worker, url: string): void {
    const realm = typeof document === 'undefined' ? globalThis : document;
    const owner = this._createWorker === undefined && typeof realm.addEventListener === 'function' ? realm : undefined;

    const stop = (error: Error): void => {
      if (this._worker === worker) {
        this._stop(error);
      }
    };

    const deadline = setTimeout(() => {
      stop(new Error(`Basis worker did not acknowledge startup within ${startupDeadlineMs} ms. Check the deployed worker artifact.`));
    }, startupDeadlineMs);
    let reportTimer: ReturnType<typeof setTimeout> | undefined;
    let policyDenied = false;
    const denied = (): void => stop(new BasisWorkerUnavailable('Basis module worker execution was denied by Content Security Policy.'));

    const policyViolation: EventListener = event => {
      const { isTrusted, disposition, effectiveDirective, blockedURI: blockedUrl } = event as SecurityPolicyViolationEvent;

      if (!isTrusted || disposition !== 'enforce' || effectiveDirective !== 'worker-src' || blockedUrl !== url) {
        return;
      }

      policyDenied = true;

      if (reportTimer !== undefined) {
        denied();
      }
    };

    owner?.addEventListener('securitypolicyviolation', policyViolation);

    this._clearStartup = () => {
      owner?.removeEventListener('securitypolicyviolation', policyViolation);
      clearTimeout(deadline);
      clearTimeout(reportTimer);
      this._clearStartup = undefined;
    };

    worker.onerror = event => {
      event.preventDefault();

      if (this._worker !== worker) {
        return;
      }

      if (this._ready || owner === undefined || Boolean(event.message)) {
        this._stop(new Error(event.message || 'Basis worker failed.'));
      } else if (policyDenied) {
        denied();
      } else {
        // The realm's policy violation and worker error are dispatched on separate task sources.
        reportTimer ??= setTimeout(
          () => stop(new Error('Basis worker script failed to start. Check the deployed worker artifact.')),
          policyEventGraceMs,
        );
      }
    };
  }

  private _abandonStartup(): void {
    if (this._worker !== undefined && !this._ready && this._pending.size === 0 && this._startupWaiters.size === 0) {
      this._stop(new DOMException('The operation was aborted.', 'AbortError'));
    }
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
    const worker = this._worker;
    this._worker = undefined;
    this._clearStartup?.();

    if (worker !== undefined) {
      worker.onmessage = null;
      worker.onerror = null;
      worker.onmessageerror = null;
      worker.terminate();
    }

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
