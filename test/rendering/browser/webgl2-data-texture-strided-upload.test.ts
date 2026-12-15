import { afterAll, beforeAll, describe, expect, test } from 'vitest';

import type { WebGl2Backend } from '#rendering/webgl2/WebGl2Backend';

import { createWebGl2TestBackend } from './_backendSetup';
import {
  createStridedTextureFixture,
  stridedTextureFormats,
  stridedTextureHeight,
  stridedTextureUpdates,
  stridedTextureWidth,
} from './data-texture-strided-fixture';

describe('WebGL2 strided DataTexture uploads with offscreen readback', () => {
  let backend: WebGl2Backend;

  beforeAll(async () => {
    backend = await createWebGl2TestBackend(16);
  });

  afterAll(() => {
    backend?.destroy();
  });

  const renderPixels = async (fixture: ReturnType<typeof createStridedTextureFixture>): Promise<Uint8ClampedArray> => {
    const gl = backend.context;

    expect(gl.isContextLost()).toBe(false);
    backend.setRenderTarget(fixture.target);
    fixture.filter.apply(backend, fixture.input, fixture.target);
    backend.flush();

    const pixels = await backend.readPixels(fixture.target, 0, 0, stridedTextureWidth, stridedTextureHeight);

    expect(gl.getError()).toBe(gl.NO_ERROR);
    expect(gl.getParameter(gl.UNPACK_ROW_LENGTH)).toBe(0);
    expect(gl.getParameter(gl.UNPACK_ALIGNMENT)).toBe(4);

    return pixels;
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
