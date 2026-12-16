import { AssetNetworkError } from '#assets/AssetNetworkError';

import { AssetPackError } from './AssetPackError';
import type { AssetPackSource } from './AssetPackSource';

/** HTTP acquisition policies for an {@link HttpAssetPackSource}. */
export interface HttpAssetPackSourceOptions {
  readonly fetch?: typeof fetch;
  readonly headers?: HeadersInit;
  /** Explicit maximum for an initial whole-file response. Zero, the default, refuses it before reading the body. */
  readonly maxFallbackBytes?: number;
  /** The caller guarantees that the URL identifies immutable bytes. Otherwise a strong ETag is required. */
  readonly immutable?: boolean;
}

const HEADER_BYTES = 160;

const isStrongEtag = (value: string | null): value is string => {
  if (value === null || value.length < 2 || !value.startsWith('"') || value.at(-1) !== '"') {
    return false;
  }

  for (let index = 1; index < value.length - 1; index++) {
    const code = value.charCodeAt(index);

    if (!(code === 0x21 || (code >= 0x23 && code <= 0x7e) || (code >= 0x80 && code <= 0xff))) {
      return false;
    }
  }

  return true;
};

const cancelResponse = (response: Response): void => {
  void response.body?.cancel().catch(() => undefined);
};

const contentLength = (response: Response): number | undefined => {
  const value = response.headers.get('content-length');

  if (value === null) {
    return undefined;
  }

  const size = Number(value);

  if (!/^\d+$/.test(value) || !Number.isSafeInteger(size) || size < 0) {
    cancelResponse(response);

    throw new AssetPackError('source', 'The response has an invalid Content-Length.');
  }

  return size;
};

const boundedContentLength = (response: Response, limit: number, exact?: number): number | undefined => {
  const declared = contentLength(response);

  if (declared !== undefined && (declared > limit || (exact !== undefined && declared !== exact))) {
    cancelResponse(response);

    throw new AssetPackError('source', 'The response byte count does not match the permitted range.');
  }

  return declared;
};

/** A bounded stream read also handles servers that omit or misstate Content-Length. */
const readBody = async (response: Response, limit: number, signal: AbortSignal, exact?: number): Promise<Uint8Array<ArrayBuffer>> => {
  const declared = boundedContentLength(response, limit, exact);

  if (signal.aborted) {
    cancelResponse(response);
    signal.throwIfAborted();
  }

  const reader = response.body?.getReader();

  if (reader === undefined) {
    if ((exact ?? declared ?? 0) !== 0) {
      throw new AssetPackError('source', 'The response has no body for a nonempty byte range.');
    }

    return new Uint8Array(0);
  }

  const maximum = exact ?? declared ?? limit;
  let output = new Uint8Array(exact ?? declared ?? Math.min(limit, 64 * 1024));

  const abort = (): void => {
    void reader.cancel(signal.reason).catch(() => undefined);
  };

  signal.addEventListener('abort', abort, { once: true });

  let length = 0;

  try {
    for (;;) {
      signal.throwIfAborted();

      const { done, value } = await reader.read();

      signal.throwIfAborted();

      if (done) {
        break;
      }

      if (value.byteLength > maximum - length) {
        void reader.cancel().catch(() => undefined);

        throw new AssetPackError('limit', 'The response exceeded its bounded byte count.');
      }

      if (value.byteLength > output.length - length) {
        const expanded = new Uint8Array(Math.min(maximum, Math.max(length + value.byteLength, output.length * 2)));

        expanded.set(output);
        output = expanded;
      }

      output.set(value, length);
      length += value.byteLength;
    }

    if ((exact !== undefined && length !== exact) || (declared !== undefined && length !== declared)) {
      throw new AssetPackError('source', 'The response ended before the declared byte count.');
    }

    return output.length === length ? output : output.subarray(0, length);
  } finally {
    signal.removeEventListener('abort', abort);
    reader.releaseLock();
  }
};

/** Fetches exact, version-bound ranges and never silently downloads an unbounded whole file. */
export class HttpAssetPackSource implements AssetPackSource {
  public readonly url: string;
  private readonly _fetch: typeof fetch;
  private readonly _headers: Headers;
  private readonly _maxFallbackBytes: number;
  private readonly _immutable: boolean;
  private readonly _lifetime = new AbortController();
  private _length = 0;
  private _etag: string | undefined;
  private _prefix: Uint8Array<ArrayBuffer> | undefined;
  private _whole: Uint8Array<ArrayBuffer> | undefined;
  private _opening: Promise<void> | undefined;
  private _opened = false;

  public constructor(url: string | URL, options: HttpAssetPackSourceOptions = {}) {
    this.url = String(url);
    this._fetch = options.fetch ?? globalThis.fetch.bind(globalThis);
    this._headers = new Headers(options.headers);
    this._maxFallbackBytes = options.maxFallbackBytes ?? 0;
    this._immutable = options.immutable ?? false;

    if (!Number.isSafeInteger(this._maxFallbackBytes) || this._maxFallbackBytes < 0) {
      throw new AssetPackError('limit', 'maxFallbackBytes must be a nonnegative safe integer.');
    }
  }

  public get byteLength(): number {
    if (!this._opened || this._lifetime.signal.aborted) {
      throw new AssetPackError('state', 'Open the HTTP source before reading its length.');
    }

    return this._length;
  }

