// @vitest-environment node
import { readFileSync } from 'node:fs';

import { ImageAssetType, Loader, TextureAssetType } from '@codexo/exojs/assets';
import { afterEach, expect, test, vi } from 'vitest';

import { probeAssetImageFormats } from '#assets/assetVariantCapabilities';
import { determineMimeType } from '#assets/utils';

const fixture = (name: string): ArrayBuffer =>
  Uint8Array.from(readFileSync(new URL(`../fixtures/modern-images/${name}`, import.meta.url))).buffer;

class Bitmap {
  public readonly width = 4;
  public readonly height = 4;
  public readonly close = vi.fn();
}

afterEach(() => vi.unstubAllGlobals());

test('the startup variant probe does not depend on image element events', async () => {
  vi.stubGlobal('createImageBitmap', undefined);
  const image = vi.fn();
  vi.stubGlobal('Image', image);
  expect(await probeAssetImageFormats()).toEqual(['png', 'jpg', 'jpeg', 'gif']);
  expect(image).not.toHaveBeenCalled();
});

test.each(['color-lossy.jxl', 'alpha-lossless.jxl'])('sniffs and releases native %s through image and texture assets', async name => {
  const source = fixture(name);
  expect(determineMimeType(source)).toBe('image/jxl');
  const first = new Bitmap();
  const second = new Bitmap();
  const decode = vi.fn<(blob: Blob) => Promise<Bitmap>>().mockResolvedValueOnce(first).mockResolvedValueOnce(second);
  vi.stubGlobal('createImageBitmap', decode);
  vi.stubGlobal('ImageBitmap', Bitmap);
  const loader = new Loader();
  const scope = loader.createScope();

  try {
    expect(await scope.load({ type: ImageAssetType, source })).toBe(first);
    const texture = await scope.load({ type: TextureAssetType, source });
    expect(texture.width).toBe(4);
    expect(decode.mock.calls.map(([blob]) => blob.type)).toEqual(['image/jxl', 'image/jxl']);
    scope.destroy();
    expect(texture.width).toBe(0);
    expect(first.close).toHaveBeenCalledOnce();
    expect(second.close).toHaveBeenCalledOnce();
  } finally {
    loader.destroy();
  }
});

test('rejects and closes an empty surface returned by the native JPEG XL decoder', async () => {
  const loader = new Loader();
  const image = { width: 0, height: 0, close: vi.fn() };
  vi.stubGlobal('Image', undefined);
  vi.stubGlobal(
    'createImageBitmap',
    vi.fn(async () => image),
  );

  try {
    await expect(loader.load({ type: TextureAssetType, source: fixture('color-lossy.jxl') })).rejects.toThrow('JPEG XL decoding failed');
    expect(image.close).toHaveBeenCalledOnce();
  } finally {
    loader.destroy();
  }
});

test('rejects mismatched JPEG XL MIME and reports an unavailable native decoder', async () => {
  const loader = new Loader();
  vi.stubGlobal('Image', undefined);
  vi.stubGlobal(
    'createImageBitmap',
    vi.fn(async () => {
      throw new DOMException('unsupported', 'NotSupportedError');
    }),
  );

  try {
    await expect(loader.load({ type: TextureAssetType, source: fixture('color.png'), mimeType: 'image/jxl' })).rejects.toThrow(
      'MIME type does not match',
    );
    await expect(loader.load({ type: ImageAssetType, source: fixture('color-lossy.jxl'), mimeType: 'image/jpeg' })).rejects.toThrow(
      'MIME type does not match',
    );
    await expect(loader.load({ type: TextureAssetType, source: fixture('color-lossy.jxl') })).rejects.toThrow('JPEG XL decoding failed');
  } finally {
    loader.destroy();
  }
});

test('cancellation discards a late native JPEG XL decode and closes its bitmap', async () => {
  const loader = new Loader();
  const scope = loader.createScope();
  const bitmap = new Bitmap();
  let finish!: (bitmap: Bitmap) => void;
  const result = new Promise<Bitmap>(resolve => {
    finish = resolve;
  });
  const decode = vi.fn(() => result);
  vi.stubGlobal('createImageBitmap', decode);
  vi.stubGlobal('ImageBitmap', Bitmap);
  const pending = Promise.resolve(scope.load({ type: TextureAssetType, source: fixture('alpha-lossless.jxl') }));
  void pending.catch(() => undefined);

  try {
    await vi.waitFor(() => expect(decode).toHaveBeenCalledOnce());
    scope.destroy();
    finish(bitmap);
    await expect(pending).rejects.toThrow();
    await vi.waitFor(() => expect(bitmap.close).toHaveBeenCalledOnce());
    expect(loader.inspect()).toHaveLength(0);
  } finally {
    loader.destroy();
  }
});
