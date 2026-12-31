/// <reference types="@webgpu/types" />

import { Geometry, type Material } from '@codexo/exojs/rendering';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { GpuResourceAccountant } from '../../../src/rendering/GpuResourceAccountant';
import { createRenderStats } from '../../../src/rendering/RenderStats';
import { ParticleSystem } from '../../../src/vfx/particles/ParticleSystem';
import { WebGpuParticleRenderer } from '../../../src/vfx/particles/renderers/WebGpuParticleRenderer';
import { MeshParticles } from '../../../src/vfx/particles/renderModes/MeshParticles';

interface BufferDouble {
  readonly size: number;
  readonly bytes: Uint8Array;
  destroy(): void;
}

interface Resources {
  meshBuffer: GPUBuffer;
  indexBuffer: GPUBuffer | null;
  indexCount: number;
}

interface RendererInternals {
  _backend: { accountant: GpuResourceAccountant };
  _createResources(mode: MeshParticles, material: Material, device: GPUDevice): Resources;
  _syncMeshBuffer(device: GPUDevice, resources: Resources, mode: MeshParticles): void;
  _destroyResources(resources: Resources): void;
}

const createDevice = (uploads: number[]): GPUDevice =>
  ({
    createShaderModule: () => ({}),
    createBuffer: ({ size }: GPUBufferDescriptor): BufferDouble => ({ size, bytes: new Uint8Array(size), destroy: vi.fn() }),
    queue: {
      writeBuffer(buffer: BufferDouble, offset: number, source: ArrayBuffer, sourceOffset: number, size: number): void {
        expect(offset + size).toBeLessThanOrEqual(buffer.size);
        expect(size % 4).toBe(0);
        buffer.bytes.set(new Uint8Array(source, sourceOffset, size), offset);
        uploads.push(size);
      },
    },
  }) as unknown as GPUDevice;

describe('mutable particle mesh GPU resources', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('uploads only a mesh vertex view on creation and after invalidation', () => {
    vi.stubGlobal('GPUBufferUsage', { VERTEX: 32, INDEX: 16, COPY_DST: 8 });

    const geometry = new Geometry({
      attributes: [{ name: 'a_position', size: 2, type: 'f32', normalized: false, offset: 0 }],
      vertexData: new Float32Array([0, 0, 16, 0, 0, 16]),
      stride: 8,
    });
    const mode = new MeshParticles({ geometry });
    const data = new Float32Array([-99, -99, -99, -99, 0, 0, 0, 0, 16, 0, 1, 0, 0, 16, 0, 1, 99]);

    mode.vertexGeometry.vertexData = data.subarray(4, 16);

    const renderer = new WebGpuParticleRenderer() as unknown as RendererInternals;
    const uploads: number[] = [];
    const device = createDevice(uploads);
    const stats = createRenderStats(true);

    renderer._backend = { accountant: new GpuResourceAccountant(stats) };
    const resources = renderer._createResources(mode, mode.material, device);
    const bytes = (resources.meshBuffer as unknown as BufferDouble).bytes;

    expect(Array.from(new Float32Array(bytes.buffer))).toEqual([0, 0, 0, 0, 16, 0, 1, 0, 0, 16, 0, 1]);

    data[4] = 8;
    mode.vertexGeometry.invalidate();
    renderer._syncMeshBuffer(device, resources, mode);

    expect(Array.from(new Float32Array(bytes.buffer))).toEqual([8, 0, 0, 0, 16, 0, 1, 0, 0, 16, 0, 1]);

    expect(stats.bufferUploadBytes).toBe(uploads.reduce((sum, bytes) => sum + bytes, 0));
    expect(stats.bufferUploadBytes).toBeGreaterThan(0);
    renderer._destroyResources(resources);
    mode.destroy();
    geometry.destroy();
  });

  it('grows before upload, keeps current nonindexed draw counts and reuses capacity on shrink', () => {
    vi.stubGlobal('GPUBufferUsage', { VERTEX: 32, INDEX: 16, COPY_DST: 8 });

    const geometry = new Geometry({
      attributes: [{ name: 'a_position', size: 2, type: 'f32', normalized: false, offset: 0 }],
      vertexData: new Float32Array([0, 0, 16, 0, 0, 16]),
      stride: 8,
    });
    const mode = new MeshParticles({ geometry });
    const system = new ParticleSystem({ capacity: 1 });
    const renderer = new WebGpuParticleRenderer() as unknown as RendererInternals;
    const uploads: number[] = [];
    const device = createDevice(uploads);
    const stats = createRenderStats(true);

    renderer._backend = { accountant: new GpuResourceAccountant(stats) };
    const resources = renderer._createResources(mode, mode.material, device);
    const first = resources.meshBuffer;

    geometry.vertexData = new Float32Array([0, 0, 32, 0, 32, 32, 0, 32]);
    geometry.invalidate();
    mode.build(system, system._storage);
    renderer._syncMeshBuffer(device, resources, mode);

    expect(resources.meshBuffer.size).toBeGreaterThanOrEqual(64);
    expect(first.destroy).toHaveBeenCalledTimes(1);
    expect(resources.indexCount).toBe(4);

    const grown = resources.meshBuffer;

    geometry.vertexData = new Float32Array([0, 0, 8, 0, 0, 8]);
    geometry.invalidate();
    mode.build(system, system._storage);
    renderer._syncMeshBuffer(device, resources, mode);

    expect(resources.meshBuffer).toBe(grown);
    expect(resources.indexCount).toBe(3);

    expect(stats.bufferUploadBytes).toBe(uploads.reduce((sum, bytes) => sum + bytes, 0));
    expect(stats.bufferUploadBytes).toBeGreaterThan(0);
    renderer._destroyResources(resources);
    mode.destroy();
    geometry.destroy();
    system.destroy();
  });

  it('uploads in-place index edits even when the count is unchanged', () => {
    vi.stubGlobal('GPUBufferUsage', { VERTEX: 32, INDEX: 16, COPY_DST: 8 });

    const geometry = new Geometry({
      attributes: [{ name: 'a_position', size: 2, type: 'f32', normalized: false, offset: 0 }],
      vertexData: new Float32Array([0, 0, 16, 0, 0, 16]),
      stride: 8,
      indices: new Uint16Array([0, 1, 2]),
    });
    const mode = new MeshParticles({ geometry });
    const system = new ParticleSystem({ capacity: 1 });
    const renderer = new WebGpuParticleRenderer() as unknown as RendererInternals;
    const uploads: number[] = [];
    const device = createDevice(uploads);
    const stats = createRenderStats(true);

    renderer._backend = { accountant: new GpuResourceAccountant(stats) };
    const resources = renderer._createResources(mode, mode.material, device);

    geometry.indices!.set([2, 1, 0]);
    geometry.invalidate();
    mode.build(system, system._storage);
    renderer._syncMeshBuffer(device, resources, mode);

    const bytes = (resources.indexBuffer as unknown as BufferDouble).bytes;

    expect(Array.from(new Uint16Array(bytes.buffer, 0, 3))).toEqual([2, 1, 0]);

    expect(stats.bufferUploadBytes).toBe(uploads.reduce((sum, bytes) => sum + bytes, 0));
    expect(stats.bufferUploadBytes).toBeGreaterThan(0);
    renderer._destroyResources(resources);
    mode.destroy();
    geometry.destroy();
    system.destroy();
  });
});
