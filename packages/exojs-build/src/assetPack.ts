import { createHash, createPublicKey, KeyObject, randomUUID, webcrypto } from 'node:crypto';
import { constants } from 'node:fs';
import { copyFile, type FileHandle, mkdir, mkdtemp, open, readFile, rename, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, extname, join, resolve } from 'node:path';
import { deflateRawSync } from 'node:zlib';

import { AssetPackFile } from './AssetPackFile.js';
import {
  type AssetPackBlock,
  type AssetPackCodec,
  type AssetPackEntry,
  type AssetPackManifest,
  type AssetPackSpan,
  canonicalPackJson,
  encodeAssetPackHeader,
  encodeAssetPackIndex,
  invalidPackStringCharacters,
  packHash,
  packInteger,
  packKey,
} from './assetPackFormat.js';
import type { AssetPackNonceSequence } from './FileNonceSequence.js';
import {
  type AssetPackSigning,
  type AssetPackVerificationOptions,
  packBlockAad,
  packSignatureEnvelope,
  signPackIndex,
} from './packCrypto.js';

export type { AssetPackBlock, AssetPackCodec, AssetPackEntry, AssetPackManifest, AssetPackSpan } from './assetPackFormat.js';
export type { AssetPackNonceSequence } from './FileNonceSequence.js';
export type { AssetPackSigning, AssetPackVerificationOptions } from './packCrypto.js';

export interface AssetPackInput {
  readonly key: string;
  readonly type: string;
  readonly format?: string;
  /** Supply either bytes or a file. File inputs are processed in bounded chunks. */
  readonly bytes?: Uint8Array | ArrayBuffer;
  readonly file?: string;
  readonly dependencies?: readonly string[];
  readonly variant?: string;
  readonly options?: unknown;
  readonly compression?: 'none' | 'deflate-raw' | 'auto';
  readonly encrypt?: boolean;
}

export interface AssetPackEncryption {
  readonly keyId: string;
  readonly key: Uint8Array;
  /** Must reserve globally unique nonces for this actual key before returning them. */
  readonly nonces: AssetPackNonceSequence;
}

export interface AssetPackBuildOptions {
  readonly blockSize?: number;
  readonly alignment?: number;
  readonly layout?: 'compact' | 'patch';
  readonly previous?: string;
  readonly compression?: 'none' | 'deflate-raw' | 'auto';
  readonly domain?: string;
  readonly encryption?: AssetPackEncryption;
  readonly signing?: AssetPackSigning;
  readonly verification?: AssetPackVerificationOptions;
}

export interface AssetPackBuildResult {
  readonly path: string;
  readonly byteLength: number;
  readonly indexHash: string;
  readonly assets: number;
  readonly blocks: number;
  readonly reusedBlocks: number;
  readonly writtenBlocks: number;
  readonly manifest: AssetPackManifest;
}

interface PreparedInput {
  readonly input: AssetPackInput;
  readonly key: string;
  readonly type: string;
  readonly format: string;
  readonly size: number;
  readonly hash: string;
}

const alreadyCompressed = new Set([
  'png',
  'jpg',
  'jpeg',
  'webp',
  'avif',
  'ktx2',
  'ogg',
  'opus',
  'mp3',
  'aac',
  'm4a',
  'mp4',
  'webm',
  'zip',
  'gz',
  'woff',
  'woff2',
]);
const align = (value: number, alignment: number): number => packInteger(Math.ceil(value / alignment) * alignment, 'aligned offset');

const writeAt = async (file: FileHandle, bytes: Uint8Array, offset: number): Promise<void> => {
  let written = 0;

  while (written < bytes.length) {
    const result = await file.write(bytes, written, bytes.length - written, offset + written);

    if (result.bytesWritten === 0) {
      throw new Error('ExoPack writer made no progress');
    }

    written += result.bytesWritten;
  }
};

