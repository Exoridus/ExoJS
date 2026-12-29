import { Application, Color, FixedResolutionCanvasSizing } from '@codexo/exojs';
import { Vector3 } from '@codexo/exojs/math';
import { DataTexture, Graphics, type RenderingContext, ScaleModes, TextureFormat, WrapModes } from '@codexo/exojs/rendering';
import { createBox3D, createCylinder3D, createQuad3D, createSphere3D, createTorus3D } from '@codexo/exojs/spatial';
import { PbrEnvironment, type PbrEnvironmentSource, PbrMaterial3D } from '@codexo/exojs/spatial/pbr';
import { Label, Slider } from '@codexo/exojs/ui';
import { siteUITheme, startExample } from '@examples/runtime';
import { spatialBackend, SpatialShowcaseScene } from '@examples/spatial-showcase';

/** Ordinary meshes share one reusable environment and the same native renderer as the other spatial examples. */
class MaterialEnvironmentScene extends SpatialShowcaseScene {
  protected readonly heading = 'Material & Environment Studio';
  protected readonly subtitle = 'One copper color. Two material responses. Light you can turn.';
  protected readonly instructions = 'Drag the controls  ·  Right-drag orbit  ·  Scroll zoom  ·  Click a sample to inspect it';
  protected override readonly spatialFormat = TextureFormat.Rgba16F;
  private environment!: PbrEnvironment;
  private metal!: PbrMaterial3D;
  private dielectric!: PbrMaterial3D;
  private rotating = false;
  private rotationControl!: Slider;
  private readonly projected = new Vector3();
  private readonly captions: Array<{ label: Label; position: Vector3 }> = [];

  protected override buildWorld(): void {
    const support = this.app.backend.getColorFormatCapabilities(TextureFormat.Rgba16F);

    if (!support.renderable || !support.filterable) {
      throw new Error('The material studio requires native renderable/filterable RGBA16F textures.');
    }

    this.ui.theme = siteUITheme();
    this.distance = 19;
    this.pitch = 0.45;
    this.yaw = 0.025;
    this.targetY = 1.1;
    this.view.viewport.width = 0.75;
    this.view.clear = new Color(0x121e29);
    this.atmosphere.fogDensity = 0;
    this.atmosphere.ambientIntensity = 0;
    this.atmosphere.sun.direction.set(-0.45, 0.8, 0.6);
    this.atmosphere.sun.color = [1, 0.9, 0.76];
    this.atmosphere.sun.intensity = 1.7;
    this.atmosphere.shadowExtent = 9;
    this.environment = this.track(new PbrEnvironment(studioRadiance(), { intensity: 1, rotation: (20 * Math.PI) / 180 }));
    this.buildSamples();
    this.buildControls();
    const spin = this.command('Turn light', 934, () => {
      this.rotating = !this.rotating;
      spin.label = this.rotating ? 'Hold light' : 'Turn light';
    });
  }

