import { Application, Color, FixedResolutionCanvasSizing, Time } from '@codexo/exojs';
import { Keyboard } from '@codexo/exojs/input';
import { PointLight3D } from '@codexo/exojs/lighting/3d';
import { BloomFilter } from '@codexo/exojs/rendering';
import {
  createBox3D,
  createCrystal3D,
  createCylinder3D,
  createSphere3D,
  createTorus3D,
  LitMaterial3D,
  type Mesh3D,
  type SpatialPickResult,
  UnlitMaterial3D,
} from '@codexo/exojs/rendering/3d';
import { Label } from '@codexo/exojs/ui';
import { DistortionSource3D, EnergyBeam3D, ParticleColliders3D, ParticleSystem3D, SweptTrail3D } from '@codexo/exojs/vfx/3d';
import { startExample } from '@examples/runtime';
import { spatialBackend, SpatialShowcaseScene, surfaceTexture } from '@examples/spatial-showcase';

class ArcaneSpatialArenaScene extends SpatialShowcaseScene {
  protected readonly heading = 'Arcane Spatial Arena';
  protected readonly subtitle = 'Shared emitters. Bounded contact events. Electric ribbons in a native spatial world.';
  protected readonly instructions = 'Click / E: nova  ·  Space: pause  ·  Right-drag: orbit  ·  Wheel: zoom';
  private sparks!: ParticleSystem3D;
  private nova!: ParticleSystem3D;
  private readonly obstacles = new ParticleColliders3D(12);
  private readonly trails: Array<{ trail: SweptTrail3D; orb: Mesh3D }> = [];
  private readonly beams: EnergyBeam3D[] = [];
  private readonly rings: Mesh3D[] = [];
  private readonly shockwave = new DistortionSource3D({ mode: 'shockwave', radius: 7, strength: 18, opacity: 0, softDistance: 0.2 });
  private readonly diagnostics = new Label('Shared particle population', { fontSize: 13, fillColor: new Color(0x9fe5d6) });
  private readonly novaLight = new PointLight3D({ position: { x: 0, y: 2, z: 0 }, color: [0.2, 0.8, 1], radius: 15, intensity: 0 });
  private emitters = 32;
  private emissionClock = 0;
  private novaAge = 9;
  private nextNova = 3;
  private diagnosticClock = 0;
  private diagnosticPending = false;