const chunks = async function* (input: AssetPackInput, blockSize: number): AsyncGenerator<Uint8Array> {
  if ((input.bytes === undefined) === (input.file === undefined)) {
    throw new Error('ExoPack inputs require exactly one of bytes or file');
  }

  if (input.bytes !== undefined) {
    const source = input.bytes instanceof Uint8Array ? input.bytes : new Uint8Array(input.bytes);

    for (let at = 0; at < source.length; at += blockSize) {
      yield source.subarray(at, Math.min(source.length, at + blockSize));
    }

    return;
  }

  if (input.file === undefined) {
    throw new Error('ExoPack input file is missing');
  }

  const file = await open(input.file, 'r');

  try {
    const stat = await file.stat();

    if (!stat.isFile() || !Number.isSafeInteger(stat.size)) {
      throw new Error('ExoPack input must be a regular file with a safe length');
    }

    const scratch = new Uint8Array(blockSize);
    let position = 0;

    while (position < stat.size) {
      const result = await file.read(scratch, 0, Math.min(blockSize, stat.size - position), position);

      if (result.bytesRead === 0) {
        throw new Error('ExoPack input changed or was truncated during acquisition');
      }

      position += result.bytesRead;
      yield scratch.subarray(0, result.bytesRead);
    }
  } finally {
    await file.close();
  }
};

const prepare = async (input: AssetPackInput, blockSize: number): Promise<PreparedInput> => {
  const key = packKey(input.key);
  const format = input.format ?? (extname(key).slice(1) || 'bin');

  if (
    input.type.length === 0 ||
    input.type.length > 128 ||
    format.length === 0 ||
    format.length > 128 ||
    invalidPackStringCharacters(input.type + format)
  ) {
    throw new Error('ExoPack input requires valid explicit type and format');
  }

  const digest = createHash('sha256');
  let size = 0;

  for await (const chunk of chunks(input, blockSize)) {
    digest.update(chunk);
    size = packInteger(size + chunk.length, 'asset size');
  }

  if (input.options !== undefined) {
    canonicalPackJson(input.options);
  }

  return { input, key, type: input.type, format, size, hash: digest.digest('hex') };
};

const previousPolicy = async (
  options: AssetPackBuildOptions,
  key: webcrypto.CryptoKey | undefined,
): Promise<AssetPackVerificationOptions> => {
  const trustedKeys = new Map(options.verification?.trustedKeys);

  if (options.signing !== undefined && !trustedKeys.has(options.signing.keyId) && options.signing.key.extractable) {
    const publicKey = createPublicKey(KeyObject.from(options.signing.key)).export({ format: 'der', type: 'spki' });

    trustedKeys.set(options.signing.keyId, await webcrypto.subtle.importKey('spki', publicKey, 'Ed25519', false, ['verify']));
  }

  return {
    ...options.verification,
    trustedKeys,
    keyProvider: async (keyId, domain) => {
      if (key !== undefined && keyId === options.encryption?.keyId && domain === (options.domain ?? 'default')) {
        return key;
      }

      if (options.verification?.keyProvider !== undefined) {
        return options.verification.keyProvider(keyId, domain);
      }

      throw new Error('ExoPack previous content requires an encryption key');
    },
  };
};

const writerSettings = async (
  options: AssetPackBuildOptions,
): Promise<{ blockSize: number; alignment: number; domain: string; encryptionKey: webcrypto.CryptoKey | undefined }> => {
  const blockSize = packInteger(options.blockSize ?? 256 * 1024, 'block size', 16 * 1024 * 1024);
  const alignment = packInteger(options.alignment ?? (options.layout === 'patch' ? 1024 * 1024 : 8), 'alignment', 0x4000_0000);
  const domain = options.domain ?? 'default';

  if (
    blockSize < 8 ||
    alignment < 8 ||
    (alignment & (alignment - 1)) !== 0 ||
    domain.length === 0 ||
    domain.length > 1024 ||
    invalidPackStringCharacters(domain)
  ) {
    throw new Error('ExoPack block size, alignment or domain is invalid');
  }

  if (
    options.encryption !== undefined &&
    (options.encryption.key.length !== 32 ||
      options.encryption.keyId.length === 0 ||
      options.encryption.keyId.length > 128 ||
      invalidPackStringCharacters(options.encryption.keyId))
  ) {
    throw new Error('ExoPack encryption requires a 32-byte key and a bounded key id');
  }

  const encryptionKey =
    options.encryption === undefined
      ? undefined
      : await webcrypto.subtle.importKey('raw', new Uint8Array(options.encryption.key), { name: 'AES-GCM' }, false, ['encrypt', 'decrypt']);

  return { blockSize, alignment, domain, encryptionKey };
};

