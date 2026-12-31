// @vitest-environment node
import { createHash } from 'node:crypto';
import { mkdtemp, open, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { deflateRawSync } from 'node:zlib';

import { AssetPack } from '#assets/exopack/AssetPack';
import type { AssetPackSource } from '#assets/exopack/AssetPackSource';

import { encodeAssetPack } from '../../packages/exojs-build/src/assetPack';
import { AssetPackFile } from '../../packages/exojs-build/src/AssetPackFile';
import { decodeAssetPackHeader, decodeAssetPackIndex } from '../../packages/exojs-build/src/assetPackFormat';

const utf8 = (text: string): Uint8Array<ArrayBuffer> => new TextEncoder().encode(text);
const digest = (bytes: Uint8Array): Uint8Array<ArrayBuffer> => Uint8Array.from(createHash('sha256').update(bytes).digest());

interface Fixture {
  readonly header: Uint8Array<ArrayBuffer>;
  readonly index: Uint8Array<ArrayBuffer>;
  readonly payload: Uint8Array<ArrayBuffer>;
  readonly source: AssetPackSource;
  readonly reads: Array<readonly [number, number]>;
  readonly payloadOffset: number;
  readonly layout: {
    readonly asset: number;
    readonly block: number;
    readonly span: number;
    readonly strings: number;
    readonly key: number;
  };
  seal(): void;
}

/** Independent fixture encoder deliberately avoids the production format writer. */
const fixture = (
  options: {
    readonly payloadOffset?: number;
    readonly decoded?: Uint8Array<ArrayBuffer>;
    readonly stored?: Uint8Array<ArrayBuffer>;
    readonly codec?: number;
  } = {},
): Fixture => {
  const decoded = options.decoded ?? utf8('verified');
  const payload = options.stored ?? decoded.slice();
  const payloadOffset = options.payloadOffset ?? 512;
  const byteLength = payloadOffset + payload.length;
  const header = new Uint8Array(160);
  const fixed = new DataView(header.buffer);
  const domain = utf8('qualification');
  const key = utf8('resource.bin');
  const type = utf8('binary');
  const format = utf8('bin');
  const layout = { asset: 64, block: 176, span: 288, strings: 304, key: domain.length };
  const stringsLength = domain.length + key.length + type.length + format.length;
  const index = new Uint8Array(layout.strings + stringsLength);
  const view = new DataView(index.buffer);

  header.set(utf8('EXOPACK\0'));
  fixed.setUint16(8, 1, true);
  fixed.setUint32(12, 160, true);
  fixed.setBigUint64(24, BigInt(byteLength), true);
  fixed.setBigUint64(32, 160n, true);
  fixed.setBigUint64(40, BigInt(index.length), true);
  fixed.setUint32(60, 8, true);

  index.set(utf8('XIDX'));
  view.setUint16(4, 1, true);
  view.setUint32(8, 1, true);
  view.setUint32(12, 1, true);
  view.setUint32(16, 1, true);
  view.setUint32(24, stringsLength, true);
  view.setUint32(36, domain.length, true);
  let stringOffset = 0;

  for (const string of [domain, key, type, format]) {
    index.set(string, layout.strings + stringOffset);
    stringOffset += string.length;
  }

  view.setUint32(layout.asset, domain.length, true);
  view.setUint32(layout.asset + 4, key.length, true);
  view.setUint32(layout.asset + 8, domain.length + key.length, true);
  view.setUint32(layout.asset + 12, type.length, true);
  view.setUint32(layout.asset + 16, domain.length + key.length + type.length, true);
  view.setUint32(layout.asset + 20, format.length, true);
  view.setBigUint64(layout.asset + 32, BigInt(decoded.length), true);
  view.setBigUint64(layout.asset + 40, BigInt(payload.length), true);
  index.set(digest(decoded), layout.asset + 48);
  view.setUint32(layout.asset + 84, 1, true);
  view.setBigUint64(layout.block, BigInt(payloadOffset), true);
  view.setUint32(layout.block + 8, payload.length, true);
  view.setUint32(layout.block + 12, decoded.length, true);
  view.setUint16(layout.block + 16, options.codec ?? 0, true);
  index.set(digest(payload), layout.block + 40);
  index.set(digest(decoded), layout.block + 72);
  view.setUint32(layout.span + 8, decoded.length, true);
  const reads: Array<readonly [number, number]> = [];
  const regions = [
    { offset: 0, bytes: header },
    { offset: 160, bytes: index },
    { offset: payloadOffset, bytes: payload },
  ];
  const source: AssetPackSource = {
    byteLength,
    read(offset, length, signal) {
      signal?.throwIfAborted();
      reads.push([offset, length]);
      const region = regions.find(part => offset >= part.offset && length <= part.bytes.length - (offset - part.offset));

      if (region === undefined) {
        return Promise.reject(new Error('Unexpected sparse fixture read'));
      }

      return Promise.resolve(region.bytes.slice(offset - region.offset, offset - region.offset + length));
    },
  };

  const seal = (): void => {
    header.set(digest(index), 64);
  };

  seal();

  return { header, index, payload, source, reads, payloadOffset, layout, seal };
};

/** Valid row catalogs whose interned references exceed the version 1 work budget. */
const amplifiedStrings = (
  kind: 'variants' | 'dependencies' | 'overlapping-keys',
): { readonly header: Uint8Array<ArrayBuffer>; readonly index: Uint8Array<ArrayBuffer>; readonly source: AssetPackSource } => {
  const assetCount = kind === 'dependencies' ? 1 : 64;
  const dependencyCount = kind === 'dependencies' ? 64 : 0;
  const chunks: Array<Uint8Array<ArrayBuffer>> = [];
  let length = 0;

  const append = (value: string): readonly [number, number] => {
    const bytes = utf8(value);
    const reference = [length, bytes.length] as const;

    chunks.push(bytes);
    length += bytes.length;

    return reference;
  };

  const domain = append('qualification');
  const type = append('binary');
  const format = append('bin');
  const shared = append('a'.repeat(4096) + (kind === 'overlapping-keys' ? 'b'.repeat(64) : ''));
  const keys = Array.from({ length: assetCount }, (_, at) =>
    kind === 'overlapping-keys' ? ([shared[0] + at, 4096] as const) : append(`asset-${at.toString().padStart(3, '0')}.bin`),
  );
  const dependenciesOffset = 64 + assetCount * 112;
  const stringsOffset = dependenciesOffset + dependencyCount * 8;
  const index = new Uint8Array(stringsOffset + length);
  const view = new DataView(index.buffer);

  const pair = (at: number, reference: readonly [number, number]): void => {
    view.setUint32(at, reference[0], true);
    view.setUint32(at + 4, reference[1], true);
  };

  index.set(utf8('XIDX'));
  view.setUint16(4, 1, true);
  view.setUint32(8, assetCount, true);
  view.setUint32(20, dependencyCount, true);
  view.setUint32(24, length, true);
  pair(32, domain);

  for (let at = 0; at < assetCount; at++) {
    const row = 64 + at * 112;

    pair(row, keys[at]!);
    pair(row + 8, type);
    pair(row + 16, format);

    if (kind === 'variants') {
      pair(row + 24, shared);
    }

    index.set(digest(new Uint8Array()), row + 48);
    view.setUint32(row + 92, dependencyCount, true);
  }

  for (let at = 0; at < dependencyCount; at++) {
    pair(dependenciesOffset + at * 8, shared);
  }

  let position = stringsOffset;

  for (const chunk of chunks) {
    index.set(chunk, position);
    position += chunk.length;
  }

  const header = new Uint8Array(160);
  const fixed = new DataView(header.buffer);

  header.set(utf8('EXOPACK\0'));
  fixed.setUint16(8, 1, true);
  fixed.setUint32(12, 160, true);
  fixed.setBigUint64(24, BigInt(160 + index.length), true);
  fixed.setBigUint64(32, 160n, true);
  fixed.setBigUint64(40, BigInt(index.length), true);
  fixed.setUint32(60, 8, true);
  header.set(digest(index), 64);
  const source: AssetPackSource = {
    byteLength: 160 + index.length,
    read(offset, size) {
      return Promise.resolve(offset === 0 ? header.slice(0, size) : index.slice(offset - 160, offset - 160 + size));
    },
  };

  return { header, index, source };
};

const opened: AssetPack[] = [];

const packFor = (value: Fixture, options: ConstructorParameters<typeof AssetPack>[1] = {}): AssetPack => {
  const pack = new AssetPack(value.source, options);

  opened.push(pack);

  return pack;
};

afterEach(async () => {
  await Promise.all(opened.splice(0).map(async pack => pack.close()));
});

describe('ExoPack independent hostile-format qualification', () => {
  test.each(['variants', 'dependencies', 'overlapping-keys'] as const)(
    'both readers reject %s string expansion before constructing catalogs',
    async kind => {
      const value = amplifiedStrings(kind);
      const pack = new AssetPack(value.source);

      opened.push(pack);
      await expect(pack.open()).rejects.toThrow(/string references/iu);
      const header = decodeAssetPackHeader(value.header, value.source.byteLength);

      expect(() => decodeAssetPackIndex(value.index, header)).toThrow(/string references/iu);
    },
  );

  test('the writer refuses excessive shared variants and accepts ordinary interned variants', async () => {
    const inputs = Array.from({ length: 64 }, (_, at) => ({
      key: `asset-${at.toString().padStart(3, '0')}.bin`,
      type: 'binary',
      variant: 'a'.repeat(4096),
      bytes: new Uint8Array(),
    }));

    await expect(encodeAssetPack(inputs)).rejects.toThrow(/string references/iu);
    const encoded = await encodeAssetPack(inputs.map(input => ({ ...input, variant: 'desktop' })));
    const pack = new AssetPack(encoded);

    opened.push(pack);
    await pack.open();
    expect(pack.count).toBe(64);
  });

  test('reads a physical block beyond 4 GiB without allocating the sparse file length', async () => {
    const value = fixture({ payloadOffset: 0x1_0000_0000 + 4096 });
    const pack = packFor(value);

    await pack.open();
    expect(value.reads).toEqual([
      [0, 160],
      [160, value.index.length],
    ]);
    expect(pack.byteLength).toBeGreaterThan(0xffff_ffff);
    expect(await pack.read('resource.bin', { offset: 2, length: 3 })).toEqual(utf8('rif'));
    expect(value.reads[2]).toEqual([value.payloadOffset, 8]);
    expect(value.reads.reduce((sum, read) => sum + read[1], 0)).toBeLessThan(1024);
  });

  test.skipIf(process.platform !== 'linux')('the Node reader acquires an actual sparse-file payload beyond 4 GiB', async () => {
    const value = fixture({ payloadOffset: 0x1_0000_0000 + 4096 });
    const directory = await mkdtemp(join(tmpdir(), 'exopack-sparse-'));
    const path = join(directory, 'large.exopack');
    const file = new AssetPackFile(path);

    try {
      const sink = await open(path, 'wx');

      try {
        await sink.write(value.header, 0, value.header.length, 0);
        await sink.write(value.index, 0, value.index.length, 160);
        await sink.write(value.payload, 0, value.payload.length, value.payloadOffset);
        const stat = await sink.stat();

        expect(stat.size).toBeGreaterThan(0xffff_ffff);
        expect(stat.blocks * 512).toBeLessThan(1024 * 1024);
      } finally {
        await sink.close();
      }

      await file.open();
      expect(await file.read('resource.bin')).toEqual(utf8('verified'));
    } finally {
      await file.close();
      await rm(directory, { recursive: true, force: true });
    }
  });

  const headerCases: ReadonlyArray<readonly [string, (view: DataView, bytes: Uint8Array<ArrayBuffer>) => void]> = [
    [
      'magic',
      (_view, bytes) => {
        bytes[0] = 0;
      },
    ],
    [
      'major version',
      view => {
        view.setUint16(8, 2, true);
      },
    ],
    [
      'minor version',
      view => {
        view.setUint16(10, 1, true);
      },
    ],
    [
      'header size',
      view => {
        view.setUint32(12, 168, true);
      },
    ],
    [
      'unknown required feature',
      view => {
        view.setUint32(16, 4, true);
      },
    ],
    [
      'reserved header bytes',
      (_view, bytes) => {
        bytes[96] = 1;
      },
    ],
    [
      'unsafe file length',
      view => {
        view.setBigUint64(24, 1n << 53n, true);
      },
    ],
    [
      'unsafe index offset',
      view => {
        view.setBigUint64(32, 1n << 53n, true);
      },
    ],
    [
      'unsafe index length',
      view => {
        view.setBigUint64(40, 1n << 53n, true);
      },
    ],
    [
      'index overlapping header',
      view => {
        view.setBigUint64(32, 152n, true);
      },
    ],
    [
      'oversized index',
      view => {
        view.setBigUint64(40, 64n * 1024n * 1024n + 1n, true);
      },
    ],
    [
      'empty signature with required flag',
      view => {
        view.setUint32(16, 1, true);
      },
    ],
    [
      'signature without required flag',
      view => {
        view.setBigUint64(48, 512n, true);
      },
    ],
    [
      'invalid alignment',
      view => {
        view.setUint32(60, 12, true);
      },
    ],
    [
      'mismatched container length',
      view => {
        view.setBigUint64(24, 519n, true);
      },
    ],
  ];

  test.each(headerCases)('rejects %s before reading the index', async (_name, mutate) => {
    const value = fixture();

    mutate(new DataView(value.header.buffer), value.header);
    await expect(packFor(value).open()).rejects.toThrow();
    expect(value.reads).toEqual([[0, 160]]);
  });

  test('applies the configured index limit before acquiring an index', async () => {
    const value = fixture();

    await expect(packFor(value, { limits: { maxIndexBytes: 64 } }).open()).rejects.toThrow(/limit/iu);
    expect(value.reads).toEqual([[0, 160]]);
  });

  test('ignores unknown optional flags while preserving the required-feature gate', async () => {
    const value = fixture();

    new DataView(value.header.buffer).setUint32(20, 0x8000_0000, true);
    const pack = packFor(value);

    await pack.open();
    expect(await pack.read('resource.bin')).toEqual(utf8('verified'));
  });

  const indexCases: ReadonlyArray<readonly [string, (view: DataView, value: Fixture) => void]> = [
    [
      'asset count limit',
      view => {
        view.setUint32(8, 1_000_001, true);
      },
    ],
    [
      'block count limit',
      view => {
        view.setUint32(12, 1_000_001, true);
      },
    ],
    [
      'overflowing span extent',
      view => {
        view.setUint32(16, 0xffff_ffff, true);
      },
    ],
    [
      'overflowing dependency extent',
      view => {
        view.setUint32(20, 0xffff_ffff, true);
      },
    ],
    [
      'overflowing string extent',
      view => {
        view.setUint32(24, 0xffff_ffff, true);
      },
    ],
    [
      'unknown index flags',
      view => {
        view.setUint16(6, 1, true);
      },
    ],
    [
      'reserved index bytes',
      view => {
        view.setUint32(40, 1, true);
      },
    ],
    [
      'reserved asset bytes',
      (view, value) => {
        view.setUint32(value.layout.asset + 104, 1, true);
      },
    ],
    [
      'reserved block bytes',
      (view, value) => {
        view.setUint32(value.layout.block + 104, 1, true);
      },
    ],
    [
      'unknown compression',
      (view, value) => {
        view.setUint16(value.layout.block + 16, 2, true);
      },
    ],
    [
      'unknown encryption',
      (view, value) => {
        view.setUint16(value.layout.block + 18, 2, true);
      },
    ],
    [
      'unaligned payload',
      (view, value) => {
        view.setBigUint64(value.layout.block, 513n, true);
      },
    ],
    [
      'payload overlapping header',
      (view, value) => {
        view.setBigUint64(value.layout.block, 0n, true);
      },
    ],
    [
      'payload overlapping index',
      (view, value) => {
        view.setBigUint64(value.layout.block, 160n, true);
      },
    ],
    [
      'unsafe block offset',
      (view, value) => {
        view.setBigUint64(value.layout.block, 1n << 53n, true);
      },
    ],
    [
      'oversized decoded block',
      (view, value) => {
        view.setUint32(value.layout.block + 12, 16 * 1024 * 1024 + 1, true);
      },
    ],
    [
      'oversized stored block',
      (view, value) => {
        view.setUint32(value.layout.block + 8, 16 * 1024 * 1024 + 1025, true);
      },
    ],
    [
      'nonce on unencrypted block',
      (view, value) => {
        view.setUint8(value.layout.block + 28, 1);
      },
    ],
    [
      'missing encrypted key',
      (view, value) => {
        view.setUint16(value.layout.block + 18, 1, true);
      },
    ],
    [
      'nonexistent span block',
      (view, value) => {
        view.setUint32(value.layout.span, 1, true);
      },
    ],
    [
      'empty span',
      (view, value) => {
        view.setUint32(value.layout.span + 8, 0, true);
      },
    ],
    [
      'span outside block',
      (view, value) => {
        view.setUint32(value.layout.span + 4, 1, true);
      },
    ],
    [
      'reserved span bytes',
      (view, value) => {
        view.setUint32(value.layout.span + 12, 1, true);
      },
    ],
    [
      'asset span extent',
      (view, value) => {
        view.setUint32(value.layout.asset + 80, 1, true);
      },
    ],
    [
      'unsafe asset length',
      (view, value) => {
        view.setBigUint64(value.layout.asset + 32, 1n << 53n, true);
      },
    ],
    [
      'asset span sum',
      (view, value) => {
        view.setBigUint64(value.layout.asset + 32, 9n, true);
      },
    ],
    [
      'asset stored-size sum',
      (view, value) => {
        view.setBigUint64(value.layout.asset + 40, 9n, true);
      },
    ],
    [
      'invalid UTF-8 key',
      (view, value) => {
        view.setUint8(value.layout.strings + value.layout.key, 255);
      },
    ],
    [
      'path traversal',
      (_view, value) => {
        value.index.set(utf8('../entry.bin'), value.layout.strings + value.layout.key);
      },
    ],
    [
      'empty resource type',
      (view, value) => {
        view.setUint32(value.layout.asset + 12, 0, true);
      },
    ],
    [
      'empty stored format',
      (view, value) => {
        view.setUint32(value.layout.asset + 20, 0, true);
      },
    ],
    [
      'empty security domain',
      view => {
        view.setUint32(36, 0, true);
      },
    ],
    [
      'metadata outside section',
      (view, value) => {
        view.setUint32(value.layout.asset + 100, 1, true);
      },
    ],
  ];

  test.each(indexCases)('rejects %s after valid SHA-256 but before payload acquisition', async (_name, mutate) => {
    const value = fixture();

    mutate(new DataView(value.index.buffer), value);
    value.seal();
    await expect(packFor(value).open()).rejects.toThrow();
    expect(value.reads).toEqual([
      [0, 160],
      [160, value.index.length],
    ]);
  });

  test('rejects corrupt index bytes before table interpretation', async () => {
    const value = fixture();

    value.index[8] = 255;
    await expect(packFor(value).open()).rejects.toMatchObject({ code: 'integrity' });
  });

  test('checks stored, decoded, and whole-asset hashes at their distinct boundaries', async () => {
    const stored = fixture();

    stored.payload[0] = 0;
    await expect(packFor(stored).read('resource.bin')).rejects.toMatchObject({ code: 'integrity' });
    const decoded = fixture();

    decoded.payload[0] = 0;
    decoded.index.set(digest(decoded.payload), decoded.layout.block + 40);
    decoded.seal();
    await expect(packFor(decoded).read('resource.bin')).rejects.toMatchObject({ code: 'integrity' });
    const asset = fixture();

    asset.index[asset.layout.asset + 48] = (asset.index[asset.layout.asset + 48] ?? 0) ^ 1;
    asset.seal();
    const pack = packFor(asset);

    expect(await pack.read('resource.bin', { offset: 2, length: 3 })).toEqual(utf8('rif'));
    await expect(pack.read('resource.bin')).rejects.toMatchObject({ code: 'integrity' });
  });

  test('rejects a decompression bomb exceeding its authenticated decoded length', async () => {
    const value = fixture({ decoded: utf8('verified'), stored: Uint8Array.from(deflateRawSync(new Uint8Array(16_384))), codec: 1 });
    const pack = packFor(value, { limits: { maxBlockBytes: 64 } });

    await pack.open();
    await expect(pack.read('resource.bin')).rejects.toThrow(/decoded|decompress|length|size/iu);
    expect(pack.stats.decodedBytes).toBe(0);
  });

  test('retained authenticated metadata is isolated from mutable source buffers', async () => {
    const value = fixture();
    const pack = packFor(value);

    await pack.open();
    value.index.fill(0);
    value.header.fill(0);
    expect(pack.entry('resource.bin')?.size).toBe(8);
    expect(await pack.read('resource.bin')).toEqual(utf8('verified'));
  });
});
