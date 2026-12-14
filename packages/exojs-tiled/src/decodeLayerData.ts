// Pre-validation decode pass for Tiled tile-layer data.
//
// Tiled can store tile-layer GIDs as plain CSV (a JSON array), or as a base64
// string that is optionally gzip/zlib/zstd compressed. The rest of the pipeline
// (validation, `TiledMap`, `toTileMap`) only deals with the decoded `number[]`
// GID array, so this pass runs first - during the async load phase - and
// rewrites any base64/compressed `data` (and infinite-map `chunks[].data`) into
// plain GID arrays in place. After it runs, the document looks like a CSV map to
// every downstream stage, which stays synchronous and unchanged.

import { Codec } from '@codexo/exojs';

import { exceedsTileBudget, TiledFormatError } from './validate';

/** Read a little-endian Uint32 GID array out of a decoded byte buffer. */
const bytesToGids = (bytes: Uint8Array, source: string, path: string): number[] => {
  if (bytes.length % 4 !== 0) {
    throw new TiledFormatError(source, path, `decoded tile data length ${bytes.length} is not a multiple of 4`);
  }

  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const count = bytes.length / 4;
  const gids = new Array<number>(count);

  for (let i = 0; i < count; i++) {
    gids[i] = view.getUint32(i * 4, true); // Tiled writes little-endian.
  }

  return gids;
};

/** Decode one base64 `data` string into a GID array, applying any compression. */
const decodeBase64Gids = async (
  data: string,
  compression: unknown,
  source: string,
  path: string,
  limit: number,
  signal?: AbortSignal,
): Promise<number[]> => {
  let bytes = Codec.decodeBase64(data);

  if (compression === 'gzip') {
    bytes = await Codec.decompress(bytes, 'gzip', limit);
  } else if (compression === 'zlib') {
    bytes = await Codec.decompress(bytes, 'deflate', limit);
  } else if (compression === 'zstd') {
    throw new TiledFormatError(
      source,
      path,
      'zstd-compressed tile data is not supported (no native decoder; re-export with gzip/zlib or uncompressed)',
    );
  } else if (compression !== undefined && compression !== '') {
    throw new TiledFormatError(source, path, `unsupported tile layer compression ${JSON.stringify(compression)}`);
  }

  signal?.throwIfAborted();

  if (bytes.byteLength !== limit) {
    throw new TiledFormatError(source, path, `expected ${limit} bytes, got ${bytes.byteLength}`);
  }

  return bytesToGids(bytes, source, path);
};

interface Payload {
  readonly block: Record<string, unknown>;
  readonly data: string;
  readonly compression: unknown;
  readonly path: string;
  readonly bytes: number;
}

/** Check the whole map before starting any decompressor. Sparse layers count only their stored chunks. */
export const decodeTiledLayerData = async (raw: unknown, source: string, bounded = false, signal?: AbortSignal): Promise<unknown> => {
  const pending: Payload[] = [];
  const encoded: Array<Record<string, unknown>> = [];
  let cells = 0;
  let blocks = 0;

  const collect = (layer: Record<string, unknown>, block: Record<string, unknown>, path: string): void => {
    const { width, height, data } = block;
    const base64 = layer.encoding === 'base64';

    if (!bounded && !base64) {
      return;
    }

    if (
      typeof width !== 'number' ||
      typeof height !== 'number' ||
      !Number.isSafeInteger(width) ||
      !Number.isSafeInteger(height) ||
      width < 0 ||
      height < 0
    ) {
      throw new TiledFormatError(source, path, 'invalid tile block width or height');
    }

    const size = width * height;
    cells += size;

    if (!Number.isSafeInteger(size * 4) || (bounded && exceedsTileBudget(cells, ++blocks))) {
      throw new TiledFormatError(source, path, 'tile data exceeds the cell or block limit');
    }

    if (bounded && Array.isArray(data) && data.length !== size) {
      throw new TiledFormatError(source, path, `expected ${size} cells, got ${data.length}`);
    }

    if (base64 && typeof data === 'string') {
      pending.push({ block, data, compression: layer.compression, path, bytes: size * 4 });
    }
  };

  const visit = (layers: unknown, path: string, depth: number): void => {
    if (!Array.isArray(layers)) {
      return;
    }

    if (bounded && depth > 128) {
      throw new TiledFormatError(source, path, 'layer nesting limit exceeded');
    }

    for (const [i, value] of (layers as unknown[]).entries()) {
      if (typeof value !== 'object' || value === null) {
        continue;
      }

      const layer = value as Record<string, unknown>;
      const at = `${path}[${i}]`;

      if (layer.type === 'group') {
        visit(layer.layers, `${at}.layers`, depth + 1);
      } else if (layer.type === 'tilelayer') {
        if (layer.data !== undefined) {
          collect(layer, layer, `${at}.data`);
        }

        if (Array.isArray(layer.chunks)) {
          for (const [index, chunk] of (layer.chunks as unknown[]).entries()) {
            if (typeof chunk === 'object' && chunk !== null) {
              collect(layer, chunk as Record<string, unknown>, `${at}.chunks[${index}].data`);
            }
          }
        }

        if (layer.encoding === 'base64') {
          encoded.push(layer);
        }
      }
    }
  };

  if (typeof raw === 'object' && raw !== null) {
    visit((raw as Record<string, unknown>).layers, 'layers', 1);
  }

  const decode = async ({ block, data, compression, path, bytes }: Payload): Promise<void> => {
    signal?.throwIfAborted();

    try {
      block.data = await decodeBase64Gids(data, compression, source, path, bytes, signal);
    } catch (error) {
      signal?.throwIfAborted();

      if (error instanceof TiledFormatError) {
        throw error;
      }

      throw new TiledFormatError(source, path, String(error));
    }
  };

  for (let i = 0; i < pending.length; i += 4) {
    await Promise.all(pending.slice(i, i + 4).map(decode));
  }

  for (const layer of encoded) {
    delete layer.encoding;
    delete layer.compression;
  }

  return raw;
};
