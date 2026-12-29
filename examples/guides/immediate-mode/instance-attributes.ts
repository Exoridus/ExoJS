import { Color, Scene, type Seconds } from '@codexo/exojs';
import { Matrix } from '@codexo/exojs/math';
import {
  Geometry,
  INSTANCE_TRANSFORM_GLSL,
  INSTANCE_TRANSFORM_WGSL,
  MeshMaterial,
  RenderBatch,
  type RenderingContext,
  Shader,
} from '@codexo/exojs/rendering';

// #region guide:batch-glsl
const glsl = {
  vertex: `#version 300 es
${INSTANCE_TRANSFORM_GLSL}
in vec2 a_offset;
in float a_phase;
out float v_opacity;
void main() {
  gl_Position = vec4(exoInstanceClipPosition(a_position + a_offset, a_nodeIndex), 0.0, 1.0);
  v_opacity = exoInstanceTint(a_nodeIndex).a * (0.5 + 0.5 * sin(a_phase));
}`,
  fragment: `#version 300 es
precision mediump float;
in float v_opacity;
out vec4 fragColor;
void main() { fragColor = vec4(vec3(0.1, 0.8, 1.0) * v_opacity, v_opacity); }`,
};
// #endregion guide:batch-glsl

// #region guide:batch-wgsl
const wgsl = `${INSTANCE_TRANSFORM_WGSL}
struct Input {
  @location(0) position: vec2<f32>,
  @location(6) nodeIndex: u32,
  @location(7) offset: vec2<f32>,
  @location(8) phase: f32,
};
struct Output {
  @builtin(position) position: vec4<f32>,
  @location(0) opacity: f32,
};
@vertex fn vertexMain(input: Input) -> Output {
  var out: Output;
  out.position = vec4<f32>(exoInstanceClipPosition(input.position + input.offset, input.nodeIndex), 0.0, 1.0);
  out.opacity = exoInstanceTint(input.nodeIndex).a * (0.5 + 0.5 * sin(input.phase));
  return out;
}
@fragment fn fragmentMain(input: Output) -> @location(0) vec4<f32> {
  return vec4<f32>(vec3<f32>(0.1, 0.8, 1.0) * input.opacity, input.opacity);
}`;
// #endregion guide:batch-wgsl

class SparkFieldScene extends Scene {
  private readonly geometry = this.track(
    new Geometry({
      attributes: [{ name: 'a_position', size: 2, type: 'f32', normalized: false, offset: 0 }],
      vertexData: new Float32Array([0, 0, 8, 0, 4, 8]),
      stride: 8,
      usage: 'static',
    }),
  );
  private readonly scratch = this.track(new Matrix());
  private readonly data = { a_offset: [0, 0], a_phase: 0 };
  private elapsed = 0;

  // #region guide:instance-attributes
  private readonly material = this.track(new MeshMaterial({ shader: new Shader({ glsl, wgsl }) }));
  private readonly batch = this.track(
    new RenderBatch(this.geometry, this.material, {
      instanceAttributes: [
        { name: 'a_offset', format: 'float32x2' },
        { name: 'a_phase', format: 'float32' },
      ],
    }),
  );
  // #endregion guide:instance-attributes

  override update(delta: Seconds): void {
    this.elapsed += delta;
  }

  // #region guide:instance-data
  override draw(context: RenderingContext): void {
    this.batch.clear();

    for (let i = 0; i < 64; i++) {
      this.scratch.set(1, 0, 20 + (i % 16) * 16, 0, 1, 20 + Math.floor(i / 16) * 24);
      this.data.a_offset[1] = 4 * Math.sin(this.elapsed + i);
      this.data.a_phase = this.elapsed * 2 + i;
      this.batch.add(this.scratch, Color.white, this.data);
    }

    context.drawBatch(this.batch);
  }
  // #endregion guide:instance-data
}

export { SparkFieldScene };