const prepareInputs = async (
  inputs: readonly AssetPackInput[] | AsyncIterable<AssetPackInput>,
  blockSize: number,
): Promise<PreparedInput[]> => {
  const prepared: PreparedInput[] = [];

  for await (const input of inputs) {
    prepared.push(await prepare(input, blockSize));
  }

  prepared.sort((a, b) => {
    if (a.key === b.key) {
      return 0;
    }

    return a.key < b.key ? -1 : 1;
  });

  for (let i = 1; i < prepared.length; i++) {
    if (prepared[i]?.key === prepared[i - 1]?.key) {
      throw new Error(`ExoPack duplicate logical key after normalization: ${JSON.stringify(prepared[i]?.key)}`);
    }
  }

  return prepared;
};

const collectNonces = (previous: AssetPackFile | undefined): Set<string> => {
  const nonces = new Set<string>();

  for (const block of previous?.manifest.blocks ?? []) {
    if (block.keyId !== undefined && block.nonce !== undefined) {
      nonces.add(`${block.keyId}:${Buffer.from(block.nonce).toString('hex')}`);
    }
  }

  return nonces;
};

const setStoredSizes = (entries: readonly AssetPackEntry[], blocks: readonly AssetPackBlock[]): void => {
  for (const entry of entries) {
    for (const index of new Set(entry.spans.map(span => span.block))) {
      const block = blocks[index];

      if (block === undefined) {
        throw new Error('ExoPack writer referenced a missing block');
      }

      entry.storedSize += block.storedSize;
    }
  }
};

const createEntry = ({ key, type, format, size, hash, input }: PreparedInput): AssetPackEntry => ({
  key,
  type,
  format,
  size,
  hash,
  storedSize: 0,
  spans: [],
  dependencies: [...new Set((input.dependencies ?? []).map(packKey))].sort(),
  ...(input.variant === undefined ? {} : { variant: input.variant }),
  ...(input.options === undefined ? {} : { options: input.options }),
});

const compressionFor = (item: PreparedInput, options: AssetPackBuildOptions): 'none' | 'deflate-raw' | 'auto' => {
  const compression = item.input.compression ?? options.compression ?? 'auto';

  return compression === 'auto' && alreadyCompressed.has(item.format.toLowerCase()) ? 'none' : compression;
};

const clonedPrevious = async (previous: AssetPackFile, path: string, policy: AssetPackVerificationOptions): Promise<AssetPackFile> => {
  const clone = new AssetPackFile(path, policy);

  try {
    await clone.open();

    if (!Buffer.from(clone.metadata.header).equals(previous.metadata.header)) {
      throw new Error('ExoPack previous file changed while cloning its physical layout');
    }

    await previous.close();

    return clone;
  } catch (error) {
    await clone.close();

    throw error;
  }
};

const validatePreviousProtection = (previous: AssetPackFile, options: AssetPackBuildOptions): void => {
  if (
    ((previous.header.flags & 1) !== 0 && options.signing === undefined) ||
    ((previous.header.flags & 2) !== 0 && options.encryption === undefined)
  ) {
    throw new Error(
      'An incremental ExoPack build cannot silently remove signing or encryption; rebuild without previous to change the protection policy',
    );
  }
};

/**
 * Atomically writes a deterministic pack without materializing its payload.
 * Patch layout preserves prior payload offsets and appends changed blocks.
 */
