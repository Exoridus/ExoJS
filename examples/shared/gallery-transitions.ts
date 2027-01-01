import {
  Color,
  SceneTransition,
  type SceneTransitionEnvironment,
  type SceneTransitionFrame,
  type SceneTransitionRequirements,
  type SceneTransitionSession,
  type Seconds,
} from '@codexo/exojs';
import { Ease } from '@codexo/exojs/animation';
import { Graphics, type RenderingContext, Shader, ShaderFilter, Sprite, UniformType } from '@codexo/exojs/rendering';

export const galleryDissolveShader = new Shader({
  glsl: {
    fragment: `#version 300 es
precision highp float;
uniform sampler2D uTexture;
uniform float uOrientation;
in vec2 vUv;
out vec4 fragColor;
void main() {
  vec2 uv = vec2(vUv.x, 0.5 + (vUv.y - 0.5) * uOrientation);
  vec2 cell = floor(uv * vec2(64.0, 40.0));
  float noise = fract(52.9829189 * fract(dot(cell, vec2(0.06711056, 0.00583715))));
  float coverage = 1.0 - smoothstep(noise - 0.04, noise + 0.04, uniforms.uProgress * 1.08 - 0.04);
  fragColor = texture(uTexture, vUv) * coverage;
}`,
  },
  wgsl: `
@group(0) @binding(1) var uTexture: texture_2d<f32>;
@group(0) @binding(2) var uSampler: sampler;
@group(0) @binding(3) var<uniform> uOrientation: f32;
@fragment fn fragmentMain(@location(0) vUv: vec2<f32>) -> @location(0) vec4<f32> {
  let uv = vec2<f32>(vUv.x, 0.5 + (vUv.y - 0.5) * uOrientation);
  let cell = floor(uv * vec2<f32>(64.0, 40.0));
  let noise = fract(52.9829189 * fract(dot(cell, vec2<f32>(0.06711056, 0.00583715))));
  let coverage = 1.0 - smoothstep(noise - 0.04, noise + 0.04, uniforms.uProgress * 1.08 - 0.04);
  return textureSample(uTexture, uSampler, vUv) * coverage;
}`,
  uniformSchema: { uProgress: UniformType.Float },
});

type GalleryEffect = 'iris' | 'dissolve' | 'snapshot';

class GalleryTransitionSession implements SceneTransitionSession {
  public readonly placement = 'screen';
  private elapsed = 0;
  private readonly sprite = new Sprite(null);
  private readonly circle: Graphics | null;
  private readonly filter: ShaderFilter<typeof galleryDissolveShader.uniformSchema> | null;

  public constructor(
    private readonly effect: GalleryEffect,
    private readonly environment: SceneTransitionEnvironment,
  ) {
    this.circle = effect === 'iris' ? new Graphics() : null;
    this.filter = effect === 'dissolve' ? new ShaderFilter({ shader: galleryDissolveShader }) : null;

    if (this.circle) {
      this.circle.fillColor = Color.white;
      // Tessellation depends on the source radius, so a unit circle would show polygon edges when enlarged.
      this.circle.drawCircle(0, 0, 128);
      this.sprite.mask = this.circle;
    }

    if (this.filter) {
      this.sprite.filters = [this.filter];
    }

    environment.commit();
  }

  public get done(): boolean {
    return this.environment.committed && this.elapsed >= 0.9;
  }

  public update(delta: Seconds): void {
    if (this.environment.committed) {
      this.elapsed = Math.min(0.9, this.elapsed + Math.max(0, delta));
    }
  }

