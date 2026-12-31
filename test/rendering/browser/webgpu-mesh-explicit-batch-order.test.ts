import { Color } from '@codexo/exojs';
import { Matrix } from '@codexo/exojs/math';
import { Geometry, Mesh, RenderBatch, RenderTexture } from '@codexo/exojs/rendering';
import type { WebGpuBackend } from '@codexo/exojs/rendering/sdk';
import { expect, test } from 'vitest';

import { createContactHost } from './_lightmapContact';

/** Ordinary queued meshes and explicit batches share one native renderer. */
test('preserves painter order across queued meshes and immediate batches without a renderer switch', async () => {
  const host = await createContactHost('webgpu', 64);
  const backend = host.context.backend as WebGpuBackend;
  const target = new RenderTexture(64, 64);
  const geometry = new Geometry({
    attributes: [{ name: 'a_position', size: 2, type: 'f32', normalized: false, offset: 0 }],
    vertexData: new Float32Array([0, 0, 1, 0, 1, 1, 0, 1]),
    indices: new Uint16Array([0, 1, 2, 0, 2, 3]),
    stride: 8,
    usage: 'static',
  });
  const background = new Mesh({ vertices: new Float32Array([0, 0, 64, 0, 64, 64, 0, 0, 64, 64, 0, 64]) });
  const stripe = new Mesh({ vertices: new Float32Array([0, 40, 64, 40, 64, 64, 0, 40, 64, 64, 0, 64]) });
  background.setTint(Color.red);
  stripe.setTint(Color.blue);
  const first = new RenderBatch(geometry);
  const second = new RenderBatch(geometry);
  const transform = new Matrix();
  first.add(transform.set(32, 0, 0, 0, 64, 0), new Color(0, 255, 0));
  second.add(transform.set(32, 0, 16, 0, 32, 16), new Color(255, 255, 0));
  const view = host.context.screenView;

  try {
    // Warm streams before the asserted frame so growth cannot hide ordering or
    // retroactive transform/uniform reuse behind an incidental pass boundary.
    for (let frame = 0; frame < 3; frame++) {
      backend.device.pushErrorScope('validation');
      backend.setRenderTarget(target);
      backend.clear(Color.black);
      host.context.render(background, { view });
      host.context.drawBatch(first, { view });
      host.context.render(stripe, { view });
      host.context.drawBatch(second, { view });
      backend.flush();
      await backend.device.queue.onSubmittedWorkDone();
      expect((await backend.device.popErrorScope())?.message ?? null).toBeNull();
    }

    const pixels = await backend.readPixels(target, 0, 0, 64, 64);
    const pixel = (x: number, y: number) => Array.from(pixels.slice((y * 64 + x) * 4, (y * 64 + x) * 4 + 4));
    expect(pixel(8, 8)).toEqual([0, 255, 0, 255]);
    expect(pixel(40, 8)).toEqual([255, 0, 0, 255]);
    expect(pixel(8, 56)).toEqual([0, 0, 255, 255]);
    expect(pixel(24, 24)).toEqual([255, 255, 0, 255]);
    expect(pixel(24, 44)).toEqual([255, 255, 0, 255]);
    expect(pixel(56, 56)).toEqual([0, 0, 255, 255]);
  } finally {
    first.destroy();
    second.destroy();
    transform.destroy();
    background.destroy();
    stripe.destroy();
    geometry.destroy();
    target.destroy();
    host.destroy();
  }
});
