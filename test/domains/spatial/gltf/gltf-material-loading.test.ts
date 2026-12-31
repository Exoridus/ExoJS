import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { ScaleModes, Texture, WrapModes } from '@codexo/exojs/rendering';
import { afterEach, describe, expect, test, vi } from 'vitest';

import { GltfAssetType } from '#importers/gltf/GltfAssetType';
import { DecodeBudget, GLTF_LIMITS } from '#importers/gltf/gltfData';
import { readGltfTables } from '#importers/gltf/gltfDocument';
import { readGltfImage } from '#importers/gltf/gltfImages';
import { loadGltfTextures, readGltfMaterials } from '#importers/gltf/gltfMaterials';

import { createGltfLoader, glbBytes, type JsonRecord, triangleSource } from './gltfTestData';

const png = Uint8Array.from(
  atob('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVQIHWP4z8DwHwAFgAI/ScLbtAAAAABJRU5ErkJggg=='),
  character => character.charCodeAt(0),
);
const dataUri = (bytes: Uint8Array, mime = 'image/png'): string => `data:${mime};base64,${btoa(String.fromCharCode(...bytes))}`;
const webp = Uint8Array.from(atob('UklGRh4AAABXRUJQVlA4TBEAAAAvAAAAAAfQ//73v/+BiOh/AAA='), char => char.charCodeAt(0));
const avif = Uint8Array.from(
  readFileSync(resolve(dirname(fileURLToPath(import.meta.url)), '../../../fixtures/modern-images/color.avif')),
);

class GltfBitmap {
  public readonly width = 1;
  public readonly height = 1;
  public closes = 0;

  public close(): void {
    this.closes++;
  }
}

const materialSource = (): ReturnType<typeof triangleSource> => {
  const source = triangleSource();
  const primitive = (source.json.meshes as Array<{ primitives: JsonRecord[] }>)[0]!.primitives[0]!;
  primitive.material = 0;
  (primitive.attributes as JsonRecord).TEXCOORD_1 = 2;
  source.json.extensionsUsed = ['KHR_texture_transform', 'KHR_materials_unlit'];
  source.json.images = [{ name: 'Shared', uri: dataUri(png) }];
  source.json.samplers = [{ minFilter: 9986, magFilter: 9728, wrapS: 33071, wrapT: 33648 }];
  source.json.textures = [{ source: 0, sampler: 0 }, { source: 0 }];
  source.json.materials = [
    {
      name: 'Surface',
      pbrMetallicRoughness: {
        baseColorFactor: [0.2, 0.3, 0.4, 0.5],
        metallicFactor: 0.6,
        roughnessFactor: 0.7,
        baseColorTexture: {
          index: 0,
          extensions: { KHR_texture_transform: { offset: [0.25, 0.5], scale: [-2, 3], rotation: 0.3, texCoord: 1 } },
        },
        metallicRoughnessTexture: { index: 1 },
      },
      normalTexture: { index: 0, scale: -1 },
      occlusionTexture: { index: 1, strength: 0.25 },
      emissiveTexture: { index: 1 },
      emissiveFactor: [0.1, 0.2, 0.3],
      alphaMode: 'MASK',
      alphaCutoff: 0.4,
      doubleSided: true,
      extensions: { KHR_materials_unlit: {} },
    },
  ];

  return source;
};

