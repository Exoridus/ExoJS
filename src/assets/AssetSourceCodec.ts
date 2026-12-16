import type { AssetLocator } from './canonicalKey';

/**
 * What a codec is told about the acquisition it is decoding.
 * @advanced
 */
export interface SourceCodecContext {
  /** The canonical locator the representation was acquired from. */
  readonly locator: AssetLocator;
  /** Actual stored format suffix, without a dot, when supplied by packed content. */
  readonly format?: string;
  /**
   * Cancellation signal of the load this decode belongs to. Honour it in any
   * long-running decode; `undefined` means the caller started the load without
   * a cancellation channel.
   */
  readonly signal?: AbortSignal | undefined;
  /** Optional hard admission limit selected by the asset type, in acquired bytes. */
  readonly maxBytes?: number;
}

/**
 * Turns an acquired representation into the normalized source an
 * {@link AssetFactory} builds a resource from.
 *
 * The contract is deliberately asymmetric. A codec describes how source data
 * ARRIVES - over the network, or as a slice of a container - and how the
 * representation that arrived is read back:
 *
 * ```text
 * Response       -> Stored -> Source
 * container bytes -> Stored -> Source
 * ```
 *
 * `Stored` is the representation worth keeping: what came off the wire, before
 * any interpretation that would have to be redone anyway. Splitting it from
 * `Source` is what lets a later cache persist exactly the acquired form rather
 * than a re-encoded approximation of it. When no such split is useful, leave
 * `Stored` at its default and make `decode` the identity.
 *
 * A codec validates the REPRESENTATION - well-formed JSON, a recognised
 * container header, a supported version. It must not build runtime objects:
 * compiling a module, creating a GPU resource or attaching a media element is
 * the factory's work, and failures there are construction failures, not source
 * failures.
 * @advanced
 */
export interface AssetSourceCodec<Source, Stored = Source> {
  /** Read the representation out of a network response. */
  fromResponse(response: Response, context: SourceCodecContext): Promise<Stored>;
  /**
   * Read the representation out of bytes the application already holds - a
   * slice of an asset container, or any other in-memory acquisition.
   *
   * Omit it when the type cannot be built from bytes alone (it needs response
   * headers, or a URL a browser primitive must own). Such a type cannot be
   * packed into a container, and attempting it reports that specifically rather
   * than failing somewhere inside a decode.
   */
  fromBytes?(bytes: ArrayBuffer, context: SourceCodecContext): Promise<Stored>;
  /** Interpret a stored representation as the source a factory consumes. */
  decode(stored: Stored, context: SourceCodecContext): Promise<Source>;
}

const binaryLimit = (maximum: number | undefined): number | undefined => {
  if (maximum !== undefined && (!Number.isSafeInteger(maximum) || maximum < 0)) {
    throw new TypeError('Binary asset maxBytes must be a nonnegative safe integer.');
  }

  return maximum;
};

const binaryLimitError = (maximum: number): RangeError => new RangeError(`Binary asset exceeds maxBytes (${maximum}).`);

const checkBinaryBytes = (bytes: ArrayBuffer, context: SourceCodecContext): ArrayBuffer => {
  context.signal?.throwIfAborted();
  const maximum = binaryLimit(context.maxBytes);

  if (maximum !== undefined && bytes.byteLength > maximum) {
    throw binaryLimitError(maximum);
  }

  return bytes;
};

const readBinaryResponse = async (response: Response, context: SourceCodecContext): Promise<ArrayBuffer> => {
  const maximum = binaryLimit(context.maxBytes);

  if (maximum === undefined) {
    return response.arrayBuffer();
  }

  context.signal?.throwIfAborted();
  const declared = response.headers.get('content-length');

  if (declared !== null && Number(declared) > maximum) {
    await response.body?.cancel().catch(() => undefined);

    throw binaryLimitError(maximum);
  }

  if (response.body === null) {
    return new ArrayBuffer(0);
  }

  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;

  const abort = (): void => {
    void reader.cancel(context.signal?.reason).catch(() => undefined);
  };

  context.signal?.addEventListener('abort', abort, { once: true });

  try {
    for (;;) {
      context.signal?.throwIfAborted();
      const chunk = await reader.read();
      context.signal?.throwIfAborted();

      if (chunk.done) {
        break;
      }

      if (chunk.value.byteLength > maximum - total) {
        throw binaryLimitError(maximum);
      }

      chunks.push(chunk.value);
      total += chunk.value.byteLength;
    }
  } catch (error) {
    await reader.cancel(error).catch(() => undefined);

    throw error;
  } finally {
    context.signal?.removeEventListener('abort', abort);
    reader.releaseLock();
  }

  const bytes = new Uint8Array(total);
  let offset = 0;

  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }

  return bytes.buffer;
};

/** Raw bytes, kept unchanged. An optional source-byte limit rejects before accumulating an oversized body. */
export const binarySourceCodec: AssetSourceCodec<ArrayBuffer> = {
  fromResponse: readBinaryResponse,
  fromBytes: (bytes, context) => Promise.resolve(checkBinaryBytes(bytes, context)),
  decode: (stored, context) => Promise.resolve(checkBinaryBytes(stored, context)),
};

/** UTF-8 text, stored as text. */
export const textSourceCodec: AssetSourceCodec<string> = {
  fromResponse: response => response.text(),
  fromBytes: bytes => Promise.resolve(new TextDecoder().decode(bytes)),
  decode: stored => Promise.resolve(stored),
};

/**
 * JSON, stored as the text that arrived rather than as the parsed value.
 *
 * Keeping the text is what makes the stored form byte-exact: a parsed value
 * round-trips through key order, number formatting and `undefined` handling
 * that the response never had. Parsing is cheap enough to repeat on read.
 */
export const jsonSourceCodec: AssetSourceCodec<unknown, string> = {
  fromResponse: response => response.text(),
  fromBytes: bytes => Promise.resolve(new TextDecoder().decode(bytes)),
  decode: stored => Promise.resolve(JSON.parse(stored)),
};

/**
 * A `Blob`, kept and handed on unchanged. The browser may hold its data out of
 * the JavaScript heap, which suits media and other large payloads.
 */
export const blobSourceCodec: AssetSourceCodec<Blob> = {
  fromResponse: response => response.blob(),
  fromBytes: bytes => Promise.resolve(new Blob([bytes])),
  decode: stored => Promise.resolve(stored),
};
