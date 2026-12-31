// @vitest-environment node
import { AssetPackIndex } from '#assets/exopack/AssetPackIndex';
import { normalizeAssetPackKey, readAssetPackHeader } from '#assets/exopack/packFormat';

import {
  type AssetPackEntry,
  type AssetPackHeader,
  decodeAssetPackHeader,
  decodeAssetPackIndex,
  encodeAssetPackHeader,
  encodeAssetPackIndex,
  packHash,
  packKey,
} from '../../packages/exojs-build/src/assetPackFormat';

interface Fixture {
  readonly bytes: Uint8Array<ArrayBuffer>;
  readonly header: AssetPackHeader;
}

const fixture = (options?: unknown): Fixture => {
  const hash = packHash(new Uint8Array([42]));
  const first: AssetPackEntry = {
    key: 'a.bin',
    type: 'binary',
    format: 'bin',
    size: 1,
    storedSize: 1,
    hash,
    spans: [{ block: 0, offset: 0, length: 1 }],
    dependencies: ['c.bin'],
    options: { quality: 1 },
  };
  const entries: AssetPackEntry[] =
    options === undefined
      ? [
          first,
          {
            key: 'b.empty',
            type: 'binary',
            format: 'bin',
            size: 0,
            storedSize: 0,
            hash: packHash(new Uint8Array()),
            spans: [],
            dependencies: [],
          },
          { ...first, key: 'c.bin', dependencies: ['a.bin'] },
        ]
      : [{ ...first, dependencies: [], options }];
  const bytes = encodeAssetPackIndex('qualification', entries, [
    { offset: 160, storedSize: 1, decodedSize: 1, codec: 'none', hash, contentHash: hash },
  ]);

  return {
    bytes,
    header: {
      flags: 0,
      byteLength: 256 + bytes.length,
      indexOffset: 256,
      indexLength: bytes.length,
      signatureOffset: 0,
      signatureLength: 0,
      alignment: 8,
      indexHash: packHash(bytes),
    },
  };
};

const mutate = (source: Fixture, change: (view: DataView, bytes: Uint8Array<ArrayBuffer>) => void): Fixture => {
  const bytes = source.bytes.slice();
  change(new DataView(bytes.buffer), bytes);

  return { bytes, header: { ...source.header, indexHash: packHash(bytes) } };
};

const rejectBoth = ({ bytes, header }: Fixture, pattern: RegExp): void => {
  expect(() => new AssetPackIndex(bytes, header)).toThrow(pattern);
  expect(() => decodeAssetPackIndex(bytes, header)).toThrow(pattern);
};

const rawOptions = (json: string): Fixture => {
  const source = fixture(0);
  const metadata = new TextEncoder().encode(json);
  const bytes = new Uint8Array(source.bytes.length - 1 + metadata.length);
  bytes.set(source.bytes.subarray(0, -1));
  bytes.set(metadata, source.bytes.length - 1);
  const view = new DataView(bytes.buffer);
  view.setUint32(28, metadata.length, true);
  view.setUint32(64 + 100, metadata.length, true);

  return {
    bytes,
    header: { ...source.header, byteLength: 256 + bytes.length, indexLength: bytes.length, indexHash: packHash(bytes) },
  };
};

