import { Application, Color, FixedResolutionCanvasSizing, Time } from '@codexo/exojs';
import { PointLight3D } from '@codexo/exojs/lighting/3d';
import { BoxShape, CircleShape, PhysicsBody, PhysicsWorld } from '@codexo/exojs/physics/2d';
import { BlendModes, Container, type RenderingContext, RenderTexture, Texture, TextureFormat } from '@codexo/exojs/rendering';
import {
  createBox3D,
  createCylinder3D,
  createQuad3D,
  createSphere3D,
  createTorus3D,
  LitMaterial3D,
  type Mesh3D,
  PlanarPhysicsBinding,
  SpatialFieldBinding,
  type SpatialPickOptions,
  type SpatialPickResult,
  SpatialPlane,
  Sprite3D,
  UnlitMaterial3D,
} from '@codexo/exojs/rendering/3d';
import { AlphaFadeOverLifetime, Drag, FluidField, FluidObstacle, FluidRenderer, FluidSource, ParticleSystem } from '@codexo/exojs/vfx';
import { startExample } from '@examples/runtime';
import { spatialBackend, SpatialShowcaseScene, surfaceTexture } from '@examples/spatial-showcase';

class AetherArenaScene extends SpatialShowcaseScene {
  protected readonly heading = 'The Aether Foundry';
  protected readonly subtitle = 'Planar physics, living fluid fields and native effects in a spatial arena.';
  protected readonly instructions = 'Click the arena to inject a vortex  ·  Click an orb to launch it  ·  Right-drag orbit  ·  Scroll zoom';
  // Effect quads cover the floor; exact triangle picking deliberately does not sample their alpha.
  protected override readonly pickOptions: SpatialPickOptions = { filter: node => !(node instanceof Sprite3D) };
  private readonly physics = new PhysicsWorld({ gravity: { x: 0, y: 0 } });
  private readonly plane = new SpatialPlane('xz', 16 / 512, { x: -8, y: 0, z: -8 });
  private readonly fluid = new FluidField({
    width: 96,
    height: 96,
    bounds: { x: 0, y: 0, width: 512, height: 512 },
    pressureIterations: 16,
    densityDissipation: 0.25,
    vorticity: 12,
    buoyancy: 0,
  });
  private readonly fluidDisplay = new FluidRenderer(this.fluid, {
    mode: 'fog',
    color: [0.2, 0.64, 0.75],
    opacity: 0.85,
    detail: 0.3,
    resolution: 0.75,
  });
  private readonly bodies: Array<{ body: PhysicsBody; mesh: Mesh3D; binding: PlanarPhysicsBinding; obstacle: FluidObstacle }> = [];
  private particles!: ParticleSystem;
  private readonly effects = new Container();
  private readonly effectsTarget = new RenderTexture(512, 512);
  private fieldBinding!: SpatialFieldBinding;
  private readonly source = new FluidSource({ x: 256, y: 256, radius: 32, density: 1.4, spin: 110, color: [0.12, 0.65, 1] });
  private pulseTime = 0;

