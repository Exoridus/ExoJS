import { Scene, type Seconds } from '@codexo/exojs';
import { Mesh, MeshMaterial, Shader } from '@codexo/exojs/rendering';

// #region guide:wave-shader
const waveShader = new Shader({
  glsl: {
    vertex: `#version 300 es
layout(location = 0) in vec2 a_position;
uniform mat3 u_projection;
uniform mat3 u_translation;
uniform float u_time;
void main() {
  vec2 p = a_position;
  p.y += 12.0 * sin(p.x * 0.04 + u_time);
  gl_Position = vec4((u_projection * u_translation * vec3(p, 1.0)).xy, 0.0, 1.0);
}`,
    fragment: `#version 300 es
precision mediump float;
out vec4 fragColor;
void main() { fragColor = vec4(0.08, 0.7, 0.85, 1.0); }`,
  },
  wgsl: `
struct MeshUniforms { projection: mat3x3<f32>, translation: mat3x3<f32>, tint: vec4<f32> };
@group(0) @binding(0) var<uniform> u_mesh: MeshUniforms;
@group(2) @binding(0) var<uniform> u_time: f32;

@vertex
fn vertexMain(@location(0) position: vec2<f32>) -> @builtin(position) vec4<f32> {
  let p = vec2<f32>(position.x, position.y + 12.0 * sin(position.x * 0.04 + u_time));
  let clip = u_mesh.projection * u_mesh.translation * vec3<f32>(p, 1.0);
  return vec4<f32>(clip.xy, 0.0, 1.0);
}

@fragment
fn fragmentMain() -> @location(0) vec4<f32> { return vec4<f32>(0.08, 0.7, 0.85, 1.0); }`,
});
// #endregion guide:wave-shader

class WaveScene extends Scene {
  // #region guide:wave-time
  private readonly material = this.track(new MeshMaterial({ shader: waveShader, uniforms: { u_time: 0 } }));
  private elapsed = 0;

  override update(delta: Seconds): void {
    this.elapsed += delta;
    this.material.setUniform('u_time', this.elapsed);
  }
  // #endregion guide:wave-time

  // #region guide:wave-mesh
  override init(): void {
    const ribbon = new Mesh({
      material: this.material,
      vertices: new Float32Array([-60, -10, -60, 10, 0, -10, 0, 10, 60, -10, 60, 10]),
      indices: new Uint16Array([0, 1, 2, 2, 1, 3, 2, 3, 4, 4, 3, 5]),
    });
    ribbon.setPosition(this.app.width / 2, this.app.height / 2);
    this.root.addChild(ribbon);
  }
  // #endregion guide:wave-mesh
}

export { WaveScene };
