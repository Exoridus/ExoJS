/**
 * Binary codec helpers: base64 decoding and stream decompression.
 *
 * These are zero-dependency wrappers over platform primitives (`atob` and the
 * native `DecompressionStream`), useful for save games, embedded binary blobs,
 * network payloads, and inline-encoded asset data (e.g. base64/gzip tile-layer
 * data in Tiled maps).
 *
 * Decompression is async because `DecompressionStream` is a streaming API.
 * Only the formats the platform implements natively are supported - notably
 * **not** `zstd`, which has no native browser decoder.
 */

/** Compression formats supported by the native `DecompressionStream`. */
export type DecompressFormat = 'gzip' | 'deflate' | 'deflate-raw';

/**
 * Decode a standard base64 string into raw bytes. Whitespace (newlines, spaces)
 * is ignored, so multi-line base64 blocks decode correctly.
 *
 * @throws If the input is not valid base64.
 */
const decodeBase64 = (input: string): Uint8Array => {
  const clean = input.replaceAll(/\s+/g, '');
  const binary = atob(clean);
  const length = binary.length;
  const bytes = new Uint8Array(length);

  for (let i = 0; i < length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }

  return bytes;
};

/**
 * Decompress a byte buffer using the native `DecompressionStream`.
 *
 * - `'gzip'` - gzip container (RFC 1952).
 * - `'deflate'` - zlib container (RFC 1950), Tiled's `zlib` compression.
 * - `'deflate-raw'` - raw DEFLATE with no header (RFC 1951).
 *
 * Pass the declared byte count as `maxBytes` to stop decoding oversized data.
 * @throws If the platform lacks `DecompressionStream`, the data is corrupt or the output exceeds the limit.
 */
const decompress = async (bytes: Uint8Array, format: DecompressFormat, maxBytes = Number.MAX_SAFE_INTEGER): Promise<Uint8Array> => {
  if (!Number.isSafeInteger(maxBytes) || maxBytes < 0) {
    throw new RangeError('Codec.decompress requires a non-negative integer byte limit.');
  }

  if (typeof DecompressionStream === 'undefined') {
    throw new Error('Codec.decompress requires the native DecompressionStream API.');
  }

  // Bound how much input the native transform can expand before the reader checks the output limit.
  let position = 0;
  const source = new ReadableStream<BufferSource>({
    pull(controller) {
      if (position === bytes.length) {
        controller.close();

        return;
      }

      const end = Math.min(position + 16384, bytes.length);
      controller.enqueue(bytes.subarray(position, end) as BufferSource);
      position = end;
    },
  });
  const reader = source.pipeThrough(new DecompressionStream(format)).getReader();

  const chunks: Uint8Array[] = [];
  let total = 0;

  for (;;) {
    const { done, value } = await reader.read();

    if (done) {
      break;
    }

    if (value.length > maxBytes - total) {
      await reader.cancel();

      throw new RangeError(`Decompressed data exceeds the limit of ${maxBytes} bytes.`);
    }

    chunks.push(value);
    total += value.length;
  }

  const out = new Uint8Array(total);
  let offset = 0;

  for (const chunk of chunks) {
    out.set(chunk, offset);
    offset += chunk.length;
  }

  return out;
};

/**
 * Binary codec facade, grouped as a namespace so the public API carries no
 * loose codec functions.
 */
export const Codec = {
  decodeBase64,
  decompress,
} as const;
