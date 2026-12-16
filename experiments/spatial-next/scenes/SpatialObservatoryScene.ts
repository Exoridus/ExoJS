/**
 * Experiment 2: Native Spatial Rendering ("Celestial Relic Observatory")
 *
 * Demonstrates full native 3D spatial rendering built directly on ExoJS backends:
 * - Indexed smooth & faceted 3D meshes (dome, fluted columns, pedestals, crystals, torus rings)
 * - Instanced crystal & relic population (persistent GPU storage + compact order indices)
 * - Multi-texture transparent stained-glass gallery (12 distinct textures in ONE draw call!)
 *   with live toggle between Back-to-Front Sorted Transparency and Weighted Blended OIT (WBOIT)
 * - Perspective <-> Orthographic camera mode switching
 * - True 3D raycast picking (`camera.screenToRay` + `rayIntersectAabb`) with live hover/selection
 * - Multi-view rendering: an orthographic top-down minimap `SpatialView` rendered to a
 *   `RenderTexture({ depth: true })` and embedded directly inside a native ExoJS `UIRoot` `Panel`!
 */

import { Color, type DrawContext, Label, Panel, RenderTexture, Scene, Sprite, TextureFormat } from '@codexo/exojs';

import { Camera3D, type ProjectionMode, SpatialView } from '../core/Camera3D';
import { createBox3D, createCrystal3D, createCylinder3D, createQuad3D, createSphere3D, createTorus3D } from '../core/Geometry3D';
import { InstanceFlag, InstancedLayer3D, type TransparencyMode } from '../core/InstancedLayer3D';
import { type Aabb3, type Ray3, aabb3Empty, quatFromEulerYXZ, quatIdentity, rayIntersectAabb, vec3 } from '../core/math3d';
import {
  createBrassColumnTexture,
  createCrystalTexture,
  createMarbleObservatoryTexture,
  createRadialGlowTexture,
  createStainedGlassPack,
} from '../core/ProceduralAssets';
import { type SpatialEnvironment, type TextureArrayAsset, createDefaultEnvironment } from '../core/SpatialMaterials';
import { SpatialRenderer } from '../core/SpatialRenderer';

export interface ObservatoryState {
  time: number;
  projection: ProjectionMode;
  transparencyMode: 'sorted' | 'wboit';
  selectedPickIndex: number;
  showMinimap: boolean;
  cameraYaw: number;
  cameraPitch: number;
}

interface PickableCrystal {
  slot: number;
  name: string;
  basePos: [number, number, number];
}

export class SpatialObservatoryScene extends Scene {
  public readonly sceneState: ObservatoryState = {
    time: 0,
    projection: 'perspective',
    transparencyMode: 'wboit',
    selectedPickIndex: 0,
    showMinimap: true,
    cameraYaw: 0.62,
    cameraPitch: 0.36,
  };

  public renderer!: SpatialRenderer;
  public mainCamera!: Camera3D;
  public mainView!: SpatialView;
  public mapCamera!: Camera3D;
  public mapView!: SpatialView;
  public env!: SpatialEnvironment;

  private _mainTarget!: RenderTexture;
  private _mapTarget!: RenderTexture;
  private _compositeSprite!: Sprite;
  private _minimapSprite!: Sprite;
  private _textures: ReturnType<typeof createMarbleObservatoryTexture>[] = [];
  private _stainedPack!: { textures: ReturnType<typeof createMarbleObservatoryTexture>[]; textureArray: TextureArrayAsset };
  private _layers: InstancedLayer3D[] = [];

  private _crystalLayer!: InstancedLayer3D;
  private _ringLayer!: InstancedLayer3D;
  private _stainedGlassLayer!: InstancedLayer3D;
  private _pickables: PickableCrystal[] = [];
  private _hudStatus!: Label;
  private _pickCallout!: Label;