describe('ExoPack independent index reader agreement', () => {
  test('keeps leading U+FEFF in length-delimited UTF-8 fields distinct from unprefixed strings', () => {
    const key = '\uFEFFa.bin';
    const domain = '\uFEFFdomain';
    const base = fixture();
    const { entries, blocks } = decodeAssetPackIndex(base.bytes, base.header);
    const first = entries[0]!;
    const last = { ...first, key, variant: '\uFEFFhd', dependencies: [first.key] };
    const bytes = encodeAssetPackIndex(domain, [{ ...first, dependencies: [key] }, last], blocks);
    const header = { ...base.header, byteLength: 256 + bytes.length, indexLength: bytes.length, indexHash: packHash(bytes) };
    const browser = new AssetPackIndex(bytes, header);
    const tools = decodeAssetPackIndex(bytes, header);

    expect(browser.domain).toBe(domain);
    expect(tools.domain).toBe(domain);
    expect([...browser.keys()]).toEqual([first.key, key]);
    expect(browser.entry(first.key)?.dependencies).toEqual([key]);
    expect(browser.entry(key)).toEqual(last);
    expect(tools.entries).toEqual([browser.entry(first.key), last]);
  });

  test('valid partitions preserve empty assets and block deduplication', () => {
    const { bytes, header } = fixture();
    const browser = new AssetPackIndex(bytes, header);
    const tools = decodeAssetPackIndex(bytes, header);

    expect([...browser.keys()]).toEqual(['a.bin', 'b.empty', 'c.bin']);
    expect(tools.entries).toEqual([...browser.keys()].map(key => browser.entry(key)));
    expect(tools.blocks).toEqual([browser.block(0)]);
    expect(browser.entry('a.bin')?.spans[0]?.block).toBe(browser.entry('c.bin')?.spans[0]?.block);
  });

  test.each([80, 88, 96])('rejects overlapping or backwards range at asset field %i', field => {
    const invalid = mutate(fixture(), view => view.setUint32(64 + 2 * 112 + field, 0, true));
    rejectBoth(invalid, /partition/iu);
  });

  test.each([80, 88, 96])('rejects a gap before the first asset range at field %i', field => {
    const invalid = mutate(fixture(), view => view.setUint32(64 + field, 1, true));
    rejectBoth(invalid, /partition/iu);
  });

  test.each([80, 88, 96])('requires even empty asset ranges to use the current partition cursor at field %i', field => {
    const invalid = mutate(fixture(), view => view.setUint32(64 + 112 + field, 0, true));
    rejectBoth(invalid, /partition/iu);
  });

  test('rejects orphan span rows after the final asset', () => {
    const invalid = mutate(fixture(), view => {
      const last = 64 + 2 * 112;
      view.setBigUint64(last + 32, 0n, true);
      view.setBigUint64(last + 40, 0n, true);
      view.setUint32(last + 84, 0, true);
    });
    rejectBoth(invalid, /orphan/iu);
  });

  test('rejects orphan dependency rows after the final asset', () => {
    const invalid = mutate(fixture(), view => view.setUint32(64 + 2 * 112 + 92, 0, true));
    rejectBoth(invalid, /orphan/iu);
  });

  test('rejects orphan JSON bytes after the final asset', () => {
    const invalid = mutate(fixture(), view => view.setUint32(64 + 2 * 112 + 100, 0, true));
    rejectBoth(invalid, /orphan/iu);
  });

  test('offsets beyond 4 GiB preserve exact values without large allocations', () => {
    const source = fixture();
    const header = { ...source.header, indexOffset: 5 * 1024 ** 3, byteLength: 5 * 1024 ** 3 + source.bytes.length };
    const encoded = encodeAssetPackHeader(header);

    expect(readAssetPackHeader(encoded, header.byteLength)).toEqual(header);
    expect(decodeAssetPackHeader(encoded, header.byteLength)).toEqual(header);
    expect(decodeAssetPackIndex(source.bytes, header).entries).toHaveLength(3);
    expect(new AssetPackIndex(source.bytes, header).count).toBe(3);
  });

  test('invalid UTF-8 is rejected by both index readers', () => {
    const invalid = mutate(fixture(), (view, bytes) => {
      const strings =
        64 + view.getUint32(8, true) * 112 + view.getUint32(12, true) * 112 + view.getUint32(16, true) * 16 + view.getUint32(20, true) * 8;
      bytes[strings] = 255;
    });
    rejectBoth(invalid, /UTF|encoded data/iu);
  });
});

describe('ExoPack decoding metadata limits', () => {
  test.each([65, 66, 1000])('rejects JSON values nested %i levels deep', depth => {
    rejectBoth(rawOptions(`${'['.repeat(depth)}0${']'.repeat(depth)}`), /depth/iu);
  });

  test('accepts depth 64 and ignores brackets and escaped quotes inside strings', () => {
    const nested = rawOptions(`${'['.repeat(64)}0${']'.repeat(64)}`);
    expect(decodeAssetPackIndex(nested.bytes, nested.header).entries[0]?.options).toEqual(
      new AssetPackIndex(nested.bytes, nested.header).entry('a.bin')?.options,
    );
    const quoted = rawOptions(JSON.stringify({ value: '[{}] " \\ []'.repeat(100) }));
    expect(new AssetPackIndex(quoted.bytes, quoted.header).entry('a.bin')?.options).toEqual({ value: '[{}] " \\ []'.repeat(100) });
  });

  test('rejects nonfinite JSON numeric values accepted by JSON.parse', () => {
    rejectBoth(rawOptions('{"gain":1e999}'), /finite/iu);
  });

  test('rejects malformed JSON before publishing entries', () => {
    rejectBoth(rawOptions('{"gain":'), /JSON/iu);
  });
});

describe('ExoPack canonical Unicode names', () => {
  test.each(['line\nfeed', 'tab\tkey', 'del\u007Fkey', '\uD800', '\uDC00'])('rejects control or unmatched surrogate name %j', key => {
    expect(() => normalizeAssetPackKey(key)).toThrow();
    expect(() => packKey(key)).toThrow();
  });

  test('accepts Unicode scalar values and normalizes canonically equivalent spellings', () => {
    const key = 'characters/\u{1F9D9}/cafe\u0301.bin';
    expect(normalizeAssetPackKey(key)).toBe('characters/\u{1F9D9}/caf\u00E9.bin');
    expect(packKey(key)).toBe(normalizeAssetPackKey(key));
  });
});
