import { TextureFactory } from '#assets/factories/TextureFactory';
import type { TextureSource } from '#core/types';
import { CompressedTexture } from '#rendering/texture/CompressedTexture';
import { CompressedTextureFormat } from '#rendering/texture/CompressedTextureFormat';
import { Texture } from '#rendering/texture/Texture';
import { ScaleModes, WrapModes } from '#rendering/types';

import { factoryContext } from './factory-context';

const pngHeader = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).buffer;

class DecodedBitmap {
  public readonly width = 4;
  public readonly height = 4;
  public closes = 0;

  public close(): void {
    this.closes++;
  }
}

const pixels = (alphaMode: 'straight' | 'premultiplied' = 'straight'): Texture =>
  Texture.fromPixels({
    levels: [{ width: 4, height: 4, data: new Uint8Array(64) }],
    colorSpace: 'srgb',
    alphaMode,
  });

describe('transactional static texture replacement', () => {
  beforeEach(() => {
    vi.stubGlobal('ImageBitmap', DecodedBitmap);
    vi.stubGlobal('createImageBitmap', async () => new DecodedBitmap());
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  test('publishes all handles before notification and retires the shared bitmap exactly once', async () => {
    const factory = new TextureFactory();
    const first = await factory.create(pngHeader, factoryContext());
    const second = new Texture(null, {
      scaleMode: ScaleModes.Nearest,
      wrapMode: WrapModes.Repeat,
      flipY: true,
      generateMipMap: false,
      premultiplyAlpha: false,
    })._copyPayloadFrom(first);
    const candidate = await factory.create(pngHeader, factoryContext());
    const previous = first.source as unknown as DecodedBitmap;
    const next = candidate.source as unknown as DecodedBitmap;
    const releases: TextureSource[][] = [];
    const updates: TextureSource[][] = [];

    const onRelease = (): void => {
      releases.push([first.source, second.source]);
    };

    const onUpdate = (): void => {
      updates.push([first.source, second.source]);
    };

    first.addReleaseListener(onRelease);
    second.addReleaseListener(onRelease);
    first._addUpdateListener(onUpdate);
    second._addUpdateListener(onUpdate);

    try {
      const loaded = second.loaded;
      const before = second.version;
      const transaction = factory.reload.prepare([first, second, first], candidate);

      expect(first.source).toBe(previous);
      expect(second.source).toBe(previous);
      expect(releases).toEqual([]);
      expect(updates).toEqual([]);

      transaction.commit();

      expect(releases).toHaveLength(2);

      for (const observed of releases) {
        expect(observed[0]).toBe(previous);
        expect(observed[1]).toBe(previous);
      }

      expect(updates).toHaveLength(2);

      for (const observed of updates) {
        expect(observed[0]).toBe(next);
        expect(observed[1]).toBe(next);
      }

      expect(second.version).toBeGreaterThan(before);
      expect(second.loaded).toBe(loaded);
      expect(second.ready).toBe(true);
      expect([second.scaleMode, second.wrapMode, second.flipY, second.generateMipMap, second.premultiplyAlpha]).toEqual([
        ScaleModes.Nearest,
        WrapModes.Repeat,
        true,
        false,
        false,
      ]);
      expect([previous.closes, next.closes]).toEqual([0, 0]);

      transaction.dispose();
      transaction.dispose();

      expect([previous.closes, next.closes]).toEqual([1, 0]);
      expect([first.destroyed, second.destroyed]).toEqual([false, false]);

      factory.dispose(first);
      factory.dispose(second);

      expect([previous.closes, next.closes]).toEqual([1, 1]);
    } finally {
      factory.dispose(first);
      factory.dispose(candidate);
      first.destroy();
      second.destroy();
      candidate.destroy();
      factory.destroy();
    }
  });

  test('an incompatible later handle rejects preparation before any live payload changes', () => {
    const factory = new TextureFactory();
    const first = pixels();
    const second = new Texture(null, { alphaMode: 'straight' })._copyPayloadFrom(first);
    const candidate = pixels('premultiplied');
    const previous = first.pixels;
    const versions = [first.version, second.version];

    try {
      expect(() => factory.reload.prepare([first, second], candidate)).toThrow(/alpha-mode/);
      expect(first.pixels).toBe(previous);
      expect(second.pixels?.levels).toEqual(previous?.levels);
      expect([first.alphaMode, second.alphaMode]).toEqual(['straight', 'straight']);
      expect([first.version, second.version]).toEqual(versions);
    } finally {
      first.destroy();
      second.destroy();
      candidate.destroy();
      factory.destroy();
    }
  });

  test.each(['release', 'update'] as const)('a throwing %s listener leaves every old bitmap usable after rollback', async event => {
    const factory = new TextureFactory();
    const first = await factory.create(pngHeader, factoryContext());
    const second = new Texture()._copyPayloadFrom(first);
    const candidate = await factory.create(pngHeader, factoryContext());
    const previous = first.source as unknown as DecodedBitmap;
    const next = candidate.source as unknown as DecodedBitmap;
    const failure = new Error(`${event} listener failed`);

    const fail = (): never => {
      throw failure;
    };

    const observed: TextureSource[][] = [];

    first._addUpdateListener(() => {
      observed.push([first.source, second.source]);
    });

    if (event === 'release') {
      second.addReleaseListener(fail);
    } else {
      second._addUpdateListener(fail);
    }

    try {
      const transaction = factory.reload.prepare([first, second], candidate);

      expect(() => transaction.commit()).toThrow(failure);

      // Rollback must restore every payload even when the same observer also
      // throws while cleanup announces the restoration.
      try {
        transaction.rollback();
      } catch (error) {
        expect(error).toBe(failure);
      }

      transaction.dispose();

      expect(first.source).toBe(previous);
      expect(second.source).toBe(previous);
      expect([first.ready, second.ready, first.destroyed, second.destroyed]).toEqual([true, true, false, false]);
      expect([previous.closes, next.closes]).toEqual([0, 1]);

      if (event === 'update') {
        expect(observed).toHaveLength(2);
        expect(observed[0]?.[0]).toBe(next);
        expect(observed[0]?.[1]).toBe(next);
        expect(observed[1]?.[0]).toBe(previous);
        expect(observed[1]?.[1]).toBe(previous);
      }
    } finally {
      second.removeReleaseListener(fail);
      second._removeUpdateListener(fail);
      factory.dispose(first);
      factory.dispose(candidate);
      first.destroy();
      second.destroy();
      candidate.destroy();
      factory.destroy();
    }
  });

  test('rollback before commit discards only the candidate', async () => {
    const factory = new TextureFactory();
    const current = await factory.create(pngHeader, factoryContext());
    const candidate = await factory.create(pngHeader, factoryContext());
    const previous = current.source as unknown as DecodedBitmap;
    const next = candidate.source as unknown as DecodedBitmap;

    try {
      const transaction = factory.reload.prepare([current], candidate);

      transaction.rollback();
      transaction.dispose();

      expect(current.source).toBe(previous);
      expect([previous.closes, next.closes]).toEqual([0, 1]);
    } finally {
      factory.dispose(current);
      factory.dispose(candidate);
      current.destroy();
      candidate.destroy();
      factory.destroy();
    }
  });

  test('a throwing release observer does not prevent later native cleanup listeners', () => {
    const factory = new TextureFactory();
    const current = pixels();
    const candidate = pixels();
    const failure = new Error('release observer failed');
    let released = false;

    current.addReleaseListener(() => {
      throw failure;
    });
    current.addReleaseListener(() => {
      released = true;
    });

    try {
      const transaction = factory.reload.prepare([current], candidate);

      expect(() => transaction.commit()).toThrow(failure);
      transaction.rollback();
      transaction.dispose();
      expect(released).toBe(true);
    } finally {
      current.destroy();
      candidate.destroy();
      factory.destroy();
    }
  });

  test('a throwing update observer still notifies later consumers on the same handle during commit and rollback', () => {
    const factory = new TextureFactory();
    const current = pixels();
    const candidate = pixels();
    const previous = current.pixels;
    const failure = new Error('update observer failed');
    const observed: Array<Texture['pixels']> = [];

    current._addUpdateListener(() => {
      throw failure;
    });
    current._addUpdateListener(texture => {
      observed.push(texture.pixels);
    });

    try {
      const transaction = factory.reload.prepare([current], candidate);

      expect(() => transaction.commit()).toThrow(failure);
      expect.soft(observed).toHaveLength(1);
      expect.soft(observed[0]).toBe(candidate.pixels);

      expect(() => transaction.rollback()).toThrow(failure);
      transaction.dispose();

      expect(current.pixels).toBe(previous);
      expect(observed).toHaveLength(2);
      expect(observed[1]).toBe(previous);
    } finally {
      current.destroy();
      candidate.destroy();
      factory.destroy();
    }
  });

  test('a compatible compressed payload replaces raw pixels and rolls back their exact interpretation', () => {
    const factory = new TextureFactory();
    const current = pixels();
    const previous = current.pixels;
    const candidate = new CompressedTexture({
      format: CompressedTextureFormat.Bc1RgbaUnormSrgb,
      levels: [{ width: 4, height: 4, data: new Uint8Array(8) }],
      alphaMode: 'straight',
    });

    try {
      const transaction = factory.reload.prepare([current], candidate);

      transaction.commit();
      expect(current.compressed).toBe(candidate.compressed);
      expect(current.pixels).toBeNull();
      const committedVersion = current.version;

      transaction.rollback();
      transaction.dispose();

      expect(current.pixels).toBe(previous);
      expect(current.compressed).toBeNull();
      expect(current.version).toBeGreaterThan(committedVersion);
      expect([current.colorSpace, current.alphaMode]).toEqual(['srgb', 'straight']);
    } finally {
      current.destroy();
      candidate.destroy();
      factory.destroy();
    }
  });

  test.each([
    ['dimensions', /dimensions/],
    ['empty', /empty/],
    ['destroyed', /destroyed/],
    ['frames', /frame/],
  ] as const)('rejects a candidate with unsupported %s', (invalid, message) => {
    const factory = new TextureFactory();
    const current = pixels();
    const candidate = invalid === 'empty' ? new Texture() : pixels();
    const previous = current.pixels;
    const version = current.version;

    if (invalid === 'dimensions') {
      candidate.setSize(8, 4);
    } else if (invalid === 'destroyed') {
      candidate.destroy();
    } else if (invalid === 'frames') {
      const image = document.createElement('canvas');

      image.width = 4;
      image.height = 4;
      candidate._attachFrameSource({ image, width: 4, height: 4, revision: 0, destroy: () => undefined });
    }

    try {
      expect(() => factory.reload.prepare([current], candidate)).toThrow(message);
      expect(current.pixels).toBe(previous);
      expect(current.version).toBe(version);
    } finally {
      current.destroy();
      candidate.destroy();
      factory.destroy();
    }
  });
});
