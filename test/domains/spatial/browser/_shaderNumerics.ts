import { Color } from '@codexo/exojs';
import { Matrix4 } from '@codexo/exojs/math';
import { Vector3 } from '@codexo/exojs/math';
import { type WebGl2Backend, WebGpuBackend } from '@codexo/exojs/rendering/sdk';
import { RenderTexture } from '@codexo/exojs/rendering';
import { expect } from 'vitest';

import { Camera3D } from '#rendering/3d/Camera3D';
import { createQuad3D } from '#rendering/3d/geometryPrimitives';
import { gpuSpatialVisibility } from '#rendering/3d/gpuSpatialVisibility';
import { InstancedMesh3D } from '#rendering/3d/InstancedMesh3D';
import { Material3D } from '#rendering/3d/Material3D';
import { SpatialEnvironment } from '#lighting/3d/SpatialEnvironment';
import { SpatialRenderer } from '#rendering/3d/SpatialRenderer';
import { InstanceFlag } from '#rendering/3d/spatialTypes';

type Backend = WebGl2Backend | WebGpuBackend;

export const qualifySpatialBillboardScales = async (backend: Backend): Promise<void> => {
  const renderer = new SpatialRenderer(backend, { gpuVisibility: gpuSpatialVisibility });
  const camera = new Camera3D({ projection: 'orthographic', orthoHeight: 2, position: { x: 0, y: 0, z: 5 } });
  const target = new RenderTexture(32, 32, { depth: true });
  const material = new Material3D({ unlit: true, cullMode: 'back' });
  const environment = new SpatialEnvironment();
  environment.shadowEnabled = false;
  const view = { camera, viewport: { x: 0, y: 0, width: 1, height: 1 }, clear: Color.black };

  if (backend instanceof WebGpuBackend) {
    backend.device.pushErrorScope('validation');
  }

  try {
    for (const magnitude of [1e30, 1e-30]) {
      for (const billboard of [InstanceFlag.BillboardSpherical, InstanceFlag.BillboardCylindrical]) {
        const geometry = createQuad3D(0.6 / magnitude, 0.8 / magnitude, { centeredY: true });
        const source = new InstancedMesh3D(geometry, material, { visibility: 'gpu' });
        const flags = billboard | InstanceFlag.Unlit;
        source.add({ position: { x: -0.5, y: 0, z: 0 }, scale: { x: magnitude, y: magnitude, z: magnitude }, flags, color: [1, 0, 0, 1] });
        source.add({ position: { x: 0.5, y: 0, z: 0 }, scale: { x: -magnitude, y: magnitude, z: magnitude }, flags, color: [0, 1, 0, 1] });

        try {
          renderer.renderView(view, target, [source], environment);
          expect(Array.from(await backend.readPixels(target, 8, 16, 1, 1)), `regular billboard ${billboard} at scale ${magnitude}`).toEqual(
            [255, 0, 0, 255],
          );
          expect(
            Array.from(await backend.readPixels(target, 24, 16, 1, 1)),
            `reflected billboard ${billboard} at scale ${magnitude}`,
          ).toEqual([0, 255, 0, 255]);
        } finally {
          source.destroy();
          geometry.destroy();
        }
      }
    }

    if (backend instanceof WebGpuBackend) {
      expect((await backend.device.popErrorScope())?.message ?? null).toBeNull();
    } else {
      expect(backend.context.getError()).toBe(backend.context.NO_ERROR);
    }
  } finally {
    renderer.destroy();
    material.destroy();
    camera.destroy();
    target.destroy();
  }
};

export const qualifySpatialNormalScales = async (backend: Backend): Promise<void> => {
  const renderer = new SpatialRenderer(backend, { gpuVisibility: gpuSpatialVisibility });
  const camera = new Camera3D({ projection: 'orthographic', orthoHeight: 2, position: { x: 0, y: 0, z: 5 } });
  const target = new RenderTexture(32, 32, { depth: true });
  const material = new Material3D({ color: 0xffffff, specular: 0, cullMode: 'back', receiveShadow: false, castShadow: false });
  const environment = new SpatialEnvironment();
  environment.shadowEnabled = false;
  environment.sunColor = [1, 1, 1];
  environment.sunIntensity = 1;
  environment.ambientIntensity = 0;
  const view = { camera, viewport: { x: 0, y: 0, width: 1, height: 1 }, clear: Color.black };

  if (backend instanceof WebGpuBackend) {
    backend.device.pushErrorScope('validation');
  }

  try {
    for (const normal of [new Vector3(1, 0, 0), new Vector3(0, 0, 1), new Vector3(1, 1, 1).normalize()]) {
      const geometry = createQuad3D(0.8e-30, 0.8e30, { centeredY: true });

      for (let offset = 0; offset < geometry.vertices.length; offset += 12) {
        geometry.vertices[offset + 3] = normal.x;
        geometry.vertices[offset + 4] = normal.y;
        geometry.vertices[offset + 5] = normal.z;
      }

      geometry.update();
      const source = new InstancedMesh3D(geometry, material, { visibility: 'gpu' });
      const slot = source.add({ position: { x: 0, y: 0, z: 0 } });
      source.setMatrix(slot, new Matrix4().fromArray([-1e30, 0, 0, 0, 0.5e-30, 1e-30, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]));
      // Independent double-precision inversion, applied to the actual packed
      // transform. A correctly transformed normal faces this white light fully.
      const inverseTranspose = source.getInstanceWorldMatrix(slot, new Matrix4()).invert().transpose();
      inverseTranspose.transformDirection(normal, environment.sunDirection).normalize();

      try {
        renderer.renderView(view, target, [source], environment);
        const pixel = await backend.readPixels(target, 16, 16, 1, 1);
        expect(pixel[0], `inverse-transpose normal ${normal.x},${normal.y},${normal.z}`).toBeGreaterThanOrEqual(254);
        expect(pixel[1]).toBeGreaterThanOrEqual(254);
        expect(pixel[2]).toBeGreaterThanOrEqual(254);
        expect(pixel[3]).toBe(255);
      } finally {
        source.destroy();
        geometry.destroy();
      }
    }

    if (backend instanceof WebGpuBackend) {
      expect((await backend.device.popErrorScope())?.message ?? null).toBeNull();
    } else {
      expect(backend.context.getError()).toBe(backend.context.NO_ERROR);
    }
  } finally {
    renderer.destroy();
    material.destroy();
    camera.destroy();
    target.destroy();
  }
};
