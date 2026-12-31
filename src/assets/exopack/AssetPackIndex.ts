import {
  ASSET_PACK_ASSET_ROW_SIZE,
  ASSET_PACK_BLOCK_ROW_SIZE,
  ASSET_PACK_HEADER_SIZE,
  ASSET_PACK_INDEX_HEADER_SIZE,
  type AssetPackBlock,
  type AssetPackEntry,
  type AssetPackHeader,
  type AssetPackLimits,
  type AssetPackSpan,
  DEFAULT_ASSET_PACK_LIMITS,
  failAssetPack,
  invalidPackStringCharacters,
  normalizeAssetPackKey,
  packHex,
  packRange,
  packUint64,
  parsePackMetadata,
} from './packFormat';

// A string table field has no byte-order mark. Leading U+FEFF belongs to the name.
// eslint-disable-next-line @typescript-eslint/naming-convention -- TextDecoder names the standard option ignoreBOM.
const stringDecoder = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true });
const decoder = new TextDecoder('utf-8', { fatal: true });

/** Validated binary table views. Entries are materialized only when requested. */
export class AssetPackIndex {
  public readonly domain: string;
  public readonly count: number;
  public readonly blockCount: number;

  private readonly _bytes: Uint8Array<ArrayBuffer>;
  private readonly _view: DataView;
  private readonly _keys = new Map<string, number>();
  private readonly _blocksOffset: number;
  private readonly _spansOffset: number;
  private readonly _dependenciesOffset: number;
  private readonly _stringsOffset: number;
  private readonly _metadataOffset: number;
  private readonly _stringsLength: number;
  private readonly _metadataLength: number;
  private readonly _spanCount: number;
  private readonly _dependencyCount: number;

  public constructor(bytes: Uint8Array<ArrayBuffer>, header: AssetPackHeader, limits: AssetPackLimits = {}) {
    if (
      bytes.byteLength !== header.indexLength ||
      bytes.byteLength < ASSET_PACK_INDEX_HEADER_SIZE ||
      bytes.byteLength > (limits.maxIndexBytes ?? DEFAULT_ASSET_PACK_LIMITS.maxIndexBytes)
    ) {
      failAssetPack('truncated index');
    }

    this._bytes = bytes;
    this._view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    const view = this._view;

    if (
      view.getUint32(0, true) !== 0x5844_4958 ||
      view.getUint16(4, true) !== 1 ||
      view.getUint16(6, true) !== 0 ||
      bytes.subarray(40, 64).some(byte => byte !== 0)
    ) {
      failAssetPack('unsupported binary index header');
    }

    this.count = view.getUint32(8, true);
    this.blockCount = view.getUint32(12, true);
    this._spanCount = view.getUint32(16, true);
    this._dependencyCount = view.getUint32(20, true);
    this._stringsLength = view.getUint32(24, true);
    this._metadataLength = view.getUint32(28, true);

    if (
      this.count > (limits.maxAssets ?? DEFAULT_ASSET_PACK_LIMITS.maxAssets) ||
      this.blockCount > (limits.maxBlocks ?? DEFAULT_ASSET_PACK_LIMITS.maxBlocks)
    ) {
      failAssetPack('index count exceeds the configured limit');
    }

    this._blocksOffset = ASSET_PACK_INDEX_HEADER_SIZE + this.count * ASSET_PACK_ASSET_ROW_SIZE;
    this._spansOffset = this._blocksOffset + this.blockCount * ASSET_PACK_BLOCK_ROW_SIZE;
    this._dependenciesOffset = this._spansOffset + this._spanCount * 16;
    this._stringsOffset = this._dependenciesOffset + this._dependencyCount * 8;
    this._metadataOffset = this._stringsOffset + this._stringsLength;

    if (this._metadataOffset + this._metadataLength !== bytes.byteLength) {
      failAssetPack('binary table extents do not equal index length');
    }

    this._validateStringReferenceBudget();
    this.domain = this._string(view.getUint32(32, true), view.getUint32(36, true), 1024);

    if (this.domain.length === 0) {
      failAssetPack('security domain is empty');
    }

    this._validateBlocks(header, limits.maxBlockBytes ?? DEFAULT_ASSET_PACK_LIMITS.maxBlockBytes);
    this._validateAssets();
  }

