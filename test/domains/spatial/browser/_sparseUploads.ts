import { Color } from '@codexo/exojs';
import { RenderTexture } from '@codexo/exojs/rendering';
import type { WebGl2Backend, WebGpuBackend } from '@codexo/exojs/rendering/sdk';
import { expect, test, vi } from 'vitest';

import { SpatialEnvironment } from '#lighting/3d/SpatialEnvironment';
import { Camera3D } from '#rendering/3d/Camera3D';
import { createQuad3D } from '#rendering/3d/geometryPrimitives';
import { InstancedMesh3D } from '#rendering/3d/InstancedMesh3D';
import { Material3D } from '#rendering/3d/Material3D';
import { SpatialRenderer } from '#rendering/3d/SpatialRenderer';
import type { SpatialRenderView } from '#rendering/3d/spatialTypes';

type Backend = WebGl2Backend | WebGpuBackend;

export const sparseUploads = (create: (size: number) => Promise<Backend>): void => {
  test('fragmented updates retain affine uploads beyond one dirty-range batch', async () => {
    const backend = await create(48);
    const geometry = createQuad3D(0.7, 0.7, { centeredY: true });
    const material = new Material3D({ color: 0xffffff, unlit: true, castShadow: false, cullMode: 'none' });
    const count = 30000;
    const source = new InstancedMesh3D(geometry, material, { initialCapacity: count, frustumCulling: false, visibility: 'cpu' });
    const camera = new Camera3D({ projection: 'orthographic', orthoHeight: 8, position: { x: 0, y: 0, z: 5 } });
    const target = new RenderTexture(48, 48, { depth: true });
    const referenceTarget = new RenderTexture(48, 48, { depth: true });
    const environment = new SpatialEnvironment();
    environment.shadowEnabled = false;
    const view: SpatialRenderView = { camera, clear: Color.black, viewport: { x: 0, y: 0, width: 1, height: 1 } };
    const renderer = new SpatialRenderer(backend);
    const reference = new SpatialRenderer(backend);

    const position = (slot: number): number => {
      switch (slot) {
        case 0:
          return -2;
        case 14900:
          return 0;
        case 29900:
          return 2;
        default:
          return 1000 + (slot % 100);
      }
    };

    try {
      for (let slot = 0; slot < count; slot++) {
        source.add({
          position: { x: position(slot), y: 0, z: 0 },
          scale: { x: slot % 2 === 0 ? -1 : 1, y: 1.5, z: 0.75 },
          color: [1, slot === 14900 ? 1 : 0, slot === 29900 ? 1 : 0, 1],
        });
      }

      renderer.renderView(view, target, [source], environment);

      for (let slot = 0; slot < count; slot += 100) {
        source.setPositionFast(slot, position(slot) + 0.4, 0.5, 0);
      }

      renderer.resetFrameMetrics();
      renderer.renderView(view, target, [source], environment);
      expect(renderer.metrics.instanceUploadedBytes).toBe(300 * 48);
      expect(renderer.metrics.dirtyUploadRanges).toBe(300);
      expect(source.dirtyTracker.hasDirty).toBe(false);
      const actual = await backend.readPixels(target, 0, 0, 48, 48);
      reference.renderView(view, referenceTarget, [source], environment);
      expect(await backend.readPixels(referenceTarget, 0, 0, 48, 48)).toEqual(actual);
      expect(actual.some((value, index) => index % 4 === 0 && value > 0)).toBe(true);

      // Appearance changes must retain complete records through the same chunks.
      for (let slot = 0; slot < count; slot += 100) {
        source.setColor(slot, 0, 1, slot === 29900 ? 1 : 0, 1);
      }

      renderer.resetFrameMetrics();
      renderer.renderView(view, target, [source], environment);
      expect(renderer.metrics.instanceUploadedBytes).toBe(300 * 96);
      expect(renderer.metrics.dirtyUploadRanges).toBe(300);
      reference.renderView(view, referenceTarget, [source], environment);
      expect(await backend.readPixels(target, 0, 0, 48, 48)).toEqual(await backend.readPixels(referenceTarget, 0, 0, 48, 48));

      // A separate renderer consumes the next edit; the first must resynchronize.
      source.setPositionFast(29900, 1.5, -0.5, 0);
      reference.renderView(view, referenceTarget, [source], environment);
      renderer.resetFrameMetrics();
      renderer.renderView(view, target, [source], environment);
      expect(renderer.metrics.instanceUploadedBytes).toBe(count * 96);
      expect(await backend.readPixels(target, 0, 0, 48, 48)).toEqual(await backend.readPixels(referenceTarget, 0, 0, 48, 48));

      for (let slot = 0; slot < count; slot += 100) {
        source.setPositionFast(slot, position(slot) + 0.2, -0.5, 0);
      }

      const data = source.instanceData;
      let uploads = 0;

      const beforeUpload = (): void => {
        if (++uploads === 100) {
          throw new Error('injected instance upload failure');
        }
      };

      const observeUpload = () => {
        if ('device' in backend) {
          const native = backend.device.queue.writeBuffer.bind(backend.device.queue);

          return vi.spyOn(backend.device.queue, 'writeBuffer').mockImplementation((...args) => {
            if (args[0].size >= count * 96) {
              beforeUpload();
            }

            native(...args);
          });
        }

        const native = backend.context.texSubImage2D.bind(backend.context);

        return vi.spyOn(backend.context, 'texSubImage2D').mockImplementation((...args) => {
          if (args[8] === data) {
            beforeUpload();
          }

          native(...args);
        });
      };

      const observer = observeUpload();

      try {
        renderer.resetFrameMetrics();
        expect(() => renderer.renderView(view, target, [source], environment)).toThrow('injected instance upload failure');
        expect(renderer.metrics.instanceUploadedBytes).toBe(99 * 48);
        expect(source.dirtyTracker.hasDirty).toBe(true);
      } finally {
        observer.mockRestore();
      }

      // The first chunk was consumed before its upload failed. Retry must cover it again.
      renderer.resetFrameMetrics();
      renderer.renderView(view, target, [source], environment);
      expect(renderer.metrics.instanceUploadedBytes).toBe(count * 96);
      expect(source.dirtyTracker.hasDirty).toBe(false);
      reference.renderView(view, referenceTarget, [source], environment);
      expect(await backend.readPixels(target, 0, 0, 48, 48)).toEqual(await backend.readPixels(referenceTarget, 0, 0, 48, 48));
    } finally {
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
};
