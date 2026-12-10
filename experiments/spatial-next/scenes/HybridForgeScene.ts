/**
 * Experiment 3: Hybrid Simulation ("Alchemical Forge Arena")
 *
 * Proves concrete integration of EXISTING ExoJS runtime systems inside a 3D spatial scene:
 * 1. `@codexo/exojs/physics` (`PhysicsWorld`, `PhysicsBody`, `CircleShape`, `BoxShape`)
 *    -> Reused via an explicit `PlaneXZAdapter` mapping 2D `(x, y, angle)` <-> 3D `(x, yGround, z, rotY)`.
 * 2. `@codexo/exojs/vfx` (`FluidField`, `FluidSource`)
 *    -> 2D MAC-staggered Navier-Stokes GPU fluid simulation running on ExoJS's actual backend,
 *    fed live velocity & luminous dye trails from the colliding 2D physics orbs via `PlaneXZAdapter`,
 *    and projected directly onto the 3D forge arena floor via `fluid.dye.texture`!
 * 3. `src/animation/` (`AnimationClip`, `AnimationController`)
 *    -> Reused directly to animate the forge alchemist hero sprite + central crucible pulse.
 * 4. `src/ui/` (`UIRoot`, `Panel`, `Label`, `ProgressBar`)
 *    -> Reused directly as crisp post-world screen-space HUD.
 * 5. Ground-plane 3D raycast picking (`rayIntersectGroundPlane`) injecting radial physics + fluid bursts!
 */

import {
  AnimationClip,
  AnimationController,
  Color,
  Container,
  type DrawContext,
  Label,
  Panel,
  ProgressBar,
  RenderTexture,
  Scene,
  Sprite,
  TextureFormat,
} from '@codexo/exojs';
import { BoxShape, CircleShape, PhysicsBody, PhysicsWorld } from '@codexo/exojs/physics';
import { type RenderBackend, WebGl2Backend } from '@codexo/exojs/renderer-sdk';
import { FluidField, FluidSource } from '@codexo/exojs/vfx';

import { Camera3D, SpatialView } from '../core/Camera3D';
import { createBox3D, createCrystal3D, createCylinder3D, createQuad3D, createSphere3D } from '../core/Geometry3D';
import { InstanceFlag, InstancedLayer3D } from '../core/InstancedLayer3D';
import { type Ray3, quatFromEulerYXZ, quatIdentity, rayIntersectGroundPlane, vec3 } from '../core/math3d';
import {
  createBrassColumnTexture,
  createCrystalTexture,
  createForgeStoneTexture,
  createHeroSpritesheetTexture,
  createRadialGlowTexture,
} from '../core/ProceduralAssets';
import { type SpatialEnvironment, type SpatialSampleableTexture, createDefaultEnvironment } from '../core/SpatialMaterials';
import { SpatialRenderer } from '../core/SpatialRenderer';

/**
 * Explicit 2D <-> 3D XZ ground-plane coordinate adapter.
 * Bridges 2D `PhysicsWorld` and 2D `FluidField` domain cleanly into right-handed Y-up 3D space.
 */
export class PlaneXZAdapter {
  public readonly groundY: number;
  public readonly scale: number;

  public constructor(groundY = 0, scale = 1) {
    this.groundY = groundY;
    this.scale = scale;
  }

  public toWorld3D(x2d: number, y2d: number, elevation = 0): { x: number; y: number; z: number } {
    return { x: x2d * this.scale, y: this.groundY + elevation, z: y2d * this.scale };
  }

  public toPlane2D(x3d: number, z3d: number): { x: number; y: number } {
    return { x: x3d / this.scale, y: z3d / this.scale };
  }
}

interface ForgeOrb {
  body: PhysicsBody;
  slot: number;
  glowSlot: number;
  source: FluidSource;
  radius: number;
  color: [number, number, number];
}

