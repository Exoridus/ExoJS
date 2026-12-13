import { Color } from '#core/Color';
import { Sprite } from '#rendering/sprite/Sprite';
import { RenderTexture } from '#rendering/texture/RenderTexture';
import { Texture } from '#rendering/texture/Texture';

import { createWebGl2TestBackend } from './_backendSetup';
import {
  qualifyDepthClear,
  qualifyMultisampleDepth,
  qualifyMultiTargetMultisampleDepth,
  qualifyRenderTextureSources,
} from './_nativeRendererContracts';

describe('WebGL2 native renderer SDK contracts', () => {
  test('render texture DataView sources upload in each supported color storage format', async () => {
    const backend = await createWebGl2TestBackend(16);

    try {
      await qualifyRenderTextureSources(backend);
    } finally {
      backend.destroy();
    }
  });

  test('clear-only and ordinary passes initialize depth, including sampled target reuse', async () => {
    const backend = await createWebGl2TestBackend(16);

    try {
      await qualifyDepthClear(backend);
      expect(backend.context.getError()).toBe(backend.context.NO_ERROR);
    } finally {
      backend.destroy();
    }
  });

  test('attachment-only depth tests correctly with changing multisample counts', async () => {
    const backend = await createWebGl2TestBackend(16);

    try {
      await qualifyMultisampleDepth(backend);
      expect(backend.context.getError()).toBe(backend.context.NO_ERROR);
    } finally {
      backend.destroy();
    }
  });

  test('multi-attachment targets keep owned depth single-sample', async () => {
    const backend = await createWebGl2TestBackend(16);

    try {
      await qualifyMultiTargetMultisampleDepth(backend);
      expect(backend.context.getError()).toBe(backend.context.NO_ERROR);
    } finally {
      backend.destroy();
    }
  });

  test('native binding and raster mutations cannot corrupt the next engine draw', async () => {
    const backend = await createWebGl2TestBackend(16);
    const target = new RenderTexture(16, 16, { depth: 'attachment' });
    const sprite = new Sprite(Texture.white);

    sprite.width = 16;
    sprite.height = 16;
    sprite.tint = Color.red;
    const gl = backend.context;
    const rawSampler = gl.createSampler();
    const rawTexture = gl.createTexture();

    try {
      backend.setRenderTarget(target).clear(Color.black);
      sprite.render(backend);
      backend.flushPending();
      expect(() =>
        backend.withNativeState(context => {
          context.bindFramebuffer(context.FRAMEBUFFER, null);
          context.viewport(0, 0, 1, 1);
          context.activeTexture(context.TEXTURE0 + 1);
          context.bindTexture(context.TEXTURE_2D, rawTexture);
          context.bindSampler(0, rawSampler);
          context.colorMask(false, false, false, false);
          context.depthMask(true);
          context.enable(context.DEPTH_TEST);
          context.depthFunc(context.NEVER);
          context.enable(context.SCISSOR_TEST);
          context.scissor(0, 0, 0, 0);
          context.frontFace(context.CW);
          context.enable(context.CULL_FACE);
          context.enable(context.RASTERIZER_DISCARD);

          throw new Error('test native failure');
        }, 2),
      ).toThrow('test native failure');

      sprite.tint = Color.blue;
      sprite.render(backend);
      const pixels = await backend.readPixels(target, 0, 0, 16, 16);

      expect(Array.from(pixels.subarray((8 * 16 + 8) * 4, (8 * 16 + 8) * 4 + 4))).toEqual([0, 0, 255, 255]);
      expect(gl.getError()).toBe(gl.NO_ERROR);
    } finally {
      gl.deleteTexture(rawTexture);
      gl.deleteSampler(rawSampler);
      sprite.destroy();
      target.destroy();
      backend.destroy();
    }
  });
});