  private readonly _rayScratch: Ray3 = { origin: vec3(), direction: vec3() };
  private readonly _aabbScratch: Aabb3 = aabb3Empty();
  private readonly _projScratch = vec3();
  private readonly _quatScratch = quatIdentity();

  public override init(): void {
    const backend = this.app.backend;
    this.renderer = new SpatialRenderer(backend, { shadowMapSize: 1024 });

    const w = Math.max(1, this.app.width);
    const h = Math.max(1, this.app.height);
    this._mainTarget = new RenderTexture(w, h, { format: TextureFormat.Rgba8, depth: true });
    this._mapTarget = new RenderTexture(216, 216, { format: TextureFormat.Rgba8, depth: true });

    this._compositeSprite = new Sprite(this._mainTarget);
    this.root.addChild(this._compositeSprite);

    this.mainCamera = new Camera3D({ fovY: (45 * Math.PI) / 180, orthoHeight: 17, near: 0.25, far: 140, aspect: w / h });
    this.mainView = new SpatialView({ camera: this.mainCamera, clear: new Color(14, 20, 36, 1) });

    this.mapCamera = new Camera3D({
      projection: 'orthographic',
      orthoHeight: 24,
      near: 0.5,
      far: 60,
      aspect: 1,
      position: vec3(0, 26, 0.01),
      target: vec3(0, 0, 0),
    });
    this.mapView = new SpatialView({ camera: this.mapCamera, clear: new Color(11, 16, 28, 1) });

    this._stainedPack = createStainedGlassPack(16, 64);
    // Slots 0..3: core architectural textures; slots 4..11: 8 distinct stained-glass textures
    this._textures = [
      createMarbleObservatoryTexture(), // 0
      createBrassColumnTexture(), // 1
      createCrystalTexture(), // 2
      createRadialGlowTexture(), // 3
      ...this._stainedPack.textures.slice(0, 8),
    ];

    this.env = createDefaultEnvironment();
    this.env.sunDirection = vec3(0.48, 0.86, 0.36);
    this.env.sunColor = [1.0, 0.95, 0.88];
    this.env.sunIntensity = 1.1;
    this.env.ambientIntensity = 0.56;
    this.env.skyAmbient = [0.5, 0.68, 1.0];
    this.env.groundAmbient = [0.22, 0.2, 0.28];
    this.env.fogColor = [0.06, 0.09, 0.16];
    this.env.fogStart = 18;
    this.env.fogEnd = 52;
    this.env.fogDensity = 0.65;
    this.env.shadowExtent = 15;
    this.env.pointLights = [
      { position: vec3(0, 3.6, 0), color: [0.42, 0.85, 1.0], radius: 11, intensity: 1.8 },
      { position: vec3(6.2, 2.4, 3.2), color: [1.0, 0.76, 0.36], radius: 8, intensity: 1.15 },
      { position: vec3(-6.2, 2.4, -3.2), color: [0.85, 0.45, 1.0], radius: 8, intensity: 1.15 },
    ];

    // 1. Polished marble floor
    const floorGeo = createQuad3D(24, 24, { plane: 'xz', uvScaleU: 6, uvScaleV: 6 });
    const floorLayer = new InstancedLayer3D(floorGeo, { label: 'obs-floor', transparencyMode: 'opaque', castShadow: false });
    floorLayer.add({ position: vec3(0, 0, 0), texSlot: 0, specular: 0.48, flags: InstanceFlag.ReceiveShadow });

    // 2. Ring of 12 fluted architectural columns + central pedestal
    const colGeo = createCylinder3D(0.52, 0.44, 5.2, 16, { bottomAnchored: true, fluteDepth: 0.08 });
    const colLayer = new InstancedLayer3D(colGeo, { label: 'obs-columns', transparencyMode: 'opaque', castShadow: true });

    for (let i = 0; i < 12; i++) {
      const a = (i / 12) * Math.PI * 2;
      colLayer.add({
        position: vec3(Math.cos(a) * 9.2, 0, Math.sin(a) * 9.2),
        texSlot: 1,
        specular: 0.42,
        flags: InstanceFlag.ReceiveShadow | InstanceFlag.CastShadow,
      });
    }

    // 3. Stepped marble dais & outer pedestals
    const boxGeo = createBox3D(1, 1, 1, { bottomAnchored: true, uvTile: 0.5 });
    const daisLayer = new InstancedLayer3D(boxGeo, { label: 'obs-dais', transparencyMode: 'opaque', castShadow: true });
    daisLayer.add({
      position: vec3(0, 0, 0),
      scale: vec3(4.6, 0.42, 4.6),
      texSlot: 0,
      specular: 0.35,
      flags: InstanceFlag.ReceiveShadow | InstanceFlag.CastShadow,
    });
    daisLayer.add({
      position: vec3(0, 0.42, 0),
      scale: vec3(3.1, 0.45, 3.1),
      texSlot: 1,
      specular: 0.45,
      flags: InstanceFlag.ReceiveShadow | InstanceFlag.CastShadow,
    });
    daisLayer.add({
      position: vec3(0, 0.87, 0),
      scale: vec3(1.5, 0.8, 1.5),
      texSlot: 0,
      specular: 0.5,
      flags: InstanceFlag.ReceiveShadow | InstanceFlag.CastShadow,
    });

    // 4. Open-air observatory dome crowning the back rim
    const domeGeo = createSphere3D(2.2, 24, 14, { hemisphere: true });
    const domeLayer = new InstancedLayer3D(domeGeo, { label: 'obs-domes', transparencyMode: 'opaque', castShadow: true });
    domeLayer.add({
      position: vec3(-6.2, 0, -6.2),
      scale: vec3(1.1, 1.1, 1.1),
      texSlot: 1,
      color: [0.9, 0.93, 1, 1],
      specular: 0.55,
      flags: InstanceFlag.ReceiveShadow | InstanceFlag.CastShadow,
    });
    domeLayer.add({
      position: vec3(6.2, 0, -6.2),
      scale: vec3(1.1, 1.1, 1.1),
      texSlot: 1,
      color: [1, 0.94, 0.85, 1],
      specular: 0.55,
      flags: InstanceFlag.ReceiveShadow | InstanceFlag.CastShadow,
    });

    // 5. Instanced faceted floating crystals (pickable relics + 120 orbiting ambient shards!)
    const crystalGeo = createCrystal3D(0.55, 2.2, 6);
    this._crystalLayer = new InstancedLayer3D(crystalGeo, {
      label: 'obs-crystals',
      initialCapacity: 140,
      transparencyMode: 'opaque',
      castShadow: true,
    });

    // Slot 0: Grand Central Relic Monolith
    this._crystalLayer.add({
      position: vec3(0, 3.3, 0),
      scale: vec3(1.35, 1.45, 1.35),
      texSlot: 2,
      color: [0.7, 0.96, 1.0, 1],
      emissive: 0.42,
      specular: 0.9,
      flags: InstanceFlag.ReceiveShadow | InstanceFlag.CastShadow,
    });
    this._pickables.push({ slot: 0, name: 'Astral Core Monolith', basePos: [0, 3.3, 0] });

    // Slots 1..6: Six Pickable Pedestal Relics in inner ring
    const relicNames = ['Helios Prism', 'Vesper Shard', 'Aether Spire', 'Solstice Core', 'Lumen Crystal', 'Chronos Obelisk'];
    const relicColors: readonly [number, number, number][] = [
      [1.0, 0.68, 0.35],
      [0.82, 0.48, 1.0],
      [0.38, 0.95, 0.82],
      [1.0, 0.42, 0.58],
      [0.45, 0.82, 1.0],
      [0.95, 0.92, 0.42],
    ];

    for (let i = 0; i < 6; i++) {
      const a = (i / 6) * Math.PI * 2 + 0.25;
      const rx = Math.cos(a) * 5.2;
      const rz = Math.sin(a) * 5.2;
      daisLayer.add({
        position: vec3(rx, 0, rz),
        scale: vec3(1.2, 0.95, 1.2),
        texSlot: 1,
        specular: 0.4,
        flags: InstanceFlag.ReceiveShadow | InstanceFlag.CastShadow,
      });
      const slot = this._crystalLayer.add({
        position: vec3(rx, 2.25, rz),
        scale: vec3(0.78, 0.88, 0.78),
        texSlot: 2,
        color: [...relicColors[i]!, 1],
        emissive: 0.3,
        specular: 0.85,
        flags: InstanceFlag.ReceiveShadow | InstanceFlag.CastShadow,
      });
      this._pickables.push({ slot, name: relicNames[i]!, basePos: [rx, 2.25, rz] });
    }

    // Slots 7..126: 120 instanced floating starlight shards forming a halo canopy
    for (let i = 0; i < 120; i++) {
      const a = (i / 120) * Math.PI * 2 * 3;
      const r = 6.8 + (i % 7) * 0.65;
      const y = 4.2 + Math.sin(i * 1.7) * 1.6 + (i % 5) * 0.4;
      this._crystalLayer.add({
        position: vec3(Math.cos(a) * r, y, Math.sin(a) * r),
        scale: vec3(0.16, 0.24, 0.16),
        texSlot: 2,
        color: [0.68 + (i % 3) * 0.12, 0.85, 1.0, 1],
        emissive: 0.55,
        specular: 0.8,
        flags: InstanceFlag.ReceiveShadow,
      });
    }

    // 6. Rotating concentric brass/energy torus rings around central monolith
    const torusGeo = createTorus3D(2.3, 0.1, 36, 12);
    this._ringLayer = new InstancedLayer3D(torusGeo, {
      label: 'obs-rings',
      transparencyMode: 'opaque',
      castShadow: true,
    });
    this._ringLayer.add({
      position: vec3(0, 3.3, 0),
      texSlot: 1,
      color: [1.0, 0.84, 0.46, 1],
      emissive: 0.22,
      specular: 0.9,
      flags: InstanceFlag.ReceiveShadow | InstanceFlag.CastShadow,
    });
    this._ringLayer.add({
      position: vec3(0, 3.3, 0),
      scale: vec3(1.28, 1.28, 1.28),
      texSlot: 1,
      color: [0.55, 0.92, 1.0, 1],
      emissive: 0.32,
      specular: 0.9,
      flags: InstanceFlag.ReceiveShadow | InstanceFlag.CastShadow,
    });

    // 7. Multi-texture transparent stained-glass gallery (crossing X-shaped & ring panels!)
    //    Uses ALL 8 stained-glass textures in slots 4..11 in ONE single instanced draw call!
    const glassGeo = createQuad3D(2.1, 3.0, { centeredY: false });
    this._stainedGlassLayer = new InstancedLayer3D(glassGeo, {
      label: 'obs-stained-glass',
      transparencyMode: this.sceneState.transparencyMode,
      textureBatchMode: 'multi-texture-table',
      castShadow: false,
      cullMode: 'none',
    });

    for (let i = 0; i < 16; i++) {
      const a = (i / 16) * Math.PI * 2;
      const r = i % 2 === 0 ? 3.55 : 7.35;
      const gx = Math.cos(a) * r;
      const gz = Math.sin(a) * r;
      const rot = quatFromEulerYXZ(quatIdentity(), -a + Math.PI * 0.5, 0, 0);
      this._stainedGlassLayer.add({
        position: vec3(gx, 0.55, gz),
        rotation: rot,
        scale: vec3(1, i % 2 === 0 ? 0.92 : 1.2, 1),
        texSlot: 4 + (i % 8),
        color: [1, 1, 1, 0.82],
        emissive: 0.26,
        specular: 0.75,
        flags: InstanceFlag.ReceiveShadow,
      });
    }

    // Add two explicitly intersecting stained-glass panes near foreground to showcase WBOIT vs sorted
    this._stainedGlassLayer.add({
      position: vec3(0, 0.65, 3.85),
      rotation: quatFromEulerYXZ(quatIdentity(), 0.62, 0, 0),
      scale: vec3(1.15, 0.95, 1),
      texSlot: 5,
      color: [1, 1, 1, 0.85],
      emissive: 0.35,
      flags: InstanceFlag.ReceiveShadow,
    });
    this._stainedGlassLayer.add({
      position: vec3(0, 0.65, 3.85),
      rotation: quatFromEulerYXZ(quatIdentity(), -0.62, 0, 0),
      scale: vec3(1.15, 0.95, 1),
      texSlot: 9,
      color: [1, 1, 1, 0.85],
      emissive: 0.35,
      flags: InstanceFlag.ReceiveShadow,
    });

    this._layers = [floorLayer, colLayer, daisLayer, domeLayer, this._crystalLayer, this._ringLayer, this._stainedGlassLayer];

    this._buildHud();
    this._syncDynamicFrame(0);
  }

