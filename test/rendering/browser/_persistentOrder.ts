import { expect } from 'vitest';

import { Color } from '#core/Color';
import { Container } from '#rendering/Container';
import { Sprite } from '#rendering/sprite/Sprite';
import type { Texture } from '#rendering/texture/Texture';
import type { WebGl2Backend } from '#rendering/webgl2/WebGl2Backend';
import type { WebGpuBackend } from '#rendering/webgpu/WebGpuBackend';

import { expectPixelNear, type RgbaTuple } from './_pixels';

export const checkOrderReselection = (backend: WebGl2Backend | WebGpuBackend, texture: Texture, read: () => RgbaTuple): void => {
  const root = new Container();

  // Each camera position admits two overlapping sprites. The free list recycles
  // their slots in reverse order when both sprites leave the selection.
  for (const x of [0, 256]) {
    const bottom = new Sprite(texture).setPosition(x, 0);
    const top = new Sprite(texture).setPosition(x, 0);
    bottom.tint = x === 0 ? Color.blue : Color.red;
    top.tint = x === 0 ? Color.red : Color.blue;
    root.addChild(bottom, top);
  }

  const draw = (): void => {
    backend.clear(Color.black);
    root.render(backend);
    backend.flush();
  };

  try {
    for (let frame = 0; frame < 3; frame++) {
      backend.view.move(256, 0);
      draw();
      backend.view.move(-256, 0);
      draw();
    }

    const representation = root._retainedRootRepresentation();
    const before = representation.lastPersistentDraw!;
    expect(before.count).toBe(2);
    const { bundle, order } = before;
    const previous = order.slice(0, 2);
    expectPixelNear(read(), [255, 0, 0, 255]);

    backend.view.move(256, 0);
    draw();

    const after = representation.lastPersistentDraw!;
    expect(after.bundle).toBe(bundle);
    expect(after.order).toBe(order);
    expect(after.count).toBe(2);
    expect(order.slice(0, 2)).not.toEqual(previous);
    expectPixelNear(read(), [0, 0, 255, 255]);
  } finally {
    root.destroy();
    texture.destroy();
    backend.destroy();
  }
};
