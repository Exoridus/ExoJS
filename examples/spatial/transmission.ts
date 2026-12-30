import { Application, Color, FixedResolutionCanvasSizing, Scene, type Seconds } from '@codexo/exojs';
import { SpatialEnvironment } from '@codexo/exojs/lighting/3d';
import { type RenderingContext, Texture, TextureFormat } from '@codexo/exojs/rendering';
import { Camera3D, createBox3D, createCylinder3D, createQuad3D, createSphere3D, Mesh3D, Node3D, SpatialView } from '@codexo/exojs/spatial';
import { PbrEnvironment, PbrMaterial3D } from '@codexo/exojs/spatial/pbr';
import { Button, Label, Slider } from '@codexo/exojs/ui';
import { siteUITheme, startExample } from '@examples/runtime';
import { spatialBackend } from '@examples/spatial-showcase';

const ivory = 0xf6f5ee;
const muted = 0x9caec0;
const mint = 0x70edcb;

// A fixed print behind the objects makes the difference between tint and ray displacement visible.
const printTexture = (): Texture => {
  const canvas = document.createElement('canvas');
  canvas.width = 2048;
  canvas.height = 768;
  const ctx = canvas.getContext('2d')!;
  const sky = ctx.createLinearGradient(0, 0, 0, 768);
  sky.addColorStop(0, '#122338');
  sky.addColorStop(0.55, '#56a3ab');
  sky.addColorStop(1, '#ffb67e');
  ctx.fillStyle = sky;
  ctx.fillRect(0, 0, 2048, 768);
  ctx.fillStyle = '#ffae71';
  ctx.beginPath();
  ctx.arc(1040, 365, 220, 0, Math.PI * 2);
  ctx.fill();

  for (let i = 0; i < 34; i++) {
    ctx.beginPath();

    for (let x = 0; x <= 2048; x += 2) {
      const y = 300 + i * 12 + 82 * Math.sin(x * 0.006 + i * 0.085) + 32 * Math.cos(x * 0.014 - i * 0.035);
      ctx.lineTo(x, y);
    }

    ctx.lineTo(2048, 768);
    ctx.lineTo(0, 768);
    ctx.closePath();
    ctx.fillStyle = i % 6 === 0 ? '#ffe9b8' : i % 2 === 0 ? '#3ad3c6' : '#091729';
    ctx.fill();
  }

  return Texture.fromPixels(
    {
      colorSpace: 'srgb',
      alphaMode: 'straight',
      levels: [{ width: 2048, height: 768, data: new Uint8Array(ctx.getImageData(0, 0, 2048, 768).data.buffer) }],
    },
    { premultiplyAlpha: false },
  );
};

class Transmission extends Scene {
  private view!: SpatialView;
  private rig!: PbrEnvironment;
  private readonly light = new SpatialEnvironment();
  private moving = true;
  private phase = 0;
  private readonly resets: Array<() => void> = [];

  public override init(): void {
    this.ui.theme = siteUITheme();
    const root = this.track(new Node3D());
    const camera = this.track(new Camera3D({ position: { x: 0, y: 2.4, z: 13 }, target: { x: 0, y: 1.26, z: 0 }, fovY: 0.31 }));
    this.rig = this.track(studio());
    this.light.shadowEnabled = false;
    this.light.fogDensity = 0;
    this.light.sun.direction.set(-0.6, 0.65, 0.5);
    this.light.sun.intensity = 2.2;
    this.view = this.track(
      new SpatialView(root, camera, {
        width: 1224,
        height: 408,
        format: TextureFormat.Rgba16F,
        environment: this.light,
        clear: new Color(0x102234),
        present: false,
      }),
    );
    this.root.addChild(this.view.display.setPosition(28, 94));
    const mural = this.track(
      new PbrMaterial3D({
        metallicFactor: 0,
        baseColorFactor: [0, 0, 0, 1],
        emissiveFactor: [1, 1, 1],
        emissiveStrength: 1.9,
        emissiveTexture: { texture: this.track(printTexture()) },
      }),
    );
    const graphite = this.track(
      new PbrMaterial3D({ environment: this.rig, metallicFactor: 0.52, roughnessFactor: 0.31, baseColorFactor: [0.038, 0.058, 0.084, 1] }),
    );
    const trim = this.track(graphite.clone({ baseColorFactor: [0.52, 0.34, 0.14, 1], metallicFactor: 0.9, roughnessFactor: 0.19 }));
    root.addChild(
      new Mesh3D(this.track(createQuad3D(15, 5.63, { centeredY: true })), mural).setPosition(0, 1.15, -2.5),
      new Mesh3D(this.track(createBox3D(18, 0.15, 10)), graphite).setPosition(0, -0.075, 0),
    );
    const base = this.track(createCylinder3D(1.02, 1.02, 0.33, 80));
    const ring = this.track(createCylinder3D(1.025, 1.025, 0.025, 80));
    const sphere = this.track(createSphere3D(0.955, 96, 64));
    const pane = this.track(createBox3D(1.62, 1.91, 0.055));
    const clear = this.track(
      new PbrMaterial3D({ environment: this.rig, metallicFactor: 0, roughnessFactor: 0.055, transmissionFactor: 1, thicknessFactor: 1.55 }),
    );
    const frosted = this.track(clear.clone({ roughnessFactor: 0.8 }));
    const tinted = this.track(clear.clone({ attenuationColor: [0.055, 0.6, 0.86], attenuationDistance: 1.15 }));
    const thin = this.track(clear.clone({ thicknessFactor: 0, baseColorFactor: [1, 0.55, 0.26, 1] }));
    const opaque = this.track(graphite.clone({ metallicFactor: 0, baseColorFactor: [0.82, 0.28, 0.075, 1], roughnessFactor: 0.29 }));
    const names = ['Clear', 'Frosted', 'Blue volume', 'Thin sheet', 'Opaque'];

    for (const [i, surface] of [clear, frosted, tinted, thin, opaque].entries()) {
      const x = (i - 2) * 2.36;
      root.addChild(
        new Mesh3D(base, graphite).setPosition(x, 0.165, 0),
        new Mesh3D(ring, trim).setPosition(x, 0.27, 0),
        new Mesh3D(i === 3 ? pane : sphere, surface).setPosition(x, 1.285, 0).setRotationEuler(i === 3 ? -0.32 : 0),
      );
      this.label(`0${i + 1}`, 63 + i * 239, 522, 14, mint);
      this.label(names[i], 94 + i * 239, 518, 19, ivory);
    }

    this.label('Glass studies', 28, 25, 36, ivory);
    this.label('TRANSMISSION     /     VOLUME', 290, 40, 14, mint);
    this.button('Toggle light motion', 874, 198, () => {
      this.moving = !this.moving;
    });
    this.button('Reset', 1084, 168, () => {
      for (const reset of this.resets) {
        reset();
      }

      this.phase = 0;
      this.moving = true;
      this.illuminate();
    });
    this.control(28, '01   Refractive index', 1, 2.4, 1.5, v => {
      clear.ior = v;
    });
    this.control(343, '02   Roughness', 0, 1, 0.8, v => {
      frosted.roughnessFactor = v;
    });
    this.control(658, '03   Thickness', 0, 3.5, 1.55, v => {
      tinted.thicknessFactor = v;
    });
    this.control(973, '04   Transmission', 0, 1, 1, v => {
      thin.transmissionFactor = v;
    });
    this.label('Follow the wave lines through each sample. The orange sphere stays opaque.', 28, 675, 16, muted);
  }

