import { createHash } from 'node:crypto';

export const ASSET_PACK_HEADER_SIZE = 160;
export const ASSET_PACK_INDEX_HEADER_SIZE = 64;
export const ASSET_PACK_ROW_SIZE = 112;

export type AssetPackCodec = 'none' | 'deflate-raw';

export interface AssetPackSpan {
  block: number;
  readonly offset: number;
  readonly length: number;
}

export interface AssetPackEntry {
  readonly key: string;
  readonly type: string;
  readonly format: string;
  readonly size: number;
  storedSize: number;
  readonly hash: string;
  readonly spans: AssetPackSpan[];
  readonly dependencies: string[];
  readonly variant?: string;
  readonly options?: unknown;
}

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

export interface AssetPackManifest {
  readonly version: 1;
  readonly domain: string;
  readonly indexHash: string;
  readonly byteLength: number;
  readonly entries: readonly AssetPackEntry[];
  readonly blocks: readonly AssetPackBlock[];
}

export const packHash = (bytes: Uint8Array): string => createHash('sha256').update(bytes).digest('hex');

export const invalidPackStringCharacters = (value: string): boolean => {
  for (const character of value) {
    const code = character.codePointAt(0) ?? 0;

    if (code < 32 || code === 127 || (code >= 0xd800 && code <= 0xdfff)) {
      return true;
    }
  }

  return false;
};

export const packKey = (key: string): string => {
  if (typeof key !== 'string' || key.length === 0 || key.length > 4096 || /[\\%?#:]/u.test(key) || invalidPackStringCharacters(key)) {
    throw new Error('ExoPack logical key contains unsupported characters or exceeds its length limit');
  }

  const value = key.normalize('NFC');

  if (value.split('/').some(part => part.length === 0 || part === '.' || part === '..')) {
    throw new Error(`ExoPack logical key is not a canonical relative path: ${JSON.stringify(key)}`);
  }

  return value;
};

export const packInteger = (value: number, name: string, maximum = Number.MAX_SAFE_INTEGER): number => {
  if (!Number.isSafeInteger(value) || value < 0 || value > maximum) {
    throw new Error(`ExoPack ${name} is outside the supported integer range`);
  }

  return value;
};

export const packExtent = (offset: number, length: number, total: number, name: string): void => {
  packInteger(offset, `${name} offset`);
  packInteger(length, `${name} length`);

  if (offset > total || length > total - offset) {
    throw new Error(`ExoPack ${name} is outside its section`);
  }
};

export const canonicalPackJson = (value: unknown): string => {
  const active = new Set<object>();

  const visit = (item: unknown, depth: number): unknown => {
    if (depth > 64) {
      throw new Error('ExoPack metadata exceeds depth limit');
    }

    if (item === null || typeof item === 'string' || typeof item === 'boolean') {
      return item;
    }

    if (typeof item === 'number' && Number.isFinite(item)) {
      return item;
    }

    if (typeof item !== 'object' || active.has(item)) {
      throw new Error('ExoPack metadata must be finite, acyclic JSON');
    }

    active.add(item);
    let result: unknown;

    if (Array.isArray(item)) {
      result = item.map(child => visit(child, depth + 1));
    } else {
      if (Object.getPrototypeOf(item) !== Object.prototype && Object.getPrototypeOf(item) !== null) {
        throw new Error('ExoPack metadata must contain plain JSON objects');
      }

      const object: Record<string, unknown> = Object.create(null) as Record<string, unknown>;

      for (const key of Object.keys(item).sort()) {
        const child = (item as Record<string, unknown>)[key];

        if (child !== undefined) {
          object[key] = visit(child, depth + 1);
        }
      }

      result = object;
    }

    active.delete(item);

    return result;
  };

  return JSON.stringify(visit(value, 0));
};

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
        throw new Error('ExoPack decoding metadata exceeds depth limit');
      }
    } else if (byte === 93 || byte === 125) {
      depth--;
    }
  }
};

const validateMetadataValues = (value: unknown, depth: number): void => {
  if (depth > 64 || (typeof value === 'number' && !Number.isFinite(value))) {
    throw new Error('ExoPack decoding metadata must be finite JSON with depth at most 64');
  }

  if (value !== null && typeof value === 'object') {
    for (const child of Object.values(value)) {
      validateMetadataValues(child, depth + 1);
    }
  }
};

