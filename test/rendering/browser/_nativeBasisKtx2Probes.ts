import { describe, expect, onTestFinished, test } from 'vitest';

import { BasisKtx2Runtime } from '#assets/factories/BasisKtx2Runtime';
import { selectBasisTarget } from '#assets/factories/basisTargets';
import { decodeKtx2 } from '#assets/factories/decodeKtx2';
import type { Ktx2Payload } from '#assets/factories/ktx2';
import { parseKtx2Descriptor } from '#assets/factories/ktx2Descriptor';
import { Color } from '#core/Color';
import { CompressedTextureFormat as Format } from '#rendering/texture/CompressedTextureFormat';
import { RenderTexture } from '#rendering/texture/RenderTexture';
import { Texture } from '#rendering/texture/Texture';
import { ScaleModes, TextureFormat } from '#rendering/types';

import { type ColorProbeHarness, drawInto, type OpenColorProbeHarness, spriteScene } from './color-probe-fixtures';

const fixtures = import.meta.glob<string>('../../fixtures/basis/*.ktx2', { query: '?url', import: 'default', eager: true });
const corpus = import.meta.glob<string>('../../fixtures/basis-native/corpus/*.ktx2', { query: '?url', import: 'default', eager: true });
const modes = ['etc1s', 'uastc', 'uastc-zstd'] as const;
const formats = [
  [Format.Bc1RgbUnorm, false, false],
  [Format.Bc1RgbUnormSrgb, true, false],
  [Format.Bc1RgbaUnorm, false, false],
  [Format.Bc1RgbaUnormSrgb, true, false],
  [Format.Bc3RgbaUnorm, false, true],
  [Format.Bc3RgbaUnormSrgb, true, true],
  [Format.Bc7RgbaUnorm, false, true],
  [Format.Bc7RgbaUnormSrgb, true, true],
  [Format.Etc2Rgb8Unorm, false, false],
  [Format.Etc2Rgb8Srgb, true, false],
  [Format.Etc2Rgba8Unorm, false, true],
  [Format.Etc2Rgba8Srgb, true, true],
  [Format.Astc4x4Unorm, false, true],
  [Format.Astc4x4Srgb, true, true],
] as const;

const profiles = (srgb: boolean, alphaCapable: boolean): string[] =>
  modes.flatMap(mode =>
    (alphaCapable ? ['opaque', 'alpha'] : ['opaque']).map(
      alpha => `${mode === 'etc1s' ? 'etc1s' : 'uastc'}-${alpha}-${srgb ? 'srgb' : 'linear'}${mode === 'uastc-zstd' ? '-zstd' : ''}`,
    ),
  );

const allProfiles = [...profiles(false, true), ...profiles(true, true)];

const load = async (name: string, expanded = false): Promise<ArrayBuffer> => {
  const url = expanded ? corpus[`../../fixtures/basis-native/corpus/${name}.ktx2`] : fixtures[`../../fixtures/basis/${name}.ktx2`];

  if (url === undefined) {
    throw new Error(`Native Basis fixture ${name} is not served by the fixture glob.`);
  }

  const response = await fetch(url);

  if (!response.ok) {
    throw new Error(`Native Basis fixture ${name}: HTTP ${response.status}.`);
  }

  return response.arrayBuffer();
};

const textureFor = (payload: Ktx2Payload): Texture =>
  payload.kind === 'compressed'
    ? new Texture(null, { generateMipMap: false }).setCompressed(payload)
    : Texture.fromPixels(payload, { generateMipMap: false });