  protected override buildWorld(): void {
    this.distance = 29;
    this.pitch = 0.63;
    this.yaw = 0.7;
    this.targetY = 1.1;
    this.shockwave.setPosition(0, 2, 0);
    this.spatialRoot.addChild(this.shockwave);
    this.view.clear = new Color(0x07121b);
    this.view.display.filters = [this.track(new BloomFilter({ threshold: 0.55, intensity: 0.75, strength: 8, levels: 3 }))];
    this.atmosphere.sun.intensity = 0.5;
    this.atmosphere.sun.color = [0.5, 0.7, 0.9];
    this.atmosphere.ambientIntensity = 0.3;
    this.atmosphere.fogColor = [0.015, 0.04, 0.06];
    this.atmosphere.fogStart = 25;
    this.atmosphere.fogEnd = 80;
    this.atmosphere.shadowExtent = 15;
    const stone = this.material(new LitMaterial3D({ texture: this.track(surfaceTexture('stone')), color: 0x4a6975, specular: 0.6 }));
    const dark = this.material(new LitMaterial3D({ color: 0x132732, specular: 1.2 }));
    const bronze = this.material(new LitMaterial3D({ color: 0x94845a, specular: 1.2 }));
    const rune = this.material(new UnlitMaterial3D({ color: 0x64e4cf, emissive: 1.2 }));
    const gold = this.material(new UnlitMaterial3D({ color: 0xffc777, emissive: 1.5 }));
    this.mesh(this.geometry(createCylinder3D(10, 10.6, 0.8, 72)), dark, 0, -0.5, 0);
    this.mesh(this.geometry(createCylinder3D(9.8, 9.8, 0.15, 72)), stone, 0, -0.08, 0);
    this.obstacles.addPlane({ x: 0, y: 1, z: 0 }, 0, { restitution: 0.65, friction: 0.12 });
    const pedestal = this.geometry(createCylinder3D(1.7, 2.2, 0.5, 12));
    this.mesh(pedestal, dark, 0, 0.25, 0);
    this.mesh(this.geometry(createTorus3D(1.85, 0.04, 64, 6)), rune, 0, 0.55, 0);
    this.mesh(
      this.geometry(createCrystal3D(0.9, 3.2, 6)),
      this.material(new LitMaterial3D({ color: 0x77cce7, emissive: 0.7, specular: 1.8 })),
      0,
      2,
      0,
    );
    // A conservative visual sphere approximates the crystal's collision envelope.
    this.obstacles.addSphere({ x: 0, y: 2, z: 0 }, 1.25, { restitution: 0.85 });
    const column = this.geometry(createCylinder3D(0.42, 0.55, 3.1, 10));
    const crown = this.geometry(createCrystal3D(0.3, 0.85, 5));

    for (let index = 0; index < 8; index++) {
      const angle = (index * Math.PI) / 4;
      const x = Math.sin(angle) * 7.4;
      const z = Math.cos(angle) * 7.4;
      this.mesh(column, bronze, x, 1.55, z);
      this.mesh(crown, index % 2 === 0 ? rune : gold, x, 3.5, z);
      this.obstacles.addCapsule({ x, y: 0.4, z }, { x, y: 2.7, z }, 0.5, { restitution: 0.8 });

      if (index % 2 === 0) {
        const beam = new EnergyBeam3D({
          segments: 40,
          branches: 1,
          amplitude: 0.24,
          frequency: 5,
          thickness: 0.035,
          seed: index + 70,
          color: new Color(0x8bf0e8),
        });
        beam.connect({ x, y: 3.6, z }, { x: 0, y: 3.1, z: 0 });
        this.beams.push(beam);
        this.spatialRoot.addChild(beam);
      }
    }

    for (const radius of [3.3, 5.2, 8.7]) {
      this.mesh(this.geometry(createTorus3D(radius, 0.02, 96, 5)), rune, 0, 0.045, 0);
    }

    const slab = this.geometry(createBox3D(0.3, 0.07, 0.9));

    for (let index = 0; index < 48; index++) {
      const angle = (index * Math.PI) / 24;
      this.mesh(slab, bronze, Math.sin(angle) * 8.2, 0.04, Math.cos(angle) * 8.2).setRotationEuler(angle);
    }

    this.sparks = new ParticleSystem3D({
      capacity: 32_768,
      maxEmittersPerStep: 1024,
      seed: 319,
      lifetime: 2.1,
      size: 0.06,
      acceleration: { x: 0, y: -7, z: 0 },
      drag: 0.12,
      transparency: 'additive',
      billboard: 'stretched',
      stretch: 0.045,
      emissive: 3,
      fadeOut: 0.45,
      colliders: this.obstacles,
      collisionRadius: 0.02,
      eventCapacity: 4096,
      subEmission: {
        trigger: 'collision',
        count: 2,
        maxDepth: 1,
        lifetime: 0.42,
        size: 0.035,
        speed: 2.2,
        inheritVelocity: 0.15,
        inheritColor: true,
      },
    });
    this.nova = new ParticleSystem3D({
      capacity: 4096,
      lifetime: 1.5,
      size: 0.12,
      acceleration: { x: 0, y: -3, z: 0 },
      drag: 0.35,
      transparency: 'weighted',
      softDistance: 0.4,
      emissive: 2.2,
      fadeOut: 0.65,
      colliders: this.obstacles,
    });
    this.spatialRoot.addChild(this.sparks, this.nova);
    const orbGeometry = this.geometry(createSphere3D(0.13, 12, 8));

    for (let index = 0; index < 3; index++) {
      const material = this.material(new UnlitMaterial3D({ color: index === 1 ? 0xffb76b : 0x6cf3db, emissive: 2.5 }));
      const orb = this.mesh(orbGeometry, material, 0, 3, 0);
      const trail = new SweptTrail3D({
        capacity: 96,
        duration: 0.7,
        distance: 0.07,
        material: this.material(
          new UnlitMaterial3D({ color: material.color, transparency: 'wboit', emissive: 2, cullMode: 'none', castShadow: false }),
        ),
      });
      this.spatialRoot.addChild(trail);
      this.trails.push({ trail, orb });
      this.atmosphere.pointLights.push(
        new PointLight3D({
          position: { x: Math.sin(index * 2.1) * 5, y: 2.8, z: Math.cos(index * 2.1) * 5 },
          color: index === 1 ? [1, 0.45, 0.12] : [0.15, 0.8, 0.6],
          radius: 8,
          intensity: 2,
        }),
      );
      const ringMaterial = this.material(
        new UnlitMaterial3D({ color: material.color, opacity: 0, transparency: 'wboit', emissive: 2, cullMode: 'none', castShadow: false }),
      );
      this.rings.push(this.mesh(this.geometry(createTorus3D(1, 0.025, 96, 6)), ringMaterial, 0, 0.2 + index * 0.06, 0));
    }

    this.atmosphere.pointLights.push(this.novaLight);
    this.diagnostics.setPosition(30, 119);
    this.ui.addChild(this.diagnostics);
    this.command('32 sources', 622, () => {
      this.emitters = 32;
    });
    this.command('128', 726, () => {
      this.emitters = 128;
    });
    this.command('512', 830, () => {
      this.emitters = 512;
    });
    this.command('Nova', 934, () => this.explode());
    this.inputs.onStart(Keyboard.Space, () => {
      this.playing = !this.playing;
    });
    this.inputs.onStart(Keyboard.E, () => this.explode());
    this.explode();
  }

