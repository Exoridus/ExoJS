import { Color } from '@codexo/exojs';
import type { WebGl2Backend, WebGpuBackend } from '@codexo/exojs/rendering/sdk';
import { RenderTexture } from '@codexo/exojs/rendering';
import { expect, test } from 'vitest';

import { Camera3D } from '#rendering/3d/Camera3D';
import { createQuad3D } from '#rendering/3d/geometryPrimitives';
import { gpuSpatialVisibility } from '#rendering/3d/gpuSpatialVisibility';
import { InstancedMesh3D } from '#rendering/3d/InstancedMesh3D';
import { Material3D } from '#rendering/3d/Material3D';
import { SpatialOcclusion } from '#rendering/3d/rendering/SpatialOcclusion';
import { SpatialEnvironment } from '#lighting/3d/SpatialEnvironment';
import { SpatialRenderer } from '#rendering/3d/SpatialRenderer';

export const occlusionPixels = (create: (size: number) => Promise<WebGl2Backend | WebGpuBackend>): void => {
  test('opaque panel culling preserves every pixel across a door opening, a cut and a reversed view', async () => {
    const backend = await create(96);
    const renderer = new SpatialRenderer(backend, { gpuVisibility: gpuSpatialVisibility });
    const environment = new SpatialEnvironment();
    environment.shadowEnabled = false;
    const target = new RenderTexture(96, 96, { depth: true });
    const camera = new Camera3D({ position: { x: 0, y: 0, z: 4 } });
    const props = new InstancedMesh3D(
      createQuad3D(0.24, 0.24, { centeredY: true }),
      new Material3D({ unlit: true, cullMode: 'none', color: 0xff0000 }),
      { visibility: 'gpu' },
    );
    const walls = new InstancedMesh3D(createQuad3D(2, 3, { centeredY: true }), new Material3D({ unlit: true, color: 0x00ff00 }));

    for (let i = 0; i < 32; i++) {
      props.add({ position: { x: (i - 15.5) * 0.25, y: 0, z: -4 }, scale: { x: i % 2 === 0 ? 1 : -1, y: 1, z: 1 } });
    }

    walls.add({ position: { x: -1, y: 0, z: 0 } });
    walls.add({ position: { x: 1, y: 0, z: 0 }, scale: { x: -1, y: 1, z: 1 } });
    const coverage = new SpatialOcclusion([
      { layer: walls, slot: 0 },
      { layer: walls, slot: 1 },
    ]);

    const draw = async (occlusion: SpatialOcclusion | null) => {
      renderer.resetFrameMetrics();
      renderer.renderView(
        { camera, occlusion, clear: Color.black, viewport: { x: 0, y: 0, width: 1, height: 1 } },
        target,
        [props, walls],
        environment,
      );

      return backend.readPixels(target, 0, 0, 96, 96);
    };

    try {
      for (const step of [0, 1, 2, 3, 4]) {
        if (step === 1) {
          walls.setPositionFast(1, 1.75, 0, 0);
        }

        if (step === 2) {
          camera.position.x = 1.5;
        }

        if (step === 3) {
          walls.visible = false;
        }

        if (step === 4) {
          walls.visible = true;
          camera.position.z = -8;
          camera.lookAt({ x: 0, y: 0, z: 0 });
        }

        const reference = await draw(null);
        const baseline = renderer.metrics.visibleInstances;
        const actual = await draw(coverage);
        expect(actual).toEqual(reference);

        if (step === 0) {
          expect(reference.some((v, i) => i % 4 === 1 && v > 0)).toBe(true);

          if (renderer.depthMode === 'webgl2') {
            expect(renderer.metrics.visibleInstances).toBeLessThan(baseline);
          } else {
            expect(renderer.metrics.gpuVisibilityDispatches).toBe(2);
          }
        }

        if (step === 1) {
          expect(actual.some((v, i) => i % 4 === 0 && v > 0)).toBe(true);
        }

        await draw(coverage);
        expect(renderer.metrics.gpuVisibilityDispatches).toBe(0);
        expect(renderer.metrics.gpuVisibilityUploadedBytes).toBe(0);
      }
    } finally {
      renderer.destroy();

      for (const layer of [walls, props]) {
        layer.destroy();
        layer.geometry.destroy();
        layer.material.destroy();
      }

      camera.destroy();
      target.destroy();
      backend.destroy();
    }
  });
};
