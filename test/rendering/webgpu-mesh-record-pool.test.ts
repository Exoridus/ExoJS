import { MeshMaterial } from '#rendering/material/MeshMaterial';
import { Mesh } from '#rendering/mesh/Mesh';
import { type DrawCommand, RenderEntryKind } from '#rendering/plan/renderCommand';
import { Shader } from '#rendering/shader/Shader';
import { RenderTexture } from '#rendering/texture/RenderTexture';
import { Texture } from '#rendering/texture/Texture';
import { BlendModes } from '#rendering/types';
import { WebGpuMeshRenderer } from '#rendering/webgpu/WebGpuMeshRenderer';

import { createMockBackend, createMockWebGpuEnvironment } from './webgpuMockEnvironment';

interface Internals {
  readonly _drawCalls: Array<Record<string, unknown>>;
  readonly _drawCallPool: unknown[];
  readonly _drawCallCount: number;
}

const triangle = (): Mesh => new Mesh({ vertices: new Float32Array([0, 0, 8, 0, 0, 8]) });

const expectReleased = (record: Record<string, unknown>): void => {
  expect(record).toMatchObject({ mesh: null, customShader: null, command: null, texture: null, automaticMesh: null });
};

describe('WebGPU mesh queue record pool', () => {
  test('reuses a released record across material, texture, command and index-format changes', async () => {
    const environment = createMockWebGpuEnvironment();
    const backend = await createMockBackend(environment);
    const renderer = new WebGpuMeshRenderer();
    const internals = renderer as unknown as Internals;
    const material = new MeshMaterial({
      shader: new Shader({
        wgsl: '@fragment fn fragmentMain(input: VertexOutput) -> @location(0) vec4<f32> { return vec4<f32>(1.0); }',
      }),
    });
    const texture = new RenderTexture(2, 2);
    const first = new Mesh({ vertices: new Float32Array([0, 0, 8, 0, 0, 8]), indices: new Uint32Array([0, 1, 2]), material, texture });
    const next = new Mesh({ vertices: new Float32Array([0, 0, 8, 0, 0, 8, 8, 0, 8, 8, 0, 8]) });
    first.blendMode = BlendModes.Additive;
    const command: DrawCommand = {
      kind: RenderEntryKind.Draw,
      drawable: first,
      nodeIndex: 0,
      seq: 0,
      zIndex: 0,
      material: first._getOrComputeMaterialKey(backend),
      groupIndex: 0,
      minX: 0,
      minY: 0,
      maxX: 8,
      maxY: 8,
    };

    try {
      renderer.connect(backend);
      backend._prepareDrawCommand(command);
      renderer.render(first);
      const record = internals._drawCalls[0]!;
      expect(record).toMatchObject({ mesh: first, customShader: material, command, texture, indexFormat: 'uint32' });
      renderer.flush();
      expect(internals._drawCalls).toEqual([]);
      expectReleased(record);

      backend._endDrawPlan();
      backend.resetStats();
      renderer.render(next);
      expect(internals._drawCalls[0]).toBe(record);
      expect(record).toMatchObject({
        mesh: next,
        customShader: null,
        command: null,
        texture: Texture.white,
        blendMode: BlendModes.Normal,
        premultiplySample: backend.shouldPremultiplyTextureSample(Texture.white),
        dataRevision: next._renderDataRevision,
        vertexByteOffset: 0,
        vertexCount: 6,
        indexByteOffset: 0,
        indexCount: 6,
        indexFormat: 'uint16',
        batchLength: 1,
        automaticMesh: null,
      });
      renderer.flush();
      expect(backend.stats.drawCalls).toBe(1);
      expectReleased(record);
    } finally {
      renderer.destroy();
      backend.destroy();
      first.destroy();
      next.destroy();
      material.destroy();
      texture.destroy();
      environment.restore();
    }
  });

  test('allocates only to the largest pending queue and releases every used slot after smaller flushes', async () => {
    const environment = createMockWebGpuEnvironment();
    const backend = await createMockBackend(environment);
    const renderer = new WebGpuMeshRenderer();
    const internals = renderer as unknown as Internals;
    const mesh = triangle();
    const records = new Set<Record<string, unknown>>();
    let largestQueue = 0;

    try {
      renderer.connect(backend);

      for (const count of [4, 1, 3, 7, 2, 7]) {
        backend.resetStats();

        for (let index = 0; index < count; index++) {
          renderer.render(mesh);
        }

        expect(new Set(internals._drawCalls).size).toBe(count);

        for (const record of internals._drawCalls) {
          records.add(record);
        }

        largestQueue = Math.max(largestQueue, count);
        expect(records.size).toBe(largestQueue);
        renderer.flush();
        expect(backend.stats.drawCalls).toBe(count);
        expect(internals._drawCallCount).toBe(0);

        for (const record of records) {
          expectReleased(record);
        }
      }
    } finally {
      renderer.destroy();
      backend.destroy();
      mesh.destroy();
      environment.restore();
    }
  });

  test('a failed flush retains the queue and lease until retry succeeds', async () => {
    const environment = createMockWebGpuEnvironment();
    const backend = await createMockBackend(environment);
    const renderer = new WebGpuMeshRenderer();
    const internals = renderer as unknown as Internals;
    const mesh = triangle();
    const release = vi.spyOn(mesh, '_releaseRenderData');

    try {
      renderer.connect(backend);
      renderer.render(mesh);
      const record = internals._drawCalls[0]!;
      vi.spyOn(backend.passCoordinator, 'acquirePass').mockImplementationOnce(() => {
        throw new Error('pass failed');
      });

      expect(() => renderer.flush()).toThrow('pass failed');
      expect(internals._drawCalls[0]).toBe(record);
      expect(record['mesh']).toBe(mesh);
      expect(internals._drawCallCount).toBe(1);
      expect(release).not.toHaveBeenCalled();

      renderer.flush();
      expect(release).toHaveBeenCalledOnce();
      expectReleased(record);
      renderer.render(mesh);
      expect(internals._drawCalls[0]).toBe(record);
      renderer.flush();
      expect(backend.stats.drawCalls).toBe(2);
    } finally {
      vi.restoreAllMocks();
      renderer.destroy();
      backend.destroy();
      mesh.destroy();
      environment.restore();
    }
  });

  test('failed lease acquisition preserves free slots and disconnect drops the pool before reconnect', async () => {
    const environment = createMockWebGpuEnvironment();
    const backend = await createMockBackend(environment);
    const renderer = new WebGpuMeshRenderer();
    const internals = renderer as unknown as Internals;
    const mesh = triangle();

    try {
      renderer.connect(backend);
      renderer.render(mesh);
      const record = internals._drawCalls[0]!;
      renderer.flush();
      vi.spyOn(mesh, '_retainRenderData').mockImplementationOnce(() => {
        throw new Error('lease transfer failed');
      });

      expect(() => renderer.render(mesh)).toThrow('lease transfer failed');
      expect(internals._drawCallCount).toBe(0);
      renderer.render(mesh);
      expect(internals._drawCalls[0]).toBe(record);
      renderer.disconnect();
      expectReleased(record);
      expect(internals._drawCalls).toEqual([]);
      expect(internals._drawCallPool).toEqual([]);

      renderer.connect(backend);
      renderer.render(mesh);
      expect(internals._drawCalls[0]).not.toBe(record);
      renderer.destroy();
      expect(internals._drawCallPool).toEqual([]);
    } finally {
      vi.restoreAllMocks();
      renderer.disconnect();
      backend.destroy();
      mesh.destroy();
      environment.restore();
    }
  });
});