  private explode(): void {
    this.novaAge = 0;
    this.nova.emit(1024, { position: { x: 0, y: 2, z: 0 }, radius: 0.5, spread: 5.5, velocity: { x: 0, y: 2, z: 0 }, color: 0x83dff5 });
  }

  protected override onPick(_hit: SpatialPickResult | null): void {
    this.explode();
  }

  protected override stepWorld(delta: number): void {
    this.emissionClock += delta;
    this.novaAge += delta;
    this.nextNova -= delta;

    if (this.nextNova <= 0) {
      this.nextNova = 4.5;
      this.explode();
    }

    if (this.emissionClock >= 1 / 20) {
      this.emissionClock %= 1 / 20;

      for (let index = 0; index < this.emitters; index++) {
        const angle = (index * Math.PI * 2) / this.emitters + this.elapsed * 0.14;
        const radius = 5.8 + Math.sin(index * 2.39996) * 0.7;
        const x = Math.sin(angle) * radius;
        const z = Math.cos(angle) * radius;
        this.sparks.emit(1, {
          position: { x, y: 1.1, z },
          velocity: { x: -x * 0.9, y: 4.2 + Math.sin(index), z: -z * 0.9 },
          spread: 0.4,
          emitterId: index,
          color: index % 3 === 0 ? 0xffbb66 : 0x68efd7,
        });
      }
    }

    for (let index = 0; index < this.trails.length; index++) {
      const { trail, orb } = this.trails[index]!;
      const angle = this.elapsed * (0.75 + index * 0.2) + index * 2.1;
      const x = Math.sin(angle) * (4 + index * 0.55);
      const z = Math.cos(angle) * (4 + index * 0.55);
      const y = 2.4 + Math.sin(angle * 2) * 0.7;
      orb.setPosition(x, y, z);
      trail.update(Time.seconds(delta));
      trail.sample({ x, y: y - 0.065, z }, { x, y: y + 0.065, z });
    }

    for (const beam of this.beams) {
      beam.evaluate(this.elapsed);
    }

    for (let index = 0; index < this.rings.length; index++) {
      const ring = this.rings[index]!;
      const age = Math.max(0, this.novaAge - index * 0.12);
      ring.setScale(1 + age * 5);
      ring.material.opacity = Math.max(0, 1 - age / 1.3) * 0.6;
    }

    this.novaLight.intensity = Math.exp(-this.novaAge * 3) * 8;
    this.shockwave.phase = Math.min(0.95, this.novaAge / 1.2) * Math.PI * 2;
    this.shockwave.opacity = Math.max(0, 1 - this.novaAge / 1.2) * 0.65;
    this.sparks.update(Time.seconds(delta));
    this.nova.update(Time.seconds(delta));
    this.diagnosticClock += delta;

    if (this.diagnosticClock > 1 && !this.diagnosticPending) {
      this.diagnosticClock = 0;
      this.diagnosticPending = true;
      void this.sparks
        .readDiagnostics()
        .then(result => {
          if (!this.diagnostics.destroyed) {
            this.diagnostics.text = `${this.emitters} emitters / one population  ·  ${result.alive.toLocaleString()} active  ·  ${result.execution.toUpperCase()}  ·  ${result.collisions} total contacts  ·  ${result.droppedEvents} event overflow`;
          }
        })
        .catch(() => {
          /* Diagnostic teardown races do not alter effect playback. */
        })
        .finally(() => {
          this.diagnosticPending = false;
        });
    }
  }
}

export const app = new Application({
  backend: { type: spatialBackend() },
  scenes: { ArcaneSpatialArenaScene },
  canvas: { width: 1280, height: 720, mount: document.body, sizing: new FixedResolutionCanvasSizing() },
  clearColor: Color.black,
});
await startExample(app, () => app.start(ArcaneSpatialArenaScene));
