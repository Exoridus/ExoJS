import { DesktopError } from './DesktopError.ts';
import type { DesktopEnvironment, DesktopFileRoot, DesktopFileSource, DesktopWritableRoot } from './desktopTypes.ts';
import { encodeDesktopPath, parseUnsignedSize, validateEndpoint, validateEnvironment, validateRoot } from './desktopValidation.ts';
import { nativeRequest } from './nativeTransport.ts';

const abortError = (): DOMException => new DOMException('The operation was aborted.', 'AbortError');

interface PendingRequest {
  start(): void;
  cancel(): void;
}

/** Limits requests until their response bodies finish, not merely until headers arrive. */
class RequestGate {
  private active = 0;
  private readonly queue: PendingRequest[] = [];
  private readonly concurrency: number;
  private readonly maxQueued: number;

  public constructor(concurrency: number, maxQueued: number) {
    this.concurrency = concurrency;
    this.maxQueued = maxQueued;
  }

  public run<T>(signal: AbortSignal, operation: () => Promise<T>): Promise<T> {
    if (signal.aborted) {
      return Promise.reject(abortError());
    }

    if (this.active >= this.concurrency && this.queue.length >= this.maxQueued) {
      return Promise.reject(new DesktopError('busy', 'The native request queue is full.'));
    }

    return new Promise<T>((resolve, reject) => {
      const request: PendingRequest = {
        start: () => {
          signal.removeEventListener('abort', request.cancel);

          if (signal.aborted) {
            reject(abortError());

            return;
          }

          this.active++;
          void Promise.resolve()
            .then(operation)
            .then(resolve, reject)
            .finally(() => {
              this.active--;

              while (this.active < this.concurrency && this.queue.length > 0) {
                this.queue.shift()?.start();
              }
            });
        },
        cancel: () => {
          const index = this.queue.indexOf(request);

          if (index >= 0) {
            this.queue.splice(index, 1);
          }

          signal.removeEventListener('abort', request.cancel);
          reject(abortError());
        },
      };

      if (this.active < this.concurrency) {
        request.start();
      } else {
        this.queue.push(request);
        signal.addEventListener('abort', request.cancel, { once: true });
      }
    });
  }
}

const checkStatus = (response: Response, expected: number): void => {
  if (response.status !== expected) {
    throw new DesktopError('host', `Native request failed with status ${response.status}.`, response.status);
  }
};

/** Bounded binary reads avoid JSON/base64 expansion and unbounded arrayBuffer allocation. */
export const readBoundedBody = async (response: Response, limit: number, exactLength?: number): Promise<Uint8Array<ArrayBuffer>> => {
  const declared = response.headers.get('Content-Length');

  if (declared !== null) {
    const length = parseUnsignedSize(declared, 'Content-Length');

    if (length > BigInt(limit) || (exactLength !== undefined && length !== BigInt(exactLength))) {
      await response.body?.cancel();
      throw new DesktopError('protocol', 'Native response length does not match the permitted byte range.');
    }
  }

  if (response.body === null) {
    if (exactLength !== undefined && exactLength !== 0) {
      throw new DesktopError('protocol', 'Native response body is missing.');
    }

    return new Uint8Array(0);
  }

  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  const output = exactLength === undefined ? undefined : new Uint8Array(exactLength);
  let length = 0;

  try {
    for (;;) {
      const next = await reader.read();

      if (next.done) {
        break;
      }

      if (length + next.value.byteLength > limit || (exactLength !== undefined && length + next.value.byteLength > exactLength)) {
        await reader.cancel();
        throw new DesktopError('protocol', 'Native response exceeded its bounded byte range.');
      }

      if (output === undefined) {
        chunks.push(next.value);
      } else {
        output.set(next.value, length);
      }

      length += next.value.byteLength;
    }
  } finally {
    reader.releaseLock();
  }

  if (exactLength !== undefined && length !== exactLength) {
    throw new DesktopError('protocol', 'Native response was truncated.');
  }

  if (output !== undefined) {
    return output;
  }

  const result = new Uint8Array(length);
  let offset = 0;

  for (const chunk of chunks) {
    result.set(chunk, offset);
    offset += chunk.byteLength;
  }

  return result;
};

