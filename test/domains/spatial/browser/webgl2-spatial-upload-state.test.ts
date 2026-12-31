import { Color } from '@codexo/exojs';
import { RenderTexture } from '@codexo/exojs/rendering';
import { expect, test, vi } from 'vitest';

import { SpatialEnvironment } from '#lighting/3d/SpatialEnvironment';
import { Camera3D } from '#rendering/3d/Camera3D';
import { createQuad3D } from '#rendering/3d/geometryPrimitives';
import { InstancedMesh3D } from '#rendering/3d/InstancedMesh3D';
import { Material3D } from '#rendering/3d/Material3D';
import { SpatialRenderer } from '#rendering/3d/SpatialRenderer';
import type { SpatialRenderView } from '#rendering/3d/spatialTypes';

import { createWebGl2TestBackend } from '../../../rendering/browser/_backendSetup';

test('sparse instance ranges share unpack setup and preserve the rendered records', async () => {
  const backend = await createWebGl2TestBackend(32);
  const gl = backend.context;
  const geometry = createQuad3D(0.75, 0.75, { centeredY: true });
  const material = new Material3D({ color: 0xff0000, unlit: true, castShadow: false });
  const source = new InstancedMesh3D(geometry, material, { initialCapacity: 10000, frustumCulling: false });
  const camera = new Camera3D({ projection: 'orthographic', orthoHeight: 8, position: { x: 0, y: 0, z: 5 } });
  const target = new RenderTexture(32, 32, { depth: true });
  const referenceTarget = new RenderTexture(32, 32, { depth: true });
  const environment = new SpatialEnvironment();
  environment.shadowEnabled = false;
  const view: SpatialRenderView = { camera, clear: Color.black, viewport: { x: 0, y: 0, width: 1, height: 1 } };
  const renderer = new SpatialRenderer(backend);
  const reference = new SpatialRenderer(backend);
  const unpack = vi.spyOn(gl, 'pixelStorei');
  const unpackCalls = (): number =>
    unpack.mock.calls.filter(
      ([parameter]) =>
        parameter === gl.UNPACK_ALIGNMENT || parameter === gl.UNPACK_FLIP_Y_WEBGL || parameter === gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL,
    ).length;

  try {
    for (let slot = 0; slot < 10000; slot++) {
      source.add({ position: { x: (slot % 100) - 50, y: Math.floor(slot / 100) - 50, z: 0 } });
    }

    renderer.renderView(view, target, [source], environment);
    source.setPositionFast(0, -49.75, -50, 0);
    unpack.mockClear();
    renderer.renderView(view, target, [source], environment);
    const singleRangeCalls = unpackCalls();
    expect(singleRangeCalls).toBeGreaterThan(0);

    for (let slot = 0; slot < 10000; slot += 101) {
      source.setPositionFast(slot, (slot % 100) - 49.5, Math.floor(slot / 100) - 50, 0);
    }

    unpack.mockClear();
    renderer.resetFrameMetrics();
    renderer.renderView(view, target, [source], environment);
    expect(renderer.metrics.dirtyUploadRanges).toBe(100);
    expect(renderer.metrics.instanceUploadedBytes).toBe(100 * 48);
    expect(unpackCalls()).toBe(singleRangeCalls);
    unpack.mockRestore();

    const actual = await backend.readPixels(target, 0, 0, 32, 32);
    reference.renderView(view, referenceTarget, [source], environment);
    expect(await backend.readPixels(referenceTarget, 0, 0, 32, 32)).toEqual(actual);
    expect(actual.some((value, index) => index % 4 === 0 && value > 0)).toBe(true);
    expect(gl.getError()).toBe(gl.NO_ERROR);
  } finally {
    unpack.mockRestore();
    renderer.destroy();
    reference.destroy();
    source.destroy();
    material.destroy();
    geometry.destroy();
    target.destroy();
    referenceTarget.destroy();
    camera.destroy();
    backend.destroy();
  }
});
