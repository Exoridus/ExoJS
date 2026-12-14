/** Source-layout and reuse regressions for partial DataTexture uploads. */
import { runInNewContext } from 'node:vm';

import { DataTexture } from '#rendering/texture/DataTexture';
import type { Texture } from '#rendering/texture/Texture';
import { TextureFormat } from '#rendering/types';
import type { WebGpuBackend } from '#rendering/webgpu/WebGpuBackend';

import { createMockBackend, createMockWebGpuEnvironment } from './webgpuMockEnvironment';

const syncTexture = (backend: WebGpuBackend, texture: Texture): void => {
  (backend as unknown as { _syncTexture(target: Texture): unknown })._syncTexture(texture);
};

/** Interpret the API layout independently of the source's physical packing. */
const uploadedBytes = (call: Parameters<GPUQueue['writeTexture']>, bytesPerPixel: number): Uint8Array => {
  const [, input, layout, extent] = call;
  const data = input as ArrayBufferView;
  const size = extent as { width: number; height: number };
  const bytes = new Uint8Array(data.buffer, data.byteOffset, data.byteLength);
  const result = new Uint8Array(size.width * size.height * bytesPerPixel);

  for (let row = 0; row < size.height; row++) {
    const start = (layout.offset ?? 0) + row * layout.bytesPerRow!;

    result.set(bytes.subarray(start, start + size.width * bytesPerPixel), row * size.width * bytesPerPixel);
  }

  return result;
};

const regions: ReadonlyArray<readonly [number, number, number, number]> = [
  [2, 1, 7, 5],
  [3, 2, 2, 2],
  [4, 3, 1, 1],
  [1, 5, 5, 1],
  [0, 3, 13, 2],
  [0, 6, 13, 2],
  [8, 6, 5, 3],
  [8, 6, 5, 3],
];

describe('WebGPU partial DataTexture source layout', () => {
  test.each([TextureFormat.R8, TextureFormat.Rgba8, TextureFormat.R32F, TextureFormat.Rgba32F] as const)(
    '%s preserves inset, single-row, moving, repeated, growing and shrinking offset regions',
    async format => {
      const environment = createMockWebGpuEnvironment();
      const backend = await createMockBackend(environment);
      const channels = format === TextureFormat.R8 || format === TextureFormat.R32F ? 1 : 4;
      const floating = format === TextureFormat.R32F || format === TextureFormat.Rgba32F;
      const data = floating ? new Float32Array(13 * 9 * channels + 4).subarray(4) : new Uint8Array(13 * 9 * channels + 4).subarray(4);
      const texture = new DataTexture({ width: 13, height: 9, format, data });
      const writes = vi.spyOn(backend.device.queue, 'writeTexture');

      try {
        syncTexture(backend, texture);
        writes.mockClear();

        for (const [x, y, width, height] of regions) {
          for (let index = 0; index < data.length; index++) {
            data[index] = floating ? index / 4 - y : (index + y) % 256;
          }

          texture.commitRect(x, y, width, height);
          syncTexture(backend, texture);
          const call = writes.mock.calls.at(-1)!;
          const expected = new Uint8Array(width * height * channels * data.BYTES_PER_ELEMENT);
          const sourceBytes = new Uint8Array(data.buffer, data.byteOffset, data.byteLength);
          const bpp = channels * data.BYTES_PER_ELEMENT;

          for (let row = 0; row < height; row++) {
            for (let byte = 0; byte < width * bpp; byte++) {
              expected[row * width * bpp + byte] = sourceBytes[((y + row) * 13 + x) * bpp + byte]!;
            }
          }

          expect(call[1]).toBe(data);
          expect(call[0].origin).toEqual({ x, y });
          expect(call[3]).toEqual({ width, height });
          expect(uploadedBytes(call, bpp)).toEqual(expected);
        }

        expect(writes).toHaveBeenCalledTimes(regions.length);
        expect(new Set(writes.mock.calls.map(call => call[1])).size).toBe(1);
      } finally {
        texture.destroy();
        backend.destroy();
        environment.restore();
      }
    },
  );

  test.each([TextureFormat.R32F, TextureFormat.Rgba32F] as const)('reads foreign-realm %s without conversion', async format => {
    const environment = createMockWebGpuEnvironment();
    const backend = await createMockBackend(environment);
    const channels = format === TextureFormat.R32F ? 1 : 4;
    const data = runInNewContext('new Float32Array(40 * 4 * CHANNELS + 4).subarray(4)', { CHANNELS: channels }) as Float32Array;
    const texture = new DataTexture({ width: 40, height: 4, format, data });
    const writes = vi.spyOn(backend.device.queue, 'writeTexture');

    try {
      for (let index = 0; index < data.length; index++) {
        data[index] = index / 4 - 20;
      }

      expect(data).not.toBeInstanceOf(Float32Array);
      syncTexture(backend, texture);
      texture.commitRect(1, 1, 20, 2);
      syncTexture(backend, texture);
      const call = writes.mock.calls.at(-1)!;
      const bytes = uploadedBytes(call, channels * 4);

      expect(call[1]).toBe(data);
      expect(Array.from(new Float32Array(bytes.buffer))).toEqual([
        ...data.subarray(41 * channels, 61 * channels),
        ...data.subarray(81 * channels, 101 * channels),
      ]);
    } finally {
      texture.destroy();
      backend.destroy();
      environment.restore();
    }
  });

  test('alternating textures use their own sources; unchanged binds issue no upload', async () => {
    const environment = createMockWebGpuEnvironment();
    const backend = await createMockBackend(environment);
    const first = new DataTexture({ width: 32, height: 32, format: TextureFormat.Rgba32F });
    const second = new DataTexture({ width: 32, height: 32, format: TextureFormat.Rgba32F });
    const writes = vi.spyOn(backend.device.queue, 'writeTexture');

    try {
      syncTexture(backend, first);
      syncTexture(backend, second);
      writes.mockClear();

      for (let row = 0; row < 4; row++) {
        first.commitRect(2, row, 8, 2);
        syncTexture(backend, first);
        second.commitRect(4, row, 4, 1);
        syncTexture(backend, second);
        syncTexture(backend, first);
        syncTexture(backend, second);
      }

      expect(writes).toHaveBeenCalledTimes(8);

      for (let index = 0; index < 8; index++) {
        expect(writes.mock.calls[index]![1]).toBe(index % 2 === 0 ? first.buffer : second.buffer);
      }
    } finally {
      first.destroy();
      second.destroy();
      backend.destroy();
      environment.restore();
    }
  });
});
