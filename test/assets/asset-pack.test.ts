// @vitest-environment node
import { createHash } from 'node:crypto';

import { AssetPack } from '#assets/exopack/AssetPack';
import { AssetPackIndex } from '#assets/exopack/AssetPackIndex';
import { readAssetPackHeader } from '#assets/exopack/packFormat';

import { encodeAssetPack } from '../../packages/exojs-build/src/assetPack';

const bytes = (value: string): Uint8Array<ArrayBuffer> => new TextEncoder().encode(value);
const hash = (value: Uint8Array): string => createHash('sha256').update(value).digest('hex');

describe('ExoPack native blocks', () => {
  test('mount reads metadata only and partial reads fetch only intersecting verified blocks', async () => {
    const large = Uint8Array.from({ length: 12_288 }, (_, i) => (i * 197 + (i >>> 4)) & 255);
    const encoded = await encodeAssetPack(
      [
        { key: 'world/large.bin', type: 'binary', bytes: large },
        { key: 'world/name.txt', type: 'text', bytes: bytes('native content') },
      ],
      { blockSize: 4096, compression: 'none' },
    );
    const reads: Array<[number, number]> = [];
    const pack = new AssetPack({
      byteLength: encoded.length,
      read: async (offset, length) => {
        reads.push([offset, length]);

        return encoded.subarray(offset, offset + length);
      },
    });

    await pack.open();
    expect(reads).toHaveLength(2);
    expect(pack.count).toBe(2);
    expect(pack.entry('world/large.bin')?.spans).toHaveLength(3);
    const part = await pack.read('world/large.bin', { offset: 5000, length: 100 });

    expect(part).toEqual(large.subarray(5000, 5100));
    expect(reads).toHaveLength(3);
    expect(reads[2]?.[1]).toBe(4096);
    expect(await pack.read('world/name.txt')).toEqual(bytes('native content'));
    await pack.close();
  });

  test('keeps content-equal logical entries distinct and rejects normalized collisions', async () => {
    const encoded = await encodeAssetPack([
      { key: 'a.bin', type: 'binary', bytes: bytes('shared') },
      { key: 'b.bin', type: 'binary', bytes: bytes('shared') },
    ]);
    const pack = new AssetPack(encoded);

    await pack.open();
    expect([...pack.keys()]).toEqual(['a.bin', 'b.bin']);
    expect(pack.entry('a.bin')?.hash).toBe(pack.entry('b.bin')?.hash);
    await expect(
      encodeAssetPack([
        { key: 'caf\u00E9.bin', type: 'binary', bytes: bytes('a') },
        { key: 'cafe\u0301.bin', type: 'binary', bytes: bytes('b') },
      ]),
    ).rejects.toThrow(/duplicate|collision/iu);
  });

  test('rejects equal-length corrupted cache entries and verifies acquired bytes', async () => {
    const encoded = await encodeAssetPack([{ key: 'a.txt', type: 'text', bytes: bytes('verified content') }], { compression: 'none' });
    let puts = 0;
    const pack = new AssetPack(encoded, {
      store: {
        get: async () => bytes('corrupt! content'),
        put: async () => {
          puts++;
        },
      },
    });

    await pack.open();
    expect(await pack.read('a.txt')).toEqual(bytes('verified content'));
    expect(puts).toBe(1);
    const broken = encoded.slice();
    const entry = pack.entry('a.txt');
    const header = readAssetPackHeader(broken.subarray(0, 160), broken.length);
    const index = new AssetPackIndex(broken.subarray(header.indexOffset, header.indexOffset + header.indexLength), header);
    const block = index.block(entry?.spans[0]?.block ?? -1);

    broken[block.offset] = (broken[block.offset] ?? 0) ^ 1;
    const badPack = new AssetPack(broken);

    await badPack.open();
    await expect(badPack.read('a.txt')).rejects.toMatchObject({ code: 'integrity' });
  });

  test('full reads verify decoded asset hashes; output mutation cannot poison cached blocks', async () => {
    const encoded = await encodeAssetPack([{ key: 'a.txt', type: 'text', bytes: bytes('repeat '.repeat(4000)) }]);
    const pack = new AssetPack(encoded);

    await pack.open();
    const first = await pack.read('a.txt');
    const expected = hash(first);

    first.fill(0);
    expect(hash(await pack.read('a.txt'))).toBe(expected);
  });

  test('streams a split asset with bounded slices and supports empty generic payloads', async () => {
    const source = bytes('0123456789'.repeat(1000));
    const encoded = await encodeAssetPack(
      [
        { key: 'app.wasm', type: 'binary', bytes: source },
        { key: 'empty.js', type: 'binary', bytes: new Uint8Array() },
      ],
      { blockSize: 1024 },
    );
    const pack = new AssetPack(encoded, { limits: { maxReadBytes: 2048 } });

    await pack.open();
    await expect(pack.read('app.wasm')).rejects.toThrow(/limit/iu);
    const parts: Uint8Array[] = [];

    for await (const part of pack.stream('app.wasm')) {
      expect(part.length).toBeLessThanOrEqual(1024);
      parts.push(part);
    }

    expect(Buffer.concat(parts)).toEqual(Buffer.from(source));
    expect(await pack.read('empty.js')).toEqual(new Uint8Array());
  });
});