  public keys(): MapIterator<string> {
    return this._keys.keys();
  }

  public entry(key: string): AssetPackEntry | undefined {
    const index = this._keys.get(key);

    if (index === undefined) {
      return undefined;
    }

    const at = ASSET_PACK_INDEX_HEADER_SIZE + index * ASSET_PACK_ASSET_ROW_SIZE;
    const view = this._view;
    const firstSpan = view.getUint32(at + 80, true);
    const spanCount = view.getUint32(at + 84, true);
    const firstDependency = view.getUint32(at + 88, true);
    const dependencyCount = view.getUint32(at + 92, true);
    const variant = this._stringAt(at + 24);
    const options = this._options(at);
    const spans: AssetPackSpan[] = [];
    const dependencies: string[] = [];

    for (let i = 0; i < spanCount; i++) {
      const spanAt = this._spansOffset + (firstSpan + i) * 16;

      spans.push({
        block: view.getUint32(spanAt, true),
        offset: view.getUint32(spanAt + 4, true),
        length: view.getUint32(spanAt + 8, true),
      });
    }

    for (let i = 0; i < dependencyCount; i++) {
      dependencies.push(this._stringAt(this._dependenciesOffset + (firstDependency + i) * 8));
    }

    return {
      key,
      type: this._stringAt(at + 8, 128),
      format: this._stringAt(at + 16, 128),
      size: packUint64(view, at + 32),
      storedSize: packUint64(view, at + 40),
      hash: packHex(this._bytes.subarray(at + 48, at + 80)),
      spans,
      dependencies,
      ...(variant.length > 0 ? { variant } : {}),
      ...(options !== undefined ? { options } : {}),
    };
  }

  public block(index: number): AssetPackBlock {
    if (!Number.isInteger(index) || index < 0 || index >= this.blockCount) {
      failAssetPack('block reference is outside the table');
    }

    const at = this._blocksOffset + index * ASSET_PACK_BLOCK_ROW_SIZE;
    const view = this._view;
    const encrypted = view.getUint16(at + 18, true) !== 0;

    return {
      offset: packUint64(view, at),
      storedSize: view.getUint32(at + 8, true),
      decodedSize: view.getUint32(at + 12, true),
      codec: view.getUint16(at + 16, true) === 0 ? 'none' : 'deflate-raw',
      hash: packHex(this._bytes.subarray(at + 40, at + 72)),
      contentHash: packHex(this._bytes.subarray(at + 72, at + 104)),
      ...(encrypted ? { keyId: this._stringAt(at + 20, 128), nonce: this._bytes.slice(at + 28, at + 40) } : {}),
    };
  }

  private _string(offset: number, length: number, maximum = 4096): string {
    packRange(offset, length, this._stringsLength, 'string');

    if (length > maximum * 4) {
      failAssetPack('string exceeds its length limit');
    }

    let value: string;

    try {
      value = stringDecoder.decode(this._bytes.subarray(this._stringsOffset + offset, this._stringsOffset + offset + length));
    } catch {
      failAssetPack('string table is not valid UTF-8');
    }

    if (value.length > maximum || invalidPackStringCharacters(value)) {
      failAssetPack('string contains controls or exceeds its length limit');
    }

    return value;
  }

  /** Bound repeated and overlapping interned strings before decoding any of them. */
  private _validateStringReferenceBudget(): void {
    const maximum = this._bytes.byteLength * 4;
    let total = 0;

    const include = (at: number): void => {
      total += this._view.getUint32(at + 4, true);

      if (!Number.isSafeInteger(total) || total > maximum) {
        failAssetPack('string references exceed four times the index byte length');
      }
    };

    include(32);

    for (let index = 0; index < this.count; index++) {
      const at = ASSET_PACK_INDEX_HEADER_SIZE + index * ASSET_PACK_ASSET_ROW_SIZE;

      include(at);
      include(at + 8);
      include(at + 16);
      include(at + 24);
    }

    for (let index = 0; index < this.blockCount; index++) {
      include(this._blocksOffset + index * ASSET_PACK_BLOCK_ROW_SIZE + 20);
    }

    for (let index = 0; index < this._dependencyCount; index++) {
      include(this._dependenciesOffset + index * 8);
    }
  }