  /** Read the fixed header and bind every later read to the same representation. */
  public async open(signal?: AbortSignal): Promise<void> {
    this._lifetime.signal.throwIfAborted();
    signal?.throwIfAborted();

    if (this._opened) {
      return;
    }

    if (this._opening === undefined) {
      const combined = this._signal(signal);
      const opening = this._open(combined).finally(() => {
        if (this._opening === opening) {
          this._opening = undefined;
        }
      });

      this._opening = opening;
    }

    await this._opening;
    signal?.throwIfAborted();
  }

  public async read(offset: number, length: number, signal?: AbortSignal): Promise<Uint8Array<ArrayBuffer>> {
    const combined = this._signal(signal);

    combined.throwIfAborted();

    if (!this._opened) {
      throw new AssetPackError('state', 'Open the HTTP source before reading its bytes.');
    }

    if (
      !Number.isSafeInteger(offset) ||
      !Number.isSafeInteger(length) ||
      offset < 0 ||
      length < 0 ||
      offset > this._length ||
      length > this._length - offset
    ) {
      throw new AssetPackError('source', 'The requested byte range is outside the source.');
    }

    if (length === 0) {
      return new Uint8Array(0);
    }

    const held = this._whole ?? this._prefix;

    if (held !== undefined && offset + length <= held.byteLength) {
      return held.subarray(offset, offset + length);
    }

    const response = await this._request(offset, offset + length - 1, combined);

    this._validateRange(response, offset, offset + length - 1, this._length);

    if (this._etag !== undefined && response.headers.get('etag') !== this._etag) {
      cancelResponse(response);

      throw new AssetPackError('source', 'The ETag changed or disappeared during range acquisition.');
    }

    return readBody(response, length, combined, length);
  }

  public close(): void {
    this._lifetime.abort(new DOMException('The ExoPack source was closed.', 'AbortError'));
    this._prefix = undefined;
    this._whole = undefined;
    this._opened = false;
  }

  private _signal(signal?: AbortSignal): AbortSignal {
    return signal === undefined ? this._lifetime.signal : AbortSignal.any([this._lifetime.signal, signal]);
  }

  private async _request(first: number, last: number, signal: AbortSignal): Promise<Response> {
    const headers = new Headers(this._headers);

    headers.set('Range', `bytes=${first}-${last}`);

    if (this._etag !== undefined) {
      headers.set('If-Match', this._etag);
    }

    let response: Response;

    try {
      response = await this._fetch(this.url, { headers, signal });
    } catch (error) {
      signal.throwIfAborted();

      throw new AssetNetworkError({ url: this.url, message: 'ExoPack range acquisition failed.', cause: error });
    }

    if (signal.aborted) {
      cancelResponse(response);
      signal.throwIfAborted();
    }

    if (!response.ok) {
      cancelResponse(response);

      throw new AssetNetworkError({
        url: this.url,
        message: 'ExoPack range acquisition failed.',
        status: response.status,
        statusText: response.statusText,
      });
    }

    const encoding = response.headers.get('content-encoding');

    if (encoding !== null && encoding.trim().toLowerCase() !== 'identity') {
      cancelResponse(response);

      throw new AssetPackError('source', 'A content-encoded response cannot be addressed by container byte offsets.');
    }

    return response;
  }

  private _validateRange(response: Response, first: number, last: number, total?: number): number {
    const match = /^bytes (\d+)-(\d+)\/(\d+)$/.exec(response.headers.get('content-range')?.trim() ?? '');
    const start = Number(match?.[1]);
    const end = Number(match?.[2]);
    const size = Number(match?.[3]);

    if (
      response.status !== 206 ||
      match === null ||
      !Number.isSafeInteger(start) ||
      !Number.isSafeInteger(end) ||
      !Number.isSafeInteger(size) ||
      size <= 0 ||
      start !== first ||
      end !== Math.min(last, size - 1) ||
      end < start ||
      (total !== undefined && size !== total)
    ) {
      cancelResponse(response);

      throw new AssetPackError('source', 'The response does not describe the exact requested Content-Range and file version.');
    }

    return size;
  }

  private async _open(signal: AbortSignal): Promise<void> {
    const response = await this._request(0, HEADER_BYTES - 1, signal);

    if (response.status === 200) {
      if (this._maxFallbackBytes === 0) {
        cancelResponse(response);

        throw new AssetPackError('source', 'The server ignored Range. Enable byte ranges or explicitly bound maxFallbackBytes.');
      }

      const whole = await readBody(response, this._maxFallbackBytes, signal);

      signal.throwIfAborted();
      this._whole = whole;
      this._length = whole.byteLength;
    } else {
      const total = this._validateRange(response, 0, HEADER_BYTES - 1);
      const etag = response.headers.get('etag');
      const strong = isStrongEtag(etag) ? etag : undefined;

      if (strong === undefined && !this._immutable) {
        cancelResponse(response);

        throw new AssetPackError('source', 'Range loading requires a strong exposed ETag or an explicitly immutable content URL.');
      }

      const prefix = await readBody(response, Math.min(HEADER_BYTES, total), signal, Math.min(HEADER_BYTES, total));

      signal.throwIfAborted();
      this._prefix = prefix;
      this._etag = strong;
      this._length = total;
    }

    this._opened = true;
  }
}
