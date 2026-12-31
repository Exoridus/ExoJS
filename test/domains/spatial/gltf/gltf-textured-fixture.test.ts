import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { ScaleModes } from '@codexo/exojs/rendering';
import { afterEach, describe, expect, test, vi } from 'vitest';

import { GltfAssetType } from '#importers/gltf/GltfAssetType';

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
      firstScope.destroy();
      secondScope.destroy();
      expect(model.destroyed).toBe(false);
      expect(first.meshes[0]!.geometry.destroyed).toBe(false);
      expect(bitmap.closes).toBe(0);
      first.destroy();
      first.destroy();
      expect(bitmap.closes).toBe(0);
      second.destroy();
      expect(model.destroyed).toBe(true);
      expect(bitmap.closes).toBe(1);
      expect(loader.inspect()).toHaveLength(0);

      const reacquired = loader.createScope();
      const replacement = await reacquired.load(descriptor);
      expect(replacement).not.toBe(model);
      const live = replacement.instantiate();
      const local = replacement.getMaterial('Texture').clone({ roughnessFactor: 0.25 });
      live.meshes[0]!.material = local;
      reacquired.destroy();
      expect(local.destroyed).toBe(false);
      loader.destroy();
      expect(live.destroyed).toBe(true);
      expect(replacement.destroyed).toBe(true);
      expect(local.destroyed).toBe(false);
      local.destroy();
      expect(bitmap.closes).toBe(2);
    } finally {
      loader.destroy();
    }
  });
});
