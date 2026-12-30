import { Application, Color, FixedResolutionCanvasSizing } from '@codexo/exojs';
import { StreamingBudget } from '@codexo/exojs/assets/streaming';
import { AssetPack } from '@codexo/exojs/exopack';
import { type InputBinding, Keyboard, type Pointer } from '@codexo/exojs/input';
import { PointLight3D } from '@codexo/exojs/lighting/3d';
import { RadialGradient, Text } from '@codexo/exojs/rendering';
import {
  createCylinder3D,
  createQuad3D,
  createSphere3D,
  type Geometry3D,
  InstancedMesh3D,
  InstanceFlag,
  LitMaterial3D,
  type Mesh3D,
  SpatialGeometryAssetType,
  Sprite3D,
  UnlitMaterial3D,
} from '@codexo/exojs/spatial';
import { GeometryLod } from '@codexo/exojs/spatial';
import { assets } from '@codexo/exojs-assets';
import { startExample } from '@examples/runtime';
import { spatialBackend, SpatialShowcaseScene } from '@examples/spatial-showcase';

class OrreryScene extends SpatialShowcaseScene {
  private readonly rings: Mesh3D[] = [];
  private readonly levels: Geometry3D[] = [];
  private readonly pack = new AssetPack(assets.packs.foundryRing.source, {
    source: { immutable: true },
    limits: { maxAssets: 3, maxIndexBytes: 16384, maxBlocks: 16, maxBlockBytes: 327680, maxReadBytes: 1500000 },
    concurrency: 1,
    maxPendingBlocks: 2,
    cacheBytes: 262144,
  });
  private lod!: GeometryLod;
  private finest = 2;
  // Private to these levels. AssetPack has a separate, bounded block cache.
  private readonly budget = new StreamingBudget(10 * 1024 * 1024, 384 * 1024);
  private stalled = false;
  private adaptive = true;
  private gesture: { id: number; x: number; y: number; started: number; moved: boolean } | null = null;
  private compare!: InputBinding;
  private nearer!: InputBinding;
  private farther!: InputBinding;
  private clock = 0;
  private previousDistance = 8.6;
  private feedbackUntil = 0;
  private readonly hint = new Text('Drag up or down to zoom    ·    Hold for full detail', { fontSize: 29, fillColor: new Color(0xffe6bc) })
    .setAnchor(0.5)
    .setPosition(640, 668);

  public override async load(): Promise<void> {
    try {
      await this.pack.open({ signal: this.lifecycleSignal });
      const metadata = [0, 1, 2].map(level => {
        const options = this.pack.entry(`ring.${level}.geometry3d.json`)?.options;

        if (
          !options ||
          typeof options !== 'object' ||
          !('error' in options) ||
          typeof options.error !== 'number' ||
          !('radius' in options) ||
          typeof options.radius !== 'number'
        ) {
          throw new Error('Missing ring LOD metadata');
        }

        return { error: options.error, radius: options.radius };
      });
      this.lod = new GeometryLod(
        metadata.map(m => m.error),
        Math.max(...metadata.map(m => m.radius)),
      );
      await this.acquire(this.finest);
    } catch (error) {
      await this.pack.close();

      throw error;
    }
  }

  private async acquire(level: number): Promise<void> {
    const key = `ring.${level}.geometry3d.json`;
    const encoded = this.pack.entry(key)!.size;
    // Bounds for the pinned cook: vertex/index arrays plus their GPU copies.
    // Allow eight times the JSON length for read, text and parsing scratch.
    const uploadBytes = [384, 100, 40][level]! * 1024;
    const job = this.budget.request({
      kind: 'geometry',
      bytes: 2 * uploadBytes,
      temporaryBytes: 8 * encoded,
      uploadBytes,
      signal: this.lifecycleSignal,
    });
    let pending: Geometry3D | undefined;

    try {
      if (this.budget.reserve() !== job || !job.begin()) {
        throw new Error('Ring refinement deferred by the scene budget.');
      }

      const bytes = await this.pack.read(key, { signal: job.signal });
      job.signal.throwIfAborted();
      pending = SpatialGeometryAssetType.fromJSON(JSON.parse(new TextDecoder().decode(bytes)));
      const size = pending.vertices.byteLength + pending.indices.byteLength;
      const live = job.commit(2 * size, size);

      if (!live) {
        throw new Error('Ring geometry exceeded its declared size.');
      }

      const geometry = pending;
      this.track({
        destroy: () => {
          geometry.destroy();
          live.release();
        },
      });
      this.levels[level] = geometry;
      pending = undefined;
      this.finest = level;
    } finally {
      pending?.destroy();
      job.finish();
    }
  }