  private _stringAt(at: number, maximum = 4096): string {
    return this._string(this._view.getUint32(at, true), this._view.getUint32(at + 4, true), maximum);
  }

  private _options(at: number): unknown {
    const offset = this._view.getUint32(at + 96, true);
    const length = this._view.getUint32(at + 100, true);

    packRange(offset, length, this._metadataLength, 'decoding metadata');

    if (length === 0) {
      return undefined;
    }

    return parsePackMetadata(this._bytes.subarray(this._metadataOffset + offset, this._metadataOffset + offset + length), decoder);
  }

  private _validateBlocks(header: AssetPackHeader, maxBlockBytes: number): void {
    const order = new Uint32Array(this.blockCount);
    const maxStoredBytes = Math.min(0xffff_ffff, maxBlockBytes + Math.ceil(maxBlockBytes / 1000) + 64);
    let encrypted = false;

    for (let i = 0; i < this.blockCount; i++) {
      order[i] = i;
      encrypted = this._validateBlock(i, header, maxBlockBytes, maxStoredBytes) || encrypted;
    }

    if (encrypted !== ((header.flags & 2) !== 0)) {
      failAssetPack('encryption feature flag disagrees with block table');
    }

    order.sort(
      (a, b) =>
        packUint64(this._view, this._blocksOffset + a * ASSET_PACK_BLOCK_ROW_SIZE) -
        packUint64(this._view, this._blocksOffset + b * ASSET_PACK_BLOCK_ROW_SIZE),
    );
    let end = ASSET_PACK_HEADER_SIZE;

    for (const index of order) {
      const at = this._blocksOffset + index * ASSET_PACK_BLOCK_ROW_SIZE;
      const offset = packUint64(this._view, at);

      if (offset < end) {
        failAssetPack('live block ranges overlap');
      }

      end = offset + this._view.getUint32(at + 8, true);
    }
  }

  private _validateBlock(index: number, header: AssetPackHeader, maxBlockBytes: number, maxStoredBytes: number): boolean {
    const at = this._blocksOffset + index * ASSET_PACK_BLOCK_ROW_SIZE;
    const view = this._view;
    const offset = packUint64(view, at);
    const storedSize = view.getUint32(at + 8, true);
    const decodedSize = view.getUint32(at + 12, true);
    const codec = view.getUint16(at + 16, true);
    const encryption = view.getUint16(at + 18, true);
    const keyId = this._stringAt(at + 20, 128);

    packRange(offset, storedSize, header.byteLength, 'block');

    if (
      offset < ASSET_PACK_HEADER_SIZE ||
      offset % header.alignment !== 0 ||
      storedSize === 0 ||
      decodedSize === 0 ||
      decodedSize > maxBlockBytes ||
      storedSize > maxStoredBytes ||
      codec > 1 ||
      encryption > 1
    ) {
      failAssetPack(`block ${index} has unsupported size, offset, codec or encryption`);
    }

    this._validateBlockMetadataExtent(offset, storedSize, header);

    if (this._bytes.subarray(at + 104, at + 112).some(byte => byte !== 0)) {
      failAssetPack('block reserved bytes are nonzero');
    }

    if (encryption === 1) {
      if (keyId.length === 0 || storedSize < 16) {
        failAssetPack('encrypted block has no key id or authentication tag');
      }
    } else if (keyId.length > 0 || this._bytes.subarray(at + 28, at + 40).some(byte => byte !== 0)) {
      failAssetPack('unencrypted block carries encryption metadata');
    }

    if (codec === 0 && storedSize !== decodedSize + (encryption === 1 ? 16 : 0)) {
      failAssetPack('uncompressed block length is inconsistent');
    }

    return encryption === 1;
  }

