import { readdirSync, readFileSync } from 'node:fs';

import { describe, expect, test, vi } from 'vitest';

import { NativeBasisTranscoder } from '#assets/factories/basis/native/NativeBasisTranscoder';
import { decodeKtx2 } from '#assets/factories/decodeKtx2';
import { parseKtx2Descriptor } from '#assets/factories/ktx2Descriptor';
import { CompressedTextureFormat as Format } from '#rendering/texture/CompressedTextureFormat';

import { transcodeBasisReference } from './basis-reference';

const roots = ['test/fixtures/basis', 'test/fixtures/basis-native/corpus'];
const inputs = roots.flatMap(root =>
  readdirSync(root)
    .filter(name => name.endsWith('.ktx2'))
    .map(name => `${root}/${name}`),
);
const read = (file: string): Uint8Array<ArrayBuffer> => Uint8Array.from(readFileSync(file));
const transcode = (buffer: ArrayBuffer, _descriptor: unknown, target: { readonly id: number }): Promise<readonly Uint8Array[]> =>
  new NativeBasisTranscoder(buffer).transcode(target.id);

describe('native Basis container conformance', () => {
  test.each(inputs)('%s: exact compatible targets and complete authored mip chains', async file => {
    const bytes = read(file);
    const descriptor = parseKtx2Descriptor(bytes.buffer, file);
    const targets = descriptor.dfd.hasAlpha === true ? [1, 3, 6, 10, 13] : [0, 1, 2, 3, 6, 10, 13];

    for (const target of targets) {
      const actual = await new NativeBasisTranscoder(bytes.buffer).transcode(target);
      const expected = await transcodeBasisReference(bytes, target);
      expect(actual.length, `target ${target}`).toBe(descriptor.levelCount);

      for (let level = 0; level < actual.length; level++) {
        const output = actual[level]!;
        const oracle = expected[level]!;
        expect(output.length, `target ${target}, mip ${level} byte length`).toBe(oracle.length);
        expect(
          output.findIndex((byte, index) => byte !== oracle[index]),
          `target ${target}, mip ${level} first differing byte`,
        ).toBe(-1);
      }
    }
  });

  test.each([
    ['uastc-alpha-linear', [Format.Bc7RgbaUnorm], 'compressed', 'linear-srgb'],
    ['uastc-alpha-srgb-zstd', [Format.Astc4x4Srgb], 'compressed', 'srgb'],
    ['etc1s-alpha-srgb', [Format.Etc2Rgba8Srgb], 'compressed', 'srgb'],
    ['etc1s-opaque-linear', [Format.Bc1RgbUnorm], 'compressed', 'linear-srgb'],
    ['etc1s-alpha-srgb-odd', [Format.Bc7RgbaUnormSrgb], 'rgba8', 'srgb'],
    ['uastc-alpha-srgb', [], 'rgba8', 'srgb'],
  ] as const)('%s preserves automatic target selection and color contracts', async (name, formats, kind, colorSpace) => {
    const bytes = read(`test/fixtures/basis/${name}.ktx2`);
    const result = await decodeKtx2(bytes.buffer, name, formats, transcode);
    expect(result.kind).toBe(kind);
    expect(result.colorSpace).toBe(colorSpace);
    expect(result.alphaMode).toBe('straight');
    expect(result.levels).toHaveLength(5);

    if (result.kind === 'compressed') {
      expect(result.format).toBe(formats[0]);
    }
  });

  test.each(['etc1s-alpha-srgb', 'uastc-alpha-linear', 'uastc-alpha-srgb-zstd'])(
    '%s keeps premultiplied metadata without changing texels',
    async name => {
      const bytes = read(`test/fixtures/basis/${name}.ktx2`);
      const view = new DataView(bytes.buffer);
      view.setUint8(view.getUint32(48, true) + 15, 1);
      const actual = await decodeKtx2(bytes.buffer, name, [], transcode);
      expect(actual.alphaMode).toBe('premultiplied');
      const expected = await transcodeBasisReference(bytes, 13);
      expect(actual.levels.map(level => level.data)).toEqual(expected);
    },
  );

  test('native formats bypass the candidate completely', async () => {
    const unused = vi.fn(transcode);
    const bytes = read('test/fixtures/color-external/bc7-unorm.ktx2');
    const actual = await decodeKtx2(bytes.buffer, 'native.ktx2', [], unused);
    expect(actual.kind).toBe('compressed');
    expect(unused).not.toHaveBeenCalled();
  });

  test('rejects invalid targets and output bombs before decoding', async () => {
    const bytes = read('test/fixtures/basis/etc1s-alpha-srgb.ktx2');
    const codec = new NativeBasisTranscoder(bytes.buffer);
    await expect(codec.transcode(99)).rejects.toThrow(/target/);
    await expect(codec.transcode(2)).rejects.toThrow(/alpha/);
    const view = new DataView(bytes.buffer);
    view.setUint32(20, 65536, true);
    view.setUint32(24, 65536, true);
    await expect(new NativeBasisTranscoder(bytes.buffer).transcode(13)).rejects.toThrow(/budget/);
    expect(() => new NativeBasisTranscoder(new ArrayBuffer(16))).toThrow(/invalid/);
  });

  test('cancellation checkpoints reject promptly and release per-texture state', async () => {
    const bytes = read('test/fixtures/basis-native/corpus/detail-64x64-uastc.ktx2');
    const codec = new NativeBasisTranscoder(bytes.buffer);
    let checkpoints = 0;

    const checkpoint = (): Promise<void> => {
      checkpoints++;

      return checkpoints === 3 ? Promise.reject(new DOMException('cancelled', 'AbortError')) : Promise.resolve();
    };

    const first = codec.transcode(13, checkpoint);
    await expect(codec.transcode(13)).rejects.toThrow(/concurrently/);
    await expect(first).rejects.toMatchObject({ name: 'AbortError' });
    expect(checkpoints).toBe(3);
    expect(await codec.transcode(13)).toEqual(await transcodeBasisReference(bytes, 13));
  });

  test('independent concurrent files retain private codebooks, scratch and output', async () => {
    const files = ['gradient', 'detail', 'atlas', 'transparent'].map(
      pattern => `test/fixtures/basis-native/corpus/${pattern}-64x64-etc1s.ktx2`,
    );
    const actual = await Promise.all(files.map(file => new NativeBasisTranscoder(read(file).buffer).transcode(13)));

    for (const [index, file] of files.entries()) {
      expect(actual[index]).toEqual(await transcodeBasisReference(read(file), 13));
    }

    expect(actual[0]![0]!.buffer).not.toBe(actual[1]![0]!.buffer);
  });
});
