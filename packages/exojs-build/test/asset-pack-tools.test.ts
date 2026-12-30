// @vitest-environment node
import { createHash, randomBytes, webcrypto } from 'node:crypto';
import { renameSync } from 'node:fs';
import { lstat, mkdir, mkdtemp, readdir, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';

import { writeAssetPack } from '../src/assetPack';
import { AssetPackFile } from '../src/AssetPackFile';
import { encodeAssetPackHeader, encodeAssetPackIndex } from '../src/assetPackFormat';
import {
  compactAssetPack,
  diffAssetPacks,
  extractAssetPack,
  inspectAssetPack,
  reconstructAssetPack,
  verifyAssetPack,
} from '../src/assetPackTools';

const bytes = (text: string): Uint8Array<ArrayBuffer> => new TextEncoder().encode(text);
const content = (length: number, salt: number): Uint8Array<ArrayBuffer> =>
  Uint8Array.from({ length }, (_, index) => (index * 197 + salt) & 255);
const missing = async (path: string): Promise<boolean> =>
  lstat(path).then(
    () => false,
    (error: unknown) => {
      if (typeof error === 'object' && error !== null && 'code' in error && error.code === 'ENOENT') {
        return true;
      }

      throw error;
    },
  );

let work: string;

beforeEach(async () => {
  work = await mkdtemp(join(tmpdir(), 'exopack-tools-'));
});

afterEach(async () => {
  await rm(work, { recursive: true, force: true });
});

describe('ExoPack inspection and safe extraction', () => {
  test('inspects generic stored representations and extracts actual cooked suffixes', async () => {
    const pack = join(work, 'content.exopack');
    const texture = bytes('cooked representation fixture');
    const jxl = new Uint8Array(await readFile(new URL('../../../test/fixtures/modern-images/color-lossy.jxl', import.meta.url)));

    await writeAssetPack(pack, [
      { key: 'textures/player.png', type: 'binary', format: 'ktx2', bytes: texture },
      { key: 'textures/photo.jxl', type: 'texture', format: 'jxl', bytes: jxl },
      { key: 'app/main.js', type: 'text', bytes: bytes('throw new Error("must never execute")') },
    ]);
    const inspection = await inspectAssetPack(pack);

    expect(inspection.summary.assets).toBe(3);
    expect(inspection.manifest.entries.find(entry => entry.key === 'textures/player.png')?.format).toBe('ktx2');
    expect((await verifyAssetPack(pack)).assets).toBe(3);
    const extracted = await extractAssetPack(pack, join(work, 'extracted'));

    expect(extracted.files).toEqual(['app/main.js', 'textures/photo.jxl', 'textures/player.ktx2']);
    expect(await readFile(join(extracted.directory, 'textures/photo.jxl'))).toEqual(Buffer.from(jxl));
    expect(await readFile(join(extracted.directory, 'textures/player.ktx2'))).toEqual(Buffer.from(texture));
    expect(await missing(join(extracted.directory, 'textures/player.png'))).toBe(true);
  });

  test.each([
    ['same.png', 'same.jpg', 'ktx2'],
    ['Player.png', 'player.png', 'png'],
    ['folder/ITEM.bin', 'folder/item.bin', 'bin'],
  ])('refuses colliding extraction paths %s and %s', async (first, second, format) => {
    const pack = join(work, 'collision.exopack');
    const destination = join(work, 'output');

    await writeAssetPack(pack, [
      { key: first, type: 'binary', format, bytes: bytes('a') },
      { key: second, type: 'binary', format, bytes: bytes('b') },
    ]);
    await expect(extractAssetPack(pack, destination)).rejects.toThrow(/collid/iu);
    expect(await missing(destination)).toBe(true);
    expect((await readdir(work)).some(name => name.includes('.stage-'))).toBe(false);
  });

  test.each(['con.bin', 'nul/data.bin', 'COM1.bin', 'folder./data.bin', 'CONIN$.bin', 'COM\u00B9.bin', 'unsafe*/data.bin'])(
    'rejects filesystem-unsafe extraction path %s',
    async key => {
      const pack = join(work, 'unsafe.exopack');

      await writeAssetPack(pack, [{ key, type: 'binary', bytes: bytes('data') }]);
      await expect(extractAssetPack(pack, join(work, 'output'))).rejects.toThrow(/unsafe/iu);
    },
  );

  test('rejects untrusted format metadata that would become a path suffix', async () => {
    const pack = join(work, 'format.exopack');

    await writeAssetPack(pack, [{ key: 'a.png', type: 'binary', format: '../../escape', bytes: bytes('data') }]);
    await expect(extractAssetPack(pack, join(work, 'output'))).rejects.toThrow(/suffix/iu);
    expect(await missing(join(work, 'escape'))).toBe(true);
  });

  test.skipIf(process.platform === 'win32')('rejects a symlink anywhere in the output parent path', async () => {
    const pack = join(work, 'symlink.exopack');
    const target = join(work, 'target');
    const alias = join(work, 'alias');

    await writeAssetPack(pack, [{ key: 'a.bin', type: 'binary', bytes: bytes('data') }]);
    await mkdir(join(target, 'nested'), { recursive: true });
    await symlink(target, alias);
    await expect(extractAssetPack(pack, join(alias, 'nested', 'output'))).rejects.toThrow(/symlink/iu);
    expect(await missing(join(target, 'nested', 'output'))).toBe(true);
  });

  test('preserves existing output and leaves no staged content after acquisition failure', async () => {
    const pack = join(work, 'corrupt.exopack');
    const result = await writeAssetPack(pack, [{ key: 'a.bin', type: 'binary', bytes: bytes('data') }]);
    const existing = join(work, 'existing');

    await mkdir(existing);
    await writeFile(join(existing, 'sentinel'), 'keep');
    await expect(extractAssetPack(pack, existing)).rejects.toThrow(/already exists/iu);
    expect(await readFile(join(existing, 'sentinel'), 'utf8')).toBe('keep');
    const broken = await readFile(pack);

    broken[result.manifest.blocks[0]!.offset] = (broken[result.manifest.blocks[0]!.offset] ?? 0) ^ 1;
    await writeFile(pack, broken);
    await expect(extractAssetPack(pack, join(work, 'failed'))).rejects.toThrow(/integrity/iu);
    expect(await missing(join(work, 'failed'))).toBe(true);
    expect((await readdir(work)).some(name => name.includes('.stage-'))).toBe(false);
  });
});

describe('ExoPack block update tooling', () => {
  test.each([0, 64, 130])('compaction rejects a false whole-asset digest for %s bytes before replacing output', async length => {
    const input = join(work, 'bad-asset-hash.exopack');
    const output = join(work, 'qualified.exopack');

    await writeAssetPack(input, [{ key: 'a.bin', type: 'binary', bytes: content(length, 1) }], { blockSize: 64, compression: 'none' });
    const raw = await readFile(input);
    const header = new DataView(raw.buffer, raw.byteOffset, raw.byteLength);
    const indexOffset = Number(header.getBigUint64(32, true));
    const indexLength = Number(header.getBigUint64(40, true));
    const index = raw.subarray(indexOffset, indexOffset + indexLength);

    // Keep every span, block digest and payload byte intact. Repair the index
    // checksum so only the composed asset digest is inconsistent.
    index.set(createHash('sha256').update('different asset bytes').digest(), 64 + 48);
    raw.set(createHash('sha256').update(index).digest(), 64);
    await writeFile(input, raw);
    await writeFile(output, 'previous qualified activation');

    await expect(compactAssetPack(input, output)).rejects.toThrow(/asset .*integrity failure/iu);
    expect(await readFile(output, 'utf8')).toBe('previous qualified activation');
    expect((await readdir(work)).some(name => name.includes('.stage-') || name.endsWith('.lock'))).toBe(false);
  });

  test('compaction and verification decode a shared block once for many small assets', async () => {
    const input = join(work, 'small-assets.exopack');
    const output = join(work, 'compact.exopack');
    const built = await writeAssetPack(
      input,
      Array.from({ length: 256 }, (_, at) => ({
        key: `asset-${at.toString().padStart(3, '0')}.bin`,
        type: 'binary',
        bytes: content(8, at),
      })),
      { blockSize: 4096, compression: 'deflate-raw' },
    );

    expect(built.blocks).toBe(1);
    const decoded = vi.spyOn(AssetPackFile.prototype, 'readBlock');

    try {
      const compacted = await compactAssetPack(input, output);

      expect(compacted.assets).toBe(256);
      expect(decoded).toHaveBeenCalledTimes(1);
      expect(await verifyAssetPack(output)).toMatchObject({ assets: 256, blocks: 1, decodedBytes: 2048 });
      expect(decoded).toHaveBeenCalledTimes(2);
    } finally {
      decoded.mockRestore();
    }
  });

  test('compaction authenticates preserved blocks without current asset references', async () => {
    const input = join(work, 'unreferenced.exopack');
    const output = join(work, 'compact.exopack');

    await writeAssetPack(input, [{ key: 'a.bin', type: 'binary', bytes: content(64, 1) }], { compression: 'none' });
    const inspected = await inspectAssetPack(input);
    const blocks = inspected.manifest.blocks.map(block => ({
      ...block,
      contentHash: createHash('sha256').update('incorrect decoded block').digest('hex'),
    }));
    const index = encodeAssetPackIndex(inspected.manifest.domain, [], blocks);
    const byteLength = inspected.header.indexOffset + index.length;
    const raw = Buffer.alloc(byteLength);
    const original = await readFile(input);

    original.copy(raw, 0, 0, inspected.header.indexOffset);
    raw.set(index, inspected.header.indexOffset);
    raw.set(
      encodeAssetPackHeader({
        ...inspected.header,
        byteLength,
        indexLength: index.length,
        indexHash: createHash('sha256').update(index).digest('hex'),
      }),
    );
    await writeFile(input, raw);

    await expect(compactAssetPack(input, output)).rejects.toThrow(/decoded integrity/iu);
    expect(await missing(output)).toBe(true);
  });

  test('patch builds never activate bytes copied from a replaced previous pathname', async () => {
    const previous = join(work, 'previous.exopack');
    const replacement = join(work, 'replacement.exopack');
    const output = join(work, 'patched.exopack');
    const intended = content(64, 1);

    await writeAssetPack(previous, [{ key: 'a.bin', type: 'binary', bytes: intended }], { compression: 'none' });
    await writeAssetPack(replacement, [{ key: 'a.bin', type: 'binary', bytes: content(64, 2) }], { compression: 'none' });
    let replaced = false;
    const options = {
      alignment: 8,
      compression: 'none' as const,
      previous,
      get layout(): 'patch' {
        // Explicit alignment avoids reading layout during initial settings.
        // This simulates another writer replacing the path after open validation.
        if (!replaced) {
          renameSync(replacement, previous);
          replaced = true;
        }

        return 'patch';
      },
    };

    try {
      await writeAssetPack(output, [{ key: 'a.bin', type: 'binary', bytes: intended }], options);
    } catch (error) {
      expect(String(error)).toMatch(/changed|version|integrity|mismatch|previous|replacement/iu);
      expect(await missing(output)).toBe(true);

      return;
    }

    expect(replaced).toBe(true);
    await verifyAssetPack(output);
    const file = new AssetPackFile(output);

    try {
      expect(await file.read('a.bin')).toEqual(intended);
    } finally {
      await file.close();
    }
  });

  test('closing during a pending file open prevents late handle and manifest activation', async () => {
    const path = join(work, 'closing.exopack');

    await writeAssetPack(path, [{ key: 'a.bin', type: 'binary', bytes: bytes('content') }]);
    const file = new AssetPackFile(path);

    try {
      const opening = file.open();
      const outcome = opening.then(
        () => undefined,
        (error: unknown) => error,
      );

      await file.close();
      expect(String(await outcome)).toMatch(/closed|cancel/iu);
      expect(() => file.header).toThrow();
      await expect(Promise.resolve().then(async () => file.open())).rejects.toThrow(/closed/iu);
    } finally {
      await file.close();
    }
  });

  test('reconstruction stays bound to authenticated metadata when the target path is replaced', async () => {
    const base = join(work, 'base.exopack');
    const target = join(work, 'target.exopack');
    const replacement = join(work, 'replacement.exopack');
    const output = join(work, 'active.exopack');
    const payload = bytes('identical payload, distinct signed logical identities');
    const signing = (await webcrypto.subtle.generateKey('Ed25519', true, ['sign', 'verify'])) as webcrypto.CryptoKeyPair;
    const options = { signing: { keyId: 'release', key: signing.privateKey } };

    await writeAssetPack(base, [{ key: 'a.bin', type: 'binary', bytes: payload }]);
    const intended = await writeAssetPack(target, [{ key: 'a.bin', type: 'binary', bytes: payload }], options);
    const alternate = await writeAssetPack(replacement, [{ key: 'z.bin', type: 'binary', bytes: payload }], options);
    const trustedKeys = new Map([['release', signing.publicKey]]);
    const originalGet = trustedKeys.get.bind(trustedKeys);
    let replaced = false;

    vi.spyOn(trustedKeys, 'get').mockImplementation(id => {
      if (!replaced) {
        // The target's header, index and envelope have already been acquired.
        // Its open handle continues naming the intended inode after this swap.
        // Windows permits renaming the open file but refuses to overwrite it.
        if (process.platform === 'win32') {
          renameSync(target, join(work, 'original.exopack'));
        }

        renameSync(replacement, target);
        replaced = true;
      }

      return originalGet(id);
    });

    await reconstructAssetPack(base, target, output, { trustedKeys });
    expect(replaced).toBe(true);
    expect((await inspectAssetPack(target, { trustedKeys })).header.indexHash).toBe(alternate.indexHash);
    const activated = await inspectAssetPack(output, { trustedKeys, requireSignature: true });

    expect(activated.header.indexHash).toBe(intended.indexHash);
    expect(activated.manifest.entries.map(entry => entry.key)).toEqual(['a.bin']);
  });

  test('diff and reconstruction identify and acquire only missing physical blocks', async () => {
    const base = join(work, 'base.exopack');
    const target = join(work, 'target.exopack');
    const output = join(work, 'active.exopack');
    const first = await writeAssetPack(
      base,
      [
        { key: 'a.bin', type: 'binary', bytes: content(64, 1) },
        { key: 'b.bin', type: 'binary', bytes: content(64, 2) },
        { key: 'removed.bin', type: 'binary', bytes: content(64, 3) },
      ],
      { blockSize: 64, compression: 'none' },
    );
    const second = await writeAssetPack(
      target,
      [
        { key: 'a.bin', type: 'binary', bytes: content(64, 1) },
        { key: 'b.bin', type: 'binary', bytes: content(64, 4) },
        { key: 'new.bin', type: 'binary', bytes: content(64, 5) },
      ],
      { blockSize: 64, compression: 'none', previous: base },
    );
    const diff = await diffAssetPacks(base, target);

    expect(diff.added).toEqual(['new.bin']);
    expect(diff.removed).toEqual(['removed.bin']);
    expect(diff.changed).toEqual(['b.bin']);
    expect(diff.unchanged).toEqual(['a.bin']);
    expect(diff.reusedBlocks).toEqual([first.manifest.blocks[0]!.hash]);
    expect(diff.missingBlocks).toHaveLength(2);
    expect(diff.reusedBytes).toBe(64);
    expect(diff.missingBytes).toBe(128);

    // The target copy of an available block is deliberately unreadable by hash.
    // Reconstruction can succeed only by taking that block from the base file.
    const raw = await readFile(target);
    const reused = second.manifest.blocks.find(block => block.hash === first.manifest.blocks[0]!.hash)!;

    raw[reused.offset] = (raw[reused.offset] ?? 0) ^ 1;
    await writeFile(target, raw);
    const reconstructed = await reconstructAssetPack(base, target, output);

    expect(reconstructed).toMatchObject({ reusedBlocks: 1, acquiredBlocks: 2, acquiredBytes: 128 });
    expect((await verifyAssetPack(output)).indexHash).toBe(second.indexHash);
    const file = new AssetPackFile(output);

    try {
      expect(await file.read('a.bin')).toEqual(content(64, 1));
      expect(await file.read('b.bin')).toEqual(content(64, 4));
      expect(await file.read('new.bin')).toEqual(content(64, 5));
    } finally {
      await file.close();
    }
  });

  test('failed block acquisition preserves the previous active file and removes incomplete staging', async () => {
    const base = join(work, 'base.exopack');
    const target = join(work, 'target.exopack');
    const output = join(work, 'active.exopack');

    await writeAssetPack(base, [{ key: 'a.bin', type: 'binary', bytes: content(64, 1) }], { compression: 'none' });
    const next = await writeAssetPack(target, [{ key: 'a.bin', type: 'binary', bytes: content(64, 2) }], { compression: 'none' });
    const qualified = await readFile(base);

    await writeFile(output, qualified);
    const raw = await readFile(target);

    raw[next.manifest.blocks[0]!.offset] = (raw[next.manifest.blocks[0]!.offset] ?? 0) ^ 1;
    await writeFile(target, raw);
    await expect(reconstructAssetPack(base, target, output)).rejects.toThrow(/integrity/iu);
    expect(await readFile(output)).toEqual(qualified);
    expect((await readdir(work)).some(name => name.includes('.stage-') || name.endsWith('.lock'))).toBe(false);
  });

  test('metadata-only changes are reported even when payload blocks remain identical', async () => {
    const base = join(work, 'base.exopack');
    const target = join(work, 'target.exopack');
    const payload = bytes('same bytes');

    await writeAssetPack(base, [{ key: 'a.bin', type: 'binary', bytes: payload, options: { sampleRate: 44100 } }]);
    await writeAssetPack(target, [{ key: 'a.bin', type: 'binary', bytes: payload, options: { sampleRate: 48000 } }], { previous: base });
    const diff = await diffAssetPacks(base, target);

    expect(diff.changed).toEqual(['a.bin']);
    expect(diff.missingBlocks).toEqual([]);
  });

  test('compacts signed encrypted content without changing ciphertext or silently removing trust', async () => {
    const key = Uint8Array.from(randomBytes(32));
    let counter = 0;
    // A fresh test-only key makes an in-memory sequence sufficient here.
    const nonces = {
      next() {
        const nonce = new Uint8Array(12);

        new DataView(nonce.buffer).setUint32(8, counter++, false);

        return Promise.resolve(nonce);
      },
    };
    const signing = (await webcrypto.subtle.generateKey('Ed25519', true, ['sign', 'verify'])) as webcrypto.CryptoKeyPair;
    const decryptKey = await webcrypto.subtle.importKey('raw', key, 'AES-GCM', false, ['decrypt']);
    const policy = {
      trustedKeys: new Map([['release', signing.publicKey]]),
      keyProvider: async () => decryptKey,
      requireSignature: true,
    };
    const input = join(work, 'large-layout.exopack');
    const output = join(work, 'compact.exopack');
    const built = await writeAssetPack(
      input,
      [
        { key: 'a.bin', type: 'binary', bytes: content(64, 1) },
        { key: 'b.bin', type: 'binary', bytes: content(64, 2) },
      ],
      {
        blockSize: 64,
        alignment: 4096,
        encryption: { keyId: 'content', key, nonces },
        signing: { keyId: 'release', key: signing.privateKey },
      },
    );

    await expect(compactAssetPack(input, output, policy)).rejects.toThrow(/signing key/iu);
    expect(await missing(output)).toBe(true);
    const compacted = await compactAssetPack(input, output, { ...policy, signing: { keyId: 'release', key: signing.privateKey } });
    const before = await readFile(input);
    const after = await readFile(output);

    expect(compacted.byteLength).toBeLessThan(built.byteLength);
    expect(compacted.reusedBlocks).toBe(built.blocks);
    expect(compacted.writtenBlocks).toBe(0);

    for (let index = 0; index < built.blocks; index++) {
      const oldBlock = built.manifest.blocks[index]!;
      const newBlock = compacted.manifest.blocks[index]!;

      expect(newBlock.hash).toBe(oldBlock.hash);
      expect(newBlock.nonce).toEqual(oldBlock.nonce);
      expect(after.subarray(newBlock.offset, newBlock.offset + newBlock.storedSize)).toEqual(
        before.subarray(oldBlock.offset, oldBlock.offset + oldBlock.storedSize),
      );
    }

    expect((await verifyAssetPack(output, policy)).assets).toBe(2);
  });
});
