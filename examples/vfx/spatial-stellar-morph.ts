import { Application, Color, FixedResolutionCanvasSizing, Time } from '@codexo/exojs';
import { Keyboard } from '@codexo/exojs/input';
import { PointLight3D } from '@codexo/exojs/lighting/3d';
import { BloomFilter } from '@codexo/exojs/rendering';
import {
  createBox3D,
  createCrystal3D,
  createCylinder3D,
  createTorus3D,
  LitMaterial3D,
  type Mesh3D,
  type SpatialPickResult,
  UnlitMaterial3D,
} from '@codexo/exojs/rendering/3d';
import { Label } from '@codexo/exojs/ui';
import {
  DistortionSource3D,
  EnergyBeam3D,
  MorphToShape3D,
  ParticleShape3D,
  ParticleSystem3D,
  ShapeCorrespondence3D,
} from '@codexo/exojs/vfx/3d';
import { startExample } from '@examples/runtime';
import { spatialBackend, SpatialShowcaseScene } from '@examples/spatial-showcase';

class StellarMorphScene extends SpatialShowcaseScene {
  protected readonly heading = 'Stellar Morph';
  protected readonly subtitle = 'A captured mesh surface, a million possible fragments, one reversible journey.';
  protected readonly instructions = 'Click / R: reverse  ·  Space: pause  ·  Right-drag: orbit  ·  Wheel: zoom';
  private source!: Mesh3D;
  private destination!: Mesh3D;
  private transport: ParticleSystem3D | null = null;
  private morph: MorphToShape3D | null = null;
  private stars!: ParticleSystem3D;
  private readonly beams: EnergyBeam3D[] = [];
  private readonly shimmer = new DistortionSource3D({ mode: 'lens', radius: 2.3, strength: 7, opacity: 0, softDistance: 0.2 });
  private readonly diagnostics = new Label('Preparing native particle population...', { fontSize: 13, fillColor: new Color(0x9fe0e0) });
  private phase = 0;
  private direction = 1;
  private diagnosticClock = 0;
  private diagnosticPending = false;
  private readonly movingLight = new PointLight3D({ color: [0.25, 0.65, 1], intensity: 3, radius: 11 });

  protected override buildWorld(): void {
    this.distance = 27;
    this.pitch = 0.42;
    this.yaw = 0.5;
    this.targetY = 2.4;
    this.spatialRoot.addChild(this.shimmer);
    this.view.clear = new Color(0x070b1a);
    this.view.display.filters = [this.track(new BloomFilter({ threshold: 0.6, intensity: 0.7, strength: 8, levels: 3 }))];
    this.atmosphere.sun.intensity = 0.45;
    this.atmosphere.sun.color = [0.45, 0.65, 1];
    this.atmosphere.ambientIntensity = 0.3;
    this.atmosphere.fogColor = [0.015, 0.02, 0.06];
    this.atmosphere.fogStart = 38;
    this.atmosphere.fogEnd = 95;
    this.atmosphere.shadowExtent = 18;
    const basalt = this.material(new LitMaterial3D({ color: 0x182338, specular: 0.8 }));
    const dark = this.material(new LitMaterial3D({ color: 0x10192a, specular: 1.5 }));
    const silver = this.material(new LitMaterial3D({ color: 0x49667c, specular: 1.4 }));
    const cyan = this.material(new UnlitMaterial3D({ color: 0x61e6d5, emissive: 1.4 }));
    const violet = this.material(new UnlitMaterial3D({ color: 0xc084ff, emissive: 1.4 }));
    this.mesh(this.geometry(createCylinder3D(10.5, 11.4, 0.7, 80)), dark, 0, -0.5, 0);
    this.mesh(this.geometry(createCylinder3D(10.3, 10.3, 0.12, 80)), basalt, 0, -0.08, 0);
    const pad = this.geometry(createCylinder3D(2.6, 2.9, 0.5, 48));
    const padRing = this.geometry(createTorus3D(2.55, 0.045, 80, 8));
    const ring = this.geometry(createTorus3D(1.95, 0.025, 72, 6));

    for (const x of [-5, 5]) {
      const tint = x < 0 ? cyan : violet;
      this.mesh(pad, silver, x, 0.25, 0);
      this.mesh(padRing, tint, x, 0.55, 0);
      this.mesh(ring, tint, x, 0.56, 0);
      this.atmosphere.pointLights.push(
        new PointLight3D({ position: { x, y: 1.5, z: 0 }, color: x < 0 ? [0.1, 0.9, 0.7] : [0.55, 0.15, 1], radius: 8, intensity: 2.2 }),
      );
    }

    const strut = this.geometry(createBox3D(0.055, 0.055, 4.5));

    for (let index = 0; index < 24; index++) {
      const angle = (index * Math.PI) / 12;
      this.mesh(strut, silver, Math.sin(angle) * 8.5, 0.05, Math.cos(angle) * 8.5).setRotationEuler(angle);
    }

    const sourceMaterial = this.material(
      new LitMaterial3D({ color: 0x61e6d5, emissive: 0.35, specular: 1.3, transparency: 'wboit', castShadow: false }),
    );
    const targetMaterial = this.material(
      new LitMaterial3D({ color: 0xc084ff, emissive: 0.35, specular: 1.3, transparency: 'wboit', castShadow: false }),
    );
    this.source = this.mesh(this.geometry(createCrystal3D(1.45, 4.5, 7)), sourceMaterial, -5, 2.8, 0);
    this.source.name = 'Sampled static crystal surface';
    this.destination = this.mesh(this.geometry(createTorus3D(1.7, 0.43, 80, 18)), targetMaterial, 5, 2.8, 0);
    this.destination.setRotationEuler(0, 1.1, 0.35);
    this.destination.name = 'Sampled static torus surface';

    for (let index = 0; index < 3; index++) {
      const beam = new EnergyBeam3D({
        segments: 64,
        branches: 0,
        thickness: 0.018,
        amplitude: 0.12 + index * 0.08,
        frequency: 1.2,
        seed: index + 10,
        color: new Color(index === 0 ? 0x69edda : 0x9b89ff),
      });
      beam.connect({ x: -5, y: 0.9 + index * 0.11, z: -0.25 + index * 0.25 }, { x: 5, y: 0.9 + index * 0.11, z: -0.25 + index * 0.25 });
      this.beams.push(beam);
      this.spatialRoot.addChild(beam);
    }

    const starShape = ParticleShape3D.fromSphere(24, { count: 768, seed: 912, mode: 'surface', color: 0xffc7b9a2 });
    this.stars = new ParticleSystem3D({
      capacity: 768,
      shape: starShape,
      size: 0.035,
      opacity: 0.6,
      lifetime: 86400,
      transparency: 'additive',
      emissive: 1.4,
    });
    this.stars.emit(768, { seed: 0 });
    this.spatialRoot.addChild(this.stars);
    this.atmosphere.pointLights.push(this.movingLight);
    this.diagnostics.setPosition(30, 119);
    this.ui.addChild(this.diagnostics);
    this.command('16k', 622, () => this.rebuild(16_384));
    this.command('65k', 726, () => this.rebuild(65_536));
    this.command('262k', 830, () => this.rebuild(262_144));
    this.command('1M', 934, () => this.rebuild(1_048_576));
    this.inputs.onStart(Keyboard.Space, () => {
      this.playing = !this.playing;
    });
    this.inputs.onStart(Keyboard.R, () => {
      this.direction *= -1;
    });
    this.rebuild(16_384);
  }

