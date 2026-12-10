/**
 * Experiment 1: HD-2D Environment ("Lantern Crossing Sanctuary")
 *
 * Demonstrates native depth-aware HD-2D presentation in ExoJS:
 * - Multi-elevation cobblestone & moss terrain with sunken canal
 * - Curved stone arch bridge with genuine walk-over AND walk-under depth intersections
 * - Native 2D pixel-art animated characters driven by ExoJS `AnimationClip` / `AnimationController`
 *   walking BOTH over the bridge deck AND underneath the bridge arch along the canal bank
 * - Crisp alpha-cutout foliage & lantern posts casting real `DepthTexture` 3x3 PCF shadows
 * - Dynamic flickering warm lantern point lights + golden sun + twilight atmospheric fog
 * - Translucent animated canal water + floating glowing spherical fireflies/embers
 * - Smooth camera orbit & elevation transitions
 * - Native screen-space `Scene.ui` (`Panel`, `Label`, `ProgressBar`) composited post-world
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

import { Camera3D, SpatialView } from '../core/Camera3D';
import { createArchBridge3D, createBox3D, createQuad3D, createTerrainGrid3D } from '../core/Geometry3D';
import { InstanceFlag, InstancedLayer3D } from '../core/InstancedLayer3D';
import { quatFromEulerYXZ, quatIdentity, vec3 } from '../core/math3d';
import {
  createCobblestoneTexture,
  createHeroSpritesheetTexture,
  createLanternPostTexture,
  createPineTreeTexture,
  createRadialGlowTexture,
  createStoneMasonryTexture,
  createWaterTexture,
} from '../core/ProceduralAssets';
import { type SpatialEnvironment, createDefaultEnvironment } from '../core/SpatialMaterials';
import { SpatialRenderer } from '../core/SpatialRenderer';

export interface Hd2dSceneState {
  cameraYaw: number;
  cameraPitch: number;
  cameraDistance: number;
  autoOrbit: boolean;
  fogEnabled: boolean;
  shadowsEnabled: boolean;
  time: number;
}

const bridgeDeckY = (x: number): number => {
  const halfSpan = 4.2;
  const t = Math.max(0, Math.min(1, (x + halfSpan) / (halfSpan * 2)));
  const c = t * 2 - 1;

  return 2.1 * (0.18 + 0.82 * Math.pow(Math.max(0, 1 - c * c), 0.55));
};

const terrainHeight = (x: number, z: number): number => {
  // Sunken canal running along Z around x = 0
  const canalFactor = Math.exp(-(x * x) / 6.2);
  const canalDepth = -1.15 * canalFactor;
  // Gentle raised sanctuary terraces on outer flanks
  const bankRaise = Math.max(0, (Math.abs(x) - 5.2) * 0.14) + Math.max(0, (-z - 4.5) * 0.16);
  const micro = Math.sin(x * 0.55) * Math.cos(z * 0.5) * 0.08;

  return canalDepth + bankRaise + micro;
};

export class Hd2dSanctuaryScene extends Scene {
  public readonly sceneState: Hd2dSceneState = {
    cameraYaw: 0.48,
    cameraPitch: 0.44,
    cameraDistance: 15.5,
    autoOrbit: true,
    fogEnabled: true,
    shadowsEnabled: true,
    time: 0,
  };

  public renderer!: SpatialRenderer;
  public camera!: Camera3D;
  public view!: SpatialView;
  public env!: SpatialEnvironment;

  private _target!: RenderTexture;
  private _compositeSprite!: Sprite;
  private _textures: ReturnType<typeof createCobblestoneTexture>[] = [];
  private _layers: InstancedLayer3D[] = [];

  // Dynamic layers
  private _heroLayer!: InstancedLayer3D;
  private _waterLayer!: InstancedLayer3D;
  private _emberLayer!: InstancedLayer3D;

  // Native ExoJS AnimationController driving hero walk cycle
  private _animHost!: Container;
  private _heroAnimPhase = { frame: 0, bob: 0 };
  private _animController!: AnimationController;

  // Native UI widgets
  private _hudLabel!: Label;
  private _bridgeProgress!: ProgressBar;

  public override init(): void {
    const backend = this.app.backend;
    this.renderer = new SpatialRenderer(backend, { shadowMapSize: 1024 });

    const w = Math.max(1, this.app.width);
    const h = Math.max(1, this.app.height);
    this._target = new RenderTexture(w, h, { format: TextureFormat.Rgba8, depth: true });
    this._compositeSprite = new Sprite(this._target);
    this.root.addChild(this._compositeSprite);

    this.camera = new Camera3D({ fovY: (42 * Math.PI) / 180, near: 0.3, far: 110, aspect: w / h });
    this.view = new SpatialView({
      camera: this.camera,
      clear: new Color(22, 34, 58, 1),
    });

    // Procedural HD-2D textures (slots 0..6)
    this._textures = [
      createCobblestoneTexture(), // 0: terrain cobblestone & moss
      createStoneMasonryTexture(), // 1: arch bridge & sanctuary pillars
      createWaterTexture(), // 2: canal water
      createHeroSpritesheetTexture(), // 3: 4-frame pixel-art hero spritesheet
      createPineTreeTexture(), // 4: pine trees
      createLanternPostTexture(), // 5: lantern posts
      createRadialGlowTexture(), // 6: warm lantern halos & fireflies
    ];

    // Environment lighting & twilight atmosphere
    this.env = createDefaultEnvironment();
    this.env.sunDirection = vec3(-0.62, 0.78, 0.52);
    this.env.sunColor = [1.0, 0.86, 0.68];
    this.env.sunIntensity = 1.15;
    this.env.ambientIntensity = 0.54;
    this.env.skyAmbient = [0.46, 0.62, 0.92];
    this.env.groundAmbient = [0.22, 0.2, 0.18];
    this.env.fogColor = [0.11, 0.16, 0.26];
    this.env.fogStart = 14;
    this.env.fogEnd = 42;
    this.env.fogDensity = 0.78;
    this.env.shadowExtent = 14;
    this.env.pointLights = [
      { position: vec3(-4.2, 2.2, 1.8), color: [1.0, 0.72, 0.3], radius: 7.5, intensity: 1.55 },
      { position: vec3(4.2, 2.2, 1.8), color: [1.0, 0.72, 0.3], radius: 7.5, intensity: 1.55 },
      { position: vec3(0, 3.0, 0), color: [1.0, 0.82, 0.42], radius: 5.5, intensity: 1.2 },
      { position: vec3(0, 1.3, 0), color: [0.45, 0.88, 1.0], radius: 5.0, intensity: 0.95 },
    ];

    // 1. Terrain mesh
    const terrainGeo = createTerrainGrid3D(
      26,
      24,
      44,
      40,
      terrainHeight,
      (x, y, _z) => {
        if (y < -0.45) {
          return [0.52, 0.66, 0.72]; // wet canal stones
        }

        if (Math.abs(x) > 5.8) {
          return [0.76, 0.88, 0.72]; // mossy outer terraces
        }

        return [0.95, 0.94, 0.9];
      },
      7,
    );
    const terrainLayer = new InstancedLayer3D(terrainGeo, {
      label: 'hd2d-terrain',
      transparencyMode: 'opaque',
      castShadow: false,
    });
    terrainLayer.add({
      position: vec3(0, 0, 0),
      texSlot: 0,
      flags: InstanceFlag.ReceiveShadow,
      specular: 0.12,
    });

    // 2. Curved stone arch bridge spanning the canal
    const bridgeGeo = createArchBridge3D(8.4, 2.7, 2.1, 1.55, 16);
    const bridgeLayer = new InstancedLayer3D(bridgeGeo, {
      label: 'hd2d-bridge',
      transparencyMode: 'opaque',
      castShadow: true,
    });
    bridgeLayer.add({
      position: vec3(0, 0, 0),
      texSlot: 1,
      flags: InstanceFlag.ReceiveShadow | InstanceFlag.CastShadow,
      specular: 0.18,
    });

    // 3. Stone sanctuary gate pillars & stepping stones
    const boxGeo = createBox3D(1, 1, 1, { bottomAnchored: true, uvTile: 0.65 });
    const propsLayer = new InstancedLayer3D(boxGeo, {
      label: 'hd2d-masonry',
      transparencyMode: 'opaque',
      castShadow: true,
    });
    const pillarCoords: readonly [number, number, number, number][] = [
      [-6.6, -4.4, 1.1, 3.6],
      [-2.8, -5.8, 1.1, 4.2],
      [2.8, -5.8, 1.1, 4.2],
      [6.6, -4.4, 1.1, 3.6],
      [-6.8, 4.2, 0.9, 2.1],
      [6.8, 4.2, 0.9, 2.1],
    ];

    for (const [px, pz, pw, ph] of pillarCoords) {
      propsLayer.add({
        position: vec3(px, terrainHeight(px, pz) - 0.1, pz),
        scale: vec3(pw, ph, pw),
        texSlot: 1,
        flags: InstanceFlag.ReceiveShadow | InstanceFlag.CastShadow,
        specular: 0.2,
      });
    }

    // Sanctuary arch lintel connecting the two central back pillars
    propsLayer.add({
      position: vec3(0, terrainHeight(2.8, -5.8) + 3.9, -5.8),
      scale: vec3(6.8, 0.72, 1.25),
      texSlot: 1,
      flags: InstanceFlag.ReceiveShadow | InstanceFlag.CastShadow,
      specular: 0.22,
    });

    // 4. Cylindrical alpha-cutout billboard pine trees & lantern posts (write exact depth + cast shadows!)
    const billboardGeo = createQuad3D(1, 1, { centeredY: false });
    const foliageLayer = new InstancedLayer3D(billboardGeo, {
      label: 'hd2d-foliage-cutout',
      transparencyMode: 'cutout',
      castShadow: true,
      cullMode: 'none',
    });

    const treeCoords: readonly [number, number, number][] = [
      [-8.8, -6.2, 3.8],
      [-9.5, -2.5, 4.2],
      [-8.0, 2.8, 3.5],
      [-9.2, 6.4, 3.9],
      [8.6, -6.4, 4.0],
      [9.4, -1.8, 3.6],
      [8.2, 3.2, 4.1],
      [9.0, 6.5, 3.5],
      [-5.4, -7.8, 4.4],
      [0.2, -8.4, 4.6],
      [5.5, -7.6, 4.2],
      [-4.8, 7.2, 3.2],
      [4.9, 7.1, 3.4],
    ];

    for (const [tx, tz, scale] of treeCoords) {
      foliageLayer.add({
        position: vec3(tx, terrainHeight(tx, tz) - 0.05, tz),
        scale: vec3(scale * 0.72, scale, 1),
        texSlot: 4,
        flags: InstanceFlag.BillboardCylindrical | InstanceFlag.AlphaCutout | InstanceFlag.ReceiveShadow | InstanceFlag.CastShadow,
        specular: 0.05,
      });
    }

    // Lantern posts flanking the bridge & canal
    const lanternCoords: readonly [number, number][] = [
      [-4.2, 1.8],
      [4.2, 1.8],
      [-4.2, -1.8],
      [4.2, -1.8],
    ];

    for (const [lx, lz] of lanternCoords) {
      foliageLayer.add({
        position: vec3(lx, terrainHeight(lx, lz) - 0.02, lz),
        scale: vec3(1.5, 2.4, 1),
        texSlot: 5,
        emissive: 0.28,
        flags: InstanceFlag.BillboardCylindrical | InstanceFlag.AlphaCutout | InstanceFlag.CastShadow,
      });
    }

    // 5. Animated HD-2D Heroes (2D sprite characters with real depth intersections OVER and UNDER bridge!)
    this._heroLayer = new InstancedLayer3D(billboardGeo, {
      label: 'hd2d-heroes',
      transparencyMode: 'cutout',
      castShadow: true,
      cullMode: 'none',
    });
    // Slot 0: Hero walking OVER the stone arch bridge along X
    this._heroLayer.add({
      position: vec3(-2.5, bridgeDeckY(-2.5), 0),
      scale: vec3(1.55, 1.55, 1),
      uvRect: [0, 0, 0.25, 1],
      texSlot: 3,
      emissive: 0.14,
      flags: InstanceFlag.BillboardCylindrical | InstanceFlag.AlphaCutout | InstanceFlag.ReceiveShadow | InstanceFlag.CastShadow,
    });
    // Slot 1: Companion walking UNDERNEATH the arch bridge along the canal edge (proves true 3D depth occlusion!)
    this._heroLayer.add({
      position: vec3(0.45, terrainHeight(0.45, 2.8) + 0.52, 2.8),
      scale: vec3(1.5, 1.5, 1),
      color: [0.88, 0.96, 1.0, 1],
      uvRect: [0.5, 0, 0.25, 1],
      texSlot: 3,
      emissive: 0.18,
      flags: InstanceFlag.BillboardCylindrical | InstanceFlag.AlphaCutout | InstanceFlag.ReceiveShadow | InstanceFlag.CastShadow,
    });
    // Slot 2: Stationary lantern keeper near the sanctuary steps
    this._heroLayer.add({
      position: vec3(-5.2, terrainHeight(-5.2, -2.2), -2.2),
      scale: vec3(1.5, 1.5, 1),
      color: [1.0, 0.92, 0.85, 1],
      uvRect: [0.25, 0, 0.25, 1],
      texSlot: 3,
      emissive: 0.12,
      flags: InstanceFlag.BillboardCylindrical | InstanceFlag.AlphaCutout | InstanceFlag.ReceiveShadow | InstanceFlag.CastShadow,
    });

    // 6. Translucent canal water plane (sorted transparent)
    const waterGeo = createQuad3D(5.8, 23.5, { plane: 'xz', uvScaleU: 2.5, uvScaleV: 8 });
    this._waterLayer = new InstancedLayer3D(waterGeo, {
      label: 'hd2d-water',
      transparencyMode: 'sorted',
      castShadow: false,
      cullMode: 'none',
    });
    this._waterLayer.add({
      position: vec3(0, -0.42, 0),
      color: [0.55, 0.85, 0.98, 0.72],
      texSlot: 2,
      emissive: 0.12,
      specular: 0.65,
      flags: InstanceFlag.ReceiveShadow,
    });

    // 7. Floating warm lantern halos & twilight fireflies (spherical billboards, sorted transparent)
    const glowGeo = createQuad3D(1, 1, { centeredY: true });
    this._emberLayer = new InstancedLayer3D(glowGeo, {
      label: 'hd2d-glows',
      transparencyMode: 'sorted',
      castShadow: false,
      cullMode: 'none',
    });

    for (const [lx, lz] of lanternCoords) {
      this._emberLayer.add({
        position: vec3(lx, terrainHeight(lx, lz) + 1.85, lz),
        scale: vec3(1.45, 1.45, 1),
        color: [1.0, 0.78, 0.35, 0.58],
        texSlot: 6,
        emissive: 0.9,
        flags: InstanceFlag.BillboardSpherical | InstanceFlag.Unlit,
      });
    }

    for (let i = 0; i < 24; i++) {
      const a = (i / 24) * Math.PI * 2;
      const r = 3.0 + (i % 5) * 1.45;
      this._emberLayer.add({
        position: vec3(Math.cos(a) * r, 0.8 + (i % 4) * 0.65, Math.sin(a) * r),
        scale: vec3(0.32, 0.32, 1),
        color: i % 3 === 0 ? [0.55, 0.95, 1.0, 0.72] : [1.0, 0.86, 0.45, 0.75],
        texSlot: 6,
        emissive: 1.2,
        flags: InstanceFlag.BillboardSpherical | InstanceFlag.Unlit,
      });
    }

    this._layers = [terrainLayer, bridgeLayer, propsLayer, foliageLayer, this._heroLayer, this._waterLayer, this._emberLayer];

    // Native ExoJS AnimationClip + AnimationController driving walk-cycle progress
    this._animHost = new Container();
    this.root.addChild(this._animHost);
    const walkClip = new AnimationClip({
      duration: 0.64,
      loop: true,
      tracks: {
        frame: [
          [0.0, 0, 'stepped'],
          [0.16, 1, 'stepped'],
          [0.32, 2, 'stepped'],
          [0.48, 3, 'stepped'],
        ],
        bob: [
          [0.0, 0],
          [0.16, 0.06],
          [0.32, 0],
          [0.48, 0.06],
          [0.64, 0],
        ],
      },
    });
    this._animController = new AnimationController({
      target: this._heroAnimPhase,
      initial: 'walk',
      states: { walk: walkClip },
    });
    this._animHost.addComponent(this._animController);

    // Native ExoJS Screen-Space UI Overlay (Scene.ui)
    this._buildHud();
    this._syncDynamicFrame(0);
  }

  private _buildHud(): void {
    const panel = new Panel({ width: 340, height: 96 });
    panel.setPosition(16, 16);

    const title = new Label('EXP 1: HD-2D LANTERN CROSSING');
    title.setPosition(14, 12);
    panel.addChild(title);

    this._hudLabel = new Label('Depth Bridge Over/Under · PCF Shadows · Fog');
    this._hudLabel.setPosition(14, 36);
    panel.addChild(this._hudLabel);

    this._bridgeProgress = new ProgressBar({ width: 312, height: 14, value: 0.5 });
    this._bridgeProgress.setPosition(14, 64);
    panel.addChild(this._bridgeProgress);

    this.ui.addChild(panel);
  }

  public setDeterministicTime(seconds: number): void {
    this.sceneState.time = seconds;
    this._syncDynamicFrame(seconds);
  }

  private _syncDynamicFrame(t: number): void {
    const yaw = this.sceneState.autoOrbit ? 0.48 + Math.sin(t * 0.35) * 0.52 : this.sceneState.cameraYaw;
    const pitch = this.sceneState.autoOrbit ? 0.42 + Math.sin(t * 0.22) * 0.08 : this.sceneState.cameraPitch;
    this.camera.setOrbit(yaw, pitch, this.sceneState.cameraDistance, 0, 1.1, -0.3);

    this.env.fogDensity = this.sceneState.fogEnabled ? 0.78 : 0;
    this.env.shadowEnabled = this.sceneState.shadowsEnabled;

    // Hero 0 walks across the top of the stone arch bridge
    const bridgePhase = (Math.sin(t * 0.65) + 1) * 0.5;
    const h0x = -3.8 + bridgePhase * 7.6;
    const h0y = bridgeDeckY(h0x) + this._heroAnimPhase.bob;
    const frameIdx = Math.floor(this._heroAnimPhase.frame) % 4;
    this._heroLayer.setPositionFast(0, h0x, h0y, 0.1);
    this._heroLayer.setUvRect(0, frameIdx * 0.25, 0, 0.25, 1);

    // Hero 1 walks UNDERNEATH the stone arch bridge along the canal bank (Z = -4.2 .. +4.2)
    const underZ = Math.sin(t * 0.58 + 0.6) * 3.8;
    const underX = 0.25;
    const underY = -0.36 + this._heroAnimPhase.bob * 0.8;
    this._heroLayer.setPositionFast(1, underX, underY, underZ);
    this._heroLayer.setUvRect(1, ((frameIdx + 2) % 4) * 0.25, 0, 0.25, 1);

    // Hero 2 gentle idle lantern bob
    this._heroLayer.setUvRect(2, (Math.floor(t * 2) % 2) * 0.25, 0, 0.25, 1);

    // Sync lantern point lights to moving heroes + subtle flicker
    const flicker = 0.92 + Math.sin(t * 11.3) * 0.08;
    this.env.pointLights[0]!.intensity = 1.55 * flicker;
    this.env.pointLights[1]!.intensity = 1.55 * (0.94 + Math.cos(t * 9.7) * 0.06);
    this.env.pointLights[2]!.position.x = h0x;
    this.env.pointLights[2]!.position.y = h0y + 1.1;
    this.env.pointLights[2]!.position.z = 0.1;
    this.env.pointLights[3]!.position.x = underX;
    this.env.pointLights[3]!.position.y = underY + 0.9;
    this.env.pointLights[3]!.position.z = underZ;

    // Scroll water UV smoothly
    this._waterLayer.setUvRect(0, 0, (t * 0.18) % 1, 1, 1);

    // Animate fireflies gently
    for (let i = 0; i < 24; i++) {
      const slot = 4 + i;
      const a = (i / 24) * Math.PI * 2 + t * (0.14 + (i % 3) * 0.05);
      const r = 3.0 + (i % 5) * 1.45;
      const y = 0.75 + (i % 4) * 0.65 + Math.sin(t * 2.1 + i * 1.3) * 0.28;
      this._emberLayer.setPositionFast(slot, Math.cos(a) * r, y, Math.sin(a) * r);
    }

    this._bridgeProgress.value = bridgePhase;
    const m = this.renderer.metrics;
    this._hudLabel.text = `Draws: ${m.drawCalls} | Vis: ${m.visibleInstances} | Up: ${(m.totalUploadedBytes / 1024).toFixed(1)} KB`;
  }

  public override update(delta: number): void {
    this.sceneState.time += delta;
    this._syncDynamicFrame(this.sceneState.time);
  }

  public override draw(context: DrawContext): void {
    this.renderer.resetFrameMetrics();
    this.renderer.renderView(this.view, this._target, this._layers, this.env, { textures: this._textures });
    context.render(this.root);
  }

  public override destroy(): void {
    this.renderer?.destroy();
    this._target?.destroy();

    for (const tex of this._textures) {
      tex.destroy();
    }
  }
}

export { quatFromEulerYXZ, quatIdentity };
