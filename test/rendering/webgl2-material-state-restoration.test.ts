import { MeshMaterial } from '#rendering/material/MeshMaterial';
import { Mesh } from '#rendering/mesh/Mesh';
import { MultiRenderTarget } from '#rendering/MultiRenderTarget';
import { Shader } from '#rendering/shader/Shader';
import { BlendModes, ScaleModes, TextureFormat, WrapModes } from '#rendering/types';

import { createWebGl2Harness } from '../perf/rendering/harness';

test('a failed scalar material draw restores sampler, attachment blending and depth/culling before retry', () => {
  const indexedBlend = vi.fn();
  const harness = createWebGl2Harness({
    extensions: {
      OES_draw_buffers_indexed: { blendEquationSeparateiOES: vi.fn(), blendFuncSeparateiOES: indexedBlend },
    },
  });
  const { backend, context: gl } = harness;
  const target = new MultiRenderTarget(32, 32, { formats: [TextureFormat.Rgba8, TextureFormat.Rgba8], depth: true });
  const material = new MeshMaterial({
    sampler: { scaleMode: ScaleModes.Nearest, wrapMode: WrapModes.ClampToEdge },
    blendModes: [BlendModes.Normal, BlendModes.Additive],
    pipeline: { depthTest: true, depthWrite: true, cullMode: 'back' },
    shader: new Shader({
      glsl: {
        vertex: `#version 300 es
in vec2 a_position;
void main() { gl_Position = vec4(a_position, 0.0, 1.0); }`,
        fragment: `#version 300 es
precision mediump float;
layout(location = 0) out vec4 color;
layout(location = 1) out vec4 other;
void main() { color = vec4(1.0); other = vec4(1.0); }`,
      },
    }),
  });
  const mesh = new Mesh({ vertices: new Float32Array([0, 0, 16, 0, 0, 16]), material });
  const sampler = vi.spyOn(gl, 'bindSampler');
  const globalBlend = vi.spyOn(gl, 'blendFuncSeparate');
  const depthMask = vi.spyOn(gl, 'depthMask');
  const disable = vi.spyOn(gl, 'disable');
  const release = vi.spyOn(mesh, '_releaseRenderData');
  const draw = vi.spyOn(gl, 'drawElements').mockImplementationOnce(() => {
    throw new Error('injected draw failure');
  });

  try {
    backend.setRenderTarget(target);
    backend.draw(mesh);
    expect(() => backend.flush()).toThrow('injected draw failure');

    expect(indexedBlend).toHaveBeenCalled();
    expect(sampler).toHaveBeenLastCalledWith(0, null);
    expect(globalBlend).toHaveBeenLastCalledWith(gl.ONE, gl.ONE_MINUS_SRC_ALPHA, gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
    expect(depthMask).toHaveBeenLastCalledWith(false);
    expect(disable).toHaveBeenCalledWith(gl.DEPTH_TEST);
    expect(disable).toHaveBeenCalledWith(gl.CULL_FACE);
    expect(release).not.toHaveBeenCalled();
    expect(mesh.destroyed).toBe(false);
    expect(backend.stats.drawCalls).toBe(0);

    backend.flush();
    expect(draw).toHaveBeenCalledTimes(2);
    expect(release).toHaveBeenCalledOnce();
    expect(backend.stats.drawCalls).toBe(1);
    backend.flush();
    expect(draw).toHaveBeenCalledTimes(2);
  } finally {
    vi.restoreAllMocks();
    harness.destroy();
    mesh.destroy();
    material.destroy();
    target.destroy();
  }
});