export const writeAssetPack = async (
  output: string,
  inputs: readonly AssetPackInput[] | AsyncIterable<AssetPackInput>,
  options: AssetPackBuildOptions = {},
): Promise<AssetPackBuildResult> => {
  const { blockSize, alignment, domain, encryptionKey } = await writerSettings(options);
  const prepared = await prepareInputs(inputs, blockSize);

  const path = resolve(output);
  const staged = `${path}.stage-${randomUUID()}`;

  await mkdir(dirname(path), { recursive: true });
  const lock = await open(`${path}.lock`, 'wx', 0o600);
  let file: FileHandle | undefined;
  let previous: AssetPackFile | undefined;

  try {
    if (options.previous !== undefined) {
      previous = new AssetPackFile(options.previous, await previousPolicy(options, encryptionKey));
      await previous.open();

      validatePreviousProtection(previous, options);
    }

    const append = options.layout === 'patch' && previous?.header.alignment === alignment;

    if (append && previous !== undefined) {
      await copyFile(previous.path, staged, constants.COPYFILE_EXCL | constants.COPYFILE_FICLONE);
      previous = await clonedPrevious(previous, staged, await previousPolicy(options, encryptionKey));
      file = await open(staged, 'r+');
    } else {
      file = await open(staged, 'wx', 0o600);
      await writeAt(file, new Uint8Array(160), 0);
    }

    let cursor = append && previous !== undefined ? previous.header.byteLength : 160;
    const blocks: AssetPackBlock[] = [];
    const entries: AssetPackEntry[] = [];
    const reused = new Map<number, number>();
    const contentBlocks = new Map<string, number>();
    const previousNonces = collectNonces(previous);
    let writtenBlocks = 0;

    const remember = (block: AssetPackBlock): number => {
      const index = blocks.length;

      blocks.push(block);
      contentBlocks.set(`${block.hash}:${block.codec}:${block.contentHash}:${block.keyId ?? ''}`, index);

      return index;
    };

    const reuseBlock = async (oldIndex: number): Promise<number> => {
      const existing = reused.get(oldIndex);

      if (existing !== undefined) {
        return existing;
      }

      if (previous === undefined || file === undefined) {
        throw new Error('ExoPack previous source is unavailable');
      }

      const old = previous.manifest.blocks[oldIndex];

      if (old === undefined) {
        throw new Error('ExoPack previous block is invalid');
      }

      // Reusing metadata never exempts a block from actual integrity/authentication.
      await previous.readBlock(oldIndex);
      const stored = await previous.storedBlock(oldIndex);
      let block = old;

      if (!append) {
        cursor = align(cursor, alignment);
        await writeAt(file, stored, cursor);
        block = { ...old, offset: cursor };
        cursor += stored.length;
      }

      const index = remember(block);

      reused.set(oldIndex, index);

      return index;
    };

    const pending = new Uint8Array(blockSize);
    let pendingLength = 0;
    let pendingCompression: 'none' | 'deflate-raw' | 'auto' = 'auto';
    let pendingEncrypted = false;
    let pendingSpans: AssetPackSpan[] = [];

    const flush = async (): Promise<void> => {
      if (pendingLength === 0 || file === undefined) {
        return;
      }

      const plain = pending.subarray(0, pendingLength);
      const contentHash = packHash(plain);
      let stored: Uint8Array = plain;
      let codec: AssetPackCodec = 'none';

      if (pendingCompression !== 'none') {
        const compressed = deflateRawSync(plain);

        if (pendingCompression === 'deflate-raw' || compressed.length < plain.length) {
          stored = compressed;
          codec = 'deflate-raw';
        }
      }

      let nonce: Uint8Array<ArrayBuffer> | undefined;
      let keyId: string | undefined;

      if (pendingEncrypted && encryptionKey !== undefined && options.encryption !== undefined) {
        keyId = options.encryption.keyId;
        nonce = Uint8Array.from(await options.encryption.nonces.next());
        const identity = `${keyId}:${Buffer.from(nonce).toString('hex')}`;

        if (nonce.length !== 12 || previousNonces.has(identity)) {
          throw new Error('ExoPack nonce provider reused a nonce or returned an invalid size');
        }

        previousNonces.add(identity);
        stored = new Uint8Array(
          await webcrypto.subtle.encrypt(
            { name: 'AES-GCM', iv: nonce, additionalData: packBlockAad(domain, keyId, codec, pendingLength, contentHash), tagLength: 128 },
            encryptionKey,
            Uint8Array.from(stored),
          ),
        );
      }

      const hash = packHash(stored);
      const identity = `${hash}:${codec}:${contentHash}:${keyId ?? ''}`;
      let index = contentBlocks.get(identity);

      if (index === undefined) {
        cursor = align(cursor, alignment);
        await writeAt(file, stored, cursor);
        index = remember({
          offset: cursor,
          storedSize: stored.length,
          decodedSize: pendingLength,
          codec,
          hash,
          contentHash,
          ...(keyId === undefined || nonce === undefined ? {} : { keyId, nonce }),
        });
        cursor += stored.length;
        writtenBlocks++;
      }

      for (const span of pendingSpans) {
        span.block = index;
      }

      pendingSpans = [];
      pendingLength = 0;
    };

    const addInput = async (item: PreparedInput): Promise<void> => {
      const { input, key, size, hash } = item;
      const encrypted = input.encrypt !== false && encryptionKey !== undefined;

      if (input.encrypt === true && encryptionKey === undefined) {
        throw new Error(`ExoPack asset requests encryption without a key: ${JSON.stringify(key)}`);
      }

      const entry = createEntry(item);
      const compression = compressionFor(item, options);

      const old = previous?.entry(key);
      const reusable =
        old?.hash === hash &&
        old.size === size &&
        old.spans.every(span => {
          const block = previous?.manifest.blocks[span.block];

          return (
            block !== undefined &&
            block.decodedSize <= blockSize &&
            (compression === 'auto' || block.codec === compression) &&
            (encrypted ? block.keyId === options.encryption?.keyId && previous?.manifest.domain === domain : block.keyId === undefined)
          );
        });

      if (reusable) {
        await flush();

        for (const span of old.spans) {
          entry.spans.push({ ...span, block: await reuseBlock(span.block) });
        }

        entries.push(entry);

        return;
      }

      if (
        pendingLength > 0 &&
        (pendingEncrypted !== encrypted || pendingCompression !== compression || (size <= blockSize && size > blockSize - pendingLength))
      ) {
        await flush();
      }

      pendingCompression = compression;
      pendingEncrypted = encrypted;
      const observed = createHash('sha256');
      let observedSize = 0;

      for await (const chunk of chunks(input, blockSize)) {
        observed.update(chunk);
        observedSize += chunk.length;
        let chunkAt = 0;

        while (chunkAt < chunk.length) {
          const length = Math.min(chunk.length - chunkAt, blockSize - pendingLength);
          const span: AssetPackSpan = { block: -1, offset: pendingLength, length };

          pending.set(chunk.subarray(chunkAt, chunkAt + length), pendingLength);
          entry.spans.push(span);
          pendingSpans.push(span);
          pendingLength += length;
          chunkAt += length;

          if (pendingLength === blockSize) {
            await flush();
          }
        }
      }

      if (observedSize !== size || observed.digest('hex') !== hash) {
        throw new Error(`ExoPack input changed during build: ${JSON.stringify(key)}`);
      }

      entries.push(entry);
    };

    for (const item of prepared) {
      await addInput(item);
    }

    await flush();

    setStoredSizes(entries, blocks);

    const index = encodeAssetPackIndex(domain, entries, blocks);
    const indexOffset = align(cursor, 8);
    const indexHash = packHash(index);
    const signatureLength = options.signing === undefined ? 0 : packSignatureEnvelope(options.signing.keyId, new Uint8Array(64)).length;
    const signatureOffset = signatureLength === 0 ? 0 : indexOffset + index.length;
    const byteLength = packInteger(indexOffset + index.length + signatureLength, 'file size');
    const header = encodeAssetPackHeader({
      flags: (signatureLength > 0 ? 1 : 0) | (blocks.some(block => block.keyId !== undefined) ? 2 : 0),
      byteLength,
      indexOffset,
      indexLength: index.length,
      signatureOffset,
      signatureLength,
      alignment,
      indexHash,
    });

    await writeAt(file, index, indexOffset);

    if (options.signing !== undefined) {
      await writeAt(file, await signPackIndex(header, index, options.signing), signatureOffset);
    }

    await writeAt(file, header, 0);
    await file.truncate(byteLength);
    await file.sync();
    await file.close();
    file = undefined;
    await previous?.close();
    previous = undefined;
    await rename(staged, path);
    const manifest: AssetPackManifest = { version: 1, domain, indexHash, byteLength, entries, blocks };

    return {
      path,
      byteLength,
      indexHash,
      assets: entries.length,
      blocks: blocks.length,
      reusedBlocks: reused.size,
      writtenBlocks,
      manifest,
    };
  } finally {
    await file?.close();
    await previous?.close();
    await rm(staged, { force: true });
    await lock.close();
    await rm(`${path}.lock`, { force: true });
  }
};

/** Convenience for small fixtures; production files should use writeAssetPack. */
export const encodeAssetPack = async (
  inputs: readonly AssetPackInput[],
  options: AssetPackBuildOptions = {},
): Promise<Uint8Array<ArrayBuffer>> => {
  const directory = await mkdtemp(join(tmpdir(), 'exopack-encode-'));

  try {
    const result = await writeAssetPack(join(directory, 'content.exopack'), inputs, options);

    if (result.byteLength > 256 * 1024 * 1024) {
      throw new Error('encodeAssetPack exceeds the 256 MiB in-memory limit; use writeAssetPack');
    }

    return Uint8Array.from(await readFile(result.path));
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
};
