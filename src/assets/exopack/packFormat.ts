import { AssetDecodeError } from '#assets/AssetDecodeError';

export const ASSET_PACK_HEADER_SIZE = 160;
export const ASSET_PACK_INDEX_HEADER_SIZE = 64;
export const ASSET_PACK_ASSET_ROW_SIZE = 112;
export const ASSET_PACK_BLOCK_ROW_SIZE = 112;
export const ASSET_PACK_VERSION = 1;

/** Compression applied to a stored block. Use none for uncompressed bytes or deflate-raw for a raw DEFLATE stream. */
export type AssetPackCodec = 'none' | 'deflate-raw';

/** Limits are checked before allocations or decoder invocation. */
export interface AssetPackLimits {
  readonly maxIndexBytes?: number;
  readonly maxAssets?: number;
  readonly maxBlocks?: number;
  readonly maxBlockBytes?: number;
  readonly maxReadBytes?: number;
}

export const DEFAULT_ASSET_PACK_LIMITS = Object.freeze({
  maxIndexBytes: 64 * 1024 * 1024,
  maxAssets: 1_000_000,
  maxBlocks: 1_000_000,
  maxBlockBytes: 16 * 1024 * 1024,
  maxReadBytes: 256 * 1024 * 1024,
});

/** Locates the index and signature within an ExoPack file. Offsets and lengths are measured in bytes. */
export interface AssetPackHeader {
  readonly flags: number;
  readonly byteLength: number;
  readonly indexOffset: number;
  readonly indexLength: number;
  readonly signatureOffset: number;
  readonly signatureLength: number;
  readonly alignment: number;
  readonly indexHash: string;
}

/** A byte range within a decoded block. An asset can span several blocks. */
export interface AssetPackSpan {
  readonly block: number;
  readonly offset: number;
  readonly length: number;
}

/** Logical identity and physical representation remain independent. */
export interface AssetPackEntry {
  readonly key: string;
  readonly type: string;
  readonly format: string;
  readonly size: number;
  readonly storedSize: number;
  readonly hash: string;
  readonly spans: readonly AssetPackSpan[];
  readonly dependencies: readonly string[];
  readonly variant?: string;
  readonly options?: unknown;
}

/** Describes one stored block. Use storedSize for the byte range to read and decodedSize for the size after decoding. */
export interface AssetPackBlock {
  readonly offset: number;
  readonly storedSize: number;
  readonly decodedSize: number;
  readonly codec: AssetPackCodec;
  readonly hash: string;
  readonly contentHash: string;
  readonly keyId?: string;
  readonly nonce?: Uint8Array<ArrayBuffer>;
}

export const failAssetPack: (message: string) => never = message => {
  throw new AssetDecodeError({ message: `Invalid ExoPack: ${message}`, assetType: 'exopack' });
};

export const packHex = (bytes: Uint8Array): string => {
  let text = '';

  for (const byte of bytes) {
    text += byte.toString(16).padStart(2, '0');
  }

  return text;
};

/** Controls and unmatched UTF-16 surrogates cannot be represented as canonical UTF-8 names. @internal */
export const invalidPackStringCharacters = (value: string): boolean => {
  for (const character of value) {
    const code = character.codePointAt(0) ?? 0;

    if (code < 32 || code === 127 || (code >= 0xd800 && code <= 0xdfff)) {
      return true;
    }
  }

  return false;
};