/** Optional asynchronous native services. No engine update or draw call depends on this object. */
export class DesktopRuntime {
  public readonly environment: DesktopEnvironment;
  private readonly endpoint: string;
  private readonly fetcher: typeof globalThis.fetch;
  private readonly lifetime = new AbortController();
  private readonly gate: RequestGate;
  private closed = false;

  /** Use connectDesktop so the endpoint and response contract are validated. */
  public constructor(environment: DesktopEnvironment, endpoint: string, fetcher: typeof globalThis.fetch, maxQueuedRequests = 64) {
    if (!Number.isSafeInteger(maxQueuedRequests) || maxQueuedRequests < 0 || maxQueuedRequests > 1024) {
      throw new DesktopError('bounds', 'The native pending request limit must be an integer from 0 to 1024.');
    }

    this.environment = validateEnvironment(environment);
    this.endpoint = validateEndpoint(endpoint);
    this.fetcher = fetcher;
    this.gate = new RequestGate(environment.limits.maxConcurrentRequests, maxQueuedRequests);
  }

  public async openFile(root: DesktopFileRoot, path: string, signal?: AbortSignal): Promise<DesktopFileSource> {
    validateRoot(root, this.environment);
    const route = `/__exo/fs/${root}/${encodeDesktopPath(path)}`;
    const size = await this.request(route, { method: 'HEAD' }, signal, response => {
      checkStatus(response, 200);

      return Promise.resolve(parseUnsignedSize(response.headers.get('Content-Length'), 'Content-Length'));
    });
    const sourceLifetime = new AbortController();
    let closed = false;

    return Object.freeze({
      size,
      root,
      path,
      read: async (offset: bigint, length: number, requestSignal?: AbortSignal): Promise<Uint8Array<ArrayBuffer>> => {
        this.assertOpen();

        if (closed) {
          throw new DesktopError('closed', 'The native file source is closed.');
        }

        if (
          typeof offset !== 'bigint' ||
          offset < 0n ||
          !Number.isSafeInteger(length) ||
          length < 0 ||
          length > this.environment.limits.maxReadBytes ||
          offset + BigInt(length) > size
        ) {
          throw new DesktopError('bounds', 'The requested range exceeds the source size or read limit.');
        }

        const combined = requestSignal === undefined ? sourceLifetime.signal : AbortSignal.any([sourceLifetime.signal, requestSignal]);
        combined.throwIfAborted();

        if (length === 0) {
          return new Uint8Array(0);
        }

        const end = offset + BigInt(length) - 1n;

        return this.request(route, { headers: { Range: `bytes=${offset}-${end}` } }, combined, async response => {
          checkStatus(response, 206);
          const expected = `bytes ${offset}-${end}/${size}`;

          if (response.headers.get('Content-Range') !== expected) {
            await response.body?.cancel();
            throw new DesktopError('protocol', 'Native response returned a different byte range or file size.');
          }

          return readBoundedBody(response, length, length);
        });
      },
      close: (): void => {
        closed = true;
        sourceLifetime.abort();
      },
    });
  }

  /** PUT replaces one file atomically. Bytes are snapshotted once so queued writes cannot observe caller mutation. */
  public async writeFile(root: DesktopWritableRoot, path: string, bytes: Uint8Array<ArrayBuffer>, signal?: AbortSignal): Promise<void> {
    validateRoot(root, this.environment);

    if (root === ('content' as DesktopWritableRoot)) {
      throw new DesktopError('unsupported', 'Installed content is read-only.');
    }

    if (!(bytes instanceof Uint8Array) || bytes.byteLength > this.environment.limits.maxWriteBytes) {
      throw new DesktopError('bounds', 'The file exceeds the native write limit.');
    }

    const route = `/__exo/fs/${root}/${encodeDesktopPath(path)}`;
    const snapshot = new Uint8Array(bytes);
    await this.request(
      route,
      { method: 'PUT', headers: { 'Content-Type': 'application/octet-stream' }, body: snapshot },
      signal,
      async response => {
        if (response.status !== 200 && response.status !== 201 && response.status !== 204) {
          checkStatus(response, 204);
        }

        await readBoundedBody(response, 4096);
      },
    );
  }