const parsePackMetadata = (bytes: Uint8Array, decoder: TextDecoder): unknown => {
  validateMetadataNesting(bytes);
  let value: unknown;

  try {
    value = JSON.parse(decoder.decode(bytes)) as unknown;
  } catch {
    throw new Error('ExoPack decoding metadata is not valid UTF-8 JSON');
  }

  validateMetadataValues(value, 0);

  return value;
};

const uint64 = (view: DataView, at: number): number => {
  const value = view.getBigUint64(at, true);

  if (value > BigInt(Number.MAX_SAFE_INTEGER)) {
    throw new Error('ExoPack offset exceeds JavaScript safe-integer range');
  }

  return Number(value);
};

export const encodeAssetPackHeader = (header: AssetPackHeader): Uint8Array<ArrayBuffer> => {
  const bytes = new Uint8Array(ASSET_PACK_HEADER_SIZE);
  const view = new DataView(bytes.buffer);

  bytes.set(new TextEncoder().encode('EXOPACK\0'));
  view.setUint16(8, 1, true);
  view.setUint32(12, ASSET_PACK_HEADER_SIZE, true);
  view.setUint32(16, header.flags, true);
  view.setBigUint64(24, BigInt(header.byteLength), true);
  view.setBigUint64(32, BigInt(header.indexOffset), true);
  view.setBigUint64(40, BigInt(header.indexLength), true);
  view.setBigUint64(48, BigInt(header.signatureOffset), true);
  view.setUint32(56, header.signatureLength, true);
  view.setUint32(60, header.alignment, true);
  bytes.set(Buffer.from(header.indexHash, 'hex'), 64);

  return bytes;
};

const validateSignatureExtent = (header: AssetPackHeader): void => {
  if ((header.flags & 1) !== 0) {
    packExtent(header.signatureOffset, header.signatureLength, header.byteLength, 'signature');

    if (header.signatureLength === 0 || header.signatureLength > 4096 || header.signatureOffset < header.indexOffset + header.indexLength) {
      throw new Error('Invalid ExoPack signature extent');
    }
  } else if (header.signatureLength !== 0 || header.signatureOffset !== 0) {
    throw new Error('ExoPack signature metadata without signature flag');
  }
};

export const decodeAssetPackHeader = (bytes: Uint8Array, byteLength: number, maxIndexBytes = 64 * 1024 * 1024): AssetPackHeader => {
  if (bytes.length !== ASSET_PACK_HEADER_SIZE || Buffer.from(bytes.subarray(0, 8)).toString() !== 'EXOPACK\0') {
    throw new Error('Invalid ExoPack header magic or length');
  }

  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const header: AssetPackHeader = {
    flags: view.getUint32(16, true),
    byteLength: uint64(view, 24),
    indexOffset: uint64(view, 32),
    indexLength: uint64(view, 40),
    signatureOffset: uint64(view, 48),
    signatureLength: view.getUint32(56, true),
    alignment: view.getUint32(60, true),
    indexHash: Buffer.from(bytes.subarray(64, 96)).toString('hex'),
  };

  if (
    view.getUint16(8, true) !== 1 ||
    view.getUint16(10, true) !== 0 ||
    view.getUint32(12, true) !== ASSET_PACK_HEADER_SIZE ||
    (header.flags & ~3) !== 0 ||
    bytes.subarray(96).some(byte => byte !== 0)
  ) {
    throw new Error('Unsupported ExoPack version, required flags or reserved bytes');
  }

  if (
    header.byteLength !== byteLength ||
    header.alignment < 8 ||
    header.alignment > 0x4000_0000 ||
    (header.alignment & (header.alignment - 1)) !== 0
  ) {
    throw new Error('Invalid ExoPack file length or alignment');
  }

  packExtent(header.indexOffset, header.indexLength, byteLength, 'index');

  if (
    header.indexOffset < ASSET_PACK_HEADER_SIZE ||
    header.indexLength < ASSET_PACK_INDEX_HEADER_SIZE ||
    header.indexLength > maxIndexBytes
  ) {
    throw new Error('ExoPack index exceeds limits or overlaps the header');
  }

  validateSignatureExtent(header);

  return header;
};