  private async refine(): Promise<void> {
    try {
      while (this.finest > 0) {
        await this.acquire(this.finest - 1);
      }
    } catch (error) {
      if (!this.lifecycleSignal.aborted) {
        this.stalled = true;
        console.warn('Using the last complete ring level', error);
      }
    } finally {
      await this.pack.close();
    }
  }

  public override destroy(): void {
    this.budget.destroy();
    void this.pack.close();
    this.app.input.onPointerDown.remove(this.begin);
    this.app.input.onPointerMove.remove(this.move);
    this.app.input.onPointerUp.remove(this.end);
    this.app.input.onPointerCancel.remove(this.end);
    this.app.input.onPinch.remove(this.pinch);
    super.destroy();
  }

  protected override buildWorld(): void {
    this.minimumDistance = 6;
    this.maximumDistance = 44;
    this.reset();
    this.view.clear = new Color(0x0b1027);
    this.atmosphere.fogDensity = 0;
    this.atmosphere.shadowExtent = 3.5;
    this.atmosphere.sun.direction.set(-0.74, 0.84, 0.47);
    this.atmosphere.sun.color = [1, 0.8, 0.55];
    this.atmosphere.sun.intensity = 1.35;
    this.atmosphere.ambientIntensity = 0.36;
    this.atmosphere.pointLights.push(
      new PointLight3D({ color: [1, 0.42, 0.075], intensity: 7.6, radius: 5 }),
      new PointLight3D({ position: { x: 2, y: 2, z: -3 }, color: [0.18, 0.65, 1], intensity: 7, radius: 6 }),
    );
    this.buildSky();
    const brass = this.material(new LitMaterial3D({ color: 0xe6812a, specular: 0.95 }));
    const enamel = this.material(new LitMaterial3D({ color: 0x1384a5, specular: 0.78 }));
    const ivory = this.material(new LitMaterial3D({ color: 0xffce88, specular: 0.91 }));
    const sun = this.material(new UnlitMaterial3D({ color: 0xfffacf, emissive: 0.23, castShadow: false }));
    this.mesh(this.geometry(createSphere3D(0.67, 48, 32)), sun, 0, 0, 0);
    const bead = this.geometry(createSphere3D(0.24));
    const socket = this.geometry(createCylinder3D(0.152, 0.152, 0.1, 24));

    for (let i = 0; i < 5; i++) {
      const ring = this.mesh(this.levels[this.finest]!, i % 2 === 0 ? brass : enamel, 0, 0, 0);
      ring.setScale(1 - i * 0.12);
      this.rings.push(ring);
      this.mesh(bead, i % 2 === 0 ? enamel : ivory, 2.4, 0, 0, ring);

      for (let j = 0; j < 6; j++) {
        const angle = (j * Math.PI) / 3;
        this.mesh(socket, ivory, 2.4 * Math.cos(angle), 0, 2.4 * Math.sin(angle), ring).setRotationEuler(-angle, Math.PI / 2);
      }
    }

    this.root.addChild(this.hint);
    this.status.setTextStyle({ fontSize: 15, fontWeight: '700', fillColor: new Color(0xffe6bc) });
    this.status.setPosition(16, 12);
    this.ui.addChild(this.status);
    this.app.input.onPointerDown.add(this.begin);
    this.onSuspend.add(() => {
      this.gesture = null;
    });
    this.app.input.onPointerMove.add(this.move);
    this.app.input.onPointerUp.add(this.end);
    this.app.input.onPointerCancel.add(this.end);
    this.app.input.onPinch.add(this.pinch);
    this.compare = this.inputs.onActive(Keyboard.Space);
    this.nearer = this.inputs.onActive(Keyboard.Up);
    this.farther = this.inputs.onActive(Keyboard.Down);
    this.inputs.onTrigger(Keyboard.Z, () => {
      this.distance = this.distance < 22 ? 40 : 8.6;
    });
    this.inputs.onTrigger(Keyboard.R, () => this.reset());
    void this.refine();
  }

