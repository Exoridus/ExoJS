import { Application, Color, FixedResolutionCanvasSizing, Scene, type Seconds } from '@codexo/exojs';
import { Keyboard, type Pointer } from '@codexo/exojs/input';
import { type RenderingContext, RenderTexture, ShaderFilter, Sprite, TextureFormat } from '@codexo/exojs/rendering';
import { FluidField, FluidSource, MacCormackAdvection } from '@codexo/exojs/vfx';
import { startExample } from '@examples/runtime';

const width = 960;
const height = 540;
const pigments = [
  [1, 0, 0],
  [0, 1, 0],
  [0, 0, 1],
] as const;

// Treat the three dye channels as independent pigments. Interpolate the solver's
// nearest-sampled cells before mapping concentration to fine, luminous veins.
const marble = () =>
  new ShaderFilter({
    glsl: {
      fragment: `#version 300 es
precision highp float;
uniform highp sampler2D uTexture;
in vec2 vUv;
out vec4 fragColor;
void main() {
  vec2 cell = 1.0 / vec2(textureSize(uTexture, 0));
  vec2 f = fract(vUv / cell - 0.5);
  vec2 p = vUv - f * cell;
  vec3 ink = mix(mix(texture(uTexture, p), texture(uTexture, p + vec2(cell.x, 0)), f.x),
                 mix(texture(uTexture, p + vec2(0, cell.y)), texture(uTexture, p + cell), f.x), f.y).rgb;
  float d = dot(ink, vec3(1));
  float vein = pow(0.5 + 0.5 * cos(18.0 * log(1.0 + d)), 6.0);
  vec3 color = ink.r * vec3(0.005, 0.94, 1.15) + ink.g * vec3(0.20, 0.018, 1.15) + ink.b * vec3(1.65, 0.16, 0.018);
  color *= (0.12 + 5.0 * vein) / (0.25 + d);
  fragColor = vec4(color + vec3(0.001, 0.002, 0.012), 1.0);
}`,
    },
    wgsl: `
@group(0) @binding(1) var uTexture: texture_2d<f32>;
@group(0) @binding(2) var uSampler: sampler;
@fragment fn fragmentMain(@location(0) uv: vec2f) -> @location(0) vec4f {
  let cell = 1.0 / vec2f(textureDimensions(uTexture));
  let f = fract(uv / cell - 0.5);
  let p = uv - f * cell;
  let ink = mix(mix(textureSample(uTexture, uSampler, p), textureSample(uTexture, uSampler, p + vec2f(cell.x, 0)), f.x),
                mix(textureSample(uTexture, uSampler, p + vec2f(0, cell.y)), textureSample(uTexture, uSampler, p + cell), f.x), f.y).rgb;
  let d = dot(ink, vec3f(1));
  let vein = pow(0.5 + 0.5 * cos(18.0 * log(1.0 + d)), 6.0);
  var color = ink.r * vec3f(0.005, 0.94, 1.15) + ink.g * vec3f(0.20, 0.018, 1.15) + ink.b * vec3f(1.65, 0.16, 0.018);
  color *= (0.12 + 5.0 * vein) / (0.25 + d);
  return vec4f(color + vec3f(0.001, 0.002, 0.012), 1.0);
}`,
  });

class InkScene extends Scene {
  private readonly fluid = this.track(
    new FluidField({
      bounds: { x: 0, y: 0, width, height },
      width: 320,
      height: 180,
      pressureIterations: 20,
      advection: new MacCormackAdvection(),
      vorticity: 4,
      buoyancy: 0,
      smokeWeight: 0,
      velocityDissipation: 0.35,
      densityDissipation: 0.52,
    }),
  );
  private readonly finish = this.track(marble());
  private readonly surface = this.track(new RenderTexture(width, height, { format: TextureFormat.Rgba16F }));
  private readonly jets = pigments.map((color, i) => new FluidSource({ color, radius: 76, spin: i === 1 ? -230 : 230, density: 4.2 }));
  private elapsed = 0;
  private color = 0;
  private readonly brush = new FluidSource({ enabled: false, radius: 60, density: 3, spin: 270 });
  private dragging: Pointer | null = null;
  private x = width / 2;
  private y = height / 2;