const encodeBlockRows = (
  bytes: Uint8Array,
  view: DataView,
  blocks: readonly AssetPackBlock[],
  blocksOffset: number,
  stringAt: (at: number, value: string) => void,
): void => {
  for (let i = 0; i < blocks.length; i++) {
    const block = blocks[i];

    if (block === undefined) {
      throw new Error('Missing ExoPack block during index generation');
    }

    const at = blocksOffset + i * ASSET_PACK_ROW_SIZE;

    view.setBigUint64(at, BigInt(block.offset), true);
    view.setUint32(at + 8, block.storedSize, true);
    view.setUint32(at + 12, block.decodedSize, true);
    view.setUint16(at + 16, block.codec === 'none' ? 0 : 1, true);
    view.setUint16(at + 18, block.keyId === undefined ? 0 : 1, true);
    stringAt(at + 20, block.keyId ?? '');

    if (block.nonce !== undefined) {
      bytes.set(block.nonce, at + 28);
    }

    bytes.set(Buffer.from(block.hash, 'hex'), at + 40);
    bytes.set(Buffer.from(block.contentHash, 'hex'), at + 72);
  }
};

export const encodeAssetPackIndex = (
  domain: string,
  entries: readonly AssetPackEntry[],
  blocks: readonly AssetPackBlock[],
): Uint8Array<ArrayBuffer> => {
  const encoder = new TextEncoder();
  const strings: Uint8Array[] = [];
  const offsets = new Map<string, readonly [number, number]>();
  let stringsLength = 0;

  const intern = (value: string): readonly [number, number] => {
    const previous = offsets.get(value);

    if (previous !== undefined) {
      return previous;
    }

    if (value.length > 4096 || invalidPackStringCharacters(value)) {
      throw new Error('ExoPack string exceeds limit or contains controls');
    }

    const bytes = encoder.encode(value);
    const reference = [stringsLength, bytes.length] as const;

    stringsLength += bytes.length;
    strings.push(bytes);
    offsets.set(value, reference);

    return reference;
  };

  const metadata: Uint8Array[] = [];
  let metadataLength = 0;
  let spanCount = 0;
  let dependencyCount = 0;

  intern(domain);

  for (const entry of entries) {
    for (const value of [entry.key, entry.type, entry.format, entry.variant ?? '', ...entry.dependencies]) {
      intern(value);
    }

    const json = entry.options === undefined ? new Uint8Array() : encoder.encode(canonicalPackJson(entry.options));

    metadata.push(json);
    metadataLength += json.length;
    spanCount += entry.spans.length;
    dependencyCount += entry.dependencies.length;
  }

  for (const block of blocks) {
    intern(block.keyId ?? '');
  }

  const blocksOffset = ASSET_PACK_INDEX_HEADER_SIZE + entries.length * ASSET_PACK_ROW_SIZE;
  const spansOffset = blocksOffset + blocks.length * ASSET_PACK_ROW_SIZE;
  const dependenciesOffset = spansOffset + spanCount * 16;
  const stringsOffset = dependenciesOffset + dependencyCount * 8;
  const metadataOffset = stringsOffset + stringsLength;
  const length = metadataOffset + metadataLength;

  if (length > 64 * 1024 * 1024 || entries.length > 1_000_000 || blocks.length > 1_000_000) {
    throw new Error('ExoPack index exceeds version 1 writer limits; split content into groups');
  }

  const bytes = new Uint8Array(length);
  const view = new DataView(bytes.buffer);

  const stringAt = (at: number, value: string): void => {
    const [offset, size] = intern(value);

    view.setUint32(at, offset, true);
    view.setUint32(at + 4, size, true);
  };

  bytes.set(encoder.encode('XIDX'));
  view.setUint16(4, 1, true);
  view.setUint32(8, entries.length, true);
  view.setUint32(12, blocks.length, true);
  view.setUint32(16, spanCount, true);
  view.setUint32(20, dependencyCount, true);
  view.setUint32(24, stringsLength, true);
  view.setUint32(28, metadataLength, true);
  stringAt(32, domain);
  let nextSpan = 0;
  let nextDependency = 0;
  let nextMetadata = 0;

  for (let i = 0; i < entries.length; i++) {
    const entry = entries[i];
    const json = metadata[i];

    if (entry === undefined || json === undefined) {
      throw new Error('Missing ExoPack entry during index generation');
    }

    const at = ASSET_PACK_INDEX_HEADER_SIZE + i * ASSET_PACK_ROW_SIZE;

    stringAt(at, entry.key);
    stringAt(at + 8, entry.type);
    stringAt(at + 16, entry.format);
    stringAt(at + 24, entry.variant ?? '');
    view.setBigUint64(at + 32, BigInt(entry.size), true);
    view.setBigUint64(at + 40, BigInt(entry.storedSize), true);
    bytes.set(Buffer.from(entry.hash, 'hex'), at + 48);
    view.setUint32(at + 80, nextSpan, true);
    view.setUint32(at + 84, entry.spans.length, true);
    view.setUint32(at + 88, nextDependency, true);
    view.setUint32(at + 92, entry.dependencies.length, true);
    view.setUint32(at + 96, nextMetadata, true);
    view.setUint32(at + 100, json.length, true);

    for (const span of entry.spans) {
      const spanAt = spansOffset + nextSpan++ * 16;

      view.setUint32(spanAt, span.block, true);
      view.setUint32(spanAt + 4, span.offset, true);
      view.setUint32(spanAt + 8, span.length, true);
    }

    for (const dependency of entry.dependencies) {
      stringAt(dependenciesOffset + nextDependency++ * 8, dependency);
    }

    bytes.set(json, metadataOffset + nextMetadata);
    nextMetadata += json.length;
  }

  encodeBlockRows(bytes, view, blocks, blocksOffset, stringAt);

  let stringCursor = stringsOffset;

  for (const value of strings) {
    bytes.set(value, stringCursor);
    stringCursor += value.length;
  }

  validateStringReferenceBudget({
    bytes,
    view,
    assetCount: entries.length,
    blockCount: blocks.length,
    dependencyCount,
    blocksOffset,
    dependenciesOffset,
  });

  return bytes;
};