  private _buildHud(): void {
    const infoPanel = new Panel({ width: 375, height: 82 });
    infoPanel.setPosition(16, 16);

    const title = new Label('EXP 2: NATIVE SPATIAL OBSERVATORY');
    title.setPosition(14, 12);
    infoPanel.addChild(title);

    this._hudStatus = new Label('WBOIT · Multi-Texture Batch · 3D Ray Pick');
    this._hudStatus.setPosition(14, 42);
    infoPanel.addChild(this._hudStatus);
    this.ui.addChild(infoPanel);

    // Embedded Spatial View inside native UI Panel (top-right orthographic minimap!)
    const mapPanel = new Panel({ width: 232, height: 256 });
    mapPanel.setPosition(Math.max(16, this.app.width - 248), 16);
    const mapTitle = new Label('ORTHO MINIMAP (3D VIEW)');
    mapTitle.setPosition(10, 8);
    mapPanel.addChild(mapTitle);

    this._minimapSprite = new Sprite(this._mapTarget);
    this._minimapSprite.setPosition(8, 32);
    mapPanel.addChild(this._minimapSprite);
    this.ui.addChild(mapPanel);

    // Floating 3D-projected screen-space callout for picked crystal
    this._pickCallout = new Label('◆ Astral Core Monolith');
    this.ui.addChild(this._pickCallout);
  }

