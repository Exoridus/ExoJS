import { Color } from '@codexo/exojs';
import { RenderTexture, Texture } from '@codexo/exojs/rendering';
import { WebGl2Backend, WebGpuBackend } from '@codexo/exojs/rendering/sdk';
import { expect } from 'vitest';

import { SpatialEnvironment } from '#lighting/3d/SpatialEnvironment';
import { Camera3D } from '#rendering/3d/Camera3D';
import { Material3D } from '#rendering/3d/Material3D';
import { Node3D } from '#rendering/3d/Node3D';
import { SpatialPreparation } from '#rendering/3d/scene/SpatialPreparation';
import { SpatialRenderer } from '#rendering/3d/SpatialRenderer';
import { Sprite3D } from '#rendering/3d/Sprite3D';

const texture = (r: number, g: number, b: number): Texture =>
  Texture.fromPixels({
    levels: [{ width: 1, height: 1, data: new Uint8Array([r, g, b, 255]) }],
    colorSpace: 'linear-srgb',
    alphaMode: 'premultiplied',
  });

/** Real pixel qualification of prepared texture lifetime and stable sampler reuse. */
export const qualifySpatialTextureLifetime = async (backend: WebGl2Backend | WebGpuBackend): Promise<void> => {
  const root = new Node3D();
  const red = texture(255, 0, 0);
  const blue = texture(0, 0, 255);
  const green = texture(0, 255, 0);
  const material = new Material3D({ unlit: true, cullMode: 'none' });
  const left = new Sprite3D(red, { material, width: 0.6, height: 0.8, anchorY: 0.5 });
  const right = new Sprite3D(blue, { material, width: 0.6, height: 0.8, anchorY: 0.5 });
  left.position.x = -0.5;
  right.position.x = 0.5;
  root.addChild(left, right);
  const prepared = SpatialPreparation.acquire(root);
  const camera = new Camera3D({ projection: 'orthographic', orthoHeight: 2, position: { x: 0, y: 0, z: 5 }, target: { x: 0, y: 0, z: 0 } });
  const target = new RenderTexture(48, 32, { depth: true });
  const renderer = new SpatialRenderer(backend);
  const environment = new SpatialEnvironment();
  environment.shadowEnabled = false;
  const view = { camera, viewport: { x: 0, y: 0, width: 1, height: 1 }, clear: Color.black };

  const draw = (): void => {
    prepared.prepare();
    renderer.renderView(view, target, prepared.layers, environment);
  };

  const pixel = async (x: number): Promise<number[]> => Array.from(await backend.readPixels(target, x, 16, 1, 1));

  if (backend instanceof WebGpuBackend) {
    backend.device.pushErrorScope('validation');
  }

  try {
    draw();
    expect(await pixel(16)).toEqual([255, 0, 0, 255]);
    expect(await pixel(32)).toEqual([0, 0, 255, 255]);
    left.destroy();
    red.destroy();
    draw();
    expect(await pixel(16)).toEqual([0, 0, 0, 255]);
    expect(await pixel(32)).toEqual([0, 0, 255, 255]);
    const replacement = new Sprite3D(green, { material, width: 0.6, height: 0.8, anchorY: 0.5 });
    replacement.position.x = -0.5;
    root.addChild(replacement);
    draw();
    expect(prepared.layers).toHaveLength(1);
    expect(await pixel(16)).toEqual([0, 255, 0, 255]);
    expect(await pixel(32)).toEqual([0, 0, 255, 255]);

    if (backend instanceof WebGl2Backend) {
      expect(backend.context.getError()).toBe(backend.context.NO_ERROR);
    } else {
      expect(await backend.device.popErrorScope()).toBeNull();
    }
  } finally {
    renderer.destroy();
    prepared.release();
    root.destroy();
    material.destroy();
    target.destroy();
    camera.destroy();
    red.destroy();
    blue.destroy();
    green.destroy();
  }
};