interface IndexTables {
  readonly bytes: Uint8Array;
  readonly header: AssetPackHeader;
  readonly view: DataView;
  readonly decoder: TextDecoder;
  readonly assetCount: number;
  readonly blockCount: number;
  readonly spanCount: number;
  readonly dependencyCount: number;
  readonly stringLength: number;
  readonly metadataLength: number;
  readonly blocksOffset: number;
  readonly spansOffset: number;
  readonly dependenciesOffset: number;
  readonly stringsOffset: number;
  readonly metadataOffset: number;
}

interface IndexCursor {
  key: string;
  span: number;
  dependency: number;
  metadata: number;
}

interface EntryRanges {
  readonly firstSpan: number;
  readonly spanCount: number;
  readonly firstDependency: number;
  readonly dependencyCount: number;
  readonly optionsOffset: number;
  readonly optionsLength: number;
}

/** Version 1 limits UTF-8 expansion through repeated or overlapping references. */
const validateStringReferenceBudget = (
  tables: Pick<IndexTables, 'bytes' | 'view' | 'assetCount' | 'blockCount' | 'dependencyCount' | 'blocksOffset' | 'dependenciesOffset'>,
): void => {
  const maximum = tables.bytes.byteLength * 4;
  let total = 0;

  const include = (at: number): void => {
    total += tables.view.getUint32(at + 4, true);

    if (!Number.isSafeInteger(total) || total > maximum) {
      throw new Error('ExoPack string references exceed four times the index byte length');
    }
  };

  include(32);

  for (let index = 0; index < tables.assetCount; index++) {
    const at = ASSET_PACK_INDEX_HEADER_SIZE + index * ASSET_PACK_ROW_SIZE;

    include(at);
    include(at + 8);
    include(at + 16);
    include(at + 24);
  }

  for (let index = 0; index < tables.blockCount; index++) {
    include(tables.blocksOffset + index * ASSET_PACK_ROW_SIZE + 20);
  }

  for (let index = 0; index < tables.dependencyCount; index++) {
    include(tables.dependenciesOffset + index * 8);
  }
};

