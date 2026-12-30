import { Application, Color, FixedResolutionCanvasSizing, Scene, type Seconds } from '@codexo/exojs';
import { Keyboard } from '@codexo/exojs/input';
import { ShaderFilter, Sprite, Texture, View } from '@codexo/exojs/rendering';
import { assets } from '@codexo/exojs-assets';

const glsl = `#version 300 es
precision mediump float;
uniform vec2 uCenter;
uniform vec2 uViewSize;
uniform sampler2D uTexture;
in vec2 vUv;
out vec4 fragColor;
float gridLine(vec2 p, float s, float w) {
    vec2 g = abs(fract(p / s - 0.5) - 0.5) / fwidth(p / s);
    float m = min(g.x, g.y);
    return 1.0 - smoothstep(w, w + 1.0, m);
}
void main() {
    vec2 world = (vUv - 0.5) * uViewSize + uCenter;
    float fine = gridLine(world, 40.0, 0.8) * 0.35;
    float bold = gridLine(world, 200.0, 1.1) * 0.7;
    vec3 base = vec3(0.06, 0.07, 0.09);
    vec3 col = base + vec3(0.22, 0.50, 0.70) * max(fine, bold);
    if (abs(world.x) < 1.0) col = vec3(0.95, 0.42, 0.42);
    if (abs(world.y) < 1.0) col = vec3(0.42, 0.95, 0.42);
    fragColor = vec4(col, 1.0);
}`;

const wgsl = `
@group(0) @binding(1) var uTexture: texture_2d<f32>;
@group(0) @binding(2) var uSampler: sampler;
struct Uniforms { uCenter: vec2<f32>, _pad0: vec2<f32>, uViewSize: vec2<f32> };
@group(1) @binding(0) var<uniform> uniforms: Uniforms;
fn gridLine(p: vec2<f32>, s: f32, w: f32) -> f32 {
    let c = abs(fract(p / s - vec2<f32>(0.5)) - vec2<f32>(0.5));
    let m = min(c.x, c.y) * 120.0;
    return 1.0 - smoothstep(w, w + 1.0, m);
}
@fragment fn fragmentMain(@location(0) vUv: vec2<f32>) -> @location(0) vec4<f32> {
    let world = (vUv - vec2<f32>(0.5)) * uniforms.uViewSize + uniforms.uCenter;
    let fine = gridLine(world, 40.0, 0.8) * 0.35;
    let bold = gridLine(world, 200.0, 1.1) * 0.7;
    var col = vec3<f32>(0.06, 0.07, 0.09) + vec3<f32>(0.22, 0.50, 0.70) * max(fine, bold);
    if (abs(world.x) < 1.0) { col = vec3<f32>(0.95, 0.42, 0.42); }
    if (abs(world.y) < 1.0) { col = vec3<f32>(0.42, 0.95, 0.42); }
    return vec4<f32>(col, 1.0);
}`;

class InfiniteGridScene extends Scene {
  private view!: View;
  private move = { x: 0, y: 0, zoom: 0 };
  private sprite!: Sprite;
  private filter!: ShaderFilter;
  private readonly grid = new Texture(assets.textures.uvGrid256.source);

  override async load(): Promise<void> {
    await this.assets.load(this.grid);
  }

  override init(): void {
    const app = this.app;
    const { width, height } = app;

    this.view = new View(0, 0, width, height);
    this.sprite = new Sprite(this.grid);
    this.sprite.width = width;
    this.sprite.height = height;
    this.filter = this.track(
      new ShaderFilter({ glsl: { fragment: glsl }, wgsl, uniforms: { uCenter: [0, 0], uViewSize: [width, height] } }),
    );
    this.sprite.filters = [this.filter];
    this.root.addChild(this.sprite);
    this.inputs.onActive(Keyboard.A, () => {
      this.move.x = -1;
    });
    this.inputs.onStop(Keyboard.A, () => {
      if (this.move.x < 0) {
        this.move.x = 0;
      }
    });
    this.inputs.onActive(Keyboard.D, () => {
      this.move.x = 1;
    });
    this.inputs.onStop(Keyboard.D, () => {
      if (this.move.x > 0) {
        this.move.x = 0;
      }
    });
    this.inputs.onActive(Keyboard.W, () => {
      this.move.y = -1;
    });
    this.inputs.onStop(Keyboard.W, () => {
      if (this.move.y < 0) {
        this.move.y = 0;
      }
    });
    this.inputs.onActive(Keyboard.S, () => {
      this.move.y = 1;
    });
    this.inputs.onStop(Keyboard.S, () => {
      if (this.move.y > 0) {
        this.move.y = 0;
      }
    });
    this.inputs.onActive(Keyboard.Q, () => {
      this.move.zoom = -1;
    });
    this.inputs.onStop(Keyboard.Q, () => {
      if (this.move.zoom < 0) {
        this.move.zoom = 0;
      }
    });
    this.inputs.onActive(Keyboard.E, () => {
      this.move.zoom = 1;
    });
    this.inputs.onStop(Keyboard.E, () => {
      if (this.move.zoom > 0) {
        this.move.zoom = 0;
      }
    });
  }

  override update(delta: Seconds): void {
    this.view.move(this.move.x * 340 * delta, this.move.y * 340 * delta);
    this.view.setZoom(Math.max(0.2, this.view.zoomLevel + this.move.zoom * delta));
    this.filter.setUniform('uCenter', [this.view.center.x, this.view.center.y]);
    this.filter.setUniform('uViewSize', [this.view.width, this.view.height]);
  }
}

const app = new Application({
  scenes: { InfiniteGridScene },
  canvas: {
    width: 1280,
    height: 720,
    mount: document.body,
    sizing: new FixedResolutionCanvasSizing(),
  },
  clearColor: Color.black,
});

await app.start(InfiniteGridScene);
