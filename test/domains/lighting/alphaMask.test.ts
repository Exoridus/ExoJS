import { Rectangle } from '@codexo/exojs/math';
import { Geometry, RenderBackendType, type RenderBatch, RenderTexture, Sprite, Texture } from '@codexo/exojs/rendering';
import { expect, test } from 'vitest';

import { alphaMaskFlipY, releaseUnusedAlphaMaskBatches, writeAlphaMask } from '../../../src/lighting/2d/backends/alphaMask';

test.each([
  ['texture', RenderBackendType.WebGl2, false, [0.125, 0.5]],
  ['texture', RenderBackendType.WebGl2, true, [0.5, 0.125]],
  ['texture', RenderBackendType.WebGpu, false, [0.125, 0.5]],
  ['texture', RenderBackendType.WebGpu, true, [0.5, 0.125]],
  ['target', RenderBackendType.WebGl2, false, [0.125, 0.5]],
  ['target', RenderBackendType.WebGl2, true, [0.5, 0.125]],
  ['target', RenderBackendType.WebGpu, false, [0.125, 0.5]],
  ['target', RenderBackendType.WebGpu, true, [0.125, 0.5]],
] as const)('native cropped-alpha Y coordinates for %s on %s with flipY=%s', (source, backend, flipped, expected) => {
  const texture =
    source === 'target'
      ? new RenderTexture(8, 8)
      : Texture.fromPixels({
          colorSpace: 'srgb',
          alphaMode: 'straight',
          levels: [{ width: 8, height: 8, data: new Uint8Array(8 * 8 * 4) }],
        });
  const frame = new Rectangle(2, 1, 4, 3);

  texture.flipY = flipped;

  try {
    const reverse = alphaMaskFlipY(texture, backend);

    expect([(reverse ? frame.bottom : frame.top) / texture.height, (reverse ? frame.top : frame.bottom) / texture.height]).toEqual(
      expected,
    );
  } finally {
    texture.destroy();
  }
});

test('GPU alpha batches omit hidden casters and release their own resources without destroying borrowed textures', () => {
  const texture = new RenderTexture(8, 8);
  const sprite = new Sprite(texture);
  const batches = new Map<Texture | RenderTexture, RenderBatch>();
  const geometry = new Geometry({
    attributes: [{ name: 'a_position', size: 2, type: 'f32', normalized: false, offset: 0 }],
    stride: 8,
    vertexData: new Float32Array([0, 0, 1, 0, 0, 1]),
    indices: new Uint16Array([0, 1, 2]),
  });

  try {
    sprite.visible = false;
    writeAlphaMask(batches, geometry, sprite, 0.6);
    expect(batches.size).toBe(0);

    sprite.visible = true;
    writeAlphaMask(batches, geometry, sprite, 0.6);
    expect(batches.size).toBe(1);

    for (const batch of batches.values()) {
      batch.clear();
    }

    sprite.visible = false;
    writeAlphaMask(batches, geometry, sprite, 0.6);
    releaseUnusedAlphaMaskBatches(batches);

    expect(batches.size).toBe(0);
    expect(texture.destroyed).toBe(false);
  } finally {
    for (const batch of batches.values()) {
      batch.material?.destroy();
      batch.destroy();
    }

    sprite.destroy();
    texture.destroy();
    geometry.destroy();
  }
});