const readIndexTables = (bytes: Uint8Array, header: AssetPackHeader): IndexTables => {
  if (
    bytes.length !== header.indexLength ||
    bytes.length < ASSET_PACK_INDEX_HEADER_SIZE ||
    bytes.length > 64 * 1024 * 1024 ||
    packHash(bytes) !== header.indexHash
  ) {
    throw new Error('ExoPack index length or integrity failure');
  }

  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);

  if (
    view.getUint32(0, true) !== 0x5844_4958 ||
    view.getUint16(4, true) !== 1 ||
    view.getUint16(6, true) !== 0 ||
    bytes.subarray(40, 64).some(byte => byte !== 0)
  ) {
    throw new Error('Unsupported ExoPack binary index');
  }

  const assetCount = view.getUint32(8, true);
  const blockCount = view.getUint32(12, true);
  const spanCount = view.getUint32(16, true);
  const dependencyCount = view.getUint32(20, true);
  const stringLength = view.getUint32(24, true);
  const metadataLength = view.getUint32(28, true);
  const blocksOffset = ASSET_PACK_INDEX_HEADER_SIZE + assetCount * ASSET_PACK_ROW_SIZE;
  const spansOffset = blocksOffset + blockCount * ASSET_PACK_ROW_SIZE;
  const dependenciesOffset = spansOffset + spanCount * 16;
  const stringsOffset = dependenciesOffset + dependencyCount * 8;
  const metadataOffset = stringsOffset + stringLength;

  if (assetCount > 1_000_000 || blockCount > 1_000_000 || metadataOffset + metadataLength !== bytes.length) {
    throw new Error('ExoPack index table lengths or counts are invalid');
  }

  validateStringReferenceBudget({ bytes, view, assetCount, blockCount, dependencyCount, blocksOffset, dependenciesOffset });

  return {
    bytes,
    header,
    view,
    decoder: new TextDecoder('utf-8', { fatal: true }),
    assetCount,
    blockCount,
    spanCount,
    dependencyCount,
    stringLength,
    metadataLength,
    blocksOffset,
    spansOffset,
    dependenciesOffset,
    stringsOffset,
    metadataOffset,
  };
};

// Preserve leading U+FEFF in length-delimited strings, independently of JSON decoding.
// eslint-disable-next-line @typescript-eslint/naming-convention -- TextDecoder names the standard option ignoreBOM.
const stringDecoder = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true });

const indexString = (tables: IndexTables, at: number, maximum = 4096): string => {
  const offset = tables.view.getUint32(at, true);
  const length = tables.view.getUint32(at + 4, true);

  packExtent(offset, length, tables.stringLength, 'string');

  if (length > maximum * 4) {
    throw new Error('ExoPack string length limit');
  }

  const value = stringDecoder.decode(tables.bytes.subarray(tables.stringsOffset + offset, tables.stringsOffset + offset + length));

  if (value.length > maximum || invalidPackStringCharacters(value)) {
    throw new Error('ExoPack string contains controls or exceeds limit');
  }

  return value;
};

const validateBlockProtection = (
  tables: IndexTables,
  at: number,
  codec: number,
  encryption: number,
  keyId: string,
  storedSize: number,
  decodedSize: number,
): void => {
  if (encryption === 1) {
    if (keyId.length === 0 || storedSize < 16) {
      throw new Error('ExoPack encrypted block has no key id or authentication tag');
    }
  } else if (keyId.length > 0 || tables.bytes.subarray(at + 28, at + 40).some(byte => byte !== 0)) {
    throw new Error('ExoPack unencrypted block carries encryption metadata');
  }

  if (codec === 0 && storedSize !== decodedSize + (encryption === 1 ? 16 : 0)) {
    throw new Error('ExoPack uncompressed block length is invalid');
  }
};

