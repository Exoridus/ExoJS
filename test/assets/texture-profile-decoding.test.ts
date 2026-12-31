import { coreAssetTypes } from '#assets/coreAssetTypes';
import { TextureFactory } from '#assets/factories/TextureFactory';
import { Loader } from '#assets/Loader';
import { materializeAssetTypes } from '#core/extensions/materialize';
import { Texture } from '#rendering/texture/Texture';
import { TextureFormat } from '#rendering/types';

import { createCacheStoreDouble } from './cache-test-doubles';
import { factoryContext } from './factory-context';

const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).buffer;

class ProfileBitmap {
  public readonly width = 2;
  public readonly height = 2;
  public closes = 0;

  public close(): void {
    this.closes++;
  }
}

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('static texture color-profile conversion policy', () => {
  test('ignoring a profile preserves sRGB storage and straight alpha instead of relabelling color as numeric data', async () => {
    const decode = vi.fn(async () => new ProfileBitmap());
    vi.stubGlobal('ImageBitmap', ProfileBitmap);
    vi.stubGlobal('createImageBitmap', decode);
    const factory = new TextureFactory();
    const texture = await factory.create(
      png,
      factoryContext({
        colorSpaceConversion: 'none' as const,
        textureOptions: { colorSpace: 'srgb' as const, alphaMode: 'straight' as const, premultiplyAlpha: false },
      }),
    );

    try {
      expect(decode).toHaveBeenCalledWith(expect.any(Blob), { colorSpaceConversion: 'none', premultiplyAlpha: 'none' });
      expect(texture.colorSpace).toBe('srgb');
      expect(texture.alphaMode).toBe('straight');
      expect(texture.premultiplyAlpha).toBe(false);
      expect(texture.resolvedMetadata.storageFormat).toBe(TextureFormat.Rgba8Srgb);
    } finally {
      factory.dispose(texture);
      texture.destroy();
      factory.destroy();
    }
  });

  test('default color images retain browser conversion and unsupported environments fail explicitly for no-conversion requests', async () => {
    const decode = vi.fn(async () => new ProfileBitmap());
    vi.stubGlobal('ImageBitmap', ProfileBitmap);
    vi.stubGlobal('createImageBitmap', decode);
    const factory = new TextureFactory();
    const texture = await factory.create(png, factoryContext());
    expect(decode).toHaveBeenLastCalledWith(expect.any(Blob), { colorSpaceConversion: 'default', premultiplyAlpha: 'none' });
    factory.dispose(texture);
    texture.destroy();
    vi.stubGlobal('createImageBitmap', undefined);
    await expect(factory.create(png, factoryContext({ colorSpaceConversion: 'none' as const }))).rejects.toThrow('createImageBitmap');
    factory.destroy();
  });

  test('native Loader shares source bytes but keeps profile-sensitive decode identities and last-owner disposal', async () => {
    const decode = vi.fn(async () => new ProfileBitmap());
    const fetch = vi.fn(async () => new Response(png));
    vi.stubGlobal('ImageBitmap', ProfileBitmap);
    vi.stubGlobal('createImageBitmap', decode);
    vi.stubGlobal('fetch', fetch);
    const loader = new Loader({ basePath: 'https://assets.test/', cache: createCacheStoreDouble() });
    materializeAssetTypes(loader, coreAssetTypes);
    const a = loader.createScope();
    const b = loader.createScope();
    const color = {
      type: Texture,
      source: 'color.png',
      colorSpaceConversion: 'none' as const,
      textureOptions: { premultiplyAlpha: false },
    };

    try {
      const regular = await a.load({ type: Texture, source: 'color.png' });
      const first = await a.load(color);
      const second = await b.load(color);
      const numeric = await b.load({ type: Texture, source: 'color.png', textureOptions: { colorSpace: 'none' as const } });
      expect(first.source).toBe(second.source);
      expect(first.source).not.toBe(regular.source);
      expect(first.source).not.toBe(numeric.source);
      expect(loader.identify({ type: Texture, source: 'color.png', textureOptions: { colorSpace: 'none' } }).resourceKey).toBe(
        loader.identify({ type: Texture, source: 'color.png', colorSpaceConversion: 'none', textureOptions: { colorSpace: 'none' } })
          .resourceKey,
      );
      expect(first.colorSpace).toBe('srgb');
      expect(numeric.colorSpace).toBe('none');
      expect(fetch).toHaveBeenCalledTimes(1);
      expect(decode).toHaveBeenCalledTimes(3);
      const defaultBitmap = regular.source as unknown as ProfileBitmap;
      const colorBitmap = first.source as unknown as ProfileBitmap;
      const numericBitmap = numeric.source as unknown as ProfileBitmap;
      a.destroy();
      expect(defaultBitmap.closes).toBe(1);
      expect(colorBitmap.closes).toBe(0);
      expect(numericBitmap.closes).toBe(0);
      b.destroy();
      expect(colorBitmap.closes).toBe(1);
      expect(numericBitmap.closes).toBe(1);
      expect(loader.inspect()).toHaveLength(0);
    } finally {
      loader.destroy();
    }
  });

  test('animated payloads and invalid decode policies cannot silently use a different transfer path', async () => {
    const factory = new TextureFactory();
    const animated = new Uint8Array(28);
    animated.set(new Uint8Array(png));
    new DataView(animated.buffer).setUint32(8, 8);
    animated.set([97, 99, 84, 76], 12);
    new DataView(animated.buffer).setUint32(16, 2);
    await expect(factory.create(animated.buffer, factoryContext({ colorSpaceConversion: 'none' as const }))).rejects.toThrow(
      'static raster image',
    );
    await expect(factory.create(png, factoryContext({ colorSpaceConversion: 'default' as never }))).rejects.toThrow('colorSpaceConversion');
    factory.destroy();
  });
});
