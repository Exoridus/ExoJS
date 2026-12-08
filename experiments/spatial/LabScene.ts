import { Button, Color, Container, Graphics, Label, ProgressBar, Scene, Sprite, type RenderingContext } from '@codexo/exojs';

import { SpatialCamera } from './SpatialCamera';
import { defaultSettings, SpatialPopulation, type LabSettings } from './SpatialPopulation';
import { SpatialRenderer } from './SpatialRenderer';
import { compose, identity, rayBox, rayPlane, type Vec3 } from './spatialMath';

const encode = (linear: number): number =>
  Math.round((linear <= 0.0031308 ? 12.92 * linear : 1.055 * Math.pow(linear, 1 / 2.4) - 0.055) * 255);

export class LabScene extends Scene<Partial<LabSettings>> {
  public settings = { ...defaultSettings };
  public camera!: SpatialCamera;
  public population!: SpatialPopulation;
  public spatial: SpatialRenderer | null = null;
  public time = 0;
  public prepareMs = 0;
  public drawMs = 0;
  public startupMs = 0;
  public selected = -1;
  public diagnosticsActive = false;
  private native = new Container();
  private sprites: Sprite[] = [];
  private baselineX = new Float32Array(0);
  private baselineY = new Float32Array(0);
  private cameraRevision = -1;
  private status: Label | null = null;
  private hasUi = false;
  private readonly pickMatrix = identity();

  public override init(initial: Readonly<Partial<LabSettings>>): void {
    this.camera = new SpatialCamera(this.app.width, this.app.height, this.app.backend.backendType === 'webgpu' ? 'webgpu' : 'webgl');
    this.configure(initial);
  }

  public configure(settings: Partial<LabSettings>): void {
    const start = performance.now();
    this.spatial?.destroy();
    this.spatial = null;
    this.native.destroy();
    this.native = new Container();
    this.sprites = [];
    this.population?.destroy();
    if (this.hasUi)
      for (const child of [...this.ui.children]) {
        this.ui.removeChild(child);
        child.destroy();
      }
    this.settings = { ...this.settings, ...settings };
    this.time = 0;
    this.settings.count = Math.min(131072, Math.max(1, Math.floor(this.settings.count)));
    this.settings.textureCount = Math.min(128, Math.max(1, Math.floor(this.settings.textureCount)));
    this.camera.orthographic = this.settings.orthographic;
    this.camera.update();
    this.population = new SpatialPopulation(this.settings);
    const native = ['native-2d', 'available-2d', 'projected'].includes(this.settings.mode);
    if (native) {
      this.baselineX = new Float32Array(this.population.items.length);
      this.baselineY = new Float32Array(this.population.items.length);
      for (const item of this.population.items) {
        const sprite = new Sprite(this.population.textures[item.texture]!);
        sprite.setAnchor(0.5);
        sprite.setTint(new Color(encode(item.color[0]), encode(item.color[1]), encode(item.color[2]), item.color[3]));
        this.native.addChild(sprite);
        this.sprites.push(sprite);
      }
      this.projectNative();
      for (let i = 0; i < this.sprites.length; i++) {
        this.baselineX[i] = this.sprites[i]!.position.x;
        this.baselineY[i] = this.sprites[i]!.position.y;
      }
    } else {
      this.spatial = new SpatialRenderer(this.app.width, this.app.height, this.settings.depth);
    }
    if (this.settings.ui) {
      this.hasUi = true;
      this.status = new Label('Native ExoJS UI', { fontSize: 17 });
      this.status.setPosition(20, 18);
      const progress = new ProgressBar({ width: 150, height: 7, value: 0.65 });
      progress.setPosition(20, 45);
      const button = new Button({ label: 'Toggle depth', width: 145, height: 36 });
      button.setPosition(20, this.app.height - 55);
      button.onClick.add(() => {
        if (!this.diagnosticsActive) this.configure({ depth: !this.settings.depth });
      });
      const marker = new Graphics();
      marker.lineWidth = 2;
      marker.lineColor = new Color(90, 225, 202);
      marker.drawCircle(this.app.width - 35, 35, 12);
      this.ui.addChild(this.status, progress, button, marker);
    } else this.status = null;
    this.time = 0;
    this.cameraRevision = -1;
    this.selected = -1;
    this.startupMs = performance.now() - start;
  }

  private projectNative(): void {
    const camera = this.camera;
    const v = camera.view;
    for (let i = 0; i < this.sprites.length; i++) {
      const item = this.population.items[i]!;
      const p = this.population.position(item, this.time);
      const point = camera.project(p);
      const distance = -(v[2]! * p[0] + v[6]! * p[1] + v[10]! * p[2] + v[14]!);
      const pixelsPerUnit = (camera.height * camera.projection[5]!) / (camera.orthographic ? 2 : 2 * distance);
      const sprite = this.sprites[i]!;
      // CPU projection supports camera-facing points. A near-plane crossing is
      // conservatively removed; it cannot clip an oriented projected polygon.
      if (distance <= camera.near || distance > camera.far) {
        sprite.setPosition(-10000, -10000);
        continue;
      }
      sprite.setPosition(point.x, point.y);
      sprite.width = item.scale[0] * pixelsPerUnit;
      sprite.height = item.scale[1] * pixelsPerUnit;
    }
  }

