import { createHash, randomUUID } from 'node:crypto';
import { constants } from 'node:fs';
import { type FileHandle, lstat, mkdir, open, rename, rm } from 'node:fs/promises';
import { dirname, extname, join, relative, resolve, sep } from 'node:path';

import type { AssetPackBuildResult } from './assetPack.js';
import { AssetPackFile } from './AssetPackFile.js';
import {
  type AssetPackBlock,
  type AssetPackHeader,
  type AssetPackManifest,
  canonicalPackJson,
  encodeAssetPackHeader,
  encodeAssetPackIndex,
  packHash,
  packKey,
} from './assetPackFormat.js';
import { type AssetPackSigning, type AssetPackVerificationOptions, packSignatureEnvelope, signPackIndex } from './packCrypto.js';

export { AssetPackFile } from './AssetPackFile.js';

export interface AssetPackInspection {
  readonly header: AssetPackHeader;
  readonly manifest: AssetPackManifest;
  readonly summary: {
    readonly assets: number;
    readonly blocks: number;
    readonly decodedBytes: number;
    readonly storedBytes: number;
    readonly encryptedBlocks: number;
  };
}

export const inspectAssetPack = async (path: string, options: AssetPackVerificationOptions = {}): Promise<AssetPackInspection> => {
  const file = new AssetPackFile(path, options);

  try {
    await file.open();
    const manifest = file.manifest;

    return {
      header: file.header,
      manifest,
      summary: {
        assets: manifest.entries.length,
        blocks: manifest.blocks.length,
        decodedBytes: manifest.entries.reduce((sum, entry) => sum + entry.size, 0),
        storedBytes: manifest.blocks.reduce((sum, block) => sum + block.storedSize, 0),
        encryptedBlocks: manifest.blocks.filter(block => block.keyId !== undefined).length,
      },
    };
  } finally {
    await file.close();
  }
};

/** Hash each logical composition while retaining at most one authenticated block. */
const verifyFileContents = async (file: AssetPackFile): Promise<number> => {
  const verified = new Uint8Array(file.manifest.blocks.length);
  let heldIndex = -1;
  let heldBytes: Uint8Array<ArrayBuffer> | undefined;
  let decodedBytes = 0;

  const readBlock = async (index: number): Promise<Uint8Array<ArrayBuffer>> => {
    if (heldIndex !== index || heldBytes === undefined) {
      heldBytes = await file.readBlock(index);
      heldIndex = index;
      verified[index] = 1;
    }

    return heldBytes;
  };

  for (const entry of file.entries) {
    const hash = createHash('sha256');

    for (const span of entry.spans) {
      const block = await readBlock(span.block);

      hash.update(block.subarray(span.offset, span.offset + span.length));
      decodedBytes += span.length;
    }

    if (hash.digest('hex') !== entry.hash) {
      throw new Error(`ExoPack asset ${JSON.stringify(entry.key)} integrity failure`);
    }
  }

  // A block table may contain blocks not referenced by any current asset.
  // Compaction preserves those rows, so they also require full authentication.
  for (let index = 0; index < verified.length; index++) {
    if (verified[index] === 0) {
      await readBlock(index);
    }
  }

  return decodedBytes;
};

export const verifyAssetPack = async (
  path: string,
  options: AssetPackVerificationOptions = {},
): Promise<{ readonly assets: number; readonly blocks: number; readonly indexHash: string; readonly decodedBytes: number }> => {
  const file = new AssetPackFile(path, options);

  try {
    await file.open();
    const decodedBytes = await verifyFileContents(file);

    return { assets: file.entries.length, blocks: file.manifest.blocks.length, indexHash: file.header.indexHash, decodedBytes };
  } finally {
    await file.close();
  }
};

export interface AssetPackExtractOptions extends AssetPackVerificationOptions {
  readonly keys?: readonly string[];
}

