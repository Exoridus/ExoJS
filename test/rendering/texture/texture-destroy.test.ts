import { Signal } from '#core/Signal';
import { RenderTarget } from '#rendering/RenderTarget';
import { DataTexture } from '#rendering/texture/DataTexture';
import type { FrameSource } from '#rendering/texture/FrameSource';
import { RenderTexture } from '#rendering/texture/RenderTexture';
import { Texture } from '#rendering/texture/Texture';
import { TextureFormat } from '#rendering/types';

describe('resource destruction ordering', () => {
  test.each([
    ['Texture', () => new Texture(null)],
    ['RenderTarget', () => new RenderTarget(8, 8)],
    ['RenderTexture', () => new RenderTexture(8, 8)],
  ] as const)('%s stays usable while destroy listeners finish queued work', (_name, create) => {
    const resource = create();
    const listener = vi.fn(() => {
      expect(resource.destroyed).toBe(false);
      resource.destroy();
      expect(resource.destroyed).toBe(false);
    });

    resource.addDestroyListener(listener);
    resource.destroy();
    resource.destroy();

    expect(resource.destroyed).toBe(true);
    expect(listener).toHaveBeenCalledTimes(1);
  });

  test('recursive RenderTexture destruction preserves the source until listeners finish', () => {
    const texture = new RenderTexture(8, 8);
    const source = new DataView(new ArrayBuffer(8 * 8 * 4));

    texture.setSource(source);
    texture.addDestroyListener(() => {
      texture.destroy();
      expect(texture.source).toBe(source);
    });
    texture.destroy();

    expect(texture.source).toBeNull();
  });

  test.each([
    ['Texture', () => new Texture(null)],
    ['RenderTarget', () => new RenderTarget(8, 8)],
    ['RenderTexture', () => new RenderTexture(8, 8)],
  ] as const)('%s propagates listener errors without repeating destruction', (_name, create) => {
    const resource = create();
    const error = new Error('listener failed');
    const listener = vi.fn(() => {
      throw error;
    });

    resource.addDestroyListener(listener);
    const releaseOtherOwner = vi.fn(() => {
      expect(resource.destroyed).toBe(false);

      throw new Error('later owner failed');
    });
    const lastOwner = vi.fn();
    resource.addDestroyListener(releaseOtherOwner);
    resource.addDestroyListener(lastOwner);

    expect(() => resource.destroy()).toThrow(error);
    expect(resource.destroyed).toBe(true);
    expect(() => resource.destroy()).not.toThrow();
    expect(listener).toHaveBeenCalledTimes(1);
    expect(releaseOtherOwner).toHaveBeenCalledTimes(1);
    expect(lastOwner).toHaveBeenCalledTimes(1);
  });

  test.each([
    ['image texture', () => new Texture(document.createElement('canvas'))],
    ['numeric texture', () => new DataTexture({ width: 1, height: 1, format: TextureFormat.Rgba32F })],
    [
      'pixel texture',
      () =>
        Texture.fromPixels({
          levels: [{ width: 1, height: 1, data: new Uint8Array([255, 255, 255, 255]) }],
          colorSpace: 'srgb',
          alphaMode: 'straight',
        }),
    ],
  ] as const)('%s releases later GPU owners after an earlier destroy observer throws', (_name, create) => {
    const texture = create();
    const source = texture.source;
    const pixels = texture.pixels;
    const first = new Error('early observer');
    const order: string[] = [];
    const release = vi.fn(() => {
      order.push('GPU owner');
      expect(texture.destroyed).toBe(false);
      expect(texture.source).toBe(source);
      expect(texture.pixels).toBe(pixels);
      texture.destroy();
      expect(texture.destroyed).toBe(false);
    });
    texture.addDestroyListener(() => {
      order.push('early observer');

      throw first;
    });
    texture.addDestroyListener(release);
    texture.addDestroyListener(() => {
      order.push('late observer');

      throw new Error('late observer');
    });

    expect(() => texture.destroy()).toThrow(first);
    expect(order).toEqual(['early observer', 'GPU owner', 'late observer']);
    expect(texture.destroyed).toBe(true);
    expect(texture.source).toBeNull();
    expect(texture.pixels).toBeNull();
    expect(texture.compressed).toBeNull();
    expect(() => texture.destroy()).not.toThrow();
    expect(release).toHaveBeenCalledTimes(1);
  });

  test.each([false, true])(
    'a throwing owned frame source releases texture payloads and preserves the first error (listener failure: %s)',
    listenerFails => {
      const providerError = new Error('frame provider');
      const observerError = new Error('texture observer');
      const image = document.createElement('canvas');
      const source: FrameSource & { onFrame: Signal } = {
        image,
        width: image.width,
        height: image.height,
        revision: 0,
        onFrame: new Signal(),
        destroy: vi.fn(() => {
          throw providerError;
        }),
      };
      const texture = new Texture()._attachFrameSource(source, true);
      const release = vi.fn();

      if (listenerFails) {
        texture.addDestroyListener(() => {
          throw observerError;
        });
      }

      texture.addDestroyListener(release);
      expect(texture.source).toBe(image);
      expect(() => texture.destroy()).toThrow(listenerFails ? observerError : providerError);
      expect(release).toHaveBeenCalledTimes(1);
      expect(source.destroy).toHaveBeenCalledTimes(1);
      expect(texture.destroyed).toBe(true);
      expect(texture._getFrameSource()).toBeNull();
      expect(texture.source).toBeNull();
      expect(() => texture.destroy()).not.toThrow();
      expect(source.destroy).toHaveBeenCalledTimes(1);
      source.onFrame.destroy();
    },
  );
});