  public setTransparencyMode(mode: 'sorted' | 'wboit'): void {
    this.sceneState.transparencyMode = mode;
    this._stainedGlassLayer.transparencyMode = mode as TransparencyMode;
  }

  public setProjection(mode: ProjectionMode): void {
    this.sceneState.projection = mode;
    this.mainCamera.projection = mode;
  }

  /** Perform true 3D raycast picking from logical screen coordinates `(sx, sy)`. */
  public pickAtScreen(sx: number, sy: number): number {
    this.mainCamera.screenToRay(sx, sy, this.app.width, this.app.height, this._rayScratch);
    let bestIdx = -1;
    let bestT = Infinity;

    for (let i = 0; i < this._pickables.length; i++) {
      const p = this._pickables[i]!;
      this._crystalLayer.getWorldAabb(p.slot, this._aabbScratch);
      const t = rayIntersectAabb(this._rayScratch, this._aabbScratch);

      if (t >= 0 && t < bestT) {
        bestT = t;
        bestIdx = i;
      }
    }

    if (bestIdx >= 0) {
      this.sceneState.selectedPickIndex = bestIdx;
    }

    return bestIdx;
  }

  public setDeterministicTime(seconds: number): void {
    this.sceneState.time = seconds;
    this._syncDynamicFrame(seconds);
  }

