import { Application, Color, FixedResolutionCanvasSizing } from '@codexo/exojs';
import { AssetPack } from '@codexo/exojs/exopack';
import {
  createCylinder3D,
  createSphere3D,
  type Geometry3D,
  LitMaterial3D,
  type Mesh3D,
  SpatialGeometryAssetType,
  UnlitMaterial3D,
} from '@codexo/exojs/spatial';
import { GeometryLod } from '@codexo/exojs/spatial/lod';
import { StreamingBudget } from '@codexo/exojs/streaming';
import { assets } from '@codexo/exojs-assets';
import { startExample } from '@examples/runtime';
import { spatialBackend, SpatialShowcaseScene } from '@examples/spatial-showcase';

class OrreryScene extends SpatialShowcaseScene {
  protected readonly heading = 'The Solar Foundry';
  protected readonly subtitle = 'Follow the orbit rings as their silhouettes shrink. Toggle full detail to compare.';
  protected readonly instructions = 'Right-drag to orbit · Scroll to zoom · Camera changes projection';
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
    super.destroy();
  }

  protected override buildWorld(): void {
    this.distance = 12;
    this.minimumDistance = 6;
    this.maximumDistance = 48;
    this.pitch = 0.28;
    this.targetY = 3.4;
    this.view.clear = new Color(0x102335);
    this.atmosphere.fogColor = [0.06, 0.14, 0.21];
    this.atmosphere.fogStart = 45;
    const brass = this.material(new LitMaterial3D({ color: 0xf9b454, specular: 0.85 }));
    const enamel = this.material(new LitMaterial3D({ color: 0x208990, specular: 0.65 }));
    const stone = this.material(new LitMaterial3D({ color: 0x355169 }));
    const light = this.material(new UnlitMaterial3D({ color: 0xffe6a3, emissive: 0.35 }));
    this.mesh(this.geometry(createCylinder3D(15, 15, 0.4, 96)), stone, 0, -0.2, 0);
    this.mesh(this.geometry(createCylinder3D(3, 2.7, 0.48, 80, { fluteDepth: 0.08 })), enamel, 0, 0.24, 0);
    this.mesh(this.geometry(createCylinder3D(2.78, 2.78, 0.1, 80)), brass, 0, 0.53, 0);
    this.mesh(this.geometry(createCylinder3D(0.13, 0.13, 3, 24)), brass, 0, 2, 0);
    this.mesh(this.geometry(createSphere3D(0.74, 48, 32)), light, 0, 3.4, 0);
    const bead = this.geometry(createSphere3D(0.23));

    for (let i = 0; i < 5; i++) {
      const ring = this.mesh(this.levels[this.finest]!, i % 2 === 0 ? brass : enamel, 0, 3.4, 0);
      ring.setScale(1 - i * 0.12);
      this.rings.push(ring);
      this.mesh(bead, light, 2.4, 0, 0, ring);
    }

    const pillar = this.geometry(createCylinder3D(0.52, 0.39, 4, 12, { fluteDepth: 0.05 }));
    const cap = this.geometry(createCylinder3D(0.56, 0.56, 0.18, 24));

    for (let i = 0; i <= 24; i++) {
      const angle = ((i - 12) * Math.PI) / 24 + this.yaw;
      const x = -10 * Math.sin(angle);
      const z = -10 * Math.cos(angle);
      this.mesh(pillar, stone, x, 2, z);
      this.mesh(cap, brass, x, 4, z);
    }

    const button = this.command('Full detail', 934, () => {
      this.adaptive = !this.adaptive;
      button.label = this.adaptive ? 'Full detail' : 'Adaptive';
    });
    void this.refine();
  }

  protected override stepWorld(): void {
    for (const [index, ring] of this.rings.entries()) {
      ring.setRotationEuler(this.elapsed * 0.22 + index * 1.1, 0.35 + index * 0.31, this.elapsed * 0.12);
    }
  }

  protected override beforeSpatial(): void {
    const requested = this.adaptive ? this.lod.select(this.camera, this.rings[0]!.getWorldMatrix(), 720, 2) : 0;
    const level = Math.max(requested, this.finest);
    const geometry = this.levels[level]!;

    for (const ring of this.rings) {
      ring.geometry = geometry;
    }

    const state = this.stalled ? 'Refinement paused' : this.finest > 0 ? 'Loading' : this.adaptive ? 'Adaptive' : 'Full detail';
    this.status.text = `${this.app.backend.backendType.toUpperCase()}  ·  ${state}  ·  Level ${level}  ·  ${(geometry.indexCount / 3) * this.rings.length} ring triangles  ·  ${Math.ceil(this.budget.residentBytes / 1024)} KiB CPU + GPU estimate`;
  }
}
export const app = new Application({
  backend: { type: spatialBackend() },
  scenes: { OrreryScene },
  canvas: { width: 1280, height: 720, mount: document.body, sizing: new FixedResolutionCanvasSizing() },
  clearColor: Color.black,
});
await startExample(app, () => app.start(OrreryScene));