  protected override buildWorld(): void {
    const support = this.app.backend.getColorFormatCapabilities(TextureFormat.Rgba16F);

    if (!support.renderable || !support.filterable) {
      throw new Error('The fluid arena requires native renderable/filterable RGBA16F textures.');
    }

    this.distance = 31;
    this.pitch = 0.72;
    this.yaw = 0.65;
    this.targetY = 0.5;
    this.view.clear = new Color(0x151d31);
    this.atmosphere.fogColor = [0.025, 0.045, 0.085];
    this.atmosphere.fogStart = 25;
    this.atmosphere.fogEnd = 65;
    this.atmosphere.sun.intensity = 0.6;
    this.atmosphere.ambientIntensity = 0.4;
    this.track(this.physics);
    this.track(this.fluid);
    this.track(this.fluidDisplay);
    this.track(this.effects);
    this.track(this.effectsTarget);
    const stone = this.material(new LitMaterial3D({ texture: this.track(surfaceTexture('stone')), color: 0x637b8c, specular: 0.4 }));
    const trim = this.material(new LitMaterial3D({ color: 0x2b4051, specular: 1 }));
    const cyan = this.material(new UnlitMaterial3D({ color: 0x5bced6, emissive: 1.8 }));
    this.mesh(this.geometry(createBox3D(18, 1, 18)), trim, 0, -0.65, 0).name = 'Foundry foundation';
    this.mesh(this.geometry(createBox3D(16, 0.18, 16)), stone, 0, -0.08, 0).name = 'Planar arena floor';
    const wall = this.geometry(createBox3D());

    for (const [x, z, width, depth] of [
      [0, -8, 17, 0.3],
      [0, 8, 17, 0.3],
      [-8, 0, 0.3, 17],
      [8, 0, 0.3, 17],
    ]) {
      this.mesh(wall, stone, x ?? 0, 0.35, z ?? 0).setScale(width ?? 1, 0.7, depth ?? 1);
    }

    for (const [x, y, width, height] of [
      [256, 0, 512, 12],
      [256, 512, 512, 12],
      [0, 256, 12, 512],
      [512, 256, 12, 512],
    ]) {
      this.physics.add(
        new PhysicsBody({
          type: 'static',
          position: { x: x ?? 0, y: y ?? 0 },
          colliders: [{ shape: new BoxShape(width ?? 1, height ?? 1), restitution: 0.95 }],
        }),
      );
    }

    this.fluid.addSource(this.source);
    const floor = new Sprite3D(this.fluidDisplay.texture, {
      width: 16,
      height: 16,
      anchorY: 0.5,
      material: this.material(new UnlitMaterial3D({ transparency: 'sorted', opacity: 0.9, castShadow: false, cullMode: 'none' })),
    });
    floor.setPosition(0, 0.12, 0).setRotationEuler(0, -Math.PI / 2, 0);
    floor.name = 'Live FluidRenderer surface';
    this.spatialRoot.addChild(floor);
    const orbGeometry = this.geometry(createSphere3D(0.55, 18, 12));

    for (let index = 0; index < 12; index++) {
      const x = 70 + (index % 4) * 112;
      const y = 90 + Math.floor(index / 4) * 160;
      const body = new PhysicsBody({
        position: { x, y },
        linearDamping: 0.01,
        colliders: [{ shape: new CircleShape(18), restitution: 0.98, friction: 0.02 }],
      });
      body.linearVelocityX = Math.cos(index * 2.4) * 70;
      body.linearVelocityY = Math.sin(index * 2.4) * 70;
      this.physics.add(body);
      const material = this.material(new LitMaterial3D({ color: index % 2 === 0 ? 0x75bfe8 : 0xe9aa69, specular: 2, emissive: 0.08 }));
      const mesh = this.mesh(orbGeometry, material, 0, 0.65, 0);
      mesh.name = `Physics orb ${index + 1}`;
      const binding = this.track(new PlanarPhysicsBinding(body, mesh, this.plane));
      binding.elevation = 0.65;
      binding.sync();
      const obstacle = new FluidObstacle({ x, y, radius: 18 });
      this.fluid.addObstacle(obstacle);
      this.bodies.push({ body, mesh, binding, obstacle });
    }

    for (const x of [-7, 7]) {
      for (const z of [-7, 7]) {
        this.mesh(this.geometry(createCylinder3D(0.65, 0.5, 2.6, 12)), stone, x, 1.3, z);
        this.mesh(this.geometry(createTorus3D(0.64, 0.06, 24, 6)), cyan, x, 2.35, z);
        this.atmosphere.pointLights.push(
          new PointLight3D({ position: { x, y: 2.7, z }, color: x < 0 ? [0.1, 0.6, 1] : [1, 0.35, 0.1], radius: 8, intensity: 3 }),
        );
      }
    }

    const particles = (this.particles = new ParticleSystem(Texture.white, { capacity: 768, simulation: 'cpu' }));
    particles.blendMode = BlendModes.Additive;
    particles.addUpdateModule(new AlphaFadeOverLifetime());
    particles.addUpdateModule(new Drag(1));
    this.effects.addChild(particles);
    const sparkSurface = new Sprite3D(this.effectsTarget, {
      width: 16,
      height: 16,
      anchorY: 0.5,
      material: this.material(new UnlitMaterial3D({ transparency: 'sorted', emissive: 1.5, castShadow: false, cullMode: 'none' })),
    });
    sparkSurface.setPosition(0, 0.85, 0).setRotationEuler(0, -Math.PI / 2, 0);
    sparkSurface.name = 'Existing native 2D particles in the XZ plane';
    this.spatialRoot.addChild(sparkSurface);
    const raw = this.material(new UnlitMaterial3D({ emissive: 0.2, cullMode: 'none' }));
    this.fieldBinding = this.track(new SpatialFieldBinding(this.fluid.dye, raw));
    this.mesh(this.geometry(createQuad3D(4, 2.5, { centeredY: true })), raw, 0, 3.4, -7.5).name = 'Raw live GPU dye field / no copy';
    this.physics.onCollisionStart.add(event => {
      const point = event.points[0];

      if (point !== undefined) {
        this.burst(point.x, point.y, 12);
      }
    });
    this.command('Pulse', 934, () => this.pulse(256, 256));
    this.fluid.impulse({ x: 256, y: 256, radius: 100, density: 2.6, spin: 180, color: [0.1, 0.5, 1] });
  }

