import { Application, Color, FixedResolutionCanvasSizing, Time } from '@codexo/exojs';
import { Keyboard } from '@codexo/exojs/input';
import { PointLight3D } from '@codexo/exojs/lighting/3d';
import { BloomFilter, type RenderingContext, TextureFormat } from '@codexo/exojs/rendering';
import {
  createBox3D,
  createCylinder3D,
  createTorus3D,
  LitMaterial3D,
  type SpatialPickResult,
  Sprite3D,
  UnlitMaterial3D,
} from '@codexo/exojs/rendering/3d';
import { Label } from '@codexo/exojs/ui';
import { FluidField, FluidRenderer, FluidSource } from '@codexo/exojs/vfx';
import { DistortionSource3D, ParticleColliders3D, ParticleSystem3D } from '@codexo/exojs/vfx/3d';
import { startExample } from '@examples/runtime';
import { spatialBackend, SpatialShowcaseScene, surfaceTexture } from '@examples/spatial-showcase';

class SpatialInfernoScene extends SpatialShowcaseScene {
  protected readonly heading = 'Inferno / The Ember Vault';
  protected readonly subtitle = 'Spatial embers and soft smoke surround a reused planar GPU fire simulation.';
  protected readonly instructions = 'Click / F: stoke  ·  Space: pause  ·  Right-drag: orbit  ·  Wheel: zoom';
  private flames!: ParticleSystem3D;
  private embers!: ParticleSystem3D;
  private smoke!: ParticleSystem3D;
  private fluid: FluidField | null = null;
  private fluidDisplay: FluidRenderer | null = null;
  private readonly sources: FluidSource[] = [];
  private readonly slices: Sprite3D[] = [];
  private readonly heatHaze = new DistortionSource3D({ mode: 'heat', radius: 2.6, strength: 6, opacity: 0.55, softDistance: 0.4 });
  private readonly diagnostics = new Label('Planar simulation + spatial particle atmosphere', {
    fontSize: 13,
    fillColor: new Color(0xffc49a),
  });
  private readonly fireLight = new PointLight3D({ position: { x: 0, y: 2.4, z: 0 }, color: [1, 0.3, 0.055], radius: 15, intensity: 4 });
  private readonly fillLight = new PointLight3D({ position: { x: 0, y: 5, z: 0 }, color: [1, 0.48, 0.15], radius: 12, intensity: 1.5 });
  private smokeEnabled = true;
  private fieldEnabled = true;
  private fuel = 1;
  private emissionClock = 0;
  private diagnosticClock = 0;
  private diagnosticPending = false;

