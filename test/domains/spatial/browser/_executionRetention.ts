import { Color } from '@codexo/exojs';
import { RenderingContext, RenderTexture } from '@codexo/exojs/rendering';
import { type WebGl2Backend, type WebGpuBackend } from '@codexo/exojs/rendering/sdk';
import { expect, test, vi } from 'vitest';

import { SpatialEnvironment } from '#lighting/3d/SpatialEnvironment';
import { Camera3D } from '#rendering/3d/Camera3D';
import { createQuad3D } from '#rendering/3d/geometryPrimitives';
import { InstancedMesh3D } from '#rendering/3d/InstancedMesh3D';
import { Material3D } from '#rendering/3d/Material3D';
import { Node3D } from '#rendering/3d/Node3D';
import { SpatialRenderer } from '#rendering/3d/SpatialRenderer';
import { InstanceFlag, type SpatialRenderView } from '#rendering/3d/spatialTypes';
import { SpatialView } from '#rendering/3d/SpatialView';

type Backend = WebGl2Backend | WebGpuBackend;

export const executionRetention = (create: (size: number) => Promise<Backend>): void => {
  test('shared views release only their root-owned renderer and keep borrowed populations alive', async () => {
    const backend = await create(48);
    const context = new RenderingContext(backend);
    const geometry = createQuad3D(1, 1, { centeredY: true });
    const material = new Material3D({ color: 0xff0000, unlit: true, castShadow: false });
    const roots = [new Node3D(), new Node3D()];
    const populations = roots.map(root => {
      const population = new InstancedMesh3D(geometry, material);
      population.add({ position: { x: 0, y: 0, z: 0 } });
      root.addChild(population);

      return population;
    });
    const camera = new Camera3D({ position: { x: 0, y: 0, z: 5 }, target: { x: 0, y: 0, z: 0 } });
    const views = [roots[0]!, roots[0]!, roots[1]!].map(
      root => new SpatialView(root, camera, { width: 48, height: 48, clear: Color.black }),
    );
    const disposed: SpatialRenderer[] = [];
    const destroy = SpatialRenderer.prototype.destroy;
    const observer = vi.spyOn(SpatialRenderer.prototype, 'destroy').mockImplementation(function (this: SpatialRenderer): void {
      destroy.call(this);
      disposed.push(this);
    });

    try {
      for (const view of views) {
        view.render(context);
      }

      expect(views[1]!.metrics?.instanceUploadedBytes).toBe(0);
      views[0]!.destroy();
      expect(disposed).toHaveLength(0);
      views[1]!.destroy();
      expect(disposed).toHaveLength(1);
      expect(disposed[0]!.metrics.gpuMemoryBytes).toBe(0);
      expect(populations.every(population => !population.destroyed)).toBe(true);
      views[2]!.render(context);
      expect(views[2]!.metrics?.instanceUploadedBytes).toBe(0);
      expect(Array.from(await backend.readPixels(views[2]!.texture, 24, 24, 1, 1))).toEqual([255, 0, 0, 255]);
      views[2]!.destroy();
      expect(disposed).toHaveLength(2);
      expect(disposed[1]!.metrics.gpuMemoryBytes).toBe(0);
    } finally {
      for (const view of views) {
        view.destroy();
      }

      observer.mockRestore();

      for (const root of roots) {
        root.destroy();
      }

      geometry.destroy();
      material.destroy();
      camera.destroy();
      context.destroy();
      backend.destroy();
    }
  });

  test('root reconciliation releases detached live populations once across shared views', async () => {
    const backend = await create(48);
    const context = new RenderingContext(backend);
    const root = new Node3D();
    const geometry = createQuad3D(1, 1, { centeredY: true });
    const material = new Material3D({ color: 0xff0000, unlit: true, castShadow: false });
    const populations = [new InstancedMesh3D(geometry, material), new InstancedMesh3D(geometry, material)];

    for (const population of populations) {
      population.add({ position: { x: 0, y: 0, z: 0 } });
      root.addChild(population);
    }

    const camera = new Camera3D({ position: { x: 0, y: 0, z: 5 }, target: { x: 0, y: 0, z: 0 } });
    const first = new SpatialView(root, camera, { width: 48, height: 48, clear: Color.black });
    const second = new SpatialView(root, camera, { width: 48, height: 48, clear: Color.black });
    const observer = vi.spyOn(SpatialRenderer.prototype, 'disposeLayer');

    try {
      first.render(context);
      second.render(context);
      const bytes = second.metrics!.gpuMemoryBytes;
      root.removeChild(populations[0]!);
      first.render(context);
      expect(observer).toHaveBeenCalledExactlyOnceWith(populations[0]);
      expect(first.metrics!.gpuMemoryBytes).toBeLessThan(bytes);
      expect(populations[0]!.destroyed).toBe(false);
      second.render(context);
      expect(observer).toHaveBeenCalledTimes(1);
      expect(second.metrics!.instanceUploadedBytes).toBe(0);
      expect(Array.from(await backend.readPixels(second.texture, 24, 24, 1, 1))).toEqual([255, 0, 0, 255]);
    } finally {
      observer.mockRestore();
      first.destroy();
      second.destroy();
      root.destroy();
      populations[0]!.destroy();
      geometry.destroy();
      material.destroy();
      camera.destroy();
      context.destroy();
      backend.destroy();
    }
  });

  test('compatible cameras reuse shadows and independent mutations match a fresh-renderer reference', async () => {
    const backend = await create(48);
    const geometry = createQuad3D(1, 1, { centeredY: true });
    const material = new Material3D({ color: 0xffffff, cullMode: 'none' });
    const population = new InstancedMesh3D(geometry, material, { visibility: 'cpu' });
    population.add({ position: { x: 0, y: 0, z: 0 } });
    const camera = new Camera3D({ position: { x: 0, y: 0, z: 5 }, target: { x: 0, y: 0, z: 0 } });
    const view: SpatialRenderView = { camera, clear: Color.black, viewport: { x: 0, y: 0, width: 1, height: 1 } };
    const environment = new SpatialEnvironment();
    environment.shadowEnabled = true;
    const target = new RenderTexture(48, 48, { depth: true });
    const referenceTarget = new RenderTexture(48, 48, { depth: true });
    const renderer = new SpatialRenderer(backend, { shadowMapSize: 64 });

    const compare = async (redraw: boolean): Promise<void> => {
      renderer.resetFrameMetrics();
      renderer.renderView(view, target, [population], environment);
      expect(renderer.metrics.shadowDrawCalls).toBe(redraw ? 1 : 0);
      expect(renderer.metrics.shadowCacheHits).toBe(redraw ? 0 : 1);
      const actual = await backend.readPixels(target, 0, 0, 48, 48);
      const reference = new SpatialRenderer(backend, { shadowMapSize: 64 });

      try {
        reference.renderView(view, referenceTarget, [population], environment);
        expect(await backend.readPixels(referenceTarget, 0, 0, 48, 48)).toEqual(actual);
      } finally {
        reference.destroy();
      }
    };

    try {
      await compare(true);
      await compare(false);
      camera.position.x = 0.3;
      camera.setTarget(0, 0, 0);
      await compare(false);
      population.setPositionFast(0, 0.2, 0, 0);
      await compare(true);
      environment.sunDirection.x += 0.2;
      await compare(true);
      environment.sun.shadowFar = 100;
      await compare(true);
      environment.sun.shadowDistance = 40;
      await compare(true);
      material.emissive = 0.1;
      await compare(true);
      geometry.update();
      await compare(true);
      population.add({ position: { x: 50, y: 0, z: 0 }, flags: InstanceFlag.BillboardSpherical });
      await compare(true);
      camera.position.y = 0.1;
      camera.setTarget(0, 0, 0);
      await compare(false);
      population.setMaterialMeta(0, 0, InstanceFlag.CastShadow | InstanceFlag.BillboardSpherical);
      await compare(true);
      camera.position.y = 0.3;
      camera.setTarget(0, 0, 0);
      await compare(true);
      await compare(false);
    } finally {
      renderer.destroy();
      population.destroy();
      geometry.destroy();
      material.destroy();
      target.destroy();
      referenceTarget.destroy();
      camera.destroy();
      backend.destroy();
    }
  });

  test('isolated transform edits transfer only the affine record and preserve appearance pixels', async () => {
    const backend = await create(48);
    const geometry = createQuad3D(0.7, 1, { centeredY: true });
    const material = new Material3D({ color: 0xff0000, unlit: true, castShadow: false });
    const population = new InstancedMesh3D(geometry, material, { visibility: 'cpu' });

    for (let slot = 0; slot < 130; slot++) {
      population.add({ position: { x: 50 + slot, y: 0, z: 0 } });
    }

    const camera = new Camera3D({
      projection: 'orthographic',
      orthoHeight: 2,
      position: { x: 0, y: 0, z: 5 },
      target: { x: 0, y: 0, z: 0 },
    });
    const view: SpatialRenderView = { camera, clear: Color.black, viewport: { x: 0, y: 0, width: 1, height: 1 } };
    const environment = new SpatialEnvironment();
    environment.shadowEnabled = false;
    const target = new RenderTexture(48, 48, { depth: true });
    const renderer = new SpatialRenderer(backend);

    try {
      population.setPositionFast(63, -0.5, 0, 0);
      renderer.renderView(view, target, [population], environment);
      renderer.resetFrameMetrics();
      population.setPositionFast(63, -0.4, 0, 0);
      population.setPositionFast(128, 0.5, 0, 0);
      renderer.renderView(view, target, [population], environment);
      expect(renderer.metrics.instanceUploadedBytes).toBe(96);
      expect(renderer.metrics.dirtyUploadRanges).toBe(2);
      expect(Array.from(await backend.readPixels(target, 12, 24, 1, 1))).toEqual([255, 0, 0, 255]);
      expect(Array.from(await backend.readPixels(target, 36, 24, 1, 1))).toEqual([255, 0, 0, 255]);
      population.remove(63);
      renderer.resetFrameMetrics();
      renderer.renderView(view, target, [population], environment);
      expect(renderer.metrics.instanceUploadedBytes).toBe(0);
      expect(Array.from(await backend.readPixels(target, 12, 24, 1, 1))).toEqual([0, 0, 0, 255]);
      expect(Array.from(await backend.readPixels(target, 36, 24, 1, 1))).toEqual([255, 0, 0, 255]);
    } finally {
      renderer.destroy();
      population.destroy();
      geometry.destroy();
      material.destroy();
      target.destroy();
      camera.destroy();
      backend.destroy();
    }
  });
};
