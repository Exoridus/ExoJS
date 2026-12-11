import { Color } from '#core/Color';
import type { Material } from '#rendering/material/Material';
import { MeshMaterial } from '#rendering/material/MeshMaterial';
import { SpriteMaterial } from '#rendering/material/SpriteMaterial';
import { Mesh } from '#rendering/mesh/Mesh';
import { Shader } from '#rendering/shader/Shader';
import { Sprite } from '#rendering/sprite/Sprite';

import { createWebGl2Harness } from '../perf/rendering/harness';
import { createCanvasTexture, createMockBackend, createMockWebGpuEnvironment } from './webgpuMockEnvironment';

const disposeCallbacks = (material: Material<never, never>): number =>
  (material as unknown as { _disposeCallbacks: Set<unknown> })._disposeCallbacks.size;

const meshShader = (): Shader =>
  new Shader({
    glsl: {
      vertex: `#version 300 es
in vec2 a_position;
void main() { gl_Position = vec4(a_position, 0.0, 1.0); }`,
      fragment: `#version 300 es
precision mediump float;
out vec4 color;
void main() { color = vec4(1.0); }`,
    },
  });

const spriteFragmentWgsl = `
@fragment
fn fragmentMain(input: VertexOutput) -> @location(0) vec4<f32> {
  return sampleBase(input.textureSlot, input.texcoord);
}
`.trim();

describe('shared materials do not retain destroyed renderers', () => {
  test('WebGL2: destroying one of two backends drops only its dispose subscription', () => {
    const first = createWebGl2Harness();
    const second = createWebGl2Harness();
    const material = new MeshMaterial({ shader: meshShader() });
    const mesh = new Mesh({ vertices: new Float32Array([0, 0, 16, 0, 0, 16]), material });

    try {
      first.backend.draw(mesh);
      first.backend.flush();
      second.backend.draw(mesh);
      second.backend.flush();
      expect(disposeCallbacks(material as never)).toBe(2);

      first.destroy();
      expect(disposeCallbacks(material as never)).toBe(1);

      second.destroy();
      expect(disposeCallbacks(material as never)).toBe(0);
    } finally {
      mesh.destroy();
      material.destroy();
    }
  });

  test('WebGPU: backend teardown leaves no subscription behind', async () => {
    const environment = createMockWebGpuEnvironment();
    const material = new SpriteMaterial({ shader: new Shader({ wgsl: spriteFragmentWgsl }) });
    const sprite = new Sprite(createCanvasTexture());
    sprite.material = material;

    try {
      const backend = await createMockBackend(environment);

      const frame = (): void => {
        backend.clear(Color.black);
        sprite.render(backend);
        backend.flush();
      };

      frame();
      expect(disposeCallbacks(material as never)).toBe(1);

      backend.destroy();
      expect(disposeCallbacks(material as never)).toBe(0);
    } finally {
      sprite.destroy();
      material.destroy();
      environment.restore();
    }
  });
});
