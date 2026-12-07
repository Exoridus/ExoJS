/**
 * The mesh renderer's draw-call list must not keep meshes, materials, commands
 * or textures reachable once the frame it was recorded for is over, nor after
 * the renderer is disconnected from its backend.
 */

import { Mesh } from '#rendering/mesh/Mesh';
import { WebGpuMeshRenderer } from '#rendering/webgpu/WebGpuMeshRenderer';

interface Internals {
  _drawCalls: unknown[];
  _drawCallCount: number;
  _resetFrame(): void;
  onDisconnect(): void;
}

const withRecordedDrawCall = (): { internals: Internals; mesh: Mesh } => {
  const internals = new WebGpuMeshRenderer() as unknown as Internals;
  const mesh = new Mesh({ vertices: new Float32Array([0, 0, 2, 0, 0, 2]) });

  internals._drawCalls[0] = { mesh, customShader: null, command: null, texture: {} };
  internals._drawCallCount = 1;

  return { internals, mesh };
};

describe('WebGpuMeshRenderer draw-call retention', () => {
  test('the end of a frame drops the recorded draw calls', () => {
    const { internals, mesh } = withRecordedDrawCall();
    const release = vi.spyOn(mesh, '_releaseRenderData');

    try {
      internals._resetFrame();

      expect(internals._drawCalls.length).toBe(0);
      expect(release).toHaveBeenCalledOnce();
    } finally {
      mesh.destroy();
    }
  });

  test('disconnect drops the recorded draw calls', () => {
    const { internals, mesh } = withRecordedDrawCall();
    const release = vi.spyOn(mesh, '_releaseRenderData');

    try {
      internals.onDisconnect();

      expect(internals._drawCalls.length).toBe(0);
      expect(release).toHaveBeenCalledOnce();
    } finally {
      mesh.destroy();
    }
  });
});
