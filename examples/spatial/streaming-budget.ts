import { Application, Color, FixedResolutionCanvasSizing } from '@codexo/exojs';
import { type RefinementTicket, StreamingBudget, type StreamingResidency } from '@codexo/exojs/assets/streaming';
import { Texture, WrapModes } from '@codexo/exojs/rendering';
import { createSphere3D, createTorus3D, type Geometry3D, LitMaterial3D, type Mesh3D, UnlitMaterial3D } from '@codexo/exojs/rendering/3d';
import { Label } from '@codexo/exojs/ui';
import { startExample } from '@examples/runtime';
import { spatialBackend, SpatialShowcaseScene } from '@examples/spatial-showcase';

const kib = 1024;
const format = (bytes: number): string => (bytes / kib).toFixed(1);
const meshBytes = (g: Geometry3D): number => g.vertices.byteLength + g.indices.byteLength;
const pixelBytes = (t: Texture): number => t.width * t.height * 4;

// One CPU and one GPU copy, plus explicit allowances for construction and staging.
// The stars, orbit lines and UI are fixed costs outside this private pool.
const meshUpload = 65 * 33 * 48 + 64 * 32 * 6 * 2;
const mapUpload = 128 * 128 * 4;
const shape = { kind: 'geometry', bytes: 2 * meshUpload, temporaryBytes: 384 * kib, uploadBytes: meshUpload, priority: 2 } as const;
const clouds = { kind: 'texture', bytes: 2 * mapUpload, temporaryBytes: mapUpload, uploadBytes: mapUpload } as const;

const atmosphere = (size: number): Texture => {
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = size;
  const ctx = canvas.getContext('2d')!;
  const colors = ['#15557a', '#308e98', '#9be2c4', '#fcdda0', '#ff9355', '#ba4741', '#572c54', '#173456'];

  for (let x = 0; x < size; x++) {
    const a = (x * 2 * Math.PI) / size;

    for (let y = 0; y < size; y++) {
      const v = y / size;
      const wind = 0.045 * Math.sin(a + v * 9) + 0.02 * Math.cos(3 * a - v * 10) + 0.008 * Math.sin(6 * a + v * 45);
      const band = Math.floor((v + wind + 1) * 24);
      ctx.fillStyle = colors[band % colors.length]!;
      ctx.fillRect(x, y, 1, 1);
    }
  }

  return new Texture(canvas, { generateMipMap: false, wrapMode: WrapModes.Repeat });
};

class Twins extends SpatialShowcaseScene {
  protected readonly heading = 'Twin atmospheres';
  protected readonly subtitle = 'Same sphere and cloud map. Step through reservation, preparation and activation on the right.';
  protected readonly instructions = 'Next advances one stage · Figures are modelled KiB per planet · Right-drag to orbit';
  private readonly budget = new StreamingBudget(680 * kib, 128 * kib);
  private readonly detail = new Label('', { fontSize: 16, fillColor: new Color(0xe4c891) });
  private candidate!: Mesh3D;
  private baseline!: Mesh3D;
  private meshLease!: StreamingResidency;
  private texture!: StreamingResidency;
  private job: RefinementTicket | null = null;
  private staged: Texture | Geometry3D | null = null;
  private eagerPeak = 0;
  private steps = 0;