  /** Requests borderless fullscreen. It does not change swap interval or exclusive display mode. */
  public async setFullscreen(enabled: boolean, signal?: AbortSignal): Promise<void> {
    if (!this.environment.capabilities.window.fullscreen) {
      throw new DesktopError('unsupported', 'Native fullscreen is not enabled.');
    }

    if (typeof enabled !== 'boolean') {
      throw new TypeError('Fullscreen requires a boolean.');
    }

    await this.control({ action: 'window.fullscreen', enabled }, signal);
  }

  /** Starts the host's cooperative shutdown sequence. */
  public async quit(signal?: AbortSignal): Promise<void> {
    if (!this.environment.capabilities.shutdown) {
      throw new DesktopError('unsupported', 'Cooperative shutdown is unavailable.');
    }

    await this.control({ action: 'quit' }, signal);
  }

  /** Call after awaiting application teardown in the exo:shutdown listener. */
  public async acknowledgeShutdown(signal?: AbortSignal): Promise<void> {
    if (!this.environment.capabilities.shutdown) {
      throw new DesktopError('unsupported', 'Cooperative shutdown is unavailable.');
    }

    await this.control({ action: 'shutdown.complete' }, signal);
  }

  /** Registers a one-shot shutdown task. Failure does not acknowledge successful teardown. */
  public onShutdown(teardown: () => void | Promise<void>, events: EventTarget = globalThis): () => void {
    this.assertOpen();
    const listener = (): void => {
      void Promise.resolve()
        .then(teardown)
        .then(() => this.acknowledgeShutdown())
        .catch(error => {
          events.dispatchEvent(new CustomEvent('exo:shutdown-error', { detail: error }));
        });
    };
    events.addEventListener('exo:shutdown', listener, { once: true });

    return () => events.removeEventListener('exo:shutdown', listener);
  }

  /** Cancels all this client's queued/in-flight I/O without requesting application exit. */
  public dispose(): void {
    if (!this.closed) {
      this.closed = true;
      this.lifetime.abort();
    }
  }

  private assertOpen(): void {
    if (this.closed) {
      throw new DesktopError('closed', 'The native runtime client is disposed.');
    }
  }

  private async control(message: Readonly<Record<string, string | boolean>>, signal?: AbortSignal): Promise<void> {
    await this.request(
      '/__exo/control',
      { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(message) },
      signal,
      async response => {
        checkStatus(response, 200);
        const bytes = await readBoundedBody(response, 4096);
        let value: unknown;

        try {
          value = JSON.parse(new TextDecoder().decode(bytes));
        } catch {
          throw new DesktopError('protocol', 'Invalid native control acknowledgement.');
        }

        if (typeof value !== 'object' || value === null || !('ok' in value) || value.ok !== true) {
          throw new DesktopError('protocol', 'Native control action was not acknowledged.');
        }
      },
    );
  }

  private async request<T>(
    route: string,
    init: RequestInit,
    signal: AbortSignal | undefined,
    read: (response: Response) => Promise<T>,
  ): Promise<T> {
    this.assertOpen();
    const combined = signal === undefined ? this.lifetime.signal : AbortSignal.any([this.lifetime.signal, signal]);

    return this.gate.run(combined, () =>
      nativeRequest(this.endpoint, route, this.fetcher, { ...init, signal: combined }, read, this.environment.capabilities.cancellation),
    );
  }
}