const decodeBlock = (tables: IndexTables, index: number): AssetPackBlock => {
  const { bytes, view, header } = tables;
  const at = tables.blocksOffset + index * ASSET_PACK_ROW_SIZE;
  const codec = view.getUint16(at + 16, true);
  const encryption = view.getUint16(at + 18, true);
  const keyId = indexString(tables, at + 20, 128);
  const offset = uint64(view, at);
  const storedSize = view.getUint32(at + 8, true);
  const decodedSize = view.getUint32(at + 12, true);
  const maxDecodedBytes = 16 * 1024 * 1024;
  const maxStoredBytes = maxDecodedBytes + Math.ceil(maxDecodedBytes / 1000) + 64;

  packExtent(offset, storedSize, header.byteLength, 'block');

  if (
    codec > 1 ||
    encryption > 1 ||
    decodedSize === 0 ||
    storedSize === 0 ||
    decodedSize > maxDecodedBytes ||
    storedSize > maxStoredBytes ||
    offset < ASSET_PACK_HEADER_SIZE ||
    offset % header.alignment !== 0 ||
    bytes.subarray(at + 104, at + 112).some(byte => byte !== 0)
  ) {
    throw new Error('ExoPack block metadata is invalid or unsupported');
  }

  if (
    (offset < header.indexOffset + header.indexLength && offset + storedSize > header.indexOffset) ||
    (header.signatureLength > 0 && offset < header.signatureOffset + header.signatureLength && offset + storedSize > header.signatureOffset)
  ) {
    throw new Error('ExoPack block overlaps authenticated metadata');
  }

  validateBlockProtection(tables, at, codec, encryption, keyId, storedSize, decodedSize);

  return {
    offset,
    storedSize,
    decodedSize,
    codec: codec === 0 ? 'none' : 'deflate-raw',
    hash: Buffer.from(bytes.subarray(at + 40, at + 72)).toString('hex'),
    contentHash: Buffer.from(bytes.subarray(at + 72, at + 104)).toString('hex'),
    ...(encryption === 1 ? { keyId, nonce: Uint8Array.from(bytes.subarray(at + 28, at + 40)) } : {}),
  };
};

const decodeBlocks = (tables: IndexTables): AssetPackBlock[] => {
  const blocks: AssetPackBlock[] = [];

  for (let index = 0; index < tables.blockCount; index++) {
    blocks.push(decodeBlock(tables, index));
  }

  if (blocks.some(block => block.keyId !== undefined) !== ((tables.header.flags & 2) !== 0)) {
    throw new Error('ExoPack encryption flag disagrees with table');
  }

  let end = ASSET_PACK_HEADER_SIZE;

  for (const block of [...blocks].sort((a, b) => a.offset - b.offset)) {
    if (block.offset < end) {
      throw new Error('ExoPack live block ranges overlap');
    }

    end = block.offset + block.storedSize;
  }

  return blocks;
};

const entryRanges = (tables: IndexTables, at: number, cursor: IndexCursor): EntryRanges => {
  const { view } = tables;
  const firstSpan = view.getUint32(at + 80, true);
  const spanCount = view.getUint32(at + 84, true);
  const firstDependency = view.getUint32(at + 88, true);
  const dependencyCount = view.getUint32(at + 92, true);
  const optionsOffset = view.getUint32(at + 96, true);
  const optionsLength = view.getUint32(at + 100, true);

  if (firstSpan !== cursor.span || firstDependency !== cursor.dependency || optionsOffset !== cursor.metadata) {
    throw new Error('ExoPack span, dependency and metadata ranges must partition their tables in row order');
  }

  packExtent(firstSpan, spanCount, tables.spanCount, 'spans');
  packExtent(firstDependency, dependencyCount, tables.dependencyCount, 'dependencies');
  packExtent(optionsOffset, optionsLength, tables.metadataLength, 'metadata');
  cursor.span += spanCount;
  cursor.dependency += dependencyCount;
  cursor.metadata += optionsLength;

  return { firstSpan, spanCount, firstDependency, dependencyCount, optionsOffset, optionsLength };
};

