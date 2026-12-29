import { Application, Color, FixedResolutionCanvasSizing } from '@codexo/exojs';
import { GltfAssetType, type GltfInstance, type GltfModel } from '@codexo/exojs/gltf';
import { PointLight3D } from '@codexo/exojs/lighting/3d';
import { ScreenSpaceLighting } from '@codexo/exojs/lighting/3d';
import { type RenderingContext, TextureFormat } from '@codexo/exojs/rendering';
import { Camera3D, createBox3D, createSphere3D, Mesh3D, SpatialView } from '@codexo/exojs/spatial';
import { PbrEnvironment, PbrMaterial3D } from '@codexo/exojs/spatial/pbr';
import { Label } from '@codexo/exojs/ui';
import { DistortionSource3D, ParticleSystem3D } from '@codexo/exojs/vfx';
import { wayfarer } from '@codexo/exojs-assets/models';
import { startExample } from '@examples/runtime';
import { spatialBackend, SpatialShowcaseScene } from '@examples/spatial-showcase';

const eveningSky = (): PbrEnvironment => {
  const width = 32;
  const height = 16;
  const data = new Float32Array(width * height * 3);

  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const horizon = 1 - Math.abs(y / height - 0.5) * 2;
      const glow = Math.max(0, Math.cos((x / width - 0.3) * Math.PI * 2)) ** 16 * horizon ** 4;
      data.set([0.11 + 2.4 * glow, 0.19 + 1.15 * glow, 0.32 + 0.35 * glow], (y * width + x) * 3);
    }
  }

  return new PbrEnvironment({ width, height, data }, { irradianceSize: 8, specularSize: 16, sampleCount: 48, brdfSize: 16 });
};

class LanternRelayScene extends SpatialShowcaseScene {
  protected override readonly spatialFormat = TextureFormat.Rgba16F;
  protected override readonly heading = 'Lantern relay';
  protected override readonly subtitle = 'An evening delivery through a courtyard lit by a moving lantern.';
  protected override readonly instructions = 'Toggle indirect light  ·  Right-drag orbit  ·  Scroll zoom';
  private model!: GltfModel;
  private actor!: GltfInstance;
  private lantern!: Mesh3D;
  private particles!: ParticleSystem3D;
  private shimmer!: DistortionSource3D;
  private scoutView!: SpatialView;
  private faceNode = -1;
  private emissionBudget = 0;
  private actionCycle = 0;
  private readonly light = new PointLight3D({ color: [1, 0.49, 0.17], radius: 5.5, intensity: 3 });

  public override async load(): Promise<void> {
    this.model = await this.loader.load({ type: GltfAssetType, source: wayfarer.source });
  }