  protected override buildWorld(): void {
    this.distance = 26;
    this.pitch = 0.42;
    this.yaw = 0.62;
    this.targetY = 2.5;
    this.heatHaze.setPosition(0, 3.2, 0);
    this.spatialRoot.addChild(this.heatHaze);
    this.view.clear = new Color(0x100b13);
    this.view.display.filters = [this.track(new BloomFilter({ threshold: 0.58, intensity: 0.9, strength: 10, levels: 3 }))];
    this.atmosphere.sun.intensity = 0.18;
    this.atmosphere.sun.color = [0.35, 0.45, 0.7];
    this.atmosphere.ambientIntensity = 0.2;
    this.atmosphere.fogColor = [0.055, 0.025, 0.035];
    this.atmosphere.fogStart = 25;
    this.atmosphere.fogEnd = 65;
    this.atmosphere.fogDensity = 0.7;
    this.atmosphere.shadowExtent = 15;
    const rock = this.material(new LitMaterial3D({ texture: this.track(surfaceTexture('stone')), color: 0x5b4b4d, specular: 0.25 }));
    const iron = this.material(new LitMaterial3D({ color: 0x242630, specular: 1.1 }));
    const bronze = this.material(new LitMaterial3D({ color: 0x8c5a35, specular: 0.8 }));
    const hot = this.material(new UnlitMaterial3D({ color: 0xff7529, emissive: 1.7 }));
    this.mesh(this.geometry(createCylinder3D(10, 10.6, 0.8, 64)), iron, 0, -0.5, 0);
    this.mesh(this.geometry(createCylinder3D(9.8, 9.8, 0.1, 64)), rock, 0, -0.05, 0);
    this.mesh(this.geometry(createCylinder3D(3.4, 3.8, 0.6, 16)), bronze, 0, 0.3, 0);
    this.mesh(this.geometry(createCylinder3D(3, 3, 0.08, 48)), iron, 0, 0.65, 0);
    this.mesh(this.geometry(createTorus3D(3.1, 0.1, 72, 10)), hot, 0, 0.7, 0);
    this.mesh(this.geometry(createTorus3D(3.55, 0.16, 72, 10)), iron, 0, 0.65, 0);
    const grate = this.geometry(createBox3D(0.13, 0.12, 5.3));

    for (let index = -3; index <= 3; index++) {
      this.mesh(grate, iron, index * 0.6, 0.78, 0);
    }

    const pillar = this.geometry(createCylinder3D(0.5, 0.7, 6, 12));
    const cap = this.geometry(createBox3D(1.6, 0.35, 1.6));

    for (let index = 0; index < 8; index++) {
      const angle = (index * Math.PI) / 4;
      const x = Math.sin(angle) * 7.5;
      const z = Math.cos(angle) * 7.5;
      this.mesh(pillar, rock, x, 3, z);
      this.mesh(cap, iron, x, 6, z);
      this.mesh(this.geometry(createTorus3D(0.55, 0.06, 24, 6)), bronze, x, 1.3, z);
    }

    this.mesh(this.geometry(createTorus3D(7.5, 0.17, 100, 8)), iron, 0, 6.2, 0);
    const collisions = new ParticleColliders3D();
    collisions.addPlane({ x: 0, y: 1, z: 0 }, 0.8, { restitution: 0.35, friction: 0.15 });
    this.flames = new ParticleSystem3D({
      capacity: 4096,
      lifetime: 1.25,
      size: 0.5,
      color: 0xff9a32,
      opacity: 0.35,
      velocity: { x: 0, y: 2.9, z: 0 },
      acceleration: { x: 0, y: 1.6, z: 0 },
      drag: 0.3,
      transparency: 'additive',
      emissive: 2.2,
      fadeIn: 0.08,
      fadeOut: 0.55,
      billboard: 'stretched',
      stretch: 0.06,
    });
    this.embers = new ParticleSystem3D({
      capacity: 8192,
      lifetime: 3,
      size: 0.055,
      color: 0xffb766,
      velocity: { x: 0, y: 5.2, z: 0 },
      acceleration: { x: 0, y: -1.6, z: 0 },
      drag: 0.13,
      transparency: 'additive',
      emissive: 4,
      fadeOut: 0.55,
      billboard: 'stretched',
      stretch: 0.04,
      colliders: collisions,
      subEmission: { trigger: 'collision', count: 1, maxDepth: 1, lifetime: 0.45, size: 0.025, speed: 1.4, color: 0xffdc93 },
    });
    this.smoke = new ParticleSystem3D({
      capacity: 2048,
      lifetime: 5.5,
      size: 1.8,
      color: 0x575360,
      opacity: 0.09,
      velocity: { x: 0.12, y: 1.6, z: 0 },
      acceleration: { x: 0.05, y: 0.12, z: 0 },
      drag: 0.1,
      transparency: 'weighted',
      softDistance: 0.7,
      fadeIn: 0.12,
      fadeOut: 0.3,
      nearFade: 0.7,
    });
    this.spatialRoot.addChild(this.flames, this.embers, this.smoke);
    this.atmosphere.pointLights.push(this.fireLight, this.fillLight);
    this.createPlanarFire();
    this.diagnostics.setPosition(30, 119);
    this.ui.addChild(this.diagnostics);
    this.command('Smoke', 726, () => {
      this.smokeEnabled = !this.smokeEnabled;
    });
    this.command('2D field', 830, () => {
      this.fieldEnabled = !this.fieldEnabled;

      for (const slice of this.slices) {
        slice.material.opacity = this.fieldEnabled ? 0.72 : 0;
      }
    });
    this.command('Stoke', 934, () => this.stoke());
    this.inputs.onStart(Keyboard.Space, () => {
      this.playing = !this.playing;
    });
    this.inputs.onStart(Keyboard.F, () => this.stoke());
    this.stoke();
  }

  private createPlanarFire(): void {
    const support = this.app.backend.getColorFormatCapabilities(TextureFormat.Rgba16F);

    if (!support.renderable || !support.filterable) {
      this.diagnostics.text = 'Particle fire active  ·  planar field unavailable: RGBA16F render/filter support required';

      return;
    }

    this.fluid = this.track(
      new FluidField({
        width: 96,
        height: 144,
        bounds: { x: 0, y: 0, width: 256, height: 384 },
        pressureIterations: 12,
        vorticity: 10,
        buoyancy: 12,
        densityDissipation: 0.75,
        temperatureDissipation: 0.65,
        velocityDissipation: 0.18,
      }),
    );
    this.fluidDisplay = this.track(
      new FluidRenderer(this.fluid, { mode: 'fire', opacity: 2.2, exposure: 2.6, detail: 0.48, resolution: 0.75 }),
    );

    for (let index = 0; index < 3; index++) {
      const source = new FluidSource({
        x: 88 + index * 40,
        y: 330,
        radius: 24,
        density: 3,
        temperature: 4.5,
        velocityY: -120,
        spin: index === 1 ? -24 : 20,
        color: [1, 0.3, 0.045],
      });
      this.sources.push(source);
      this.fluid.addSource(source);
    }

    // Both slices borrow the same live presentation texture. There is one 2D simulation,
    // two spatial presentations and no texture readback or claim of 3D fluid dynamics.
    for (let index = 0; index < 2; index++) {
      const material = this.material(
        new UnlitMaterial3D({ transparency: 'wboit', opacity: 0.72, emissive: 0.7, cullMode: 'none', castShadow: false }),
      );
      const slice = new Sprite3D(this.fluidDisplay.texture, { width: 6, height: 9, material });
      slice.setPosition(0, 0.7, 0).setRotationEuler((index * Math.PI) / 2);
      slice.name = 'Shared planar fire slice';
      this.spatialRoot.addChild(slice);
      this.slices.push(slice);
    }
  }