  public render(context: RenderingContext, frame: SceneTransitionFrame): void {
    if (!frame.committed || frame.outgoing === null) {
      return;
    }

    const bounds = context.screenView.getBounds();
    const width = bounds.right - bounds.left;
    const height = bounds.bottom - bounds.top;
    const progress = this.elapsed / 0.9;
    const eased = Ease.cubicOut(progress);

    // The director owns this texture; only the sprite belongs to the session.
    this.sprite.texture = frame.outgoing;
    this.sprite.setPosition(bounds.left, bounds.top);
    this.sprite.width = width;
    this.sprite.height = height;

    if (this.circle) {
      this.circle.setPosition(bounds.left + width / 2, bounds.top + height / 2);
      this.circle.setScale((Math.hypot(width, height) * 1.01 * (1 - eased)) / 256);
    }

    if (this.filter) {
      this.filter.uniforms.uProgress.set(progress);
    }

    if (this.effect === 'snapshot') {
      this.sprite.setAnchor(0.5).setPosition(bounds.left + width / 2, bounds.top + height / 2);
      this.sprite.width = width * (1 + eased * 0.28);
      this.sprite.height = height * (1 + eased * 0.28);
      this.sprite.rotation = eased * 4;
      this.sprite.tint.a = 1 - eased;
    }

    context.render(this.sprite, { view: context.screenView });
  }

  public destroy(): void {
    this.sprite.destroy();
    this.filter?.destroy();
    this.circle?.destroy();
  }
}

export class GallerySceneTransition extends SceneTransition {
  public constructor(private readonly effect: GalleryEffect) {
    super();
  }

  public override getRequirements(): SceneTransitionRequirements {
    return { outgoingFrame: 'snapshot', currentFrame: 'direct' };
  }

  protected override createSession(environment: SceneTransitionEnvironment): SceneTransitionSession {
    return new GalleryTransitionSession(this.effect, environment);
  }
}

export const drawLandscape = (sky: Graphics, observatory: boolean, accent: Color): void => {
  sky.fillColor = new Color(230, 238, 247, 0.55);

  for (let i = 0; i < 38; i++) {
    sky.drawCircle(((i * 137) % 680) - 340, ((i * 71) % 220) - 190, i % 5 === 0 ? 2 : 1);
  }

  sky.fillColor = new Color(accent.r, accent.g, accent.b, 0.12);
  sky.drawCircle(165, -105, 66);
  sky.fillColor = accent;
  sky.drawCircle(165, -105, observatory ? 30 : 19);
  sky.fillColor = observatory ? new Color(65, 49, 83) : new Color(24, 67, 78);
  sky.drawPolygon([-360, 115, -280, -30, -160, 60, -55, -85, 80, 80, 215, -20, 360, 110]);
  sky.fillColor = observatory ? new Color(43, 35, 62) : new Color(16, 51, 65);
  sky.drawPolygon([-360, 160, -270, 65, -170, 105, -45, 15, 90, 115, 240, 60, 360, 150]);

  if (observatory) {
    sky.fillColor = new Color(143, 115, 151);
    sky.drawCircle(-35, 20, 68);
    sky.fillColor = new Color(91, 72, 112);
    sky.drawRectangle(-103, 20, 136, 101);
    sky.fillColor = new Color(41, 33, 58);
    sky.drawRectangle(-110, 94, 150, 30);
    sky.fillColor = accent;
    sky.drawRectangle(-82, 38, 94, 5);
    sky.drawRectangle(-15, -38, 12, 62);
    sky.drawPolygon([-18, -40, 36, -68, 47, -50, -7, -22]);
  } else {
    sky.fillColor = new Color(125, 170, 175);
    sky.drawPolygon([-80, 110, -65, -58, -20, -58, -5, 110]);
    sky.fillColor = accent;
    sky.drawRectangle(-72, -74, 59, 19);
    sky.fillColor = new Color(42, 89, 100);
    sky.drawPolygon([-82, -74, -42, -108, -3, -74]);
    sky.drawRectangle(-46, 70, 15, 40);
    sky.fillColor = new Color(40, 103, 111);
    sky.drawRectangle(-350, 122, 700, 60);
    sky.fillColor = new Color(123, 232, 210, 0.25);

    for (let i = 0; i < 10; i++) {
      sky.drawRectangle(-315 + i * 68, 138 + (i % 3) * 12, 38, 2);
    }
  }

  sky.fillColor = observatory ? new Color(26, 23, 40) : new Color(10, 31, 41);
  sky.drawPolygon([-360, 180, -270, 152, -170, 168, -85, 110, 50, 125, 150, 163, 280, 145, 360, 180]);
};