  private buildSamples(): void {
    const floor = this.material(
      new PbrMaterial3D({
        baseColorFactor: [0.075, 0.1, 0.12, 1],
        metallicFactor: 0,
        roughnessFactor: 0.78,
        environment: this.environment,
      }),
    );
    const pedestal = this.material(
      new PbrMaterial3D({
        baseColorFactor: [0.16, 0.2, 0.22, 1],
        metallicFactor: 0.45,
        roughnessFactor: 0.35,
        environment: this.environment,
      }),
    );
    this.mesh(this.geometry(createBox3D(14, 0.5, 8.5, { aoBottom: 1 })), floor, 0, -0.3, 0).name = 'Matte studio floor';
    const sphere = this.geometry(createSphere3D(1.25, 64, 32));
    const plinth = this.geometry(createCylinder3D(1.62, 1.62, 0.25, 64));
    this.metal = this.material(
      new PbrMaterial3D({
        baseColorFactor: [0.74, 0.28, 0.095, 1],
        metallicFactor: 1,
        roughnessFactor: 0.28,
        environment: this.environment,
      }),
    );
    this.dielectric = this.material(
      new PbrMaterial3D({
        baseColorFactor: [0.74, 0.28, 0.095, 1],
        metallicFactor: 0,
        roughnessFactor: 0.28,
        environment: this.environment,
      }),
    );
    this.mesh(sphere, this.metal, -2.25, 1.5, 1.75).name = 'Copper · adjustable metallic response';
    this.mesh(sphere, this.dielectric, 2.25, 1.5, 1.75).name = 'Copper pigment · dielectric response';

    for (const x of [-2.25, 2.25]) {
      this.mesh(plinth, pedestal, x, 0.125, 1.75);
    }

    this.caption('01   METALLIC', -2.25, 0.12, 3.35);
    this.caption('02   DIELECTRIC', 2.25, 0.12, 3.35);
    const normal = this.track(normalTexture());
    const ceramic = this.material(
      new PbrMaterial3D({
        baseColorFactor: [0.055, 0.32, 0.44, 1],
        metallicFactor: 0,
        roughnessFactor: 0.38,
        environment: this.environment,
        normalTexture: {
          texture: normal,
          scale: [2, 2],
          sampler: { minFilter: ScaleModes.Linear, magFilter: ScaleModes.Linear, wrapS: WrapModes.Repeat, wrapT: WrapModes.Repeat },
        },
      }),
    );
    this.mesh(this.geometry(createSphere3D(0.78, 48, 24)), ceramic, -4.5, 0.82, -2.05).name = 'Normal mapped ceramic';
    const emissive = this.material(
      new PbrMaterial3D({
        baseColorFactor: [0.02, 0.1, 0.12, 1],
        emissiveFactor: [0.15, 2.2, 2.8],
        metallicFactor: 0,
        roughnessFactor: 0.4,
        environment: this.environment,
      }),
    );
    this.mesh(this.geometry(createTorus3D(0.6, 0.17, 48, 16)), emissive, -1.5, 0.95, -2.05).setRotationEuler(Math.PI / 2, 0, 0).name =
      'Emissive ceramic ring';
    const coverage = this.track(coverageTexture());
    const cutout = this.material(
      new PbrMaterial3D({
        baseColorFactor: [0.72, 0.55, 0.24, 1],
        metallicFactor: 0.8,
        roughnessFactor: 0.32,
        baseColorTexture: { texture: coverage },
        alphaMode: 'MASK',
        alphaCutoff: 0.5,
        doubleSided: true,
        environment: this.environment,
      }),
    );
    const panel = this.geometry(createQuad3D(1.6, 1.8));
    this.mesh(panel, cutout, 1.5, 0.12, -2.05).name = 'Perforated brass · alpha mask with cutout shadows';
    const blend = this.material(
      new PbrMaterial3D({
        baseColorFactor: [0.08, 0.48, 0.7, 0.48],
        metallicFactor: 0,
        roughnessFactor: 0.2,
        alphaMode: 'BLEND',
        doubleSided: true,
        environment: this.environment,
      }),
    );
    this.mesh(panel, blend, 4.5, 0.12, -1.7).name = 'Cyan coverage · alpha blend';
    this.mesh(this.geometry(createSphere3D(0.58, 32, 16)), pedestal, 4.5, 0.8, -2.55).name = 'Opaque sample behind alpha coverage';
    this.caption('NORMAL MAP', -4.5, 0.1, -0.9);
    this.caption('EMISSIVE', -1.5, 0.1, -0.9);
    this.caption('ALPHA MASK', 1.5, 0.1, -0.9);
    this.caption('ALPHA BLEND', 4.5, 0.1, -0.9);
  }

  private buildControls(): void {
    const panel = new Graphics();
    panel.fillColor = new Color(0x10232b, 0.98);
    panel.drawRectangle(974, 138, 276, 488);
    panel.fillColor = new Color(0xe4c891);
    panel.drawRectangle(994, 159, 32, 2);
    this.ui.addChild(panel);
    this.ui.addChild(
      new Label('LIGHT & SURFACE', { fontSize: 16, fontWeight: '700', fillColor: new Color(0xfff0d4) }).setPosition(994, 175),
    );
    this.control('Roughness · both spheres', 218, 0.05, 1, 0.28, 0.01, value => {
      this.metal.roughnessFactor = value;
      this.dielectric.roughnessFactor = value;
    });
    this.control('Metallic · left sphere', 290, 0, 1, 1, 0.01, value => {
      this.metal.metallicFactor = value;
    });
    this.control('Environment intensity', 362, 0, 2, 1, 0.02, value => {
      this.environment.intensity = value;
    });
    this.rotationControl = this.control('Environment rotation', 434, 0, 360, 20, 0, value => {
      this.environment.rotation = (value * Math.PI) / 180;
    });
    this.control('Direct light intensity', 506, 0, 4, 1.7, 0.05, value => {
      this.atmosphere.sun.intensity = value;
    });
    const note = new Label('Shared light, distinct surfaces.\nTurn direct light off to isolate reflections.', {
      fontSize: 11,
      fillColor: new Color(0xb7cbcb),
    });
    note.setPosition(994, 575);
    this.ui.addChild(note);
  }