/** Identical blocks on one GPU must produce identical readback; no quality tolerance is needed. */
const compareSampling = async (h: ColorProbeHarness, candidate: Ktx2Payload, reference: Ktx2Payload, label: string): Promise<void> => {
  const actual = textureFor(candidate);
  const expected = textureFor(reference);
  const target = new RenderTexture(1, 1, { format: TextureFormat.Rgba8 });
  const base = candidate.levels[0]!;
  const draws = [
    { width: base.width, height: base.height, filter: ScaleModes.Nearest },
    { width: base.width * 2 + 1, height: base.height * 2 + 1, filter: ScaleModes.Linear },
    {
      width: Math.max(1, Math.floor(base.width * 0.7)),
      height: Math.max(1, Math.floor(base.height * 0.7)),
      filter: ScaleModes.LinearMipmapLinear,
    },
    ...candidate.levels.flatMap(level => [
      { width: level.width, height: level.height, filter: ScaleModes.NearestMipmapNearest },
      { width: level.width, height: level.height, filter: ScaleModes.LinearMipmapLinear },
    ]),
  ];

  try {
    expect(actual.compressed?.format).toBe(candidate.kind === 'compressed' ? candidate.format : undefined);
    expect(actual.colorSpace).toBe(reference.colorSpace);
    expect(actual.alphaMode).toBe(reference.alphaMode);

    await h.checked(async () => {
      for (const { width, height, filter } of draws) {
        target.setSize(width, height);
        actual.setScaleMode(filter);
        expected.setScaleMode(filter);

        for (const clear of [Color.transparentBlack, Color.white]) {
          drawInto(h.backend, target, spriteScene(actual, width, height), clear);
          const pixels = await h.backend.readPixels(target, 0, 0, width, height);
          drawInto(h.backend, target, spriteScene(expected, width, height), clear);
          const oracle = await h.backend.readPixels(target, 0, 0, width, height);
          expect(
            pixels.findIndex((byte, index) => byte !== oracle[index]),
            `${label}: ${width}x${height}, filter ${filter}, first differing GPU byte`,
          ).toBe(-1);
        }
      }

      if (candidate.kind === 'compressed') {
        const beforeRelease = h.backend.stats.gpuMemoryBytes;
        actual.releaseGpu();
        expect(beforeRelease - h.backend.stats.gpuMemoryBytes, `${label}: resident compressed mip bytes`).toBe(
          candidate.levels.reduce((sum, level) => sum + level.data.byteLength, 0),
        );
      }
    });
  } finally {
    h.backend.setRenderTarget(null);
    target.destroy();
    actual.destroy();
    expected.destroy();
  }
};

