import { Color } from '@codexo/exojs';
import { Loader } from '@codexo/exojs/assets';
import type { WebGl2Backend, WebGpuBackend } from '@codexo/exojs/rendering/sdk';
import { CompressedTextureFormat, RenderTexture, TextureFormat } from '@codexo/exojs/rendering';
import { expect } from 'vitest';

import { GltfAssetType } from '#importers/gltf/GltfAssetType';

import { drawInto, expectBytes, spriteScene, srgbDecode } from '../../../rendering/browser/color-probe-fixtures';

const extension = 'KHR_texture_basisu';
const png =
  'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAQAAAAECAIAAAAmkwkpAAAAE0lEQVR4nGNscFBggAEmOAsvBwAtJADoOvXbvQAAAABJRU5ErkJggg==';
const uri = (name: string): string => new URL(`../../../../test/fixtures/basis-channels/${name}.ktx2`, import.meta.url).href;
const samples = [
  { layout: 'r', values: [[49], [174]], color: false },
  {
    layout: 'rg',
    values: [
      [51, 194],
      [174, 85],
    ],
    color: false,
  },
  {
    layout: 'rgb-data',
    values: [
      [126, 181, 235],
      [191, 142, 223],
    ],
    color: false,
  },
  {
    layout: 'rgb-color',
    values: [
      [125, 69, 219],
      [47, 158, 103],
    ],
    color: true,
  },
  {
    layout: 'rgba',
    values: [
      [100, 195, 68, 124],
      [201, 74, 182, 203],
    ],
    color: true,
  },
] as const;
// Linearizing sRGB amplifies ETC1S quantization at the bright end. Measure upload
// against the Khronos RGBA8 transcode there, with an independent alpha reference.
const etc1sColorSamples = {
  'rgb-color': [
    [125, 68, 224],
    [49, 157, 99],
  ],
  rgba: [
    [97, 196, 64, 124],
    [198, 74, 181, 203],
  ],
};

export const qualifyGltfBasisChannels = async (backend: WebGl2Backend | WebGpuBackend): Promise<void> => {
  const json = await (await fetch(new URL('../../../../examples/assets/models/BoxTextured.gltf', import.meta.url))).json();
  const buffer = await (await fetch(new URL('../../../../examples/assets/models/BoxTextured0.bin', import.meta.url))).arrayBuffer();
  const loader = new Loader();
  const target = new RenderTexture(8, 4, { format: TextureFormat.Rgba8 });
  const source = (image: string, required: boolean, material: unknown) => ({
    json: {
      ...json,
      materials: [material],
      samplers: [{ minFilter: 9728, magFilter: 9728 }],
      extensionsUsed: [extension],
      extensionsRequired: required ? [extension] : [],
      images: [{ uri: png }, { uri: image }],
      textures: [{ sampler: 0, ...(required ? {} : { source: 0 }), extensions: { [extension]: { source: 1 } } }],
    },
    buffers: [buffer],
  });

  try {
    for (const formats of [[], backend.supportedTextureFormats]) {
      loader.variants.profile = { resolution: 1, textureFormats: formats };

      for (const codec of ['etc1s', 'uastc']) {
        for (const { layout, values, color } of samples) {
          const textureInfo = { index: 0 };
          const material = color
            ? { pbrMetallicRoughness: { baseColorTexture: textureInfo }, alphaMode: layout === 'rgba' ? 'BLEND' : 'OPAQUE' }
            : layout === 'rgb-data'
              ? { normalTexture: textureInfo, pbrMetallicRoughness: { metallicRoughnessTexture: textureInfo } }
              : { occlusionTexture: textureInfo };
          const scope = loader.createScope();
          const model = await scope.load({ type: GltfAssetType, source: source(uri(`${codec}-${layout}`), formats.length > 0, material) });
          const surface = model.materials[0]!;
          const binding = color ? surface.baseColorTexture : layout === 'rgb-data' ? surface.normalTexture : surface.occlusionTexture;
          const texture = binding!.texture;
          expect(model.textureDefinitions[0]?.source).toBe(1);
          expect(texture.colorSpace).toBe(color ? 'srgb' : 'none');

          if (layout === 'rgb-data') {
            expect(surface.metallicRoughnessTexture?.texture).toBe(texture);
          }

          if (formats.length === 0) {
            expect(texture.compressed).toBeNull();
          } else if (codec === 'etc1s' && layout === 'r' && formats.includes(CompressedTextureFormat.Bc4RUnorm)) {
            expect(texture.compressed?.format).toBe(CompressedTextureFormat.Bc4RUnorm);
          } else if (codec === 'etc1s' && layout === 'rg' && formats.includes(CompressedTextureFormat.Bc5RgUnorm)) {
            expect(texture.compressed?.format).toBe(CompressedTextureFormat.Bc5RgUnorm);
          }

          const format = texture.compressed?.format ?? 'rgba8';
          expect(texture.alphaMode).toBe('straight');
          const instance = model.instantiate();
          scope.destroy();
          expect(model.destroyed).toBe(false);
          drawInto(backend, target, spriteScene(texture, 8, 4), Color.transparentBlack);
          const actual = await Promise.all([2, 6].map(x => backend.readPixels(target, x, 2, 1, 1)));

          const reference = codec === 'etc1s' && color ? etc1sColorSamples[layout] : values;

          for (const [index, bytes] of reference.entries()) {
            const alpha = bytes[3] ?? 255;
            const spriteAlpha = format === 'rgba8' ? 255 : alpha;
            const expected = bytes.slice(0, 3).map(value => (color ? srgbDecode(value / 255) * spriteAlpha : value));
            expectBytes(actual[index]!, expected, codec === 'etc1s' ? 8 : 5);
            expectBytes(actual[index]!.subarray(3), [alpha], codec === 'etc1s' ? 8 : 5);
          }

          const residentBytes = backend.stats.gpuMemoryBytes;
          instance.destroy();
          expect(model.destroyed).toBe(true);
          expect(texture.width).toBe(0);
          expect(loader.inspect()).toHaveLength(0);
          expect(backend.stats.gpuMemoryBytes).toBeLessThan(residentBytes);
          console.info(JSON.stringify({ codec, layout, target: format, pixels: actual.map(pixel => [...pixel]) }));
        }
      }
    }

    const invalid = await (await fetch(uri('etc1s-rg'))).arrayBuffer();
    const header = new DataView(invalid);
    const globalOffset = header.getUint32(64, true);
    const globalLength = header.getUint32(72, true);
    new Uint8Array(invalid).fill(255, globalOffset + 40, globalOffset + globalLength);
    const corrupt = URL.createObjectURL(new Blob([invalid], { type: 'image/ktx2' }));
    const invalidScope = loader.createScope();

    try {
      await expect(
        invalidScope.load({
          type: GltfAssetType,
          source: source(corrupt, false, { occlusionTexture: { index: 0 } }),
        }),
      ).rejects.toThrow(/Basis could not decode/);
      await expect(
        invalidScope.load({
          type: GltfAssetType,
          source: source(uri('uastc-rg'), false, { normalTexture: { index: 0 } }),
        }),
      ).rejects.toThrow(/requires a Basis blue channel/);
    } finally {
      invalidScope.destroy();
      URL.revokeObjectURL(corrupt);
    }

    expect(loader.inspect()).toHaveLength(0);
  } finally {
    target.destroy();
    loader.destroy();
  }
};