const oversizedPng = (width: number, height: number): Uint8Array => {
  const bytes = png.slice();
  new DataView(bytes.buffer).setUint32(16, width);
  new DataView(bytes.buffer).setUint32(20, height);

  return bytes;
};

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('glTF material and image ownership through native asset dependencies', () => {
  test('an unused optional Basis texture does not start the worker', async () => {
    const extension = 'KHR_texture_basisu';
    const source = materialSource();
    (source.json.extensionsUsed as string[]).push(extension);
    (source.json.images as JsonRecord[]).push({ uri: 'unused.ktx2', mimeType: 'image/ktx2' });
    (source.json.textures as JsonRecord[]).push({ source: 0, extensions: { [extension]: { source: 1 } } });
    const worker = vi.fn(class {});
    vi.stubGlobal('Worker', worker);
    vi.stubGlobal('ImageBitmap', GltfBitmap);
    vi.stubGlobal('createImageBitmap', async () => new GltfBitmap());
    const loader = createGltfLoader();

    try {
      const model = await loader.load({ type: GltfAssetType, source });
      expect(model.materials[0]!.occlusionTexture?.texture.width).toBe(1);
      expect(worker).not.toHaveBeenCalled();
    } finally {
      loader.destroy();
    }
  });

  test.each([false, true])('optional Basis uses core PNG when the module worker is unavailable (blocked=%s)', async blocked => {
    const extension = 'KHR_texture_basisu';
    const source = materialSource();
    (source.json.extensionsUsed as string[]).push(extension);
    (source.json.textures as JsonRecord[])[0]!.extensions = { [extension]: { source: 1 } };
    (source.json.images as JsonRecord[]).push({ uri: 'alternate.ktx2', mimeType: 'image/ktx2' });
    const fetch = vi.fn();
    vi.stubGlobal(
      'Worker',
      blocked
        ? class {
            public constructor() {
              throw new DOMException('Worker blocked by page policy', 'SecurityError');
            }
          }
        : undefined,
    );
    vi.stubGlobal('fetch', fetch);
    vi.stubGlobal('ImageBitmap', GltfBitmap);
    vi.stubGlobal('createImageBitmap', async () => new GltfBitmap());
    const loader = createGltfLoader();

    try {
      const model = await loader.load({ type: GltfAssetType, source });
      expect(model.textureDefinitions[0]!.source).toBe(0);
      expect(model.diagnostics).toContainEqual(
        expect.objectContaining({ code: 'decoder-fallback', path: `textures[0].extensions.${extension}` }),
      );
      expect(fetch).not.toHaveBeenCalled();

      const required = { ...source, json: { ...source.json, extensionsRequired: [extension] } };
      await expect(loader.load({ type: GltfAssetType, source: required })).rejects.toThrow(/Enable module workers/);
    } finally {
      loader.destroy();
    }
  });

  test.each([
    [true, 'EXT_texture_webp', 'image/webp', webp],
    [false, 'EXT_texture_webp', 'image/webp', webp],
    [true, 'EXT_texture_avif', 'image/avif', avif],
    [false, 'EXT_texture_avif', 'image/avif', avif],
  ] as const)('native support %s for %s selects one image', async (supported, extension, mimeType, bytes) => {
    const source = materialSource();
    (source.json.extensionsUsed as string[]).push(extension);
    (source.json.textures as JsonRecord[])[0]!.extensions = { [extension]: { source: 1 } };
    (source.json.images as JsonRecord[]).push({ uri: 'alternate-image', mimeType });
    const fetch = vi.fn(async () => new Response(bytes));
    vi.stubGlobal('fetch', fetch);
    vi.stubGlobal('ImageBitmap', GltfBitmap);
    vi.stubGlobal('createImageBitmap', async (blob: Blob) => {
      if (!supported && blob.type === mimeType) {
        throw new DOMException('Alternate image unavailable', 'NotSupportedError');
      }

      return new GltfBitmap();
    });
    const loader = createGltfLoader();

    try {
      const model = await loader.load({ type: GltfAssetType, source });
      expect(model.textureDefinitions[0]!.source).toBe(supported ? 1 : 0);
      expect(fetch).toHaveBeenCalledTimes(supported ? 1 : 0);
      expect(model.diagnostics.some(item => item.code === 'decoder-fallback')).toBe(!supported);
      expect(model.materials[0]!.baseColorTexture?.texture.colorSpace).toBe('srgb');
      expect(model.materials[0]!.normalTexture?.texture.colorSpace).toBe('none');
    } finally {
      loader.destroy();
    }
  });

  test.each(['KHR_texture_basisu', 'EXT_texture_webp', 'EXT_texture_avif'])(
    'rejects required %s before attempting image acquisition without a decoder',
    async extension => {
      const source = materialSource();
      (source.json.extensionsUsed as string[]).push(extension);
      source.json.extensionsRequired = [extension];
      vi.stubGlobal('Worker', undefined);
      vi.stubGlobal('createImageBitmap', undefined);
      const loader = createGltfLoader();

      try {
        await expect(loader.load({ type: GltfAssetType, source })).rejects.toThrow(`required extension ${extension} has no decoder`);
      } finally {
        loader.destroy();
      }
    },
  );
  test('external encoded-image limits reject a large declared response before reading or decoding it', async () => {
    const source = materialSource();
    source.json.images = [{ uri: 'images/oversized.png' }];
    const pull = vi.fn();
    const cancel = vi.fn();
    const decode = vi.fn();
    vi.stubGlobal('createImageBitmap', decode);
    vi.stubGlobal(
      'fetch',
      vi.fn(
        async () =>
          new Response(new ReadableStream<Uint8Array>({ pull, cancel }, { highWaterMark: 0 }), {
            headers: { 'content-length': String(GLTF_LIMITS.encodedImageBytes + 1) },
          }),
      ),
    );
    const loader = createGltfLoader();

    try {
      await expect(loader.load({ type: GltfAssetType, source })).rejects.toThrow(`maxBytes (${GLTF_LIMITS.encodedImageBytes})`);
      expect(pull).not.toHaveBeenCalled();
      expect(cancel).toHaveBeenCalledTimes(1);
      expect(decode).not.toHaveBeenCalled();
    } finally {
      loader.destroy();
    }
  });

  test('external images consume the aggregate encoded budget sequentially before browser decoding', async () => {
    const source = materialSource();
    source.json.images = [{ uri: 'first.png' }, { uri: 'second.png' }];
    source.json.textures = [{ source: 0 }, { source: 1 }];
    const data = readGltfMaterials(readGltfTables(source.json), [], []);
    const budget = new DecodeBudget();
    const remaining = png.byteLength * 2 - 1;
    budget.add(GLTF_LIMITS.decodedBytes - remaining, 'test remaining');
    const cancel = vi.fn();
    const fetch = vi.fn(
      async () =>
        new Response(
          new ReadableStream<Uint8Array>({
            start(controller) {
              controller.enqueue(png);
              controller.close();
            },
            cancel,
          }),
          { headers: { 'content-length': String(png.byteLength) } },
        ),
    );
    const decode = vi.fn();
    vi.stubGlobal('createImageBitmap', decode);
    vi.stubGlobal('fetch', fetch);
    const loader = createGltfLoader();
    const scope = loader.createScope();

    try {
      await expect(
        loadGltfTextures(
          data,
          [],
          {
            source: 'model.gltf',
            locator: 'url:https://assets.test/game/model.gltf',
            resourceKey: 'test/model',
            sourceKey: 'test/model',
            dependencies: scope,
            retain: () => {
              throw new Error('test context has no resident resource');
            },
          },
          budget,
        ),
      ).rejects.toThrow(`maxBytes (${png.byteLength - 1})`);
      expect(fetch).toHaveBeenCalledTimes(2);
      expect(budget.remaining).toBe(png.byteLength - 1);
      expect(decode).not.toHaveBeenCalled();
      expect(cancel).toHaveBeenCalledTimes(1);
    } finally {
      loader.destroy();
    }
  });

  test('preserves PBR factors, separate samplers and UV transforms while sharing color/data decodes by image role', async () => {
    const decode = vi.fn(async (_blob: Blob, _options?: ImageBitmapOptions) => new GltfBitmap());
    vi.stubGlobal('ImageBitmap', GltfBitmap);
    vi.stubGlobal('createImageBitmap', decode);
    const loader = createGltfLoader();

    try {
      const model = await loader.load({ type: GltfAssetType, source: materialSource() });
      const material = model.getMaterial('Surface');
      expect(material.baseColorFactor).toEqual([0.2, 0.3, 0.4, 0.5]);
      expect([material.metallicFactor, material.roughnessFactor, material.normalScale, material.occlusionStrength]).toEqual([
        0.6, 0.7, -1, 0.25,
      ]);
      expect(material.emissiveFactor).toEqual([0.1, 0.2, 0.3]);
      expect(material.alphaMode).toBe('MASK');
      expect(material.alphaCutoff).toBe(0.4);
      expect(material.doubleSided).toBe(true);
      expect(material.unlit).toBe(true);
      expect(material.baseColorTexture).toMatchObject({
        texCoord: 1,
        offset: [0.25, 0.5],
        scale: [-2, 3],
        rotation: 0.3,
        sampler: {
          minFilter: ScaleModes.NearestMipmapLinear,
          magFilter: ScaleModes.Nearest,
          wrapS: WrapModes.ClampToEdge,
          wrapT: WrapModes.MirroredRepeat,
        },
      });
      expect(material.baseColorTexture!.texture).toBe(material.emissiveTexture!.texture);
      expect(material.metallicRoughnessTexture!.texture).toBe(material.normalTexture!.texture);
      expect(material.normalTexture!.texture).toBe(material.occlusionTexture!.texture);
      expect(material.baseColorTexture!.texture).not.toBe(material.normalTexture!.texture);
      expect(model.textures).toHaveLength(2);
      expect(decode).toHaveBeenCalledTimes(2);

      for (const texture of model.textures) {
        expect(texture.alphaMode).toBe('straight');
        expect(texture.premultiplyAlpha).toBe(false);
        expect(texture.flipY).toBe(false);
        expect(texture.generateMipMap).toBe(true);
      }

      expect(material.baseColorTexture!.texture.colorSpace).toBe('srgb');
      expect(material.normalTexture!.texture.colorSpace).toBe('none');

      for (const call of decode.mock.calls) {
        expect(call[1]).toEqual({ colorSpaceConversion: 'none', premultiplyAlpha: 'none' });
      }
    } finally {
      loader.destroy();
    }
  });

  test.each([
    [png, 'image/png'],
    [avif, 'image/avif'],
  ] as const)('loads embedded GLB image buffer views with %s', async (encoded, mimeType) => {
    const decode = vi.fn(async () => new GltfBitmap());
    vi.stubGlobal('ImageBitmap', GltfBitmap);
    vi.stubGlobal('createImageBitmap', decode);
    const source = materialSource();
    const geometry = new Uint8Array(source.buffers[0]!);
    const buffer = new Uint8Array(geometry.length + encoded.length);
    buffer.set(geometry);
    buffer.set(encoded, geometry.length);
    (source.json.buffers as JsonRecord[])[0]!.byteLength = buffer.byteLength;
    (source.json.bufferViews as JsonRecord[]).push({ buffer: 0, byteOffset: geometry.length, byteLength: encoded.length });
    source.json.images = [{ bufferView: 4, mimeType }];

    if (mimeType === 'image/avif') {
      (source.json.extensionsUsed as string[]).push('EXT_texture_avif');
      source.json.extensionsRequired = ['EXT_texture_avif'];
      source.json.textures = [{ extensions: { EXT_texture_avif: { source: 0 } } }, { extensions: { EXT_texture_avif: { source: 0 } } }];
    }

    const loader = createGltfLoader();

    try {
      const model = await loader.load({ type: GltfAssetType, source: glbBytes(source.json, buffer.buffer) });
      expect(model.imageDefinitions[0]!.bufferView).toBe(4);
      expect(model.textures).toHaveLength(2);
      expect(decode).toHaveBeenCalledTimes(mimeType === 'image/avif' ? 3 : 2);
    } finally {
      loader.destroy();
    }
  });

  test('external image bytes and decoded payloads are shared across independently owned models until the final release', async () => {
    const decode = vi.fn(async () => new GltfBitmap());
    const fetch = vi.fn(async () => new Response(png));
    vi.stubGlobal('ImageBitmap', GltfBitmap);
    vi.stubGlobal('createImageBitmap', decode);
    vi.stubGlobal('fetch', fetch);
    const firstSource = materialSource();
    const secondSource = materialSource();
    firstSource.json.images = [{ uri: 'images/shared.png' }];
    secondSource.json.images = [{ uri: 'images/shared.png' }];
    const loader = createGltfLoader();
    const first = loader.createScope();
    const second = loader.createScope();

    try {
      const a = await first.load({ type: GltfAssetType, source: firstSource });
      const b = await second.load({ type: GltfAssetType, source: secondSource });
      expect(a).not.toBe(b);
      expect(a.textures[0]).toBe(b.textures[0]);
      expect(a.textures[1]).toBe(b.textures[1]);
      expect(fetch).toHaveBeenCalledTimes(1);
      expect(decode).toHaveBeenCalledTimes(2);
      const bitmaps = a.textures.map(texture => texture.source as unknown as GltfBitmap);
      first.destroy();
      expect(a.destroyed).toBe(true);
      expect(bitmaps.map(bitmap => bitmap.closes)).toEqual([0, 0]);
      second.destroy();
      expect(b.destroyed).toBe(true);
      expect(bitmaps.map(bitmap => bitmap.closes)).toEqual([1, 1]);
      expect(loader.inspect()).toHaveLength(0);
    } finally {
      loader.destroy();
    }
  });

  test.each([
    ['image MIME mismatch', { uri: dataUri(png), mimeType: 'image/jpeg' }, 'MIME'],
    ['unsupported core format', { uri: dataUri(new TextEncoder().encode('RIFFsomethingWEBP'), 'image/png') }, 'image bytes must contain'],
    ['oversized raster', { uri: dataUri(oversizedPng(16385, 1)) }, 'dimensions'],
  ])('rejects %s before invoking a browser image decoder', async (_label, image, message) => {
    const decode = vi.fn();
    vi.stubGlobal('createImageBitmap', decode);
    const source = materialSource();
    source.json.images = [image];
    const loader = createGltfLoader();

    try {
      await expect(loader.load({ type: GltfAssetType, source })).rejects.toThrow(message);
      expect(decode).not.toHaveBeenCalled();
    } finally {
      loader.destroy();
    }
  });

  test('aggregate decoded raster bytes are charged before any image decode or GPU resource creation', async () => {
    const source = materialSource();
    source.json.images = [{ uri: dataUri(oversizedPng(5120, 5120)) }, { uri: dataUri(oversizedPng(5121, 5120)) }];
    source.json.textures = [{ source: 0 }, { source: 1 }];
    const decode = vi.fn();
    vi.stubGlobal('createImageBitmap', decode);
    const loader = createGltfLoader();

    try {
      await expect(loader.load({ type: GltfAssetType, source })).rejects.toThrow('budget');
      expect(decode).not.toHaveBeenCalled();
    } finally {
      loader.destroy();
    }
  });

  test('a later image decode failure releases an earlier successful native dependency', async () => {
    const bitmap = new GltfBitmap();
    const decode = vi.fn().mockResolvedValueOnce(bitmap).mockRejectedValueOnce(new Error('second image decode failed'));
    vi.stubGlobal('ImageBitmap', GltfBitmap);
    vi.stubGlobal('createImageBitmap', decode);
    const loader = createGltfLoader();
    const scope = loader.createScope();

    try {
      await expect(scope.load({ type: GltfAssetType, source: materialSource() })).rejects.toThrow('second image decode failed');
      scope.destroy();
      expect(bitmap.closes).toBe(1);
      expect(loader.inspect()).toHaveLength(0);
    } finally {
      loader.destroy();
    }
  });

  test('validates texture coordinates, sampler enums, and material factors before image acquisition', async () => {
    const source = materialSource();
    (source.json.samplers as JsonRecord[])[0]!.minFilter = 123;
    const fetch = vi.fn();
    vi.stubGlobal('fetch', fetch);
    const loader = createGltfLoader();

    try {
      await expect(loader.load({ type: GltfAssetType, source })).rejects.toThrow('sampler enum');
      expect(fetch).not.toHaveBeenCalled();
    } finally {
      loader.destroy();
    }
  });
});