export const defineNativeBasisKtx2Probes = (backend: string, open: OpenColorProbeHarness): void => {
  const start = async () => {
    const h = await open(64);
    const candidate = new BasisKtx2Runtime(
      () =>
        new Worker(new URL('../../../src/assets/factories/basis/native/ktx2Native.worker.ts', import.meta.url), {
          type: 'module',
          name: 'ExoJS native Basis conformance',
        }),
    );
    const reference = new BasisKtx2Runtime(
      () =>
        new Worker(new URL('../../../src/assets/factories/basis/ktx2.worker.ts', import.meta.url), {
          type: 'module',
          name: 'ExoJS WASM Basis conformance reference',
        }),
    );
    onTestFinished(() => {
      candidate.destroy();
      reference.destroy();
      h.destroy();
    });

    return {
      h,
      async compare(bytes: ArrayBuffer, name: string, supported: readonly Format[]): Promise<Ktx2Payload> {
        const saved = new Uint8Array(bytes).slice();
        const descriptor = parseKtx2Descriptor(bytes, name);
        const [actual, expected] = await Promise.all([
          decodeKtx2(bytes, name, supported, candidate.transcode.bind(candidate)),
          decodeKtx2(bytes, name, supported, reference.transcode.bind(reference)),
        ]);
        expect(new Uint8Array(bytes), `${name}: source-cache ownership`).toEqual(saved);
        expect(actual.kind).toBe(expected.kind);
        expect(actual.colorSpace).toBe(descriptor.dfd.transferFunction === 2 ? 'srgb' : 'linear-srgb');
        expect(actual.alphaMode).toBe(descriptor.dfd.flags === 1 ? 'premultiplied' : 'straight');
        expect(actual.levels).toHaveLength(descriptor.levelCount);

        for (const [index, level] of actual.levels.entries()) {
          expect([level.width, level.height]).toEqual([
            Math.max(1, Math.floor(descriptor.pixelWidth / 2 ** index)),
            Math.max(1, Math.floor(descriptor.pixelHeight / 2 ** index)),
          ]);
          const oracle = expected.levels[index]!;
          expect(level.data.byteLength).toBe(oracle.data.byteLength);
          expect(
            level.data.findIndex((byte, offset) => byte !== oracle.data[offset]),
            `${name}: mip ${index} compressed/RGBA bytes`,
          ).toBe(-1);
        }

        await compareSampling(h, actual, expected, name);

        return actual;
      },
    };
  };

  describe(`${backend}: native TypeScript Basis differential GPU qualification`, () => {
    test.for(formats)('%s retains compression for every compatible source profile', async ([format, srgb, alpha], ctx) => {
      const { h, compare } = await start();

      if (!h.backend.supportedTextureFormats.includes(format)) {
        ctx.skip(`${format} is not sampleable on this device; this target remains unqualified on this host`);

        return;
      }

      for (const name of profiles(srgb, alpha)) {
        const payload = await compare(await load(name), name, [format]);
        expect(payload.kind).toBe('compressed');
        expect(payload.kind === 'compressed' ? payload.format : undefined).toBe(format);
      }
    });

    test.for(allProfiles)('%s renders identically with no compressed capabilities', async name => {
      const { compare } = await start();
      const payload = await compare(await load(name), name, []);
      expect(payload.kind).toBe('rgba8');
    });

    test.for(['etc1s-alpha-srgb-odd', 'uastc-alpha-srgb-odd'])('%s crops edge blocks and preserves every authored odd mip', async name => {
      const { h, compare } = await start();
      const payload = await compare(await load(name), name, h.backend.supportedTextureFormats);
      expect(payload.kind).toBe('rgba8');
      expect(payload.levels.map(level => [level.width, level.height])).toEqual([
        [17, 9],
        [8, 4],
        [4, 2],
        [2, 1],
        [1, 1],
      ]);
    });

    test('Zstd UASTC crops odd extents without changing the authored block count', async () => {
      const { h, compare } = await start();
      const bytes = await load('uastc-alpha-srgb-zstd');
      const view = new DataView(bytes);
      // 28x12 and 27x11 have the same block counts at every authored level.
      view.setUint32(20, 27, true);
      view.setUint32(24, 11, true);
      const payload = await compare(bytes, 'odd-zstd-uastc', h.backend.supportedTextureFormats);
      expect(payload.kind).toBe('rgba8');
      expect(payload.levels.map(level => [level.width, level.height])).toEqual([
        [27, 11],
        [13, 5],
        [6, 2],
        [3, 1],
        [1, 1],
      ]);
    });

    test.for(allProfiles.filter(name => name.includes('-alpha-')))(
      '%s retains the premultiplied alpha contract through filtering and composition',
      async name => {
        const { h, compare } = await start();
        const bytes = await load(name);
        const view = new DataView(bytes);
        view.setUint8(view.getUint32(48, true) + 15, 1);
        const payload = await compare(bytes, `${name}-premultiplied`, h.backend.supportedTextureFormats);
        expect(payload.alphaMode).toBe('premultiplied');
      },
    );

    test.for(
      ['gradient', 'detail', 'pixel-art', 'atlas', 'normal', 'transparent'].flatMap(pattern =>
        modes.map(mode => `${pattern}-64x64-${mode}`),
      ),
    )('%s matches the reference through automatic backend target selection', async name => {
      const { h, compare } = await start();
      const bytes = await load(name, true);
      const descriptor = parseKtx2Descriptor(bytes, name);
      const target = selectBasisTarget(
        h.backend.supportedTextureFormats,
        descriptor.dfd.hasAlpha === true,
        descriptor.dfd.transferFunction === 2,
      );
      const payload = await compare(bytes, name, h.backend.supportedTextureFormats);
      expect(payload.kind).toBe(target.format === undefined ? 'rgba8' : 'compressed');
      expect(payload.kind === 'compressed' ? payload.format : undefined).toBe(target.format);
      expect(payload.levels).toHaveLength(7);
    });
  });
};
