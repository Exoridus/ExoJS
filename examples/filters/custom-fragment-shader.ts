import { Application, Color, FixedResolutionCanvasSizing, Scene, SceneState, type Seconds } from '@codexo/exojs';
import { Shader, ShaderFilter, Sprite, UniformType } from '@codexo/exojs/rendering';
import { assets } from '@codexo/exojs-assets';
import { startExample, unitsPerCssPixel } from '@examples/runtime';

const UV_GRID = assets.textures.uvGrid256;

// Both shaders share one uniform schema. uOrientation maps top-down pointer
// coordinates to the texture's vertical axis on each backend.
const glsl = `#version 300 es
precision mediump float;
uniform sampler2D uTexture;
uniform float uOrientation;
in vec2 vUv;
out vec4 fragColor;
void main() {
  vec2 pointer = vec2(uniforms.uPointer.x, 0.5 + (uniforms.uPointer.y - 0.5) * uOrientation);
  vec2 delta = vUv - pointer;
  float distanceToPointer = length(delta);
  float ripple = sin(distanceToPointer * 22.0 - uniforms.uTime * 5.0);
  float falloff = exp(-distanceToPointer * 5.0);
  vec2 uv = vUv + normalize(delta + vec2(0.001)) * ripple * falloff * 0.045;
  fragColor = texture(uTexture, uv);
}`;
const wgsl = `
@group(0) @binding(1) var uTexture:texture_2d<f32>;
@group(0) @binding(2) var uSampler:sampler;
@group(0) @binding(3) var<uniform> uOrientation: f32;
@fragment fn fragmentMain(@location(0) vUv: vec2<f32>) -> @location(0) vec4<f32> {
    let pointer = vec2<f32>(uniforms.uPointer.x, 0.5 + (uniforms.uPointer.y - 0.5) * uOrientation);
    let delta = vUv - pointer;
    let distanceToPointer = length(delta);
    let ripple = sin(distanceToPointer * 22.0 - uniforms.uTime * 5.0);
    let falloff = exp(-distanceToPointer * 5.0);
    let uv = vUv + normalize(delta + vec2<f32>(0.001)) * ripple * falloff * 0.045;
    return textureSample(uTexture, uSampler, uv);
}`;

const warpShader = new Shader({
  glsl: { fragment: glsl },
  wgsl,
  uniformSchema: { uTime: UniformType.Float, uPointer: UniformType.Vec2 },
});

class CustomFragmentShaderScene extends Scene {
  private time = 0;
  private filter!: ShaderFilter<typeof warpShader.uniformSchema>;
  private sprite!: Sprite;

  override init(): void {
    const app = this.app;
    this.filter = this.track(new ShaderFilter({ shader: warpShader }));
    this.sprite = new Sprite(this.loader.get(UV_GRID)).setAnchor(0.5);
    this.sprite.filters = [this.filter];
    this.root.addChild(this.sprite);
    app.input.onPointerDown.add(this.onMove);
    this.filter.uniforms.uPointer.set(0.5, 0.5);
    app.input.onPointerMove.add(this.onMove);
  }

  // The filter's input spans the sprite's world bounds, not the canvas, so
  // the pointer is mapped through the view into that rectangle.
  private readonly onMove = (_pointer: unknown, x: number, y: number): void => {
    if (this.state !== SceneState.Active) {
      return;
    }

    const world = this.app.rendering.view.screenToWorld(x, y);
    const bounds = this.sprite.getBounds();

    this.filter.uniforms.uPointer.set((world.x - bounds.x) / bounds.width, (world.y - bounds.y) / bounds.height);
  };

  override update(delta: Seconds): void {
    const { width, height } = this.app;
    const scale = unitsPerCssPixel(this.app, this.app.canvas as HTMLCanvasElement);
    const size = Math.max(1, Math.min(width - 32 * scale, height - 32 * scale));
    this.sprite.setScale(size / 256).setPosition(width / 2, height / 2);
    this.time += delta;
    this.filter.uniforms.uTime.set(this.time);
  }

  override destroy(): void {
    this.app.input.onPointerDown.remove(this.onMove);
    this.app.input.onPointerMove.remove(this.onMove);
  }
}

const app = new Application({
  scenes: { CustomFragmentShaderScene },
  canvas: {
    width: 1280,
    height: 720,
    mount: document.body,
    sizing: new FixedResolutionCanvasSizing(),
  },
  clearColor: Color.black,
});

await startExample(app, () => app.start(CustomFragmentShaderScene));