  public override draw(context: RenderingContext): void {
    const start = performance.now();
    if (this.settings.orbit && !['native-2d', 'available-2d'].includes(this.settings.mode)) {
      this.camera.yaw = 0.65 + this.time * 0.25;
      this.camera.update();
    }
    if (this.spatial === null) {
      if (this.settings.mode === 'projected') {
        if (this.settings.dynamic || this.cameraRevision !== this.camera.revision) this.projectNative();
      } else if (this.settings.dynamic) {
        // The unmodified 2D reference animates ordinary pixel-space transforms.
        // It intentionally does not include 3D projection work in its cost.
        for (let i = 0; i < this.sprites.length; i++)
          this.sprites[i]!.setPosition(this.baselineX[i]!, this.baselineY[i]! + Math.sin(this.time + i * 0.17) * 5);
      }
      this.cameraRevision = this.camera.revision;
    } else this.population.prepare(this.camera, this.time);
    this.prepareMs = performance.now() - start;
    const drawStart = performance.now();
    if (this.spatial !== null) this.spatial.draw(context, this.camera, this.population);
    else context.render(this.native, { view: context.screenView });
    this.drawMs = performance.now() - drawStart;
  }

  public pick(x: number, y: number): { id: number; ground: Vec3 | null; approximation: string } {
    if (['native-2d', 'available-2d'].includes(this.settings.mode))
      return { id: -1, ground: null, approximation: 'Frozen screen-space reference; spatial picking disabled.' };
    const ray = this.camera.ray(x, y);
    if (ray === null) return { id: -1, ground: null, approximation: 'ray unavailable' };
    const groundT = rayPlane(ray, [0, 0, 0], [0, 1, 0]);
    const ground: Vec3 | null =
      groundT === null
        ? null
        : [
            ray.origin[0] + ray.direction[0] * groundT,
            ray.origin[1] + ray.direction[1] * groundT,
            ray.origin[2] + ray.direction[2] * groundT,
          ];
    let nearest = Infinity;
    let id = -1;
    for (const item of this.population.items) {
      const p = this.population.position(item, this.time);
      const m = this.pickMatrix;
      const angle = item.rotation ?? (this.settings.dynamic && item.fixed !== true && item.billboard === 0 ? this.time * 0.4 : 0);
      compose(p, [0, Math.sin(angle / 2), 0, Math.cos(angle / 2)], item.scale, m);
      if (item.billboard !== 0) {
        let rx = this.camera.view[0]!;
        let ry = this.camera.view[4]!;
        let rz = this.camera.view[8]!;
        let ux = this.camera.view[1]!;
        let uy = this.camera.view[5]!;
        let uz = this.camera.view[9]!;
        if (item.billboard === 2) {
          const dx = this.camera.eye[0] - p[0];
          const dz = this.camera.eye[2] - p[2];
          const length = Math.hypot(dx, dz) || 1;
          rx = dz / length;
          ry = 0;
          rz = -dx / length;
          ux = 0;
          uy = 1;
          uz = 0;
        }
        m[0] = rx * item.scale[0];
        m[1] = ry * item.scale[0];
        m[2] = rz * item.scale[0];
        m[4] = ux * item.scale[1];
        m[5] = uy * item.scale[1];
        m[6] = uz * item.scale[1];
      }
      const volume = item.geometry === 'cube';
      const hx = (Math.abs(m[0]!) + Math.abs(m[4]!) + (volume ? Math.abs(m[8]!) : 0)) * 0.5 + 1e-5;
      const hy = (Math.abs(m[1]!) + Math.abs(m[5]!) + (volume ? Math.abs(m[9]!) : 0)) * 0.5 + 1e-5;
      const hz = (Math.abs(m[2]!) + Math.abs(m[6]!) + (volume ? Math.abs(m[10]!) : 0)) * 0.5 + 1e-5;
      const distance = rayBox(ray, [p[0] - hx, p[1] - hy, p[2] - hz], [p[0] + hx, p[1] + hy, p[2] + hz]);
      if (distance !== null && distance < nearest) {
        nearest = distance;
        id = item.id;
      }
    }
    this.selected = id;
    if (this.status !== null) this.status.text = id < 0 ? 'Ground plane' : `Selected object ${id}`;
    return { id, ground, approximation: 'conservative world AABB, not alpha-accurate or oriented-mesh picking' };
  }

  public override destroy(): void {
    this.spatial?.destroy();
    this.native.destroy();
    this.population?.destroy();
    super.destroy();
  }
}