  protected override buildWorld(): void {
    this.distance = 11;
    this.minimumDistance = 5;
    this.pitch = 0.37;
    this.targetY = 1.4;
    this.view.clear = new Color(0x121f32);
    this.atmosphere.sun.direction.set(0.35, 0.65, 0.55);
    this.atmosphere.sun.color = [0.72, 0.83, 1];
    this.atmosphere.sun.intensity = 0.9;
    this.atmosphere.shadowExtent = 12;
    this.atmosphere.pointLights.push(this.light);

    const lighting = this.track(new ScreenSpaceLighting({ quality: 'balanced', radius: 3.2, resolutionScale: 0.5, intensity: 1.3 }));
    this.view.illumination = lighting;
    const indirect = this.command('Indirect on', 934, () => {
      lighting.enabled = !lighting.enabled;
      indirect.label = lighting.enabled ? 'Indirect on' : 'Direct only';
    });
    const sky = this.track(eveningSky());

    for (const material of this.model.materials) {
      material.environment = sky;
    }

    const stone = this.material(new PbrMaterial3D({ baseColorFactor: [0.26, 0.31, 0.35, 1], roughnessFactor: 0.85, environment: sky }));
    const brass = this.material(new PbrMaterial3D({ baseColorFactor: [0.64, 0.31, 0.08, 1], metallicFactor: 0.76, environment: sky }));
    const flame = this.material(new PbrMaterial3D({ baseColorFactor: [0.9, 0.43, 0.09, 1], emissiveFactor: [4, 1.8, 0.42] }));
    this.mesh(this.geometry(createBox3D(15, 0.2, 10)), stone, 0, -0.1, 0);
    this.mesh(this.geometry(createBox3D(15, 4, 0.3)), stone, 0, 2, -3.4);
    const pier = this.geometry(createBox3D(0.55, 3.6, 0.68));
    const lanternGeometry = this.geometry(createSphere3D(0.13, 16, 10));

    for (const x of [-4, 0, 4]) {
      this.mesh(pier, stone, x, 1.8, -2.7);
      this.mesh(lanternGeometry, flame, x, 2.1, -2.25);
      this.mesh(this.geometry(createBox3D(0.6, 0.06, 0.65)), brass, x, 1.82, -2.35);
    }

    this.actor = this.model.instantiate({ name: 'Lantern courier' });
    this.actor.setScale(2).setPosition(-1.6, 0, 0.6);
    this.actor.playAnimation('Walk', { fade: 0.25 });
    this.spatialRoot.addChild(this.actor);
    this.faceNode = this.model.nodes.findIndex(node => node.mesh !== undefined);
    this.lantern = this.actor.attach('RightHandSocket', new Mesh3D(lanternGeometry, flame));
    this.lantern.setPosition(0, 0.11, 0);
    this.shimmer = new DistortionSource3D({ mode: 'heat', radius: 0.44, strength: 8, opacity: 0.7, softDistance: 0.25 });
    this.particles = new ParticleSystem3D({
      capacity: 4096,
      seed: 163,
      lifetime: 1.9,
      size: 0.085,
      emissive: 2,
      transparency: 'weighted',
      softDistance: 0.45,
      acceleration: { x: 0.1, y: 0.8, z: 0 },
      fadeOut: 0.5,
    });
    this.spatialRoot.addChild(this.particles, this.shimmer);

    const scout = this.track(new Camera3D({ projection: 'orthographic', orthoHeight: 8, near: 0.15, far: 60 }));
    scout.setOrbit(-0.15, 1.12, 16);
    this.scoutView = this.track(
      new SpatialView(this.spatialRoot, scout, {
        width: 276,
        height: 184,
        format: TextureFormat.Rgba16F,
        environment: this.atmosphere,
        present: false,
        clear: new Color(0x1b2b40),
      }),
    );
    this.scoutView.display.setPosition(976, 144);
    const caption = new Label('Courtyard overview', { fontSize: 14, fillColor: new Color(0xe4c891) });
    caption.setPosition(976, 121);
    this.ui.addChild(this.scoutView.display, caption);
  }

  protected override stepWorld(delta: number): void {
    if (this.actor.animator !== undefined) {
      this.actor.animator.paused = !this.playing;
    }

    const cycle = Math.floor(this.elapsed / 6);

    if (cycle !== this.actionCycle) {
      this.actionCycle = cycle;
      this.actor.playAnimation(cycle % 2 === 0 ? 'Walk' : 'Action', { fade: 0.25 });
    }

    this.actor.position.x = Math.sin(this.elapsed * 0.44) * 2.7;
    this.actor.setMorphWeight(this.faceNode, 'Smile', 0.3 + Math.sin(this.elapsed * 1.4) * 0.25);
    this.actor.setMorphWeight(this.faceNode, 'Blink', Math.max(0, 1 - Math.abs((this.elapsed % 3) - 2.5) * 15));
    this.particles.update(delta);
  }

  protected override beforeSpatial(context: RenderingContext): void {
    const transform = this.lantern.getWorldMatrix().elements;
    const x = transform[12]!;
    const y = transform[13]!;
    const z = transform[14]!;
    this.light.position.set(x, y, z);
    this.shimmer.setPosition(x, y + 0.13, z);
    this.shimmer.phase = this.elapsed * 2;
    const emit = Math.floor(this.elapsed * 85);

    if (emit > this.emissionBudget) {
      this.particles.emit(emit - this.emissionBudget, {
        position: { x, y, z },
        radius: 0.12,
        velocity: { x: 0.03, y: 0.58, z: -0.018 },
        spread: 0.65,
        color: Math.floor(this.elapsed * 3) % 2 === 0 ? 0xffc15a : 0xff783a,
      });
      this.emissionBudget = emit;
    }

    this.scoutView.render(context);
  }
}

export const createApplication = () =>
  new Application({
    backend: { type: spatialBackend() },
    scenes: { LanternRelayScene },
    canvas: { width: 1280, height: 720, mount: document.body, sizing: new FixedResolutionCanvasSizing() },
    rendering: { color: { workingFormat: 'hdr', toneMapping: 'reinhard' } },
    clearColor: Color.black,
  });

export const app = createApplication();
await startExample(app, () => app.start(LanternRelayScene));
