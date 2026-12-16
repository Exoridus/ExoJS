import { afterAll, beforeAll, describe, expect, test } from 'vitest';

import type { WebGpuBackend } from '#rendering/webgpu/WebGpuBackend';

import { createWebGpuTestBackend } from './_backendSetup';
import {
  createStridedTextureFixture,
  stridedTextureFormats,
  stridedTextureHeight,
  stridedTextureUpdates,
  stridedTextureWidth,
} from './data-texture-strided-fixture';

describe('WebGPU strided DataTexture uploads with offscreen readback', () => {
  let backend: WebGpuBackend;
  let deviceLoss: GPUDeviceLostInfo | null = null;

  beforeAll(async () => {
    backend = await createWebGpuTestBackend(16);
    void backend.device.lost.then(info => {
      deviceLoss = info;
    });
  });

  afterAll(() => {
    try {
      expect(deviceLoss?.message ?? null).toBeNull();
    } finally {
      backend?.destroy();
    }
  });

  const renderPixels = async (fixture: ReturnType<typeof createStridedTextureFixture>): Promise<Uint8ClampedArray> => {
    const device = backend.device;

    device.pushErrorScope('validation');

    try {
      backend.setRenderTarget(fixture.target);
      fixture.filter.apply(backend, fixture.input, fixture.target);
      backend.flush();

      const pixels = await backend.readPixels(fixture.target, 0, 0, stridedTextureWidth, stridedTextureHeight);

      await device.queue.onSubmittedWorkDone();
      expect(deviceLoss?.message ?? null).toBeNull();

      return pixels;
    } finally {
      // Validation, readback and device-loss errors remain failures. No helper
      // that converts an acquired-device error into a skipped case is used.
      expect((await device.popErrorScope())?.message ?? null).toBeNull();
    }
  };

  test.each(stridedTextureFormats)('%s preserves exact pixels through strided and contiguous updates', async format => {
    const fixture = createStridedTextureFixture(format);

    try {
      expect(fixture.texture.buffer.byteOffset).toBeGreaterThan(0);
      expect(await renderPixels(fixture), `${format}: initial full upload`).toEqual(fixture.expectedPixels());

      for (let index = 0; index < stridedTextureUpdates.length; index++) {
        const update = stridedTextureUpdates[index]!;

        fixture.update(update, index + 1);

        try {
          expect(await renderPixels(fixture), `${format}: ${update.name}`).toEqual(fixture.expectedPixels());
        } finally {
          fixture.restoreUncommitted();
        }
      }

      expect(await renderPixels(fixture), `${format}: unchanged frame`).toEqual(fixture.expectedPixels());
    } finally {
      backend.setRenderTarget(null);
      fixture.destroy();
    }
  });
});
