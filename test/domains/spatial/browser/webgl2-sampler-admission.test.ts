import { Color } from '@codexo/exojs';
import { DataTexture, RenderTexture, ScaleModes, TextureFormat, WrapModes } from '@codexo/exojs/rendering';
import { expect, test, vi } from 'vitest';

import { SpatialEnvironment } from '#lighting/3d/SpatialEnvironment';
import { Camera3D } from '#rendering/3d/Camera3D';
import { createQuad3D } from '#rendering/3d/geometryPrimitives';
import { InstancedMesh3D } from '#rendering/3d/InstancedMesh3D';
import { PbrMaterial3D } from '#rendering/3d/pbr/PbrMaterial3D';
import { SpatialRenderer } from '#rendering/3d/SpatialRenderer';
import type { SpatialSamplerOptions } from '#rendering/3d/spatialTypes';

import { createWebGl2TestBackend, webGl2Available } from '../../../rendering/browser/_backendSetup';

test.skipIf(!webGl2Available())('rejects unsupported float sampler overrides and oversized tables without poisoning GL state', async () => {
  const prototype: { getExtension(name: string): unknown } = WebGL2RenderingContext.prototype;
  const getExtension = prototype.getExtension;
  const restriction = vi.spyOn(prototype, 'getExtension').mockImplementation(function (this: WebGL2RenderingContext, name) {
    return name === 'OES_texture_float_linear' ? null : getExtension.call(this, name);
  });
  const backend = await createWebGl2TestBackend(32).finally(() => restriction.mockRestore());
  expect(backend.getColorFormatCapabilities(TextureFormat.Rgba32F).filterable).toBe(false);
  const texture = new DataTexture({ width: 1, height: 1, format: TextureFormat.Rgba32F, data: new Float32Array([0.5, 0.5, 1, 1]) });
  const sampler: SpatialSamplerOptions = {
    minFilter: ScaleModes.Linear,
    magFilter: ScaleModes.Linear,
    wrapS: WrapModes.Repeat,
    wrapT: WrapModes.Repeat,
  };
  const material = new PbrMaterial3D({ normalTexture: { texture, sampler } });
  const geometry = createQuad3D(1, 1, { centeredY: true });
  const layer = new InstancedMesh3D(geometry, material);
  layer.add({ position: { x: 0, y: 0, z: 0 } });
  const target = new RenderTexture(32, 32, { depth: true });
  const camera = new Camera3D({ projection: 'orthographic', orthoHeight: 2, position: { x: 0, y: 0, z: 5 }, target: { x: 0, y: 0, z: 0 } });
  const renderer = new SpatialRenderer(backend);
  const environment = new SpatialEnvironment();
  environment.shadowEnabled = false;
  const view = { camera, viewport: { x: 0, y: 0, width: 1, height: 1 }, clear: Color.black };

  try {
    layer.textureBindings = { textures: [texture], samplers: Array.from({ length: 64 }, () => sampler) };
    expect(() => renderer.renderView(view, target, [layer], environment)).toThrow(/at most twelve textures and samplers/);
    layer.textureBindings = null;
    expect(() => renderer.renderView(view, target, [layer], environment)).toThrow(/require nearest filtering/);
    expect(backend.context.getError()).toBe(backend.context.NO_ERROR);
    material.normalTexture = { texture, sampler: { ...sampler, minFilter: ScaleModes.Nearest, magFilter: ScaleModes.Nearest } };
    renderer.renderView(view, target, [layer], environment);
    expect((await backend.readPixels(target, 16, 16, 1, 1))[3]).toBe(255);
    expect(backend.context.getError()).toBe(backend.context.NO_ERROR);
  } finally {
    for (const resource of [renderer, layer, geometry, material, texture, target, camera, backend]) {
      resource.destroy();
    }
  }
});
