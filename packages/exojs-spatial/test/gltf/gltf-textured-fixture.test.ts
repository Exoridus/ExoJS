import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { ScaleModes } from '@codexo/exojs';
import { afterEach, describe, expect, test, vi } from 'vitest';

import { GltfAssetType } from '#gltf/GltfAssetType';

import { createGltfLoader } from './gltfTestData';

const assetBytes = (filename: string): ArrayBuffer =>
  Uint8Array.from(readFileSync(resolve(dirname(fileURLToPath(import.meta.url)), '../../../../examples/assets/models', filename))).buffer;

class SampleBitmap {
  public closes = 0;

  public constructor(
    public readonly width: number,
    public readonly height: number,
  ) {}

  public close(): void {
    this.closes++;
  }
}

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('unmodified Khronos BoxTextured external image fixture', () => {
  test('acquires real JSON, binary and PNG files through the native Loader and shares the decoded texture until its final owner releases it', async () => {
    const requests: string[] = [];
    const encoded = assetBytes('CesiumLogoFlat.png');
    const header = new DataView(encoded);
    const bitmap = new SampleBitmap(header.getUint32(16), header.getUint32(20));
    const decode = vi.fn(async (blob: Blob, _options?: ImageBitmapOptions) => {
      expect(new Uint8Array(await blob.arrayBuffer())).toEqual(new Uint8Array(encoded));

      return bitmap;
    });
    vi.stubGlobal('ImageBitmap', SampleBitmap);
    vi.stubGlobal('createImageBitmap', decode);
    vi.stubGlobal(
      'fetch',
      vi.fn(async (request: string | URL | Request) => {
        const url = typeof request === 'string' ? request : request instanceof URL ? request.href : request.url;
        requests.push(url);
        const bytes = assetBytes(new URL(url).pathname.split('/').at(-1)!);

        return new Response(bytes, { headers: { 'content-length': String(bytes.byteLength) } });
      }),
    );
    const loader = createGltfLoader();
    const firstScope = loader.createScope();
    const secondScope = loader.createScope();

    try {
      const descriptor = { type: GltfAssetType, source: 'models/BoxTextured.gltf' };
      const model = await firstScope.load(descriptor);
      expect(await secondScope.load(descriptor)).toBe(model);
      expect(requests).toEqual([
        'https://assets.test/game/models/BoxTextured.gltf',
        'https://assets.test/game/models/BoxTextured0.bin',
        'https://assets.test/game/models/CesiumLogoFlat.png',
      ]);
      const first = model.instantiate();
      const second = model.instantiate();
      expect(first.meshes[0]!.geometry).toBe(second.meshes[0]!.geometry);
      expect(model.meshes[0]!.primitives[0]!.geometry.vertexCount).toBe(24);
      const material = model.getMaterial('Texture');
      expect(material.metallicFactor).toBe(0);
      expect(material.baseColorTexture?.sampler?.minFilter).toBe(ScaleModes.NearestMipmapLinear);
      expect(material.baseColorTexture?.texture.colorSpace).toBe('srgb');
      expect(material.baseColorTexture?.texture.width).toBe(bitmap.width);
      expect(material.baseColorTexture?.texture.height).toBe(bitmap.height);
      expect(decode).toHaveBeenCalledTimes(1);
      expect(decode.mock.calls[0]![1]).toEqual({ colorSpaceConversion: 'none', premultiplyAlpha: 'none' });
      first.destroy();
      firstScope.destroy();
      expect(bitmap.closes).toBe(0);
      second.destroy();
      secondScope.destroy();
      expect(bitmap.closes).toBe(1);
      expect(loader.inspect()).toHaveLength(0);
    } finally {
      loader.destroy();
    }
  });
});
