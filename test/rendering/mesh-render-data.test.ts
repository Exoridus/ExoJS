import { drawableHasOwnMaterial } from '#rendering/material/MaterialKey';
import { MeshMaterial } from '#rendering/material/MeshMaterial';
import { Mesh } from '#rendering/mesh/Mesh';
import { Shader } from '#rendering/shader/Shader';

const triangle = (): Float32Array => new Float32Array([0, 0, 10, 0, 0, 10]);

describe('internal mesh render data', () => {
  test('ordinary mesh render data follows the existing mutable arrays', () => {
    const vertices = triangle();
    const mesh = new Mesh({ vertices });

    expect(mesh._renderVertices).toBe(vertices);
    expect(mesh._renderIndices).toBeNull();
    expect(mesh._renderUvs).toBeNull();
    expect(mesh._renderColors).toBeNull();
    expect(mesh._renderGeometry).toBeNull();
    expect(mesh._renderMaterial).toBeNull();
    expect(mesh._renderVertexCount).toBe(3);
    expect(mesh._renderIndexCount).toBe(3);
    expect(mesh._renderIndexFormat).toBe('uint16');
    vertices[0] = 4;
    expect(mesh._renderVertices[0]).toBe(4);
    mesh.destroy();
  });

  test('ordinary subclass overrides retain their existing render semantics', () => {
    const authored = triangle();

    class CustomMesh extends Mesh {
      public override get vertices(): Float32Array {
        return authored;
      }
    }

    const mesh = new CustomMesh({ vertices: triangle() });

    expect(mesh._renderVertices).toBe(authored);
    mesh.destroy();
  });

  test('an internal look is classified without changing the public material', () => {
    const shader = new Shader({
      glsl: {
        vertex: '#version 300 es\nvoid main(){gl_Position=vec4(0.0);}',
        fragment: '#version 300 es\nprecision highp float;out vec4 c;void main(){c=vec4(1.0);}',
      },
    });
    const material = new MeshMaterial({ shader });

    class NativeMesh extends Mesh {
      public override get _renderMaterial(): MeshMaterial {
        return material;
      }
    }

    const mesh = new NativeMesh({ vertices: triangle() });

    expect(mesh.material).toBeNull();
    expect(drawableHasOwnMaterial(mesh)).toBe(true);
    mesh.destroy();
    material.destroy();
  });
});