export class HybridForgeScene extends Scene {
  public renderer!: SpatialRenderer;
  public camera!: Camera3D;
  public view!: SpatialView;
  public env!: SpatialEnvironment;
  public physics!: PhysicsWorld;
  public fluid!: FluidField;
  public readonly adapter = new PlaneXZAdapter(0, 1);

  private _backend!: RenderBackend;
  private _target!: RenderTexture;
  private _compositeSprite!: Sprite;
  private _textures: SpatialSampleableTexture[] = [];
  private _layers: InstancedLayer3D[] = [];

  private _orbLayer!: InstancedLayer3D;
  private _glowLayer!: InstancedLayer3D;
  private _crucibleLayer!: InstancedLayer3D;
  private _heroLayer!: InstancedLayer3D;
  private _orbs: ForgeOrb[] = [];

  private _animHost!: Container;
  private _animState = { frame: 0, pulse: 1 };
  private _hudLine1!: Label;
  private _hudLine2!: Label;
  private _energyBar!: ProgressBar;
  private _time = 0;

  private readonly _quatScratch = quatIdentity();
  private readonly _rayScratch: Ray3 = { origin: vec3(), direction: vec3() };

  public override init(): void {
    this._backend = this.app.backend;
    this.renderer = new SpatialRenderer(this._backend, { shadowMapSize: 1024 });

    const w = Math.max(1, this.app.width);
    const h = Math.max(1, this.app.height);
    this._target = new RenderTexture(w, h, { format: TextureFormat.Rgba8, depth: true });
    this._compositeSprite = new Sprite(this._target);
    this.root.addChild(this._compositeSprite);

    this.camera = new Camera3D({ fovY: (44 * Math.PI) / 180, near: 0.25, far: 120, aspect: w / h });
    this.view = new SpatialView({ camera: this.camera, clear: new Color(16, 12, 24, 1) });

    // 1. Native ExoJS 2D FluidField mapped onto XZ arena [-9..9] x [-9..9]
    this.fluid = new FluidField({
      width: 128,
      height: 128,
      bounds: { x: -9, y: -9, width: 18, height: 18 },
      velocityDissipation: 0.55,
      densityDissipation: 0.65,
      vorticity: 4.5,
      buoyancy: 0,
      smokeWeight: 0,
    });

    // 2. REAL ExoJS 2D PhysicsWorld (zero gravity top-down arena mapped via PlaneXZAdapter)
    this.physics = new PhysicsWorld({ gravity: { x: 0, y: 0 }, fixedDelta: 1 / 60 });

    // Static octagonal arena boundary walls + central crucible pillar in 2D physics
    const arenaHalf = 7.6;
    const wallConfigs: readonly [number, number, number, number, number][] = [
      [0, -arenaHalf, 16, 1.0, 0],
      [0, arenaHalf, 16, 1.0, 0],
      [-arenaHalf, 0, 1.0, 16, 0],
      [arenaHalf, 0, 1.0, 16, 0],
      [-5.6, -5.6, 5.2, 0.9, Math.PI * 0.25],
      [5.6, -5.6, 5.2, 0.9, -Math.PI * 0.25],
      [-5.6, 5.6, 5.2, 0.9, -Math.PI * 0.25],
      [5.6, 5.6, 5.2, 0.9, Math.PI * 0.25],
    ];

    for (const [wx, wy, bw, bh, angle] of wallConfigs) {
      const wall = new PhysicsBody({
        type: 'static',
        position: { x: wx, y: wy },
        angle,
        colliders: [{ shape: new BoxShape(bw, bh), restitution: 0.96, friction: 0.02 }],
      });
      this.physics.add(wall);
    }

    // Central static collider for the crucible pedestal
    this.physics.add(
      new PhysicsBody({
        type: 'static',
        position: { x: 0, y: 0 },
        colliders: [{ shape: new CircleShape(1.55), restitution: 1.05, friction: 0.01 }],
      }),
    );

    // Textures: slot 5 is the LIVE `this.fluid.dye.texture` GPU RenderTexture!
    this._textures = [
      createForgeStoneTexture(), // 0: outer obsidian arena floor
      createBrassColumnTexture(), // 1: walls & forge braziers
      createCrystalTexture(), // 2: orbs & central arcane core
      createHeroSpritesheetTexture(), // 3: alchemist sprite
      createRadialGlowTexture(), // 4: glowing aura halos
      this.fluid.dye.texture, // 5: LIVE ExoJS FluidField RGBA16F GPU simulation!
    ];

    this.env = createDefaultEnvironment();
    this.env.sunDirection = vec3(-0.4, 0.9, 0.35);
    this.env.sunColor = [0.85, 0.78, 1.0];
    this.env.sunIntensity = 0.78;
    this.env.ambientIntensity = 0.45;
    this.env.skyAmbient = [0.35, 0.32, 0.56];
    this.env.groundAmbient = [0.22, 0.14, 0.12];
    this.env.fogColor = [0.06, 0.04, 0.09];
    this.env.fogStart = 18;
    this.env.fogEnd = 46;
    this.env.fogDensity = 0.72;
    this.env.shadowExtent = 13;
    this.env.pointLights = [
      { position: vec3(0, 3.2, 0), color: [1.0, 0.52, 0.18], radius: 12, intensity: 1.85 },
      { position: vec3(-5.2, 2.2, 3.0), color: [0.25, 0.85, 1.0], radius: 9, intensity: 1.3 },
      { position: vec3(5.2, 2.2, -3.0), color: [0.95, 0.3, 0.82], radius: 9, intensity: 1.3 },
    ];

    // 3. Spatial Forge Arena Geometry
    const outerFloorGeo = createQuad3D(24, 24, { plane: 'xz', uvScaleU: 6, uvScaleV: 6 });
    const outerFloorLayer = new InstancedLayer3D(outerFloorGeo, { label: 'forge-floor', transparencyMode: 'opaque', castShadow: false });
    outerFloorLayer.add({ position: vec3(0, -0.04, 0), texSlot: 0, specular: 0.3, flags: InstanceFlag.ReceiveShadow });

    // Live FluidField projected onto the 3D arena floor as an emissive additive/blended arcane surface!
    const fluidPlaneGeo = createQuad3D(18, 18, { plane: 'xz' });
    const fluidSurfaceLayer = new InstancedLayer3D(fluidPlaneGeo, {
      label: 'forge-fluid-surface',
      transparencyMode: 'sorted',
      castShadow: false,
      cullMode: 'none',
    });
    fluidSurfaceLayer.add({
      position: vec3(0, 0.03, 0),
      uvRect: this._backend instanceof WebGl2Backend ? [0, 1, 1, -1] : [0, 0, 1, 1],
      texSlot: 5, // Live FluidField dye RenderTexture!
      color: [1.0, 1.0, 1.0, 0.88],
      emissive: 1.45,
      flags: InstanceFlag.Unlit,
    });

    // Arena boundary walls & corner pillars
    const boxGeo = createBox3D(1, 1, 1, { bottomAnchored: true, uvTile: 0.4 });
    const wallLayer = new InstancedLayer3D(boxGeo, { label: 'forge-walls', transparencyMode: 'opaque', castShadow: true });

    for (const [wx, wy, bw, bh, angle] of wallConfigs) {
      const p3 = this.adapter.toWorld3D(wx, wy, 0);
      wallLayer.add({
        position: vec3(p3.x, 0, p3.z),
        rotation: quatFromEulerYXZ(quatIdentity(), -angle, 0, 0),
        scale: vec3(bw, 1.35, bh),
        texSlot: 1,
        color: [0.68, 0.72, 0.82, 1],
        specular: 0.45,
        flags: InstanceFlag.ReceiveShadow | InstanceFlag.CastShadow,
      });
    }

    // Central Crucible Pedestal + Levitating Arcane Core
    const pedGeo = createCylinder3D(1.5, 1.25, 1.2, 16, { bottomAnchored: true, fluteDepth: 0.07 });
    const pedLayer = new InstancedLayer3D(pedGeo, { label: 'forge-pedestal', transparencyMode: 'opaque', castShadow: true });
    pedLayer.add({ position: vec3(0, 0, 0), texSlot: 1, specular: 0.55, flags: InstanceFlag.ReceiveShadow | InstanceFlag.CastShadow });

    const crystalGeo = createCrystal3D(0.75, 2.5, 6);
    this._crucibleLayer = new InstancedLayer3D(crystalGeo, { label: 'forge-core', transparencyMode: 'opaque', castShadow: true });
    this._crucibleLayer.add({
      position: vec3(0, 2.8, 0),
      texSlot: 2,
      color: [1.0, 0.62, 0.24, 1],
      emissive: 0.85,
      specular: 0.9,
      flags: InstanceFlag.CastShadow,
    });

    // Dynamic 2D Physics Orbs rendered as 3D metallic/arcane spheres + fluid emitters!
    const orbGeo = createSphere3D(1, 16, 12);
    this._orbLayer = new InstancedLayer3D(orbGeo, {
      label: 'forge-orbs',
      initialCapacity: 24,
      transparencyMode: 'opaque',
      castShadow: true,
    });

    const glowGeo = createQuad3D(1, 1, { centeredY: true });
    this._glowLayer = new InstancedLayer3D(glowGeo, {
      label: 'forge-orb-glows',
      initialCapacity: 24,
      transparencyMode: 'sorted',
      castShadow: false,
      cullMode: 'none',
    });

    const orbPalette: readonly [number, number, number][] = [
      [1.0, 0.48, 0.14], // ember orange
      [0.2, 0.88, 1.0], // arcane cyan
      [0.95, 0.28, 0.78], // plasma magenta
      [0.45, 1.0, 0.45], // alchemical jade
      [1.0, 0.88, 0.28], // solar gold
    ];

    const orbCount = 14;

    for (let i = 0; i < orbCount; i++) {
      const a = (i / orbCount) * Math.PI * 2;
      const r = 3.2 + (i % 3) * 1.4;
      const bx = Math.cos(a) * r;
      const by = Math.sin(a) * r;
      const orbRadius = 0.42 + (i % 3) * 0.1;
      const col = orbPalette[i % orbPalette.length]!;

      const body = new PhysicsBody({
        type: 'dynamic',
        position: { x: bx, y: by },
        linearDamping: 0.04,
        colliders: [{ shape: new CircleShape(orbRadius), density: 1.2, restitution: 0.96, friction: 0.04 }],
      });
      // Give tangential + radial initial velocity for lively collisions & fluid wakes
      const speed = 3.6 + (i % 4) * 0.9;
      body.linearVelocityX = -Math.sin(a) * speed + Math.cos(a * 2) * 1.1;
      body.linearVelocityY = Math.cos(a) * speed + Math.sin(a * 2) * 1.1;
      this.physics.add(body);

      const p3 = this.adapter.toWorld3D(bx, by, orbRadius);
      const slot = this._orbLayer.add({
        position: vec3(p3.x, p3.y, p3.z),
        scale: vec3(orbRadius, orbRadius, orbRadius),
        texSlot: 2,
        color: [col[0], col[1], col[2], 1],
        emissive: 0.55,
        specular: 0.92,
        flags: InstanceFlag.ReceiveShadow | InstanceFlag.CastShadow,
      });
      const glowSlot = this._glowLayer.add({
        position: vec3(p3.x, p3.y, p3.z),
        scale: vec3(orbRadius * 3.4, orbRadius * 3.4, 1),
        texSlot: 4,
        color: [col[0], col[1], col[2], 0.46],
        emissive: 1.0,
        flags: InstanceFlag.BillboardSpherical | InstanceFlag.Unlit,
      });

      const source = new FluidSource({
        x: bx,
        y: by,
        radius: orbRadius * 2.1,
        density: 1.8,
        color: [col[0] * 1.4, col[1] * 1.4, col[2] * 1.4],
      });
      this.fluid.addSource(source);
      this._orbs.push({ body, slot, glowSlot, source, radius: orbRadius, color: [...col] });
    }

    // Animated HD-2D Forge Alchemist overseeing the arena rim
    const heroGeo = createQuad3D(1, 1, { centeredY: false });
    this._heroLayer = new InstancedLayer3D(heroGeo, {
      label: 'forge-alchemist',
      transparencyMode: 'cutout',
      castShadow: true,
      cullMode: 'none',
    });
    this._heroLayer.add({
      position: vec3(0, 0, 5.8),
      scale: vec3(1.75, 1.75, 1),
      uvRect: [0, 0, 0.25, 1],
      texSlot: 3,
      emissive: 0.16,
      flags: InstanceFlag.BillboardCylindrical | InstanceFlag.AlphaCutout | InstanceFlag.ReceiveShadow | InstanceFlag.CastShadow,
    });

    this._layers = [
      outerFloorLayer,
      wallLayer,
      pedLayer,
      this._crucibleLayer,
      this._orbLayer,
      this._heroLayer,
      fluidSurfaceLayer,
      this._glowLayer,
    ];

    // Native AnimationController for alchemist & crucible pulse
    this._animHost = new Container();
    this.root.addChild(this._animHost);
    const animClip = new AnimationClip({
      duration: 0.8,
      loop: true,
      tracks: {
        frame: [
          [0, 0, 'stepped'],
          [0.2, 1, 'stepped'],
          [0.4, 2, 'stepped'],
          [0.6, 3, 'stepped'],
        ],
        pulse: [
          [0, 0.92],
          [0.4, 1.14],
          [0.8, 0.92],
        ],
      },
    });
    this._animHost.addComponent(new AnimationController({ target: this._animState, initial: 'idle', states: { idle: animClip } }));

    this._buildHud();
    this._syncVisuals(0);
  }