  private _syncDynamicFrame(t: number): void {
    this.mainCamera.projection = this.sceneState.projection;
    const yaw = this.sceneState.cameraYaw + t * 0.28;
    const pitch = this.sceneState.cameraPitch + Math.sin(t * 0.4) * 0.06;
    this.mainCamera.setOrbit(yaw, pitch, 17.5, 0, 2.2, 0);

    // Rotate central monolith & orbiting rings
    quatFromEulerYXZ(this._quatScratch, t * 0.7, Math.sin(t * 0.9) * 0.14, 0);
    this._crystalLayer.setTransform(0, vec3(0, 3.3 + Math.sin(t * 1.4) * 0.22, 0), this._quatScratch, vec3(1.35, 1.45, 1.35));

    quatFromEulerYXZ(this._quatScratch, t * 0.6, 0.48 + Math.sin(t * 0.7) * 0.25, t * 0.35);
    this._ringLayer.setTransform(0, vec3(0, 3.3, 0), this._quatScratch, vec3(1, 1, 1));
    quatFromEulerYXZ(this._quatScratch, -t * 0.45, -0.55, t * 0.5);
    this._ringLayer.setTransform(1, vec3(0, 3.3, 0), this._quatScratch, vec3(1.28, 1.28, 1.28));

    // Animate pickable pedestal crystals and highlight selected crystal
    for (let i = 1; i < this._pickables.length; i++) {
      const p = this._pickables[i]!;
      const selected = i === this.sceneState.selectedPickIndex;
      const bob = Math.sin(t * 1.8 + i) * 0.18;
      quatFromEulerYXZ(this._quatScratch, t * 0.9 + i, 0, 0);
      const s = selected ? 1.05 : 0.78;
      this._crystalLayer.setTransform(
        p.slot,
        vec3(p.basePos[0], p.basePos[1] + bob, p.basePos[2]),
        this._quatScratch,
        vec3(s, s * 1.12, s),
      );
      this._crystalLayer.setMaterialMeta(p.slot, 2, InstanceFlag.ReceiveShadow | InstanceFlag.CastShadow, selected ? 0.95 : 0.28, 0.88);
    }

    // Project selected pickable crystal to screen space for native UI callout!
    const picked = this._pickables[this.sceneState.selectedPickIndex] ?? this._pickables[0]!;
    this.mainCamera.sync(this.renderer.depthMode, this.app.width / Math.max(1, this.app.height));
    const onScreen = this.mainCamera.worldToScreen(
      vec3(picked.basePos[0], picked.basePos[1] + 1.5, picked.basePos[2]),
      this.app.width,
      this.app.height,
      this._projScratch,
    );
    this._pickCallout.visible = onScreen;

    if (onScreen) {
      this._pickCallout.text = `◆ ${picked.name} [PICKED]`;
      this._pickCallout.setPosition(Math.round(this._projScratch.x - 70), Math.round(this._projScratch.y - 18));
    }

    const m = this.renderer.metrics;
    this._hudStatus.text = `${this.sceneState.projection.toUpperCase()} · ${this.sceneState.transparencyMode.toUpperCase()} · Draws: ${m.drawCalls} · Multi-View`;
  }

  public override update(delta: number): void {
    this.sceneState.time += delta;
    this._syncDynamicFrame(this.sceneState.time);
  }

  public override draw(context: DrawContext): void {
    this.renderer.resetFrameMetrics();
    this.renderer.renderView(this.mainView, this._mainTarget, this._layers, this.env, { textures: this._textures });

    if (this.sceneState.showMinimap) {
      // Secondary orthographic top-down spatial view rendered to its own target embedded in Scene.ui!
      this.renderer.renderView(this.mapView, this._mapTarget, this._layers, this.env, { textures: this._textures }, { shadowPass: false });
    }

    context.render(this.root);
  }

  public override destroy(): void {
    this.renderer?.destroy();
    this._mainTarget?.destroy();
    this._mapTarget?.destroy();

    for (const tex of this._textures) {
      tex.destroy();
    }

    for (const tex of this._stainedPack.textures.slice(8)) {
      tex.destroy();
    }
  }
}