const extractionName = (key: string, format: string): string => {
  packKey(key);

  if (!/^[\da-z][\w.-]{0,127}$/iu.test(format)) {
    throw new Error('ExoPack stored format cannot be used as an extraction suffix');
  }

  const extension = extname(key);
  const name = key.toLowerCase().endsWith(`.${format.toLowerCase()}`)
    ? key
    : `${extension.length === 0 ? key : key.slice(0, -extension.length)}.${format}`;

  for (const part of name.split('/')) {
    if (
      /[. ]$/u.test(part) ||
      /[<>:"|?*]/u.test(part) ||
      /^(?:con|prn|aux|nul|conin\$|conout\$|com[1-9¹²³]|lpt[1-9¹²³])(?:\.|$)/iu.test(part)
    ) {
      throw new Error(`ExoPack extraction name is unsafe on supported filesystems: ${JSON.stringify(name)}`);
    }
  }

  return name;
};

const exists = async (path: string): Promise<boolean> => {
  try {
    await lstat(path);

    return true;
  } catch (error) {
    if (typeof error === 'object' && error !== null && 'code' in error && error.code === 'ENOENT') {
      return false;
    }

    throw error;
  }
};

const checkParent = async (path: string): Promise<void> => {
  let current = resolve(path);

  for (;;) {
    const stat = await lstat(current);

    if (stat.isSymbolicLink() || !stat.isDirectory()) {
      throw new Error('ExoPack output ancestors must be ordinary directories, not symlinks');
    }

    const parent = dirname(current);

    if (parent === current) {
      return;
    }

    current = parent;
  }
};

/** Extracts actual cooked bytes to a new directory, committed only after success. */
export const extractAssetPack = async (
  path: string,
  destination: string,
  options: AssetPackExtractOptions = {},
): Promise<{ readonly directory: string; readonly files: readonly string[] }> => {
  const output = resolve(destination);
  const file = new AssetPackFile(path, options);
  const staged = `${output}.stage-${randomUUID()}`;

  if (await exists(output)) {
    throw new Error('ExoPack extraction destination already exists');
  }

  await checkParent(dirname(output));

  try {
    await file.open();
    const entries =
      options.keys === undefined
        ? file.entries
        : options.keys.map(key => {
            const entry = file.entry(key);

            if (entry === undefined) {
              throw new Error(`ExoPack asset not found: ${JSON.stringify(key)}`);
            }

            return entry;
          });
    const planned = entries.map(entry => ({ entry, name: extractionName(entry.key, entry.format) }));
    const names = new Set<string>();

    for (const { name } of planned) {
      const folded = name.normalize('NFC').toLowerCase();

      if (names.has(folded)) {
        throw new Error('ExoPack cooked extraction paths collide');
      }

      names.add(folded);
      const target = resolve(staged, name);
      const rel = relative(staged, target);

      if (rel.startsWith(`..${sep}`) || rel === '..' || rel.length === 0) {
        throw new Error('ExoPack extraction path escapes its output root');
      }
    }

    await mkdir(staged, { mode: 0o700 });

    for (const { entry, name } of planned) {
      const target = join(staged, name);

      await mkdir(dirname(target), { recursive: true, mode: 0o700 });
      await checkParent(dirname(target));
      const sink = await open(target, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW, 0o600);

      try {
        let at = 0;

        for await (const part of file.stream(entry.key)) {
          await writeAt(sink, part, at);
          at += part.length;
        }

        await sink.sync();
      } finally {
        await sink.close();
      }
    }

    if (await exists(output)) {
      throw new Error('ExoPack extraction destination appeared during extraction');
    }

    await rename(staged, output);

    return { directory: output, files: planned.map(item => item.name) };
  } finally {
    await file.close();
    await rm(staged, { recursive: true, force: true });
  }
};

export interface AssetPackDiff {
  readonly added: readonly string[];
  readonly removed: readonly string[];
  readonly changed: readonly string[];
  readonly unchanged: readonly string[];
  readonly reusedBlocks: readonly string[];
  readonly missingBlocks: readonly string[];
  readonly reusedBytes: number;
  readonly missingBytes: number;
  readonly movedBlocks: number;
}

export const diffAssetPackManifests = (old: AssetPackManifest, next: AssetPackManifest): AssetPackDiff => {
  const before = new Map(old.entries.map(entry => [entry.key, entry]));
  const after = new Set(next.entries.map(entry => entry.key));
  const oldBlocks = new Map(old.blocks.map(block => [block.hash, block]));
  const added: string[] = [];
  const changed: string[] = [];
  const unchanged: string[] = [];

  for (const entry of next.entries) {
    const prior = before.get(entry.key);

    if (prior === undefined) {
      added.push(entry.key);
    } else if (
      prior.hash !== entry.hash ||
      prior.type !== entry.type ||
      prior.format !== entry.format ||
      prior.variant !== entry.variant ||
      canonicalPackJson(prior.dependencies) !== canonicalPackJson(entry.dependencies) ||
      canonicalPackJson(prior.options ?? null) !== canonicalPackJson(entry.options ?? null)
    ) {
      changed.push(entry.key);
    } else {
      unchanged.push(entry.key);
    }
  }

  const reusedBlocks: string[] = [];
  const missingBlocks: string[] = [];
  let reusedBytes = 0;
  let missingBytes = 0;
  let movedBlocks = 0;

  for (const block of next.blocks) {
    const oldBlock = oldBlocks.get(block.hash);

    if (oldBlock?.storedSize !== block.storedSize) {
      missingBlocks.push(block.hash);
      missingBytes += block.storedSize;
    } else {
      reusedBlocks.push(block.hash);
      reusedBytes += block.storedSize;
      movedBlocks += oldBlock.offset === block.offset ? 0 : 1;
    }
  }

  return {
    added,
    removed: old.entries.filter(entry => !after.has(entry.key)).map(entry => entry.key),
    changed,
    unchanged,
    reusedBlocks,
    missingBlocks,
    reusedBytes,
    missingBytes,
    movedBlocks,
  };
};

export const diffAssetPacks = async (
  oldPath: string,
  newPath: string,
  options: AssetPackVerificationOptions = {},
): Promise<AssetPackDiff> => {
  const before = await inspectAssetPack(oldPath, options);
  const after = await inspectAssetPack(newPath, options);

  return diffAssetPackManifests(before.manifest, after.manifest);
};

const writeAt = async (file: FileHandle, bytes: Uint8Array, offset: number): Promise<void> => {
  let at = 0;

  while (at < bytes.length) {
    const { bytesWritten } = await file.write(bytes, at, bytes.length - at, offset + at);

    if (bytesWritten === 0) {
      throw new Error('ExoPack output write made no progress');
    }

    at += bytesWritten;
  }
};

export interface AssetPackCompactOptions extends AssetPackVerificationOptions {
  readonly signing?: AssetPackSigning;
  readonly alignment?: number;
}

/** Removes unused physical space while preserving unchanged compressed/ciphertext blocks. */
export const compactAssetPack = async (
  input: string,
  output: string,
  options: AssetPackCompactOptions = {},
): Promise<AssetPackBuildResult> => {
  const source = new AssetPackFile(input, options);
  const path = resolve(output);
  const staged = `${path}.stage-${randomUUID()}`;
  let sink: FileHandle | undefined;

  await mkdir(dirname(path), { recursive: true });
  const lock = await open(`${path}.lock`, 'wx', 0o600);

  try {
    await source.open();

    if ((source.header.flags & 1) !== 0 && options.signing === undefined) {
      throw new Error('Compacting a signed ExoPack requires a signing key; authenticity is never silently removed');
    }

    const alignment = options.alignment ?? 8;

    if (!Number.isSafeInteger(alignment) || alignment < 8 || alignment > 0x4000_0000 || (alignment & (alignment - 1)) !== 0) {
      throw new Error('Invalid ExoPack compact alignment');
    }

    await verifyFileContents(source);
    sink = await open(staged, 'wx', 0o600);
    const blocks: AssetPackBlock[] = [];
    let cursor = 160;

    for (let i = 0; i < source.manifest.blocks.length; i++) {
      const block = source.manifest.blocks[i];

      if (block === undefined) {
        throw new Error('Missing ExoPack block');
      }

      const bytes = await source.storedBlock(i);

      cursor = Math.ceil(cursor / alignment) * alignment;
      await writeAt(sink, bytes, cursor);
      blocks.push({ ...block, offset: cursor });
      cursor += bytes.length;
    }

    const entries = source.entries;
    const domain = source.manifest.domain;
    const index = encodeAssetPackIndex(domain, entries, blocks);
    const indexHash = packHash(index);
    const indexOffset = Math.ceil(cursor / 8) * 8;
    const signatureLength = options.signing === undefined ? 0 : packSignatureEnvelope(options.signing.keyId, new Uint8Array(64)).length;
    const signatureOffset = signatureLength === 0 ? 0 : indexOffset + index.length;
    const byteLength = indexOffset + index.length + signatureLength;
    const header = encodeAssetPackHeader({
      flags: (source.header.flags & 2) | (signatureLength > 0 ? 1 : 0),
      byteLength,
      indexOffset,
      indexLength: index.length,
      signatureOffset,
      signatureLength,
      alignment,
      indexHash,
    });

    await writeAt(sink, header, 0);
    await writeAt(sink, index, indexOffset);

    if (options.signing !== undefined) {
      await writeAt(sink, await signPackIndex(header, index, options.signing), signatureOffset);
    }

    await sink.truncate(byteLength);
    await sink.sync();
    await sink.close();
    sink = undefined;
    await source.close();
    await rename(staged, path);
    const manifest: AssetPackManifest = { version: 1, domain, indexHash, byteLength, entries, blocks };

    return {
      path,
      byteLength,
      indexHash,
      assets: entries.length,
      blocks: blocks.length,
      reusedBlocks: blocks.length,
      writtenBlocks: 0,
      manifest,
    };
  } finally {
    await sink?.close();
    await source.close();
    await rm(staged, { force: true });
    await lock.close();
    await rm(`${path}.lock`, { force: true });
  }
};

/**
 * Reference block reconstruction: reuse verified local blocks by stored hash,
 * acquire missing blocks from the target source, then atomically activate a
 * validated pack. Unused padding/history is zero-filled, so this preserves the
 * authenticated content and layout, not arbitrary obsolete bytes in gaps.
 */
export const reconstructAssetPack = async (
  basePath: string,
  targetPath: string,
  output: string,
  options: AssetPackVerificationOptions = {},
): Promise<{ readonly reusedBlocks: number; readonly acquiredBlocks: number; readonly acquiredBytes: number; readonly path: string }> => {
  const base = new AssetPackFile(basePath, options);
  const target = new AssetPackFile(targetPath, options);
  const path = resolve(output);
  const staged = `${path}.stage-${randomUUID()}`;
  let sink: FileHandle | undefined;

  await mkdir(dirname(path), { recursive: true });
  const lock = await open(`${path}.lock`, 'wx', 0o600);

  try {
    await base.open();
    await target.open();
    const available = new Map(base.manifest.blocks.map((block, index) => [block.hash, index]));

    sink = await open(staged, 'wx', 0o600);
    await sink.truncate(target.header.byteLength);
    let reusedBlocks = 0;
    let acquiredBlocks = 0;
    let acquiredBytes = 0;

    for (let i = 0; i < target.manifest.blocks.length; i++) {
      const block = target.manifest.blocks[i];

      if (block === undefined) {
        throw new Error('Missing target block');
      }

      const local = available.get(block.hash);
      const bytes = local === undefined ? await target.storedBlock(i) : await base.storedBlock(local);

      if (bytes.length !== block.storedSize || packHash(bytes) !== block.hash) {
        throw new Error('Reconstruction block integrity failure');
      }

      await writeAt(sink, bytes, block.offset);

      if (local === undefined) {
        acquiredBlocks++;
        acquiredBytes += bytes.length;
      } else {
        reusedBlocks++;
      }
    }

    const metadata = target.metadata;

    for (const [offset, bytes] of [
      [0, metadata.header],
      [target.header.indexOffset, metadata.index],
      [target.header.signatureOffset, metadata.signature],
    ] as const) {
      await writeAt(sink, bytes, offset);
    }

    await sink.sync();
    await sink.close();
    sink = undefined;
    await verifyAssetPack(staged, options);
    await base.close();
    await target.close();
    await rename(staged, path);

    return { reusedBlocks, acquiredBlocks, acquiredBytes, path };
  } finally {
    await sink?.close();
    await base.close();
    await target.close();
    await rm(staged, { force: true });
    await lock.close();
    await rm(`${path}.lock`, { force: true });
  }
};