  private _buildHud(): void {
    const panel = new Panel({ width: 410, height: 102 });
    panel.setPosition(16, 16);

    const title = new Label('EXP 3: HYBRID SIMULATION (PHYSICS + VFX + 3D)');
    title.setPosition(14, 10);
    panel.addChild(title);

    this._hudLine1 = new Label('PhysicsWorld (XZ Adapter) + FluidField (128x128 GPU)');
    this._hudLine1.setPosition(14, 34);
    panel.addChild(this._hudLine1);

    this._hudLine2 = new Label('AnimationController + UIRoot + SpatialRenderer');
    this._hudLine2.setPosition(14, 54);
    panel.addChild(this._hudLine2);

    this._energyBar = new ProgressBar({ width: 382, height: 12, value: 0.7 });
    this._energyBar.setPosition(14, 78);
    panel.addChild(this._energyBar);

    this.ui.addChild(panel);
  }

  /** Trigger a radial physics + fluid burst at a screen-space click projected onto the 3D ground plane. */
  public triggerBurstAtScreen(sx: number, sy: number): boolean {
    this.camera.screenToRay(sx, sy, this.app.width, this.app.height, this._rayScratch);
    const hit = vec3();
    const t = rayIntersectGroundPlane(this._rayScratch, 0, hit);

    if (t < 0) {
      return false;
    }

    const p2 = this.adapter.toPlane2D(hit.x, hit.z);
    this.fluid.impulse({
      x: p2.x,
      y: p2.y,
      radius: 2.2,
      density: 4.5,
      radialVelocity: 18,
      spin: 12,
      color: [1.0, 0.85, 0.35],
    });

    for (const orb of this._orbs) {
      const dx = orb.body.x - p2.x;
      const dy = orb.body.y - p2.y;
      const dist = Math.hypot(dx, dy) || 0.1;

      if (dist < 6) {
        const strength = (1 - dist / 6) * 8;
        orb.body.applyImpulse((dx / dist) * strength, (dy / dist) * strength);
      }
    }

    return true;
  }

