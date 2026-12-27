import { Color, Scene, type Seconds } from '@codexo/exojs';
import { Graphics, ShaderFilter } from '@codexo/exojs/rendering';

class WaveFilterScene extends Scene {
  private time = 0;
  private readonly stripes = new Graphics();

  // #region guide:wave-filter
  private waveFilter = this.track(
    new ShaderFilter({
      glsl: {
        fragment: `#version 300 es
        precision mediump float;
        uniform sampler2D uTexture;
        uniform float uTime;
        uniform float uOrientation;
        in vec2 vUv;
        out vec4 fragColor;

        void main() {
            vec2 uv = vUv;
            uv.y += sin(uv.x * 12.0 + uTime * 3.0) * 0.03 * uOrientation;
            fragColor = texture(uTexture, uv);
        }
      `,
      },
      wgsl: `
      struct Uniforms { uTime: f32 };

      @group(0) @binding(1) var uTexture: texture_2d<f32>;
      @group(0) @binding(2) var uSampler: sampler;
      @group(0) @binding(3) var<uniform> uOrientation: f32;
      @group(1) @binding(0) var<uniform> uniforms: Uniforms;

      @fragment
      fn fragmentMain(@location(0) vUv: vec2<f32>) -> @location(0) vec4<f32> {
          var uv = vUv;
          uv.y += sin(uv.x * 12.0 + uniforms.uTime * 3.0) * 0.03 * uOrientation;
          return textureSample(uTexture, uSampler, uv);
      }
    `,
      uniforms: { uTime: 0 },
    }),
  );

  override init(): void {
    this.stripes.fillColor = Color.cyan;

    for (let i = 0; i < 8; i++) {
      this.stripes.drawRectangle(0, i * 12, 192, 6);
    }

    this.stripes.setPosition(32, 32);
    this.stripes.filters = [this.waveFilter];
    this.root.addChild(this.stripes);
  }

  override update(delta: Seconds): void {
    this.time += delta;
    this.waveFilter.setUniform('uTime', this.time);
  }
  // #endregion guide:wave-filter
}

export { WaveFilterScene };
