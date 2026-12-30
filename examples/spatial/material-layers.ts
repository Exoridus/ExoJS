import { Application, Color, FixedResolutionCanvasSizing, Scene } from '@codexo/exojs';
import { SpatialEnvironment } from '@codexo/exojs/lighting/3d';
import { Graphics, type RenderingContext, Texture, TextureFormat } from '@codexo/exojs/rendering';
import { Camera3D, createBox3D, createCylinder3D, createQuad3D, createSphere3D, Mesh3D, Node3D, SpatialView } from '@codexo/exojs/spatial';
import { PbrEnvironment, PbrMaterial3D, type PbrMaterialOptions } from '@codexo/exojs/spatial/pbr';
import { Button, Label, Slider } from '@codexo/exojs/ui';
import { siteUITheme, startExample } from '@examples/runtime';
import { spatialBackend } from '@examples/spatial-showcase';

const studies = [
  {
    title: 'Car paint',
    key: 'clearcoatFactor',
    base: 0,
    min: 0,
    max: 1,
    start: 1,
    hint: 'Watch the sharp window reflection\nover the broad red highlight.',
  },
  {
    title: 'Polished resin',
    key: 'ior',
    base: 1.5,
    min: 1,
    max: 2.5,
    start: 2.35,
    hint: 'Higher IOR reflects more light\nat the center of the sphere.',
  },
  {
    title: 'Specular weight',
    key: 'specularFactor',
    base: 1,
    min: 0,
    max: 1,
    start: 0.1,
    hint: 'Lower the reflection weight.\nLook along the rim as well.',
  },
  {
    title: 'Night sign',
    key: 'emissiveStrength',
    base: 1,
    min: 0,
    max: 12,
    start: 8,
    hint: 'The lettering uses linear HDR.\nThe black backing stays dark.',
  },
] as const;

const accent = 0xffc48d;
const ink = 0xf3efe7;
const muted = 0xa2b4c3;

class MaterialLayers extends Scene {
  private readonly views: SpatialView[] = [];
  private readonly samples: Mesh3D[] = [];
  private readonly finishes: PbrMaterial3D[][] = [];
  private active = 0;
  private code!: Label;
  private amount!: Label;
  private reference!: Label;
  private hint!: Label;
  private field!: Label;
  private slider!: Slider;
  private underline!: Graphics;

  public override init(): void {
    this.ui.theme = siteUITheme();
    const camera = this.track(new Camera3D({ position: { x: 0, y: 2.55, z: 7 }, target: { x: 0, y: 1.55, z: 0 }, fovY: 0.65 }));
    const light = new SpatialEnvironment();
    light.sun.direction.set(-0.45, 0.8, 0.6);
    light.sun.intensity = 1.5;
    light.sun.color = [1, 0.92, 0.86];
    light.shadowExtent = 3;
    light.shadowEnabled = true;
    light.fogDensity = 0;
    const environment = this.track(studio());
    const sign = this.track(letters());
    const paint: PbrMaterialOptions = {
      environment,
      metallicFactor: 0.36,
      roughnessFactor: 0.52,
      baseColorFactor: [0.54, 0.016, 0.008, 1],
      clearcoatRoughnessFactor: 0.09,
    };
    const resin: PbrMaterialOptions = { environment, metallicFactor: 0, roughnessFactor: 0.21, baseColorFactor: [0.012, 0.105, 0.135, 1] };
    const panel: PbrMaterialOptions = {
      metallicFactor: 0,
      roughnessFactor: 0.8,
      baseColorFactor: [0.003, 0.009, 0.015, 1],
      emissiveFactor: [0.1, 0.55, 0.82],
      emissiveTexture: { texture: sign },
    };
    const sphere = this.track(createSphere3D(1.43, 96, 64));
    const plaque = this.track(createQuad3D(3.66, 1.83, { centeredY: true }));
    const plinth = this.track(createCylinder3D(1.53, 1.58, 0.17, 96));
    const floor = this.track(createBox3D(16, 0.1, 12));
    const graphite = this.track(
      new PbrMaterial3D({ environment, baseColorFactor: [0.038, 0.05, 0.065, 1], metallicFactor: 0.55, roughnessFactor: 0.34 }),
    );
    const matte = this.track(graphite.clone({ metallicFactor: 0, roughnessFactor: 0.92 }));

    for (const [i, options] of [paint, resin, resin, panel].entries()) {
      const left = this.track(new PbrMaterial3D(options));
      const right = this.track(left.clone());
      this.finishes.push([left, right]);

      for (const [side, finish] of [left, right].entries()) {
        const sample = new Mesh3D(i === 3 ? plaque : sphere, finish);
        sample.setPosition(0, i === 3 ? 1.26 : 1.61, 0);
        sample.visible = i === 0;
        this.samples.push(sample);

        if (i === 0) {
          const root = this.track(new Node3D());
          const view = this.track(
            new SpatialView(root, camera, {
              width: 448,
              height: 488,
              format: TextureFormat.Rgba16F,
              environment: light,
              clear: new Color(0x121e2b),
              present: false,
              shadowMapSize: 512,
            }),
          );
          view.display.setPosition(22 + side * 458, 130);
          this.views.push(view);
          this.root.addChild(view.display);
          root.addChild(new Mesh3D(floor, matte).setPosition(0, -0.05, 0), new Mesh3D(plinth, graphite).setPosition(0, 0.085, 0));
          this.stages.push(root);
        }

        this.stages[side].addChild(sample);
      }
    }

    this.controls();
  }

