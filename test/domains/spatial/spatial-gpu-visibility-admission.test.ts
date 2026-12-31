import type { WebGpuBackend } from '@codexo/exojs/rendering/sdk';
import { describe, expect, test } from 'vitest';

import { createQuad3D } from '#rendering/3d/geometryPrimitives';
import { gpuSpatialVisibility } from '#rendering/3d/gpuSpatialVisibility';
import { InstancedMesh3D } from '#rendering/3d/InstancedMesh3D';
import { Material3D } from '#rendering/3d/Material3D';
import { Node3D } from '#rendering/3d/Node3D';
import type { SpatialFrameMetrics } from '#rendering/3d/rendering/spatialRendering';
import { createSpatialShaderSources } from '#rendering/3d/rendering/spatialShaderSources';
import { WebGpuSpatialRenderer } from '#rendering/3d/rendering/WebGpuSpatialRenderer';
import { WebGpuSpatialVisibility } from '#rendering/3d/rendering/WebGpuSpatialVisibility';
import { SpatialShader } from '#rendering/3d/SpatialShader';

const deviceWithLimits = (limits: Partial<GPUSupportedLimits> = {}): GPUDevice =>
  ({
    limits: {
      minStorageBufferOffsetAlignment: 256,
      maxStorageBuffersPerShaderStage: 8,
      maxComputeInvocationsPerWorkgroup: 256,
      maxComputeWorkgroupSizeX: 256,
      maxComputeWorkgroupsPerDimension: 65535,
      maxStorageBufferBindingSize: 128 * 1024 * 1024,
      maxBufferSize: 256 * 1024 * 1024,
      ...limits,
    },
  }) as GPUDevice;

describe('native GPU spatial visibility admission', () => {
  test('automatic thresholds and explicit selection retain small CPU workloads', () => {
    const geometry = createQuad3D();
    const source = new InstancedMesh3D(geometry);
    const renderer = new WebGpuSpatialRenderer({ device: deviceWithLimits() } as WebGpuBackend, {} as SpatialFrameMetrics, {
      gpuVisibilityThreshold: 4,
      gpuVisibility: gpuSpatialVisibility,
    });

    try {
      expect(source.visibility).toBe('auto');
      expect(renderer.canUseGpuVisibility(source, true, 'gpu')).toBe(false);

      for (let index = 0; index < 3; index++) {
        source.add({ position: { x: index, y: 0, z: 0 } });
      }

      expect(renderer.canUseGpuVisibility(source, true)).toBe(false);
      expect(renderer.canUseGpuVisibility(source, true, 'gpu')).toBe(true);
      source.add({ position: { x: 3, y: 0, z: 0 } });
      expect(renderer.canUseGpuVisibility(source, true)).toBe(true);
      source.visibility = 'cpu';
      expect(renderer.canUseGpuVisibility(source, true)).toBe(false);
      source.remove(0);
      expect(renderer.canUseGpuVisibility(source, true, 'auto')).toBe(false);
      expect(() => new WebGpuSpatialRenderer({} as WebGpuBackend, {} as SpatialFrameMetrics, { gpuVisibilityThreshold: 0 })).toThrow();
    } finally {
      source.destroy();
      geometry.destroy();
    }
  });

  test('sorted transparency, unsupported WBOIT and custom vertices preserve CPU selection', () => {
    const geometry = createQuad3D();
    const material = new Material3D();
    const source = new InstancedMesh3D(geometry, material, { visibility: 'gpu' });
    const shader = new SpatialShader(createSpatialShaderSources());
    const root = new Node3D();
    root.addChild(source);
    const renderer = new WebGpuSpatialRenderer({ device: deviceWithLimits() } as WebGpuBackend, {} as SpatialFrameMetrics, {
      gpuVisibility: gpuSpatialVisibility,
    });
    source.add({ position: { x: 0, y: 0, z: 0 } });

    try {
      expect(renderer.canUseGpuVisibility(source, false)).toBe(true);
      expect(
        new WebGpuSpatialRenderer({ device: deviceWithLimits() } as WebGpuBackend, {} as SpatialFrameMetrics).canUseGpuVisibility(
          source,
          true,
        ),
      ).toBe(false);
      material.transparency = 'cutout';
      expect(renderer.canUseGpuVisibility(source, false)).toBe(true);
      material.transparency = 'sorted';
      expect(renderer.canUseGpuVisibility(source, true)).toBe(false);
      material.transparency = 'wboit';
      expect(renderer.canUseGpuVisibility(source, false)).toBe(false);
      expect(renderer.canUseGpuVisibility(source, true)).toBe(true);
      material.shader = shader;
      expect(renderer.canUseGpuVisibility(source, true)).toBe(false);
      material.shader = null;
      root.visible = false;
      expect(renderer.canUseGpuVisibility(source, true)).toBe(false);
      root.visible = true;
      material.destroy();
      expect(renderer.canUseGpuVisibility(source, true)).toBe(false);
    } finally {
      root.destroy();
      material.destroy();
      geometry.destroy();
      shader.destroy();
    }
  });

  test('capability admission accounts for compute, storage and aligned output limits', () => {
    const geometry = createQuad3D();
    const source = new InstancedMesh3D(geometry, undefined, { initialCapacity: 256 });
    source.add({ position: { x: 0, y: 0, z: 0 } });

    try {
      expect(WebGpuSpatialVisibility.supports(deviceWithLimits(), source)).toBe(true);

      for (const limits of [
        { maxStorageBuffersPerShaderStage: 3 },
        { maxComputeInvocationsPerWorkgroup: 32 },
        { maxComputeWorkgroupSizeX: 32 },
        { maxUniformBufferBindingSize: 256 },
        { maxComputeWorkgroupsPerDimension: 0 },
        { maxStorageBufferBindingSize: 16384 },
        { maxBufferSize: 16384 },
        { minStorageBufferOffsetAlignment: 16384, maxStorageBufferBindingSize: 32768 },
      ]) {
        expect(WebGpuSpatialVisibility.supports(deviceWithLimits(limits), source)).toBe(false);
      }
    } finally {
      source.destroy();
      geometry.destroy();
    }
  });
});