describe('bounded PNG/JPEG header preflight', () => {
  test('bounds AVIF still image extents and rejects a truncated box', () => {
    expect(readGltfImage(avif.buffer, 'avif')).toMatchObject({ width: 4, height: 4, mimeType: 'image/avif', decodedBytes: 84 });
    expect(() => readGltfImage(avif.slice(0, -1).buffer, 'avif')).toThrow('containing range');
    expect(() => readGltfImage(avif.buffer, 'avif', 'image/png')).toThrow('MIME');
  });
  test('bounds a WebP frame and rejects a truncated RIFF before raster decoding', () => {
    expect(readGltfImage(webp.buffer, 'webp')).toMatchObject({ width: 1, height: 1, mimeType: 'image/webp', decodedBytes: 4 });
    expect(() => readGltfImage(webp.slice(0, -1).buffer, 'webp')).toThrow('RIFF length');
  });
  test('accepts a PNG and a JPEG frame after metadata markers with exact dimensions', () => {
    expect(readGltfImage(png.buffer, 'png')).toMatchObject({ width: 1, height: 1, mimeType: 'image/png', decodedBytes: 4 });
    const jpeg = new Uint8Array([0xff, 0xd8, 0xff, 0xe1, 0, 4, 0, 0, 0xff, 0xc2, 0, 11, 8, 0, 2, 0, 3, 1, 1, 0x11, 0]);
    expect(readGltfImage(jpeg.buffer, 'jpeg')).toMatchObject({ width: 3, height: 2, mimeType: 'image/jpeg', decodedBytes: 28 });
    expect(() => readGltfImage(jpeg.buffer, 'jpeg', 'image/png')).toThrow('MIME');
  });

  test.each([
    [0xff, 0xd8, 0xff, 0xda],
    [0xff, 0xd8, 0xff, 0xe1, 0xff, 0xff],
    [0xff, 0xd8, 0xff, 0xc0, 0, 2],
    [0xff, 0xd8, 0xff, 0xc0, 0, 8, 8, 0, 0, 0, 1, 0],
  ])('rejects truncated or unbounded JPEG marker data %j', (...bytes) => {
    expect(() => readGltfImage(new Uint8Array(bytes).buffer, 'jpeg')).toThrow('glTF');
  });
});