  private readonly stages: Node3D[] = [];

  private text(value: string, x: number, y: number, size: number, color = ink, code = false): Label {
    const label = new Label(value, {
      fontFamily: code ? 'monospace' : 'sans-serif',
      fontSize: size,
      fillColor: new Color(color),
    }).setPosition(x, y);
    this.ui.addChild(label);

    return label;
  }

  private controls(): void {
    this.text('EXOJS    /    MATERIAL STUDIES', 28, 25, 14, accent);
    this.text('Surface response', 26, 55, 34);

    for (const [i, study] of studies.entries()) {
      const button = new Button({
        label: study.title,
        width: 164,
        height: 44,
        fontSize: 15,
        cornerRadius: 4,
        color: new Color(0x1b2b39),
        hoverColor: new Color(0x2d4556),
        textColor: new Color(ink),
      }).setPosition(564 + i * 172, 46);
      button.onClick.add(() => this.select(i));
      this.ui.addChild(button);
    }

    this.underline = new Graphics();
    this.underline.fillColor = new Color(accent);
    this.underline.drawRectangle(0, 0, 164, 3);
    this.ui.addChild(this.underline);
    this.text('A    /    REFERENCE', 40, 152, 14, muted);
    this.text('B    /    EDIT', 498, 152, 14, accent);
    this.text('SINGLE VARIABLE', 958, 153, 13, accent);
    this.field = this.text('', 958, 193, 21, ink, true);
    this.amount = this.text('', 956, 244, 48);
    this.slider = new Slider({ width: 284, height: 30, min: 0, max: 1, value: 1, step: 0.001, thumbSize: 17 }).setPosition(958, 324);
    this.slider.onChange.add(value => this.adjust(value));
    this.ui.addChild(this.slider);
    this.hint = this.text('', 958, 383, 16, muted);
    this.text('LIVE CODE', 958, 486, 13, accent);
    this.code = this.text('', 958, 521, 16, ink, true);
    this.reference = this.text('', 40, 180, 16, ink, true);
    this.text('Identical cameras and lighting     /     Drag the slider to change only B.', 28, 657, 16, muted);
    this.text('RGBA16F    /    Reinhard', 958, 657, 15, muted);
    this.select(0);
  }

  private select(index: number): void {
    this.active = index;
    const study = studies[index];
    this.samples.forEach((mesh, i) => {
      mesh.visible = Math.floor(i / 2) === index;
    });
    this.field.text = study.key;
    this.hint.text = study.hint;
    this.reference.text = `${study.key} = ${study.base.toFixed(2)}`;
    this.underline.setPosition(564 + index * 172, 91);
    this.slider.value = (study.start - study.min) / (study.max - study.min);
    this.adjust(this.slider.value);
  }

  private adjust(fraction: number): void {
    const { key, min, max } = studies[this.active];
    const value = Number((min + (max - min) * fraction).toFixed(2));
    this.finishes[this.active][1][key] = value;
    this.amount.text = value.toFixed(2);
    this.code.text = `const edit = base.clone({\n  ${key}: ${this.amount.text},\n});`;
  }

  public override draw(context: RenderingContext): void {
    for (const view of this.views) {
      view.render(context);
    }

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

const letters = (): Texture => {
  const canvas = document.createElement('canvas');
  canvas.width = 1024;
  canvas.height = 512;
  const ctx = canvas.getContext('2d')!;
  ctx.fillStyle = '#000';
  ctx.fillRect(0, 0, 1024, 512);
  ctx.strokeStyle = '#fff';
  ctx.lineWidth = 7;
  ctx.strokeRect(26, 26, 972, 460);
  ctx.textAlign = 'center';
  ctx.fillStyle = '#fff';
  ctx.font = 'bold 174px sans-serif';
  ctx.fillText('RINSE', 512, 282);
  ctx.font = '44px monospace';
  ctx.fillText('NIGHT LAUNDRY   /   24 H', 512, 386);

  // The sign stays at a fixed size. Sample the same level on both backends.
  return Texture.fromPixels(
    {
      colorSpace: 'srgb',
      alphaMode: 'straight',
      levels: [
        {
          width: canvas.width,
          height: canvas.height,
          data: new Uint8Array(ctx.getImageData(0, 0, canvas.width, canvas.height).data.buffer),
        },
      ],
    },
    { premultiplyAlpha: false, generateMipMap: false },
  );
};

export const app = new Application({
  backend: { type: spatialBackend() },
  scenes: { MaterialLayers },
  canvas: { width: 1280, height: 720, mount: document.body, sizing: new FixedResolutionCanvasSizing() },
  rendering: { color: { workingFormat: 'hdr', toneMapping: 'reinhard' } },
  clearColor: new Color(0x010204),
});
await startExample(app, () => app.start(MaterialLayers));