  public stepSimulation(delta: number): void {
    this._time += delta;
    // Keep orbs gently energized with swirling vortex force around center so simulation stays lively
    let totalSpeed = 0;

    for (const orb of this._orbs) {
      const bx = orb.body.x;
      const by = orb.body.y;
      const dist = Math.hypot(bx, by) || 1;
      const spd = Math.hypot(orb.body.linearVelocityX, orb.body.linearVelocityY);
      totalSpeed += spd;

      if (spd < 3.4) {
        orb.body.applyImpulse((-by / dist) * 0.35, (bx / dist) * 0.35);
      }
    }

    this.physics.step(delta);

    for (const orb of this._orbs) {
      orb.source.x = orb.body.x;
      orb.source.y = orb.body.y;
      orb.source.velocityX = orb.body.linearVelocityX * 2.2;
      orb.source.velocityY = orb.body.linearVelocityY * 2.2;
    }

    this.fluid.update(delta);
    this._energyBar.value = Math.min(1, totalSpeed / (this._orbs.length * 7));
    this._syncVisuals(this._time);
  }

  private _syncVisuals(t: number): void {
    const yaw = 0.55 + Math.sin(t * 0.25) * 0.38;
    this.camera.setOrbit(yaw, 0.56, 17.8, 0, 0.6, 0);

    // Sync 2D physics bodies -> 3D spatial instances via PlaneXZAdapter
    for (const orb of this._orbs) {
      const p3 = this.adapter.toWorld3D(orb.body.x, orb.body.y, orb.radius + 0.04);
      quatFromEulerYXZ(this._quatScratch, -orb.body.angle, t * 1.4, 0);
      this._orbLayer.setTransform(orb.slot, vec3(p3.x, p3.y, p3.z), this._quatScratch, vec3(orb.radius, orb.radius, orb.radius));
      this._glowLayer.setPositionFast(orb.glowSlot, p3.x, p3.y + 0.08, p3.z);
    }

    // Pulse & rotate central crucible crystal
    const pulse = this._animState.pulse;
    quatFromEulerYXZ(this._quatScratch, t * 0.9, 0.15 * Math.sin(t * 1.3), 0);
    this._crucibleLayer.setTransform(0, vec3(0, 2.75 + Math.sin(t * 2.1) * 0.18, 0), this._quatScratch, vec3(pulse, pulse * 1.15, pulse));

    // Animate alchemist sprite frame
    const frame = Math.floor(this._animState.frame) % 4;
    this._heroLayer.setUvRect(0, frame * 0.25, 0, 0.25, 1);

    const m = this.renderer.metrics;
    const fStats = this.fluid.stats;
    this._hudLine1.text = `Physics: ${this._orbs.length} bodies | Fluid: ${fStats.steps} steps | Draws: ${m.drawCalls}`;
    this._hudLine2.text = `Adapter: PlaneXZ -> GPU Dye Surface | Up: ${(m.totalUploadedBytes / 1024).toFixed(1)} KB`;
  }

  public override update(delta: number): void {
    this.stepSimulation(delta);
  }

  public override draw(context: DrawContext): void {
    // 1. Execute ExoJS's native 2D GPU FluidField simulation
    this.fluid.execute(this._backend);
    // Refresh live ping-pong front dye texture after simulation step
    this._textures[5] = this.fluid.dye.texture;
    // 2. Render 3D Spatial Forge Arena sampling `this.fluid.dye.texture` directly!
    this.renderer.resetFrameMetrics();
    this.renderer.renderView(this.view, this._target, this._layers, this.env, { textures: this._textures });
    // 3. Present composited 3D render target + native post-world UIRoot!
    context.render(this.root);
  }

  public override destroy(): void {
    this.fluid?.destroy();
    this.physics?.destroy();
    this.renderer?.destroy();
    this._target?.destroy();

    for (let i = 0; i < 5; i++) {
      this._textures[i]?.destroy();
    }
  }
}