  override init(): void {
    this.root.addChild(new Sprite(this.surface));
    this.fluid.addSource(this.brush);

    for (const jet of this.jets) {
      this.fluid.addSource(jet);
    }

    this.app.input.onPointerDown.add(this.begin);
    this.app.input.onPointerMove.add(this.stir);
    this.app.input.onPointerUp.add(this.end);
    this.app.input.onPointerCancel.add(this.end);
    this.app.onBackendRestored.add(this.reset);
    this.inputs.onTrigger(Keyboard.Space, () => this.drop(this.x, this.y));
    this.inputs.onTrigger(Keyboard.R, this.reset);
    this.reset();
  }

  private readonly reset = (): void => {
    this.fluid.reset();
    this.elapsed = this.color = 0;
    this.dragging = null;
    this.x = width / 2;
    this.y = height / 2;

    // Curl a ribbon through the entire bath on the first simulation step.
    for (let i = 0; i < 19; i++) {
      const t = i / 18;
      this.fluid.impulse({
        x: t * width,
        y: 270 + 105 * Math.sin(t * Math.PI * 2.5 - 2),
        radius: 65 + 58 * Math.sin(t * Math.PI),
        density: 0.92 + 0.65 * Math.sin(i * 2.5),
        color: pigments[Math.floor(i / 4) % 3],
        spin: 330 * Math.sin(i * 1.35),
        velocityY: 170 * Math.cos(i * 2),
      });
    }
  };

  private drop(x: number, y: number): void {
    this.color = (this.color + 1) % pigments.length;
    this.fluid.impulse({ x, y, radius: 110, density: 2, color: pigments[this.color], spin: 360, radialVelocity: 175 });
  }

  private readonly begin = (pointer: Pointer, x: number, y: number): void => {
    if (this.dragging && pointer !== this.dragging) {
      return;
    }

    this.x = x;
    this.y = y;
    this.dragging = pointer;
    this.drop(x, y);
  };

  private readonly stir = (pointer: Pointer, x: number, y: number): void => {
    if (this.dragging && pointer !== this.dragging) {
      return;
    }

    const dx = x - this.x;
    const dy = y - this.y;

    if (this.dragging) {
      // Fill the gaps between consecutive events, even during a fast swipe.
      const count = Math.min(12, Math.ceil(Math.hypot(dx, dy) / 22));

      for (let i = 1; i <= count; i++) {
        this.fluid.impulse({
          x: this.x + (dx * i) / count,
          y: this.y + (dy * i) / count,
          radius: 55,
          velocityX: (dx * 14) / count,
          velocityY: (dy * 14) / count,
          spin: 42,
          density: 0.65,
          color: pigments[this.color],
        });
      }
    }

    this.x = x;
    this.y = y;
  };

  private readonly end = (pointer: Pointer): void => {
    if (pointer === this.dragging) {
      this.dragging = null;
    }
  };

  override update(delta: Seconds): void {
    const dt = Math.min(delta, 1 / 20);
    this.elapsed += dt;

    for (const [i, jet] of this.jets.entries()) {
      const a = this.elapsed * 0.94 + (i * Math.PI * 2) / 3;
      jet.x = 480 + 300 * Math.sin(a);
      jet.y = 270 + 132 * Math.sin(a * 2);
      jet.velocityX = 420 * Math.cos(a);
      jet.velocityY = 410 * Math.cos(2 * a);
      jet.enabled = !this.dragging;
    }

    this.brush.enabled = this.dragging !== null;
    this.brush.x = this.x;
    this.brush.y = this.y;
    this.brush.color = pigments[this.color];
    this.fluid.update(dt);
  }

  override draw(context: RenderingContext): void {
    this.fluid.execute(context.backend);
    // The field swaps textures as it advances. Sample the latest one.
    this.finish.apply(context.backend, this.fluid.dye.texture, this.surface);
    context.render(this.root);
  }

  override destroy(): void {
    this.app.input.onPointerDown.remove(this.begin);
    this.app.input.onPointerMove.remove(this.stir);
    this.app.input.onPointerUp.remove(this.end);
    this.app.input.onPointerCancel.remove(this.end);
    this.app.onBackendRestored.remove(this.reset);
    super.destroy();
  }
}

const app = new Application({
  scenes: { InkScene },
  canvas: { width, height, mount: document.body, sizing: new FixedResolutionCanvasSizing() },
  rendering: { color: { workingFormat: 'hdr', toneMapping: 'reinhard' } },
  clearColor: new Color(0x060c25),
});
await startExample(app, () => app.start(InkScene));
