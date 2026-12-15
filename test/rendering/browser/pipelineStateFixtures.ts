import { expect } from 'vitest';

import { Color } from '#core/Color';
import { Matrix } from '#math/Matrix';
import { Container } from '#rendering/Container';
import { Geometry } from '#rendering/geometry/Geometry';
import { MeshMaterial } from '#rendering/material/MeshMaterial';
import type { PipelineState } from '#rendering/material/pipelineState';
import { Mesh } from '#rendering/mesh/Mesh';
import type { RenderBackend } from '#rendering/RenderBackend';
import { RenderBatch } from '#rendering/RenderBatch';
import { RenderingContext } from '#rendering/RenderingContext';
import { INSTANCE_TRANSFORM_GLSL, INSTANCE_TRANSFORM_WGSL } from '#rendering/shader/instanceContract';
import { Shader } from '#rendering/shader/Shader';
import { RenderTexture } from '#rendering/texture/RenderTexture';

const size = 32;

const material = (z: number, green: boolean, pipeline: Partial<PipelineState>, instanced: boolean): MeshMaterial => {
  const rgba = green ? '0.0, 1.0, 0.0, 1.0' : '1.0, 0.0, 0.0, 1.0';
  const glslPosition = instanced
    ? 'exoInstanceClipPosition(a_position, a_nodeIndex)'
    : '(u_projection * u_translation * vec3(a_position, 1.0)).xy';
  const wgslPosition = instanced
    ? 'exoInstanceClipPosition(input.position, input.nodeIndex)'
    : '(u_mesh.projection * u_mesh.translation * vec3<f32>(input.position, 1.0)).xy';

  return new MeshMaterial({
    pipeline,
    shader: new Shader({
      glsl: {
        vertex: `#version 300 es
${instanced ? INSTANCE_TRANSFORM_GLSL : 'in vec2 a_position; uniform mat3 u_projection; uniform mat3 u_translation;'}
void main() { gl_Position = vec4(${glslPosition}, ${(z * 2 - 1).toFixed(2)}, 1.0); }`,
        fragment: `#version 300 es
precision highp float;
out vec4 outColor;
void main() { outColor = vec4(${rgba}); }`,
      },
      wgsl: `${
        instanced
          ? INSTANCE_TRANSFORM_WGSL
          : `struct MeshUniforms { projection: mat3x3<f32>, translation: mat3x3<f32>, tint: vec4<f32> };
@group(0) @binding(0) var<uniform> u_mesh: MeshUniforms;`
      }
struct VertexInput { @location(0) position: vec2<f32>, ${instanced ? '@location(6) nodeIndex: u32,' : ''} };
@vertex fn vertexMain(input: VertexInput) -> @builtin(position) vec4<f32> { return vec4<f32>(${wgslPosition}, ${z.toFixed(2)}, 1.0); }
@fragment fn fragmentMain() -> @location(0) vec4<f32> { return vec4<f32>(${rgba}); }`,
    }),
  });
};

const quad = (): Geometry => {
  const xy = [0, 0, size, 0, size, size, 0, 0, size, size, 0, size];
  const data = new ArrayBuffer(6 * 20);
  const view = new DataView(data);

  for (let vertex = 0; vertex < 6; vertex++) {
    view.setFloat32(vertex * 20, xy[vertex * 2]!, true);
    view.setFloat32(vertex * 20 + 4, xy[vertex * 2 + 1]!, true);
    view.setUint32(vertex * 20 + 16, 0xffffffff, true);
  }

  return new Geometry({
    attributes: [
      { name: 'a_position', size: 2, type: 'f32', normalized: false, offset: 0 },
      { name: 'a_texcoord', size: 2, type: 'f32', normalized: false, offset: 8 },
      { name: 'a_color', size: 4, type: 'u8', normalized: true, offset: 16 },
    ],
    vertexData: data,
    stride: 20,
    usage: 'static',
  });
};

/** Fixed depth values, primary colors and analytical winding provide the pixel oracle. */
export const verifyPipelineStatePixels = async (backend: RenderBackend, instanced: boolean): Promise<void> => {
  const context = new RenderingContext(backend);
  const geometry = quad();
  const target = new RenderTexture(size, size, { depth: true });
  context.view = target.view;

  const draw = async (near: Partial<PipelineState>, far: Partial<PipelineState>, expected: readonly number[]): Promise<void> => {
    const nearMaterial = material(0.2, false, near, instanced);
    const farMaterial = material(0.8, true, far, instanced);
    const owned: Array<{ destroy(): void }> = [];

    try {
      backend.setRenderTarget(target);
      backend.clear(Color.black);

      if (instanced) {
        for (const current of [nearMaterial, farMaterial]) {
          const batch = new RenderBatch(geometry, current);
          owned.push(batch);
          batch.add(new Matrix(), Color.white);
          context.drawBatch(batch);
        }
      } else {
        const scene = new Container();
        owned.push(scene);
        scene.addChild(new Mesh({ geometry, material: nearMaterial }), new Mesh({ geometry, material: farMaterial }));
        context.render(scene);
      }

      backend.flush();
      backend.setRenderTarget(null);
      const pixels = await backend.readPixels(target, 16, 16, 1, 1);
      expect([...pixels]).toEqual(expected);
    } finally {
      for (const resource of owned) {
        resource.destroy();
      }

      nearMaterial.destroy();
      farMaterial.destroy();
    }
  };

  try {
    await draw({}, {}, [0, 255, 0, 255]);
    await draw({ depthTest: true, depthWrite: true }, { depthTest: true, depthWrite: true }, [255, 0, 0, 255]);
    await draw({ depthTest: true, depthWrite: false }, { depthTest: true, depthWrite: true }, [0, 255, 0, 255]);
    await draw({ depthWrite: true }, { depthTest: true, depthCompare: 'greater' }, [0, 255, 0, 255]);
    await draw({ depthWrite: true }, { depthTest: true, depthCompare: 'never' }, [255, 0, 0, 255]);
    // The projected quad has clockwise winding: (-1,1), (1,1), (1,-1).
    await draw({ cullMode: 'back', frontFace: 'ccw' }, { cullMode: 'back', frontFace: 'ccw' }, [0, 0, 0, 255]);
    await draw({ cullMode: 'back', frontFace: 'cw' }, { cullMode: 'back', frontFace: 'cw' }, [0, 255, 0, 255]);
    // Switching back to default state must not retain the last custom depth/cull state.
    await draw({}, {}, [0, 255, 0, 255]);
  } finally {
    target.destroy();
    geometry.destroy();
    context.destroy();
  }
};