  protected override buildWorld(): void {
    this.distance = 10;
    this.yaw = 0;
    this.pitch = 0.16;
    this.targetY = 0;
    this.view.clear = new Color(0x081026);
    this.atmosphere.shadowEnabled = false;
    this.atmosphere.sun.direction.set(0.55, -0.65, -0.55);
    this.atmosphere.ambientIntensity = 0.8;
    const orbit = this.geometry(createTorus3D(1.95, 0.014, 96, 6));
    const gold = this.material(new UnlitMaterial3D({ color: 0xe9b881 }));
    const star = this.geometry(createSphere3D(0.011, 5, 3));

    for (let i = 0; i < 110; i++) {
      this.mesh(star, gold, 9 * Math.sin(i * 51), 6 * Math.cos(i * 13), -4 - (i % 4));
    }

    const planet = (x: number): Mesh3D => {
      this.mesh(orbit, gold, x, 0, 0).setRotationEuler(0.22, 0, -0.28);

      return this.mesh(createSphere3D(1.4, 8, 4), this.material(new LitMaterial3D({ texture: atmosphere(16), specular: 0.2 })), x, 0, 0);
    };

    this.baseline = planet(-2.7);
    this.candidate = planet(2.7);
    this.meshLease = this.budget.retain(2 * meshBytes(this.candidate.geometry))!;
    this.texture = this.budget.retain(2 * pixelBytes(this.candidate.material.texture as Texture))!;
    this.eagerPeak = this.budget.residentBytes + shape.bytes + shape.temporaryBytes + clouds.bytes + clouds.temporaryBytes;
    this.budget.request({ ...clouds, signal: this.lifecycleSignal });
    this.budget.request({ ...shape, signal: this.lifecycleSignal });
    const left = new Label('MANUAL   /   Both together', { fontSize: 16, fillColor: new Color(0xe4c891) });
    left.setPosition(242, 590);
    this.detail.setPosition(782, 590);
    this.ui.addChild(left, this.detail);
    const button = this.command('Next', 934, () => {
      if (this.steps === 6) {
        void this.app.scenes.change(Twins);

        return;
      }

      this.advance();

      if (this.steps === 6) {
        button.label = 'Replay';
      }
    });
  }

  private replace(mesh: Mesh3D, resource: Geometry3D | Texture): void {
    if (resource instanceof Texture) {
      const old = mesh.material.texture as Texture;
      mesh.material.texture = resource;
      old.destroy();
    } else {
      const old = mesh.geometry;
      mesh.geometry = resource;
      old.destroy();
    }
  }

  private advance(): void {
    if (this.steps === 0) {
      const fine = createSphere3D(1.4, 64, 32);
      const map = atmosphere(128);
      this.replace(this.baseline, fine);
      this.replace(this.baseline, map);
    }

    if (!this.job) {
      this.job = this.budget.reserve();

      if (!this.job) {
        return;
      }
    } else if (this.job.begin()) {
      this.staged = this.job.kind === 'geometry' ? createSphere3D(1.4, 64, 32) : atmosphere(128);
    } else if (this.staged) {
      const isMap = this.staged instanceof Texture;
      const upload = this.staged instanceof Texture ? pixelBytes(this.staged) : meshBytes(this.staged);
      const lease = this.job.commit(2 * upload, upload);

      if (!lease) {
        this.staged.destroy();
        this.job.finish();

        throw new Error('Refinement exceeded its declared cost.');
      }

      this.replace(this.candidate, this.staged);
      const key = isMap ? 'texture' : 'meshLease';
      this[key].release();
      this[key] = lease;
      this.staged = null;
      this.job = null;
    }

    this.steps++;
  }

  protected override beforeSpatial(): void {
    const b = this.budget;
    const angle = this.elapsed * 0.12;
    this.baseline.setRotationEuler(0, angle, -0.25);
    this.candidate.setRotationEuler(0, angle, -0.25);
    const quality = this.steps < 3 ? '64 triangles' : '4096 triangles';
    this.detail.text = `BUDGETED   /   ${quality} · ${this.steps < 6 ? 16 : 128}px`;
    const phase = this.job ? `${this.job.kind} ${this.job.state}` : this.steps === 6 ? 'Complete' : 'Ready';
    this.status.text = `${phase}   ·   Limit ${format(b.limitBytes)}   ·   Resident ${format(b.residentBytes)}   ·   Reserved ${format(b.reservedBytes)}   ·   In flight ${format(b.inFlightBytes)}   ·   Deferred ${b.deferred}   ·   Peak ${format(b.peakBytes)} vs ${format(this.eagerPeak)} manual`;
  }

  public override destroy(): void {
    this.budget.destroy();
    this.staged?.destroy();
    this.job?.finish();

    for (const mesh of [this.baseline, this.candidate]) {
      if (mesh) {
        mesh.geometry.destroy();
        (mesh.material.texture as Texture).destroy();
      }
    }

    this.meshLease?.release();
    this.texture?.release();
    super.destroy();
  }
}

export const app = new Application({
  backend: { type: spatialBackend() },
  scenes: { Twins },
  canvas: { width: 1280, height: 720, mount: document.body, sizing: new FixedResolutionCanvasSizing() },
  clearColor: Color.black,
});
await startExample(app, () => app.start(Twins));
