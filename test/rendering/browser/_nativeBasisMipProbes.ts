import { describe, expect, onTestFinished, test } from 'vitest';

import { BasisKtx2Runtime } from '#assets/factories/BasisKtx2Runtime';
import { decodeKtx2 } from '#assets/factories/decodeKtx2';
import type { Ktx2Payload } from '#assets/factories/ktx2';
import { Color } from '#core/Color';
import { Rectangle } from '#math/Rectangle';
import { Container } from '#rendering/Container';
import { Sprite } from '#rendering/sprite/Sprite';
import { CompressedTextureFormat as Format } from '#rendering/texture/CompressedTextureFormat';
import { RenderTexture } from '#rendering/texture/RenderTexture';
import { Texture } from '#rendering/texture/Texture';
import { ScaleModes, TextureFormat } from '#rendering/types';

import { type ColorProbeHarness, drawInto, expectBytes, type OpenColorProbeHarness, spriteScene, srgbDecode } from './color-probe-fixtures';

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

const numericProfiles = modes.flatMap(mode =>
  [false, true].flatMap(srgb =>
    (['opaque', 'straight', 'premultiplied'] as const).map(alphaMode => ({
      name: `${mode === 'etc1s' ? 'etc1s' : 'uastc'}-${alphaMode === 'opaque' ? 'opaque' : 'alpha'}-${srgb ? 'srgb' : 'linear'}${mode === 'uastc-zstd' ? '-zstd' : ''}`,
      alphaMode,
      srgb,
    })),
  ),
);