/** Normalize authoring keys; on-disk keys must already have this form. */
export const normalizeAssetPackKey = (key: string): string => {
  if (typeof key !== 'string' || key.length === 0 || key.length > 4096 || /[\\%?#:]/u.test(key) || invalidPackStringCharacters(key)) {
    failAssetPack('logical key contains unsupported characters or exceeds 4096 characters');
  }

  const normalized = key.normalize('NFC');

  if (normalized.split('/').some(part => part.length === 0 || part === '.' || part === '..')) {
    failAssetPack(`logical key is not a relative canonical path: ${JSON.stringify(key)}`);
  }

  return normalized;
};

export const packSafeInteger = (value: number, name: string, maximum = Number.MAX_SAFE_INTEGER): number => {
  if (!Number.isSafeInteger(value) || value < 0 || value > maximum) {
    failAssetPack(`${name} is outside the supported integer range`);
  }

  return value;
};

export const packUint64 = (view: DataView, offset: number): number => {
  const value = view.getBigUint64(offset, true);

  if (value > BigInt(Number.MAX_SAFE_INTEGER)) {
    failAssetPack('64-bit offset exceeds the JavaScript safe-integer range');
  }

  return Number(value);
};

export const packRange = (offset: number, length: number, total: number, name: string): void => {
  packSafeInteger(offset, `${name} offset`);
  packSafeInteger(length, `${name} length`);

  if (offset > total || length > total - offset) {
    failAssetPack(`${name} extends outside its section`);
  }
};

/** Parses bounded JSON metadata without first allocating an arbitrarily deep value. @internal */
const validateMetadataNesting = (bytes: Uint8Array): void => {
  let depth = 0;
  let quoted = false;
  let escaped = false;

  for (const byte of bytes) {
    if (quoted) {
      if (escaped) {
        escaped = false;
      } else if (byte === 92) {
        escaped = true;
      } else if (byte === 34) {
        quoted = false;
      }
    } else if (byte === 34) {
      quoted = true;
    } else if (byte === 91 || byte === 123) {
      depth++;

      // Root depth is zero. Empty containers at depth 64 are valid.
      if (depth > 65) {
        failAssetPack('decoding metadata exceeds depth limit');
      }
    } else if (byte === 93 || byte === 125) {
      depth--;
    }
  }
};

const validateMetadataValues = (value: unknown, depth: number): void => {
  if (depth > 64 || (typeof value === 'number' && !Number.isFinite(value))) {
    failAssetPack('decoding metadata must be finite JSON with depth at most 64');
  }

  if (value !== null && typeof value === 'object') {
    for (const child of Object.values(value)) {
      validateMetadataValues(child, depth + 1);
    }
  }
};

export const parsePackMetadata = (bytes: Uint8Array, decoder: TextDecoder): unknown => {
  validateMetadataNesting(bytes);
  let value: unknown;

  try {
    value = JSON.parse(decoder.decode(bytes)) as unknown;
  } catch {
    failAssetPack('decoding metadata is not valid UTF-8 JSON');
  }

  validateMetadataValues(value, 0);

  return value;
};

const validateSignatureRange = (header: AssetPackHeader): void => {
  const { flags, signatureOffset, signatureLength, indexOffset, indexLength, byteLength } = header;

  if ((flags & 1) !== 0) {
    packRange(signatureOffset, signatureLength, byteLength, 'signature');

    if (signatureLength === 0 || signatureLength > 4096 || signatureOffset < indexOffset + indexLength) {
      failAssetPack('invalid signature envelope range');
    }
  } else if (signatureOffset !== 0 || signatureLength !== 0) {
    failAssetPack('signature fields are present without the required flag');
  }
};

export const readAssetPackHeader = (bytes: Uint8Array<ArrayBuffer>, totalLength: number, limits: AssetPackLimits = {}): AssetPackHeader => {
  packSafeInteger(totalLength, 'file length');

  if (bytes.byteLength !== ASSET_PACK_HEADER_SIZE || totalLength < ASSET_PACK_HEADER_SIZE) {
    failAssetPack('truncated fixed header');
  }

  const magic = [69, 88, 79, 80, 65, 67, 75, 0];

  if (magic.some((byte, i) => bytes[i] !== byte)) {
    failAssetPack('bad magic');
  }

  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);

  if (view.getUint16(8, true) !== 1 || view.getUint16(10, true) !== 0 || view.getUint32(12, true) !== ASSET_PACK_HEADER_SIZE) {
    failAssetPack('unsupported format version or header size');
  }

  const flags = view.getUint32(16, true);

  if ((flags & ~3) !== 0 || bytes.subarray(96).some(byte => byte !== 0)) {
    failAssetPack('unsupported required flags or nonzero reserved header bytes');
  }

  const byteLength = packUint64(view, 24);
  const indexOffset = packUint64(view, 32);
  const indexLength = packUint64(view, 40);
  const signatureOffset = packUint64(view, 48);
  const signatureLength = view.getUint32(56, true);
  const alignment = view.getUint32(60, true);

  if (byteLength !== totalLength || alignment < 8 || alignment > 0x4000_0000 || (alignment & (alignment - 1)) !== 0) {
    failAssetPack('file length or alignment is invalid');
  }

  packRange(indexOffset, indexLength, byteLength, 'index');

  if (
    indexOffset < ASSET_PACK_HEADER_SIZE ||
    indexLength < ASSET_PACK_INDEX_HEADER_SIZE ||
    indexLength > (limits.maxIndexBytes ?? DEFAULT_ASSET_PACK_LIMITS.maxIndexBytes)
  ) {
    failAssetPack('index exceeds the configured size limit or overlaps the header');
  }

  const header = {
    flags,
    byteLength,
    indexOffset,
    indexLength,
    signatureOffset,
    signatureLength,
    alignment,
    indexHash: packHex(bytes.subarray(64, 96)),
  };
  validateSignatureRange(header);

  return header;
};