  private _validateBlockMetadataExtent(offset: number, storedSize: number, header: AssetPackHeader): void {
    if (offset < header.indexOffset + header.indexLength && offset + storedSize > header.indexOffset) {
      failAssetPack('block overlaps the current index');
    }

    if (
      header.signatureLength > 0 &&
      offset < header.signatureOffset + header.signatureLength &&
      offset + storedSize > header.signatureOffset
    ) {
      failAssetPack('block overlaps the current signature');
    }
  }

  private _validateAssetSpans(firstSpan: number, spanCount: number, size: number, storedSize: number): void {
    const view = this._view;
    let total = 0;
    let storedTotal = 0;
    const seenBlocks = new Set<number>();

    for (let j = 0; j < spanCount; j++) {
      const spanAt = this._spansOffset + (firstSpan + j) * 16;
      const block = view.getUint32(spanAt, true);
      const offset = view.getUint32(spanAt + 4, true);
      const length = view.getUint32(spanAt + 8, true);

      if (block >= this.blockCount || length === 0 || view.getUint32(spanAt + 12, true) !== 0) {
        failAssetPack('invalid asset block span');
      }

      const blockAt = this._blocksOffset + block * ASSET_PACK_BLOCK_ROW_SIZE;

      packRange(offset, length, view.getUint32(blockAt + 12, true), 'asset block span');
      total += length;

      if (!seenBlocks.has(block)) {
        storedTotal += view.getUint32(blockAt + 8, true);
        seenBlocks.add(block);
      }

      if (!Number.isSafeInteger(total) || total > size || !Number.isSafeInteger(storedTotal)) {
        failAssetPack('asset span sum exceeds declared length');
      }
    }

    if (total !== size || storedTotal !== storedSize) {
      failAssetPack('asset span lengths do not match declared sizes');
    }
  }

  private _validateAssets(): void {
    const view = this._view;
    let previousKey = '';
    let nextSpan = 0;
    let nextDependency = 0;
    let nextMetadata = 0;

    for (let i = 0; i < this.count; i++) {
      const at = ASSET_PACK_INDEX_HEADER_SIZE + i * ASSET_PACK_ASSET_ROW_SIZE;
      const key = this._stringAt(at);

      if (normalizeAssetPackKey(key) !== key || (i > 0 && key <= previousKey)) {
        failAssetPack('logical keys are duplicated, unsorted or not normalized');
      }

      previousKey = key;
      this._keys.set(key, i);

      if (this._stringAt(at + 8, 128).length === 0 || this._stringAt(at + 16, 128).length === 0) {
        failAssetPack('asset type and stored format must be explicit');
      }

      const size = packUint64(view, at + 32);
      const storedSize = packUint64(view, at + 40);
      const firstSpan = view.getUint32(at + 80, true);
      const spanCount = view.getUint32(at + 84, true);
      const firstDependency = view.getUint32(at + 88, true);
      const dependencyCount = view.getUint32(at + 92, true);
      const metadataOffset = view.getUint32(at + 96, true);
      const metadataLength = view.getUint32(at + 100, true);

      if (firstSpan !== nextSpan || firstDependency !== nextDependency || metadataOffset !== nextMetadata) {
        failAssetPack('asset span, dependency and metadata ranges must partition their tables in row order');
      }

      packRange(firstSpan, spanCount, this._spanCount, 'asset spans');
      packRange(firstDependency, dependencyCount, this._dependencyCount, 'asset dependencies');
      nextSpan += spanCount;
      nextDependency += dependencyCount;
      nextMetadata += metadataLength;
      this._stringAt(at + 24);
      this._options(at);

      if (this._bytes.subarray(at + 104, at + 112).some(byte => byte !== 0)) {
        failAssetPack('asset reserved bytes are nonzero');
      }

      this._validateAssetSpans(firstSpan, spanCount, size, storedSize);

      for (let j = 0; j < dependencyCount; j++) {
        const dependency = this._stringAt(this._dependenciesOffset + (firstDependency + j) * 8);

        if (normalizeAssetPackKey(dependency) !== dependency) {
          failAssetPack('dependency key is not normalized');
        }
      }
    }

    if (nextSpan !== this._spanCount || nextDependency !== this._dependencyCount || nextMetadata !== this._metadataLength) {
      failAssetPack('asset tables contain orphan spans, dependencies or metadata');
    }
  }
}