  private rebuild(count: number): void {
    this.transport?.destroy();
    // These are static CPU-geometry snapshots. Mesh opacity below is an authored crossfade,
    // not a claim that the original topology is physically turning into particles.
    const source = ParticleShape3D.fromMesh(this.source, { count, seed: 0x51a7, color: 0xffd5e661 });
    const target = ParticleShape3D.fromMesh(this.destination, { count, seed: 0x8bc4, color: 0xffff84c0 });
    const correspondence = new ShapeCorrespondence3D(source, target, { strategy: 'spatial' });
    this.morph = new MorphToShape3D(correspondence, { progress: 0, dispersion: 1.5, blendColors: true, seed: 441 });
    this.transport = new ParticleSystem3D({
      capacity: count,
      morph: this.morph,
      shape: correspondence.source,
      lifetime: 86400,
      size: count > 65_536 ? 0.025 : 0.045,
      transparency: 'additive',
      emissive: 2.4,
      nearFade: 0.2,
    });
    this.transport.emit(count, { seed: 0 });
    this.spatialRoot.addChild(this.transport);
    this.phase = 0;
    this.diagnosticClock = 1;
    this.diagnostics.text = `${count.toLocaleString()} surface samples  ·  stable correspondence  ·  native spatial depth`;
  }

  protected override onPick(_hit: SpatialPickResult | null): void {
    this.direction *= -1;
  }

  protected override stepWorld(delta: number): void {
    this.phase += (delta * this.direction) / 10;
    const progress = (1 - Math.cos(this.phase * Math.PI * 2)) * 0.5;

    if (this.morph !== null) {
      this.morph.progress = progress;
    }

    this.source.material.opacity = Math.max(0, 1 - progress * 7) * 0.72;
    this.destination.material.opacity = Math.max(0, (progress - 0.86) / 0.14) * 0.72;
    this.movingLight.position.set(-5 + progress * 10, 3.2, 0);
    this.shimmer.position.copy(this.movingLight.position);
    this.shimmer.opacity = Math.sin(progress * Math.PI) * 0.45;
    this.shimmer.update(delta);
    this.movingLight.intensity = 2.5 + Math.sin(progress * Math.PI) * 2;
    this.transport?.update(Time.seconds(delta));
    this.stars.update(Time.seconds(delta));

    for (const beam of this.beams) {
      beam.evaluate(this.elapsed);
    }

    this.diagnosticClock += delta;
    const population = this.transport;

    if (population !== null && this.diagnosticClock >= 1 && !this.diagnosticPending) {
      this.diagnosticClock = 0;
      this.diagnosticPending = true;
      void population
        .readDiagnostics()
        .then(result => {
          if (!population.destroyed && !this.diagnostics.destroyed) {
            this.diagnostics.text = `${result.alive.toLocaleString()} particles  ·  ${result.execution.toUpperCase()} simulation  ·  ${(result.stateBytes / 1048576).toFixed(1)} MiB state  ·  ${result.droppedAllocations} overflow  ·  diagnostic read once / second`;
          }
        })
        .catch(() => {
          /* An explicit diagnostic may race scene teardown or device loss. */
        })
        .finally(() => {
          this.diagnosticPending = false;
        });
    }
  }
}

export const app = new Application({
  backend: { type: spatialBackend() },
  scenes: { StellarMorphScene },
  canvas: { width: 1280, height: 720, mount: document.body, sizing: new FixedResolutionCanvasSizing() },
  clearColor: Color.black,
});
await startExample(app, () => app.start(StellarMorphScene));