  private burst(x: number, y: number, count: number): void {
    for (let index = 0; index < count; index++) {
      const particle = this.particles.emit();

      if (particle === null) {
        break;
      }

      const angle = (index / count) * Math.PI * 2;
      particle.position.set(x, y);
      particle.velocity.set(Math.cos(angle) * 65, Math.sin(angle) * 65);
      particle.scale.set(0.32, 0.32);
      particle.color = 0xff97e8ff;
      particle.lifetime = 0.6 + (index % 3) * 0.1;
    }
  }

  private pulse(x: number, y: number): void {
    this.fluid.impulse({ x, y, radius: 48, density: 3, spin: 180, radialVelocity: 90, color: [0.65, 0.16, 1] });
    this.burst(x, y, 56);
  }

  protected override onPick(hit: SpatialPickResult | null): void {
    super.onPick(hit);

    if (hit === null) {
      return;
    }

    const point = this.plane.toPlanar(hit.point);
    this.pulse(point.x, point.y);
    const found = this.bodies.find(entry => entry.mesh === hit.node);

    if (found !== undefined) {
      found.body.wake();
      found.body.linearVelocityX = Math.cos(this.elapsed) * 180;
      found.body.linearVelocityY = Math.sin(this.elapsed) * 180;
    }
  }

  protected override stepWorld(delta: number): void {
    this.physics.step(delta);

    for (const { body, binding, obstacle } of this.bodies) {
      binding.sync();
      obstacle.x = body.x;
      obstacle.y = body.y;
      obstacle.velocityX = body.linearVelocityX;
      obstacle.velocityY = body.linearVelocityY;
    }

    const attachedOrb = this.bodies[0];

    if (attachedOrb !== undefined) {
      this.fieldBinding.positionSource(attachedOrb.mesh.position, this.plane, this.source);
    }

    this.fluid.update(delta);
    this.particles.update(Time.seconds(delta));
    this.pulseTime += delta;

    if (this.pulseTime > 3.5) {
      this.pulseTime = 0;
      this.pulse(this.source.x, this.source.y);
    }
  }

  protected override beforeSpatial(context: RenderingContext): void {
    this.fluid.execute(context.backend);
    this.fluidDisplay.time = this.elapsed;
    this.fluidDisplay.prepareTexture(context.backend);
    this.fieldBinding.update(context.backend);
    context.renderTo(this.effects, { target: this.effectsTarget, view: this.effectsTarget.view, clear: Color.transparentBlack });
  }
}

export const app = new Application({
  backend: { type: spatialBackend() },
  scenes: { AetherArenaScene },
  canvas: { width: 1280, height: 720, mount: document.body, sizing: new FixedResolutionCanvasSizing() },
  clearColor: Color.black,
});
await startExample(app, () => app.start(AetherArenaScene));