describe('advanced glTF material contracts', () => {
  test('shares one sRGB Basis decode between specular tint and linear alpha', async () => {
    const basis = 'KHR_texture_basisu';
    const specular = 'KHR_materials_specular';
    const image = readFileSync(resolve(dirname(fileURLToPath(import.meta.url)), '../../../fixtures/basis/etc1s-alpha-srgb.ktx2'));
    const tables = readGltfTables({
      asset: { version: '2.0' },
      extensionsUsed: [basis, specular],
      extensionsRequired: [basis],
      images: [{ uri: dataUri(image, 'image/ktx2') }],
      textures: [{ extensions: { [basis]: { source: 0 } } }],
      materials: [{ extensions: { [specular]: { specularTexture: { index: 0 }, specularColorTexture: { index: 0 } } } }],
    });
    const data = readGltfMaterials(tables, [], [], new Set([basis]));
    const loader = createGltfLoader();
    const scope = loader.createScope();
    const texture = Texture.fromPixels(
      {
        colorSpace: 'srgb',
        alphaMode: 'straight',
        levels: [{ width: 1, height: 1, data: new Uint8Array(4) }],
      },
      { premultiplyAlpha: false },
    );
    const load = vi.spyOn(scope, 'load').mockResolvedValue(texture);

    try {
      const maps = await loadGltfTextures(
        data,
        [],
        {
          source: 'model.gltf',
          locator: 'url:https://assets.test/model.gltf',
          resourceKey: 'model',
          sourceKey: 'model',
          dependencies: scope,
          retain: () => {
            throw new Error('test has no resident resource');
          },
        },
        new DecodeBudget(),
      );
      expect(load).toHaveBeenCalledExactlyOnceWith(
        expect.objectContaining({ textureOptions: expect.objectContaining({ colorSpace: 'srgb' }) }),
      );
      expect(maps.size).toBe(2);
      expect(new Set(maps.values())).toEqual(new Set([texture]));
    } finally {
      loader.destroy();
      texture.destroy();
    }
  });

  test('loads required material layers with separate color/data roles and transformed UV1', async () => {
    const source = materialSource();
    const extensions = {
      KHR_materials_emissive_strength: { emissiveStrength: 6 },
      KHR_materials_ior: { ior: 1.8 },
      KHR_materials_specular: {
        specularFactor: 0.6,
        specularColorFactor: [2, 0.5, 1],
        specularTexture: { index: 0 },
        specularColorTexture: { index: 0 },
      },
      KHR_materials_clearcoat: {
        clearcoatFactor: 0.8,
        clearcoatRoughnessFactor: 0.2,
        clearcoatTexture: { index: 0 },
        clearcoatRoughnessTexture: { index: 1 },
        clearcoatNormalTexture: { index: 0, scale: -0.3, extensions: { KHR_texture_transform: { texCoord: 1, rotation: 0.5 } } },
      },
    };
    (source.json.materials as JsonRecord[])[0]!.extensions = extensions;
    source.json.extensionsRequired = Object.keys(extensions);
    source.json.extensionsUsed = [...Object.keys(extensions), 'KHR_texture_transform'];
    vi.stubGlobal('ImageBitmap', GltfBitmap);
    vi.stubGlobal('createImageBitmap', async () => new GltfBitmap());
    const loader = createGltfLoader();

    try {
      const model = await loader.load({ type: GltfAssetType, source });
      const m = model.materials[0]!;
      expect(m).toMatchObject({
        ior: 1.8,
        emissiveStrength: 6,
        emissiveFactor: [0.1, 0.2, 0.3],
        specularFactor: 0.6,
        specularColorFactor: [2, 0.5, 1],
        clearcoatFactor: 0.8,
        clearcoatRoughnessFactor: 0.2,
        clearcoatNormalScale: -0.3,
      });
      expect(m.clearcoatNormalTexture).toMatchObject({ texCoord: 1, rotation: 0.5 });
      expect(m.specularTexture!.texture).toBe(m.clearcoatTexture!.texture);
      expect(m.specularTexture!.texture.colorSpace).toBe('none');
      expect(m.specularColorTexture!.texture.colorSpace).toBe('srgb');
      expect(m.specularColorTexture!.texture).not.toBe(m.specularTexture!.texture);
      expect(m.textureBindings.textures).toHaveLength(12);
      expect(model.defaultMaterial).toMatchObject({ ior: 1.5, emissiveStrength: 1, clearcoatFactor: 0, specularFactor: 1 });
    } finally {
      loader.destroy();
    }
  });
  test.each([
    ['transmission', { transmissionFactor: 1.5 }],
    ['volume', { thicknessFactor: -1 }],
    ['volume', { attenuationColor: [0, 1, 1.1] }],
    ['volume', { attenuationDistance: 0 }],
    ['ior', { ior: 0.8 }],
    ['emissive_strength', { emissiveStrength: -1 }],
    ['specular', { specularColorFactor: [1, -1, 0] }],
    ['clearcoat', { clearcoatRoughnessFactor: 2 }],
    ['clearcoat', { clearcoatTexture: { index: 2 } }],
  ] as const)('rejects invalid %s before image acquisition', (name, data) => {
    const key = `KHR_materials_${name}`;
    const tables = readGltfTables({ asset: { version: '2.0' }, extensionsUsed: [key], materials: [{ extensions: { [key]: data } }] });
    expect(() => readGltfMaterials(tables, [], [])).toThrow(key);
  });
  test('loads required surface and volume with transformed linear channels', async () => {
    const source = materialSource();
    const extensions = {
      KHR_materials_transmission: { transmissionFactor: 0.75, transmissionTexture: { index: 0 } },
      KHR_materials_volume: {
        thicknessFactor: 1.8,
        thicknessTexture: { index: 0, extensions: { KHR_texture_transform: { texCoord: 1, rotation: 0.4 } } },
        attenuationColor: [0.1, 0.5, 0.9],
        attenuationDistance: 2,
      },
    };
    (source.json.materials as JsonRecord[])[0]!.extensions = extensions;
    source.json.extensionsRequired = Object.keys(extensions);
    source.json.extensionsUsed = [...Object.keys(extensions), 'KHR_texture_transform'];
    vi.stubGlobal('ImageBitmap', GltfBitmap);
    vi.stubGlobal('createImageBitmap', async () => new GltfBitmap());
    const loader = createGltfLoader();

    try {
      const model = await loader.load({ type: GltfAssetType, source });
      const m = model.materials[0]!;
      expect(m).toMatchObject({
        transmissionFactor: 0.75,
        thicknessFactor: 1.8,
        attenuationColor: [0.1, 0.5, 0.9],
        attenuationDistance: 2,
      });
      expect(m.thicknessTexture).toMatchObject({ texCoord: 1, rotation: 0.4 });
      expect(m.thicknessTexture!.texture).toBe(m.transmissionTexture!.texture);
      expect(m.thicknessTexture!.texture.colorSpace).toBe('none');
      expect(model.defaultMaterial).toMatchObject({
        transmissionFactor: 0,
        thicknessFactor: 0,
        attenuationDistance: Infinity,
        attenuationColor: [1, 1, 1],
      });
    } finally {
      loader.destroy();
    }
  });
});
