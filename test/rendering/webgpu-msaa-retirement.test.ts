import { Color } from '#core/Color';
import { Matrix } from '#math/Matrix';
import { Geometry } from '#rendering/geometry/Geometry';
import { Mesh } from '#rendering/mesh/Mesh';
import { RenderTexture } from '#rendering/texture/RenderTexture';

import { createMockBackend, createMockWebGpuEnvironment } from './webgpuMockEnvironment';

describe('WebGPU render-target resource retirement', () => {
  test.each([1, 4])('keeps disposed geometry buffers alive until its %ix pass submits', async sampleCount => {
    const environment = createMockWebGpuEnvironment();
    const backend = await createMockBackend(environment);
    const output = new RenderTexture(32, 32);
    output.sampleCount = sampleCount;
    const geometry = new Geometry({
      attributes: [{ name: 'a_position', size: 2, type: 'f32', normalized: false, offset: 0 }],
      vertexData: new Float32Array([0, 0, 16, 0, 0, 16]),
      indices: new Uint16Array([0, 1, 2]),
      stride: 8,
    });
    const mesh = new Mesh({ geometry });
    const createBuffer = backend.device.createBuffer.bind(backend.device);
    const retired: Array<ReturnType<typeof vi.spyOn>> = [];
    const submits = vi.spyOn(backend.device.queue, 'submit');

    vi.spyOn(backend.device, 'createBuffer').mockImplementation(descriptor => {
      const buffer = createBuffer(descriptor);

      if (descriptor.label?.startsWith('mesh:cached-geometry')) {
        retired.push(vi.spyOn(buffer, 'destroy'));
      }

      return buffer;
    });

    try {
      backend.setRenderTarget(output).clear();
      backend.drawInstanced(mesh, [Matrix.identity], [Color.white], 1);
      expect(backend.passCoordinator.acquirePass().sampleCount).toBe(sampleCount);
      expect(retired).toHaveLength(2);
      geometry.destroy();

      for (const destroy of retired) {
        expect(destroy).not.toHaveBeenCalled();
      }

      backend.passCoordinator.endPass();

      for (const destroy of retired) {
        expect(destroy).toHaveBeenCalledOnce();
        expect(submits.mock.invocationCallOrder.at(-1)).toBeLessThan(destroy.mock.invocationCallOrder[0]!);
      }
    } finally {
      backend.destroy();
      mesh.destroy();
      geometry.destroy();
      output.destroy();
      environment.restore();
    }
  });
});