const decodeSpans = (
  tables: IndexTables,
  blocks: readonly AssetPackBlock[],
  ranges: EntryRanges,
  size: number,
  storedSize: number,
): AssetPackSpan[] => {
  const spans: AssetPackSpan[] = [];
  let decodedTotal = 0;
  let storedTotal = 0;
  const usedBlocks = new Set<number>();

  for (let index = 0; index < ranges.spanCount; index++) {
    const at = tables.spansOffset + (ranges.firstSpan + index) * 16;
    const blockIndex = tables.view.getUint32(at, true);
    const offset = tables.view.getUint32(at + 4, true);
    const length = tables.view.getUint32(at + 8, true);
    const block = blocks[blockIndex];

    if (block === undefined || length === 0 || tables.view.getUint32(at + 12, true) !== 0) {
      throw new Error('ExoPack span refers to an invalid block');
    }

    packExtent(offset, length, block.decodedSize, 'span');
    decodedTotal = packInteger(decodedTotal + length, 'span total');

    if (!usedBlocks.has(blockIndex)) {
      storedTotal += block.storedSize;
      usedBlocks.add(blockIndex);
    }

    spans.push({ block: blockIndex, offset, length });
  }

  if (decodedTotal !== size || storedTotal !== storedSize) {
    throw new Error('ExoPack entry span sizes do not match declared lengths');
  }

  return spans;
};

const decodeDependencies = (tables: IndexTables, ranges: EntryRanges): string[] => {
  const dependencies: string[] = [];

  for (let index = 0; index < ranges.dependencyCount; index++) {
    const dependency = indexString(tables, tables.dependenciesOffset + (ranges.firstDependency + index) * 8);

    if (packKey(dependency) !== dependency) {
      throw new Error('ExoPack dependency is not normalized');
    }

    dependencies.push(dependency);
  }

  return dependencies;
};

const decodeEntry = (tables: IndexTables, blocks: readonly AssetPackBlock[], index: number, cursor: IndexCursor): AssetPackEntry => {
  const { bytes, view } = tables;
  const at = ASSET_PACK_INDEX_HEADER_SIZE + index * ASSET_PACK_ROW_SIZE;
  const key = indexString(tables, at);
  const type = indexString(tables, at + 8, 128);
  const format = indexString(tables, at + 16, 128);
  const variant = indexString(tables, at + 24);
  const size = uint64(view, at + 32);
  const storedSize = uint64(view, at + 40);

  if (
    packKey(key) !== key ||
    (index > 0 && key <= cursor.key) ||
    type.length === 0 ||
    format.length === 0 ||
    bytes.subarray(at + 104, at + 112).some(byte => byte !== 0)
  ) {
    throw new Error('ExoPack keys are invalid, duplicate, unsorted or missing representation metadata');
  }

  cursor.key = key;
  const ranges = entryRanges(tables, at, cursor);
  const spans = decodeSpans(tables, blocks, ranges, size, storedSize);
  const dependencies = decodeDependencies(tables, ranges);
  const metadataStart = tables.metadataOffset + ranges.optionsOffset;
  const options: unknown =
    ranges.optionsLength === 0
      ? undefined
      : parsePackMetadata(bytes.subarray(metadataStart, metadataStart + ranges.optionsLength), tables.decoder);

  return {
    key,
    type,
    format,
    size,
    storedSize,
    hash: Buffer.from(bytes.subarray(at + 48, at + 80)).toString('hex'),
    spans,
    dependencies,
    ...(variant.length === 0 ? {} : { variant }),
    ...(options === undefined ? {} : { options }),
  };
};

/** Node tools materialize catalogs; browser readers retain lazy binary views. */
export const decodeAssetPackIndex = (bytes: Uint8Array, header: AssetPackHeader): AssetPackManifest => {
  const tables = readIndexTables(bytes, header);
  const domain = indexString(tables, 32, 1024);

  if (domain.length === 0) {
    throw new Error('ExoPack security domain is empty');
  }

  const blocks = decodeBlocks(tables);
  const entries: AssetPackEntry[] = [];
  const cursor: IndexCursor = { key: '', span: 0, dependency: 0, metadata: 0 };

  for (let index = 0; index < tables.assetCount; index++) {
    entries.push(decodeEntry(tables, blocks, index, cursor));
  }

  if (cursor.span !== tables.spanCount || cursor.dependency !== tables.dependencyCount || cursor.metadata !== tables.metadataLength) {
    throw new Error('ExoPack tables contain orphan spans, dependencies or metadata');
  }

  return { version: 1, domain, indexHash: header.indexHash, byteLength: header.byteLength, entries, blocks };
};