  private label(value: string, x: number, y: number, size: number, color: number): Label {
    const label = new Label(value, { fontFamily: 'sans-serif', fontSize: size, fillColor: new Color(color) }).setPosition(x, y);
    this.ui.addChild(label);

    return label;
  }

  private button(label: string, x: number, width: number, action: () => void): void {
    const button = new Button({
      label,
      width,
      height: 44,
      fontSize: 16,
      cornerRadius: 6,
      color: new Color(0x192937),
      hoverColor: new Color(0x275168),
      textColor: new Color(ivory),
    }).setPosition(x, 26);
    button.onClick.add(action);
    this.ui.addChild(button);
  }

  private control(x: number, title: string, min: number, max: number, value: number, apply: (n: number) => void): void {
    this.label(title, x, 583, 17, muted);
    const number = this.label(value.toFixed(2), x + 233, 580, 21, mint);
    const slider = new Slider({ width: 278, height: 32, min, max, value, step: 0.01, thumbSize: 17 }).setPosition(x, 614);

    const change = (n: number): void => {
      number.text = n.toFixed(2);
      apply(n);
    };

    slider.onChange.add(change);
    this.ui.addChild(slider);
    this.resets.push(() => {
      slider.value = value;
      change(value);
    });
  }

  private illuminate(): void {
    this.rig.rotation = Math.sin(this.phase) * 0.84;
    this.light.sun.direction.set(-0.6 + Math.sin(this.phase) * 0.85, 0.65, 0.5);
  }

  public override update(delta: Seconds): void {
    if (this.moving) {
      this.phase += delta * 0.44;
      this.illuminate();
    }
  }

  public override draw(context: RenderingContext): void {
    this.view.render(context);
    context.render(this.root);
  }
}

// Broad ceiling, narrow white window, cool edge strip. Authored in linear radiance.
const studio = (): PbrEnvironment => {
  const data = new Float32Array(128 * 64 * 3);

  for (let y = 0; y < 64; y++) {
    for (let x = 0; x < 128; x++) {
      const u = x / 128,
        v = y / 64;
      const window = u > 0.5 && u < 0.665 && v > 0.2 && v < 0.42 && Math.abs(u - 0.58) > 0.007 ? 10 : 0;
      const edge = u > 0.04 && u < 0.085 && v > 0.22 && v < 0.6 ? 7 : 0;
      const sky = 0.07 + Math.max(0, 0.5 - v) * 1.6;
      data.set([sky + window + edge * 0.42, sky + window * 0.94 + edge * 0.75, sky + window * 0.86 + edge], (y * 128 + x) * 3);
    }
  }

  return new PbrEnvironment({ width: 128, height: 64, data }, { sampleCount: 128 });
};

export const app = new Application({
  backend: { type: spatialBackend() },
  scenes: { Transmission },
  canvas: { width: 1280, height: 720, mount: document.body, sizing: new FixedResolutionCanvasSizing() },
  rendering: { color: { workingFormat: 'hdr', toneMapping: 'reinhard' } },
  clearColor: new Color(0x010204),
});
await startExample(app, () => app.start(Transmission));