  private buildSky(): void {
    const stars = new InstancedMesh3D(
      this.geometry(createQuad3D(1, 1, { centeredY: true })),
      this.material(new UnlitMaterial3D({ castShadow: false, cullMode: 'none' })),
    );
    this.spatialRoot.addChild(stars);

    const flags = InstanceFlag.Unlit | InstanceFlag.BillboardSpherical;

    // Golden-angle spacing keeps the star field reproducible across camera orbits.
    for (let i = 0; i < 3600; i++) {
      const angle = i * 2.399963 + Math.sin(i * 12.7) * 0.12;
      const y = 1 - (i + 0.5) / 1800;
      const r = Math.sqrt(1 - y * y);
      const size = i % 31 === 0 ? 0.34 : i % 5 === 0 ? 0.19 : 0.1;
      const position = { x: 95 * r * Math.sin(angle), y: 95 * y, z: 95 * r * Math.cos(angle) };

      if (i % 31 === 0) {
        stars.add({ position, scale: { x: 0.084, y: 1.55, z: 0.12 }, flags });
        stars.add({ position, scale: { x: 1, y: 0.084, z: 0.12 }, flags });
      }

      stars.add({
        position,
        scale: { x: size, y: size, z: size },
        color: i % 5 === 0 ? [1, 0.83, 0.52, 1] : [0.35, 0.64, 1, 1],
        flags,
      });
    }

    const halo = this.track(
      new RadialGradient(
        [
          { offset: 0, color: new Color(0xffefb8) },
          { offset: 0.148, color: new Color(0xffc33c, 0.96) },
          { offset: 0.25, color: new Color(0xde5e1b, 0.36) },
          { offset: 0.6, color: new Color(0x472954, 0.24) },
          { offset: 1, color: new Color(0x24234f, 0) },
        ],
        [0.5, 0.5],
        0.5,
      ).toTexture(512, 512),
    );
    this.spatialRoot.addChild(
      new Sprite3D(halo, {
        width: 9,
        height: 9,
        anchorY: 0.5,
        billboard: 'spherical',
        material: this.material(new UnlitMaterial3D({ transparency: 'sorted', cullMode: 'none', castShadow: false })),
      }),
    );
  }

  private reset(): void {
    this.gesture = null;
    this.yaw = 0.25;
    this.distance = 8.6;
    this.targetY = 0;
    this.pitch = 0.22;
    this.clock = 0;
    this.feedbackUntil = 0;
    this.previousDistance = this.distance;
    this.elapsed = 0;
  }

  protected override onPick(): void {
    // A stationary press compares meshes without changing the camera.
  }

  private zoom(scale: number): void {
    this.distance = Math.max(this.minimumDistance, Math.min(this.maximumDistance, this.distance * scale));
  }

  private readonly begin = (pointer: Pointer, x: number, y: number, button = 0): void => {
    if (button === 0 && !this.gesture) {
      this.gesture = { id: pointer.id, x, y, started: this.elapsed, moved: false };
    }
  };

  private readonly move = (pointer: Pointer, x: number, y: number): void => {
    const g = this.gesture;

    if (g?.id === pointer.id && (g.moved || Math.hypot(x - g.x, y - g.y) > 8)) {
      g.moved = true;
      this.zoom(Math.exp((y - g.y) * 0.0048));
      this.yaw -= (x - g.x) * 0.005;
      g.x = x;
      g.y = y;
    }
  };

  private readonly pinch = (scale: number): void => {
    this.gesture = null;
    this.zoom(1 / scale);
  };

  private readonly end = (pointer: Pointer): void => {
    if (pointer.id === this.gesture?.id) {
      this.gesture = null;
    }
  };

  protected override stepWorld(delta: number): void {
    const g = this.gesture;

    if (this.nearer.active !== this.farther.active) {
      this.zoom(Math.exp((this.nearer.active ? -1.8 : 1.8) * delta));
    }

    const adaptive = !this.compare.active && !(g && !g.moved && this.elapsed - g.started > 0.22);

    if (this.distance !== this.previousDistance || adaptive !== this.adaptive) {
      this.feedbackUntil = this.elapsed + 1.6;
      this.previousDistance = this.distance;
    }

    this.adaptive = adaptive;

    if (this.adaptive) {
      this.clock += delta;
    }

    this.hint.alpha = Math.max(0, Math.min(1, 4.2 - this.elapsed));
    this.hint.visible = this.feedbackUntil === 0;

    for (const [index, ring] of this.rings.entries()) {
      ring.setRotationEuler(this.clock * 0.15 + index * 1.37, 0.32 + index * 0.27, this.clock * 0.09 + 0.38 + index * 0.24);
    }
  }

  protected override beforeSpatial(): void {
    const adaptiveLevel = this.lod.select(this.camera, this.rings[0]!.getWorldMatrix(), 720, 1.15);
    const level = Math.max(this.adaptive ? adaptiveLevel : 0, this.finest);
    const geometry = this.levels[level]!;

    for (const ring of this.rings) {
      ring.geometry = geometry;
    }

    this.status.visible = this.stalled || !this.adaptive || this.elapsed < this.feedbackUntil;

    if (this.status.visible) {
      const mode = this.stalled
        ? 'Refinement paused'
        : this.finest > 0
          ? 'Loading'
          : this.adaptive
            ? `Adaptive · LOD ${level}`
            : 'Full detail';
      this.status.text = `${mode} · ${((geometry.indexCount / 3) * this.rings.length).toLocaleString()} ring triangles`;
    }
  }
}

export const app = new Application({
  backend: { type: spatialBackend() },
  scenes: { OrreryScene },
  canvas: { width: 1280, height: 720, mount: document.body, sizing: new FixedResolutionCanvasSizing() },
  clearColor: Color.black,
});
await startExample(app, () => app.start(OrreryScene));
