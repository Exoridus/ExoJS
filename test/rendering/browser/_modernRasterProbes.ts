import { expect, test } from 'vitest';

import { Loader } from '#assets/Loader';
import { ImageAssetType, textureType } from '#assets/types/image';
import { Color } from '#core/Color';
import { RenderTexture } from '#rendering/texture/RenderTexture';
import { ScaleModes, TextureFormat } from '#rendering/types';

import { drawInto, expectBytes, type OpenColorProbeHarness, spriteScene, srgbDecode } from './color-probe-fixtures';

const fixtures = import.meta.glob('../../fixtures/modern-images/*', { query: '?url', import: 'default', eager: true }) as Record<
  string,
  string
>;

const imageApis = async (blob: Blob) => {
  const [bitmap, element] = await Promise.all([
    createImageBitmap(blob).then(
      image => {
        image.close();

        return true;
      },
      () => false,
    ),
    (async () => {
      const url = URL.createObjectURL(blob);
      const image = new Image();
      image.src = url;

      try {
        await image.decode();

        return true;
      } catch {
        return false;
      } finally {
        URL.revokeObjectURL(url);
      }
    })(),
  ]);
  const api = (globalThis as { ImageDecoder?: { isTypeSupported(mimeType: string): Promise<boolean> } }).ImageDecoder;

  return { bitmap, element, imageDecoder: (await api?.isTypeSupported(blob.type)) ?? false };
};

export const defineModernRasterProbes = (backend: string, open: OpenColorProbeHarness): void => {
  test(`${backend}: JPEG XL worker uses its native decoder or reports unsupported input`, async () => {
    const url = fixtures['../../fixtures/modern-images/color-lossy.jxl']!;
    const bytes = await (await fetch(url)).arrayBuffer();
    const worker = new Worker(new URL('./modernRaster.worker.ts', import.meta.url), { type: 'module' });

    try {
      const result = await new Promise<{ width?: number; supported?: false }>((resolve, reject) => {
        worker.addEventListener('message', event => resolve(event.data), { once: true });
        worker.addEventListener('error', event => reject(new Error(event.message)), { once: true });
        worker.postMessage(bytes, [bytes]);
      });

      if (result.width !== undefined) {
        expect(result.width).toBe(4);
      } else {
        expect(result.supported).toBe(false);
      }

      console.info(JSON.stringify({ backend, worker: result }));
    } finally {
      worker.terminate();
    }
  });

  test.each([
    ['color.png', 'image/png', 255, 0],
    ['color.jpg', 'image/jpeg', 255, 3],
    ['color.webp', 'image/webp', 255, 0],
    ['color.avif', 'image/avif', 255, 8],
    ['color-lossy.jxl', 'image/jxl', 255, 9],
    ['alpha-lossless.jxl', 'image/jxl', 128, 3],
  ] as const)(`${backend} loads and retires %s where a native decoder exists`, async (name, mimeType, alpha, tolerance) => {
    const url = new URL(fixtures[`../../fixtures/modern-images/${name}`]!, location.href).href;
    const bytes = await (await fetch(url)).arrayBuffer();
    const apis = await imageApis(new Blob([bytes], { type: mimeType }));
    console.info(JSON.stringify({ backend, name, bytes: bytes.byteLength, apis, userAgent: navigator.userAgent }));
    const loader = new Loader();
    const scope = loader.createScope();

    try {
      if (!apis.bitmap && !apis.element && (mimeType === 'image/jxl' || mimeType === 'image/avif')) {
        await expect(scope.load({ type: textureType, source: bytes })).rejects.toThrow(
          mimeType === 'image/jxl' ? 'JPEG XL decoding failed' : 'Failed to load',
        );

        return;
      }

      const h = await open(4);
      const target = new RenderTexture(1, 1, { format: TextureFormat.Rgba8 });

      try {
        const start = performance.now();
        const texture = await scope.load({ type: textureType, source: bytes, textureOptions: { generateMipMap: true } });
        const decodeMs = performance.now() - start;
        expect(texture.colorSpace).toBe('srgb');
        expect(texture.compressed).toBeNull();
        texture.setScaleMode(ScaleModes.LinearMipmapLinear);
        const drawStart = performance.now();
        await h.checked(async () => {
          drawInto(h.backend, target, spriteScene(texture, 1, 1), Color.transparentBlack);
          const rgb = [128, 64, 32].map(channel => Math.round(srgbDecode(channel / 255) * alpha));
          expectBytes(await h.backend.readPixels(target, 0, 0, 1, 1), [...rgb, alpha], tolerance);
        });
        const uploadDrawReadMs = performance.now() - drawStart;

        if (mimeType === 'image/jxl') {
          expect(await scope.load({ type: ImageAssetType, source: url })).toBeDefined();
          const descriptor = { type: textureType, source: url };
          const urlTexture = await scope.load(descriptor);
          await scope.reload(descriptor);
          expect(await scope.load(descriptor)).toBe(urlTexture);
          const signatureLength = new Uint8Array(bytes)[0] === 255 ? 2 : 12;
          await expect(scope.load({ type: textureType, source: bytes.slice(0, signatureLength) })).rejects.toThrow(
            'JPEG XL decoding failed',
          );
        }

        const liveBytes = h.backend.stats.gpuMemoryBytes;
        scope.destroy();
        expect(texture.width).toBe(0);
        expect(h.backend.stats.gpuMemoryBytes).toBeLessThan(liveBytes);
        expect(loader.inspect()).toHaveLength(0);
        console.info(
          JSON.stringify({ backend, name, decodeMs, uploadDrawReadMs, liveBytes, retiredBytes: h.backend.stats.gpuMemoryBytes }),
        );
      } finally {
        target.destroy();
        h.destroy();
      }
    } finally {
      loader.destroy();
    }
  });
};