const load = async (name: string, expanded: boolean): Promise<ArrayBuffer> => {
  const url = expanded ? corpus[`../../fixtures/basis-native/corpus/${name}.ktx2`] : fixtures[`../../fixtures/basis/${name}.ktx2`];

  if (url === undefined) {
    throw new Error(`Native Basis fixture ${name} is missing.`);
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

/** A separate base-only upload cannot obtain its pixels by selecting the full chain's wrong LOD. */
const standaloneMip = (payload: Ktx2Payload, index: number): Texture => {
  const level = payload.levels[index]!;
  const metadata = { colorSpace: payload.colorSpace, alphaMode: payload.alphaMode };

  if (payload.kind === 'rgba8') {
    return Texture.fromPixels({ ...metadata, levels: [level] }, { generateMipMap: false, scaleMode: ScaleModes.Nearest });
  }

  // WebGPU requires a block-aligned base. The sprite crops the authored 2x2/1x1
  // extent from this unchanged 4x4 block, with nearest sampling to exclude padding.
  return new Texture(null, { generateMipMap: false, scaleMode: ScaleModes.Nearest }).setCompressed({
    ...metadata,
    format: payload.format,
    levels: [{ data: level.data, width: Math.max(4, level.width), height: Math.max(4, level.height) }],
  });
};

const croppedScene = (texture: Texture, width: number, height: number): Container => {
  const scene = new Container();
  const sprite = new Sprite(texture);

  sprite.setTextureFrame(new Rectangle(0, 0, width, height));
  sprite.width = width;
  sprite.height = height;
  scene.addChild(sprite);

  return scene;
};

const compareAuthoredMips = async (h: ColorProbeHarness, candidate: Ktx2Payload, reference: Ktx2Payload, label: string): Promise<void> => {
  expect(candidate.levels.map(level => [level.width, level.height])).toEqual([64, 32, 16, 8, 4, 2, 1].map(extent => [extent, extent]));
  expect(reference.levels).toHaveLength(7);
  const actual = textureFor(candidate);
  const target = new RenderTexture(1, 1, { format: TextureFormat.Rgba8 });
  actual.setScaleMode(ScaleModes.NearestMipmapNearest);

  try {
    await h.checked(async () => {
      for (const [index, level] of reference.levels.entries()) {
        const expected = standaloneMip(reference, index);
        const { width, height } = level;
        target.setSize(width, height);

        try {
          for (const clear of [Color.transparentBlack, Color.white]) {
            // A 64x64 source rendered at 64 / 2^index pixels has an integer LOD.
            drawInto(h.backend, target, spriteScene(actual, width, height), clear);
            const pixels = await h.backend.readPixels(target, 0, 0, width, height);
            drawInto(h.backend, target, croppedScene(expected, width, height), clear);
            const oracle = await h.backend.readPixels(target, 0, 0, width, height);
            expect(pixels, `${label}: mip ${index} readback extent`).toHaveLength(width * height * 4);
            expect(oracle, `${label}: standalone mip ${index} readback extent`).toHaveLength(width * height * 4);
            expect(
              pixels.findIndex((byte, offset) => byte !== oracle[offset]),
              `${label}: full-chain LOD ${index} versus standalone authored mip, first differing byte`,
            ).toBe(-1);
          }
        } finally {
          expected.destroy();
        }
      }
    });
  } finally {
    h.backend.setRenderTarget(null);
    target.destroy();
    actual.destroy();
  }
};

const checkNumericColor = async (
  h: ColorProbeHarness,
  payload: Ktx2Payload,
  srgb: boolean,
  alphaMode: 'opaque' | 'straight' | 'premultiplied',
  tolerance: number,
): Promise<void> => {
  const texture = textureFor(payload);
  const target = new RenderTexture(1, 1, { format: TextureFormat.Rgba8 });
  const alpha = alphaMode === 'opaque' ? 1 : 128 / 255;
  // Fixture source values are independent of either transcoder. Transfer and
  // source-over are derived here, so a shared upload/shader error cannot cancel.
  const rgb = [128, 64, 32].map(channel => {
    const linear = srgb ? srgbDecode(channel / 255) : channel / 255;

    return linear * (alphaMode === 'premultiplied' ? 1 : alpha);
  });

  try {
    expect(texture.colorSpace).toBe(srgb ? 'srgb' : 'linear-srgb');
    expect(texture.alphaMode).toBe(alphaMode === 'premultiplied' ? 'premultiplied' : 'straight');

    await h.checked(async () => {
      for (const filter of [ScaleModes.Nearest, ScaleModes.LinearMipmapLinear]) {
        texture.setScaleMode(filter);
        drawInto(h.backend, target, spriteScene(texture, 1, 1), Color.transparentBlack);
        expectBytes(await h.backend.readPixels(target, 0, 0, 1, 1), [...rgb.map(channel => channel * 255), alpha * 255], tolerance);
        drawInto(h.backend, target, spriteScene(texture, 1, 1), Color.white);
        expectBytes(await h.backend.readPixels(target, 0, 0, 1, 1), [...rgb.map(channel => (channel + 1 - alpha) * 255), 255], tolerance);
      }
    });
  } finally {
    h.backend.setRenderTarget(null);
    target.destroy();
    texture.destroy();
  }
};

export const defineNativeBasisMipProbes = (backend: string, open: OpenColorProbeHarness): void => {
  const start = async () => {
    const h = await open(64);
    const candidate = new BasisKtx2Runtime(
      () => new Worker(new URL('../../../src/assets/factories/basis/native/ktx2Native.worker.ts', import.meta.url), { type: 'module' }),
    );
    const reference = new BasisKtx2Runtime(
      () => new Worker(new URL('../../../src/assets/factories/basis/ktx2.worker.ts', import.meta.url), { type: 'module' }),
    );
    onTestFinished(() => {
      candidate.destroy();
      reference.destroy();
      h.destroy();
    });

    return { h, candidate, reference };
  };

  describe(`${backend}: native Basis independent mip and color oracles`, () => {
    test.for(formats)('%s samples every authored mip against a standalone reference upload', async ([format, srgb, alpha], ctx) => {
      const { h, candidate, reference } = await start();

      if (!h.backend.supportedTextureFormats.includes(format)) {
        ctx.skip(`${format} is not sampleable on this device; independent mip qualification remains pending`);

        return;
      }

      for (const mode of modes) {
        const name = `${alpha ? 'transparent' : 'detail'}-64x64-${mode}`;
        const bytes = await load(name, true);
        const view = new DataView(bytes);
        // The same authored block values exercise both texture transfer interpretations.
        view.setUint8(view.getUint32(48, true) + 14, srgb ? 2 : 1);
        const [actual, expected] = await Promise.all([
          decodeKtx2(bytes, name, [format], candidate.transcode.bind(candidate)),
          decodeKtx2(bytes, name, [format], reference.transcode.bind(reference)),
        ]);
        expect(actual.kind).toBe('compressed');
        expect(expected.kind).toBe('compressed');
        expect(actual.kind === 'compressed' ? actual.format : undefined).toBe(format);
        expect(expected.kind === 'compressed' ? expected.format : undefined).toBe(format);
        await compareAuthoredMips(h, actual, expected, `${name}, ${format}`);
      }
    });

    test.for(modes)('%s RGBA8 fallback samples authored mips against standalone reference pixels', async mode => {
      const { h, candidate, reference } = await start();

      for (const pattern of ['detail', 'transparent']) {
        const name = `${pattern}-64x64-${mode}`;
        const bytes = await load(name, true);
        const [actual, expected] = await Promise.all([
          decodeKtx2(bytes, name, [], candidate.transcode.bind(candidate)),
          decodeKtx2(bytes, name, [], reference.transcode.bind(reference)),
        ]);
        expect(actual.kind).toBe('rgba8');
        expect(expected.kind).toBe('rgba8');
        await compareAuthoredMips(h, actual, expected, `${name}, RGBA8`);
      }
    });

    test.for(numericProfiles)(
      '$name, $alphaMode obeys the numerical transfer and source-over oracle',
      async ({ name, alphaMode, srgb }) => {
        const { h, candidate } = await start();
        const bytes = await load(name, false);

        if (alphaMode === 'premultiplied') {
          const view = new DataView(bytes);
          view.setUint8(view.getUint32(48, true) + 15, 1);
        }

        // These bounds are the established constant-fixture codec bounds, not a
        // native/reference tolerance: ETC1S permits seven codes, UASTC three.
        const tolerance = name.startsWith('etc1s') ? 7 : 3;

        for (const supported of [h.backend.supportedTextureFormats, []]) {
          const payload = await decodeKtx2(bytes, name, supported, candidate.transcode.bind(candidate));
          await checkNumericColor(h, payload, srgb, alphaMode, tolerance);
        }
      },
    );
  });
};