  private stoke(): void {
    this.fuel = 2.8;
    this.embers.emit(512, { position: { x: 0, y: 1.4, z: 0 }, radius: 1.8, spread: 3.5, velocity: { x: 0, y: 6, z: 0 } });
    this.fluid?.impulse({
      x: 128,
      y: 300,
      radius: 60,
      temperature: 3,
      density: 2,
      velocityY: -90,
      radialVelocity: 25,
      color: [1, 0.4, 0.08],
    });
  }

  protected override onPick(_hit: SpatialPickResult | null): void {
    this.stoke();
  }

  protected override stepWorld(delta: number): void {
    this.fuel += (1 - this.fuel) * Math.min(1, delta * 0.8);
    this.emissionClock += delta;

    if (this.emissionClock >= 1 / 30) {
      this.emissionClock %= 1 / 30;
      const x = Math.sin(this.elapsed * 1.1) * 0.7;
      const z = Math.cos(this.elapsed * 0.8) * 0.7;
      this.flames.emit(Math.round(12 * this.fuel), { position: { x, y: 1.2, z }, radius: 1.55, spread: 0.65 });
      this.embers.emit(Math.round(6 * this.fuel), { position: { x, y: 1.5, z }, radius: 1.65, spread: 1.5 });

      if (this.smokeEnabled) {
        this.smoke.emit(2, { position: { x: x * 0.5, y: 4, z: z * 0.5 }, radius: 1.1, spread: 0.3 });
      }
    }

    for (let index = 0; index < this.sources.length; index++) {
      const source = this.sources[index]!;
      source.temperature = this.fuel * (4 + Math.sin(this.elapsed * 2.4 + index) * 0.6);
      source.x = 88 + index * 40 + Math.sin(this.elapsed * 1.5 + index) * 9;
      source.density = 2.5 * this.fuel;
    }

    const flicker = 0.85 + Math.sin(this.elapsed * 11) * 0.1 + Math.sin(this.elapsed * 17.3) * 0.05;
    this.fireLight.intensity = this.fuel * 4.2 * flicker;
    this.fillLight.intensity = this.fuel * 1.2;
    this.heatHaze.opacity = Math.min(0.8, this.fuel * 0.5);
    this.heatHaze.update(delta);
    this.flames.update(Time.seconds(delta));
    this.embers.update(Time.seconds(delta));
    this.smoke.update(Time.seconds(delta));
    this.fluid?.update(delta);
    this.diagnosticClock += delta;

    if (this.diagnosticClock > 1 && !this.diagnosticPending) {
      this.diagnosticClock = 0;
      this.diagnosticPending = true;
      void this.embers
        .readDiagnostics()
        .then(result => {
          if (!this.diagnostics.destroyed) {
            const field = this.fluid === null ? 'planar field unsupported' : 'one 96 × 144 planar field / two borrowed slices';
            this.diagnostics.text = `${result.alive.toLocaleString()} spatial embers  ·  ${result.execution.toUpperCase()}  ·  ${field}  ·  two bounded light proxies`;
          }
        })
        .catch(() => {
          /* Device loss and teardown may invalidate an optional diagnostic. */
        })
        .finally(() => {
          this.diagnosticPending = false;
        });
    }
  }

  protected override beforeSpatial(context: RenderingContext): void {
    this.fluid?.execute(context.backend);

    if (this.fluidDisplay !== null) {
      this.fluidDisplay.time = this.elapsed;
      this.fluidDisplay.prepareTexture(context.backend);
    }
  }
}

export const app = new Application({
  backend: { type: spatialBackend() },
  scenes: { SpatialInfernoScene },
  canvas: { width: 1280, height: 720, mount: document.body, sizing: new FixedResolutionCanvasSizing() },
  clearColor: Color.black,
});
await startExample(app, () => app.start(SpatialInfernoScene));