  private control(
    title: string,
    y: number,
    min: number,
    max: number,
    value: number,
    step: number,
    change: (value: number) => void,
  ): Slider {
    const label = new Label(title, { fontSize: 12, fillColor: new Color(0xdce9e3) }).setPosition(994, y);
    const valueLabel = new Label(value.toFixed(max > 10 ? 0 : 2), {
      fontSize: 12,
      fontWeight: '700',
      fillColor: new Color(0xe4c891),
    }).setPosition(1202, y);
    const slider = new Slider({ width: 232, height: 22, thumbSize: 14, min, max, value, step }).setPosition(994, y + 23);
    slider.onChange.add(next => {
      valueLabel.text = next.toFixed(max > 10 ? 0 : 2);
      change(next);
    });
    this.ui.addChild(label, valueLabel, slider);

    return slider;
  }

  private caption(text: string, x: number, y: number, z: number): void {
    const label = new Label(text, { fontSize: 11, fontWeight: '600', fillColor: new Color(0xe6d6b7) });
    this.ui.addChild(label);
    this.captions.push({ label, position: new Vector3(x, y, z) });
  }

  protected override stepWorld(delta: number): void {
    if (this.rotating && delta > 0) {
      this.rotationControl.value = (this.rotationControl.value + delta * 20) % 360;
    }
  }

  protected override beforeSpatial(_context: RenderingContext): void {
    this.camera.sync(this.app.backend.backendType === 'webgpu' ? 'webgpu' : 'webgl2', 960 / 720);

    for (const caption of this.captions) {
      caption.label.visible =
        this.camera.worldToScreen(caption.position, 960, 720, this.projected) && this.projected.y > 122 && this.projected.y < 634;
      caption.label.setPosition(this.projected.x - caption.label.width * 0.5, this.projected.y + 9);
    }
  }
}

/** Linear HDR radiance from two softboxes and a cool ceiling, authored once at scene creation. */
const studioRadiance = (): PbrEnvironmentSource => {
  const width = 128;
  const height = 64;
  const data = new Float32Array(width * height * 3);

  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const u = (x + 0.5) / width;
      const v = (y + 0.5) / height;
      const ceiling = Math.max(0, Math.cos(v * Math.PI));
      const warm = Math.exp(-(((u - 0.61) / 0.075) ** 6 + ((v - 0.4) / 0.2) ** 6));
      const cool = Math.exp(-(((u - 0.16) / 0.055) ** 6 + ((v - 0.43) / 0.22) ** 6));
      const offset = (y * width + x) * 3;
      data[offset] = 0.07 + ceiling * 0.12 + warm * 6 + cool * 1.2;
      data[offset + 1] = 0.1 + ceiling * 0.18 + warm * 4.8 + cool * 2.2;
      data[offset + 2] = 0.15 + ceiling * 0.3 + warm * 3.4 + cool * 3.6;
    }
  }

  return { width, height, data };
};

const normalTexture = (): DataTexture<TextureFormat.Rgba8> => {
  const texture = new DataTexture({ width: 64, height: 64, format: TextureFormat.Rgba8 });

  for (let y = 0; y < 64; y++) {
    for (let x = 0; x < 64; x++) {
      const nx = Math.cos((x * Math.PI) / 8) * 0.35;
      const ny = Math.sin((y * Math.PI) / 8) * 0.35;
      const nz = Math.sqrt(1 - nx * nx - ny * ny);
      texture.buffer.set(
        [Math.round((nx * 0.5 + 0.5) * 255), Math.round((ny * 0.5 + 0.5) * 255), Math.round((nz * 0.5 + 0.5) * 255), 255],
        (y * 64 + x) * 4,
      );
    }
  }

  texture.commit();

  return texture;
};

const coverageTexture = (): DataTexture<TextureFormat.Rgba8> => {
  const texture = new DataTexture({ width: 64, height: 64, format: TextureFormat.Rgba8, textureOptions: { colorSpace: 'linear-srgb' } });

  for (let y = 0; y < 64; y++) {
    for (let x = 0; x < 64; x++) {
      const radius = Math.hypot((x % 16) - 7.5, (y % 16) - 7.5);
      texture.buffer.set([255, 255, 255, radius < 5 ? 0 : 255], (y * 64 + x) * 4);
    }
  }

  texture.commit();

  return texture;
};

export const app = new Application({
  backend: { type: spatialBackend() },
  scenes: { MaterialEnvironmentScene },
  canvas: { width: 1280, height: 720, mount: document.body, sizing: new FixedResolutionCanvasSizing() },
  rendering: { color: { workingFormat: 'hdr', toneMapping: 'reinhard' } },
  clearColor: Color.black,
});
await startExample(app, () => app.start(MaterialEnvironmentScene));
