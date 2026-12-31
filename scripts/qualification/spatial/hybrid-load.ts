/** Fixed-step native 2D physics and VFX presented in the benchmark's spatial world. */
import { Color, type Scene, Time } from '@codexo/exojs';
import { BoxShape, CircleShape, PhysicsBody, PhysicsWorld } from '@codexo/exojs/physics/2d';
import { Container, type RenderingContext, RenderTexture, Texture, TextureFormat } from '@codexo/exojs/rendering';
import {
  createBox3D,
  createQuad3D,
  Material3D,
  Mesh3D,
  type Node3D,
  PlanarPhysicsBinding,
  SpatialFieldBinding,
  SpatialPlane,
  Sprite3D,
} from '@codexo/exojs/rendering/3d';
import { AlphaFadeOverLifetime, FluidField, FluidObstacle, FluidSource, ParticleSystem } from '@codexo/exojs/vfx';

export class HybridLoad {
  private readonly _world: PhysicsWorld;
  private readonly _fluid: FluidField;
  private readonly _field: SpatialFieldBinding;
  private readonly _source: FluidSource;
  private readonly _particles: ParticleSystem;
  private readonly _effects: Container;
  private readonly _effectsTarget: RenderTexture;
  private readonly _plane: SpatialPlane;
  private readonly _bodies: Array<{ body: PhysicsBody; binding: PlanarPhysicsBinding; obstacle: FluidObstacle }> = [];

  public constructor(scene: Scene, root: Node3D, extent: number) {
    const support = scene.app.backend.getColorFormatCapabilities(TextureFormat.Rgba16F);

    if (!support.renderable || !support.filterable) {
      throw new Error('Hybrid qualification requires renderable and filterable RGBA16F.');
    }

    this._world = scene.track(new PhysicsWorld({ gravity: { x: 0, y: 0 } }));
    this._plane = new SpatialPlane('xz', extent / 256, { x: -extent / 2, y: 0, z: -extent / 2 });
    this._fluid = scene.track(
      new FluidField({
        width: 64,
        height: 64,
        bounds: { x: 0, y: 0, width: 256, height: 256 },
        pressureIterations: 8,
        densityDissipation: 0.3,
        vorticity: 8,
        buoyancy: 0,
      }),
    );
    this._source = new FluidSource({ x: 128, y: 128, radius: 16, density: 1.3, spin: 40, color: [0.1, 0.5, 0.8] });
    this._fluid.addSource(this._source);
    const fluidMaterial = scene.track(new Material3D({ unlit: true, transparency: 'sorted', opacity: 0.65, cullMode: 'none' }));
    this._field = scene.track(new SpatialFieldBinding(this._fluid.dye, fluidMaterial));
    const floor = new Mesh3D(scene.track(createQuad3D(extent, extent, { plane: 'xz' })), fluidMaterial);
    floor.position.y = 0.65;
    root.addChild(floor);
    const geometry = scene.track(createBox3D(0.7, 0.7, 0.7, { aoBottom: 1 }));
    const material = scene.track(new Material3D({ unlit: true, color: 0xe9aa69 }));

    for (const [x, y, width, height] of [
      [128, 0, 256, 8],
      [128, 256, 256, 8],
      [0, 128, 8, 256],
      [256, 128, 8, 256],
    ]) {
      this._world.add(
        new PhysicsBody({ type: 'static', position: { x, y }, colliders: [{ shape: new BoxShape(width, height), restitution: 0.9 }] }),
      );
    }

    for (let index = 0; index < 12; index++) {
      const x = 25 + (index % 6) * 40;
      const y = 35 + Math.floor(index / 6) * 55;
      const body = new PhysicsBody({
        position: { x, y },
        linearDamping: 0.01,
        colliders: [{ shape: new CircleShape(8), restitution: 0.9 }],
      });
      body.linearVelocityX = Math.cos(index * 2.4) * 24;
      body.linearVelocityY = Math.sin(index * 2.4) * 24;
      this._world.add(body);
      const mesh = new Mesh3D(geometry, material);
      root.addChild(mesh);
      const binding = scene.track(new PlanarPhysicsBinding(body, mesh, this._plane));
      binding.elevation = 1.4;
      binding.sync();
      const obstacle = new FluidObstacle({ x, y, radius: 8 });
      this._fluid.addObstacle(obstacle);
      this._bodies.push({ body, binding, obstacle });
    }

    this._effects = scene.track(new Container());
    this._effectsTarget = scene.track(new RenderTexture(256, 256));
    this._particles = new ParticleSystem(Texture.white, { capacity: 256, simulation: 'cpu' });
    this._particles.addUpdateModule(new AlphaFadeOverLifetime());
    this._effects.addChild(this._particles);
    const sparks = new Sprite3D(this._effectsTarget, {
      width: extent,
      height: extent,
      anchorY: 0.5,
      material: scene.track(new Material3D({ unlit: true, transparency: 'sorted', castShadow: false, cullMode: 'none' })),
    });
    sparks.setPosition(0, 1.8, 0).setRotationEuler(0, -Math.PI / 2, 0);
    root.addChild(sparks);
  }

  public update(frame: number): void {
    this._world.step(1 / 60);

    for (const { body, binding, obstacle } of this._bodies) {
      binding.sync();
      obstacle.x = body.x;
      obstacle.y = body.y;
      obstacle.velocityX = body.linearVelocityX;
      obstacle.velocityY = body.linearVelocityY;
    }

    const body = this._bodies[0].body;
    this._source.x = body.x;
    this._source.y = body.y;
    this._fluid.update(1 / 60);
    this._particles.update(Time.seconds(1 / 60));

    for (let index = 0; index < 4; index++) {
      const particle = this._particles.emit();

      if (particle === null) {
        break;
      }

      const angle = frame * 0.13 + (index * Math.PI) / 2;
      particle.position.set(body.x, body.y);
      particle.velocity.set(Math.cos(angle) * 30, Math.sin(angle) * 30);
      particle.scale.set(0.12, 0.12);
      particle.color = 0xff97e8ff;
      particle.lifetime = 0.8;
    }
  }

  public draw(context: RenderingContext): void {
    this._fluid.execute(context.backend);
    this._field.update(context.backend);
    context.renderTo(this._effects, { target: this._effectsTarget, view: this._effectsTarget.view, clear: Color.transparentBlack });
  }

  public get metrics(): Record<string, unknown> {
    return {
      physicsBodies: 12,
      staticPhysicsWalls: 4,
      analyticFluidObstacles: 12,
      physicsPlane: 'XZ (2D simulation)',
      fluidResolution: [64, 64],
      pressureIterations: 8,
      fluidSteps: this._fluid.stats.steps,
      fluidSubmittedPasses: this._fluid.stats.submittedPasses,
      particles: this._particles.aliveCount,
      particleCapacity: 256,
      nativeSharedFieldTexture: true,
      fixedDeltaSeconds: 1 / 60,
    };
  }
}
