import { DataTexture, TextureFormat } from '@codexo/exojs';

import type { GeometryName } from './geometry';
import type { SpatialCamera } from './SpatialCamera';
import { compose, identity, sphereInFrustum, type Vec3 } from './spatialMath';

export type LabMode = 'native-2d' | 'available-2d' | 'projected' | 'spatial-sprites' | 'hybrid' | 'meshes' | 'mixed';
export interface LabSettings {
  mode: LabMode;
  count: number;
  dynamic: boolean;
  orbit: boolean;
  depth: boolean;
  transparent: boolean;
  textureCount: number;
  geometryCount: number;
  orthographic: boolean;
  culling: boolean;
  ui: boolean;
  diagnostic: boolean;
}
export interface SpatialItem {
  readonly id: number;
  readonly geometry: GeometryName;
  readonly texture: number;
  readonly position: Vec3;
  readonly scale: Vec3;
  readonly color: readonly [number, number, number, number];
  readonly billboard: 0 | 1 | 2;
  readonly cutout: number;
  readonly lit: number;
  readonly transparent: boolean;
  readonly fixed?: boolean;
  rotation?: number;
}
export interface SpatialGroup {
  readonly geometry: GeometryName;
  readonly texture: number;
  readonly transparent: boolean;
  readonly offset: number;
  count: number;
}

export const defaultSettings: LabSettings = {
  mode: 'hybrid',
  count: 128,
  dynamic: false,
  orbit: false,
  depth: true,
  transparent: false,
  textureCount: 1,
  geometryCount: 1,
  orthographic: false,
  culling: false,
  ui: true,
  diagnostic: true,
};

/** Deterministic fixtures; 96-byte instance rows are deliberately visible in the report. */
export class SpatialPopulation {
  public readonly items: SpatialItem[] = [];
  public readonly textures: DataTexture[] = [];
  public readonly order: number[] = [];
  public readonly groups: SpatialGroup[] = [];
  public readonly packed: Float32Array;
  public revision = 0;
  public submitted = 0;
  public culled = 0;
  public sortMs = 0;
  public transformMs = 0;
  public cullMs = 0;
  private readonly matrix = identity();
  private readonly animatedPositions: Array<[number, number, number]> = [];
  private readonly quaternion: [number, number, number, number] = [0, 0, 0, 1];
  private lastCamera = -1;
  private hasTransparent = false;

  public constructor(public readonly settings: LabSettings) {
    for (let t = 0; t < settings.textureCount; t++) {
      const pixels = new Uint8Array(16 * 16 * 4);
      for (let y = 0; y < 16; y++) {
        for (let x = 0; x < 16; x++) {
          const offset = (y * 16 + x) * 4;
          const checker = ((x >> 2) + (y >> 2)) % 2 === 0;
          pixels[offset] = checker ? 245 : 125;
          pixels[offset + 1] = checker ? 245 : 145;
          pixels[offset + 2] = checker ? 245 : 170;
          pixels[offset + 3] = 255;
        }
      }
      this.textures.push(new DataTexture({ width: 16, height: 16, format: TextureFormat.Rgba8, data: pixels }));
    }
    if (settings.diagnostic && (settings.mode === 'hybrid' || settings.mode === 'mixed')) {
      this.add('cube', [0, -0.5, 0], [13, 0.4, 10], [0.12, 0.17, 0.22, 1], 0, true);
      this.add('cube', [0, 1.65, 0], [7, 0.35, 2.3], [0.13, 0.55, 0.52, 1], 0, true);
      this.add('cube', [-2.7, 0.65, 0], [0.5, 2.1, 0.5], [0.14, 0.35, 0.34, 1], 0, true);
      this.add('cube', [2.7, 0.65, 0], [0.5, 2.1, 0.5], [0.14, 0.35, 0.34, 1], 0, true);
      this.add('quad', [-2, 2.65, 0], [1.3, 1.7, 1], [1, 0.5, 0.14, 1], 2, true);
      this.add('quad', [0.6, 0.65, 0], [1.5, 1.8, 1], [0.24, 0.58, 1, 1], 1, true);
      this.add('cube', [-3.6, 0.3, 2.4], [1.4, 1.4, 1.4], [0.7, 0.31, 0.2, 1], 0, true);
      this.add('quad', [1.2, 1.3, 1.8], [3.2, 3.2, 1], [0.3, 0.75, 0.95, 0.34], 0, true);
      this.add('quad', [0.5, 1.3, 2.4], [3.2, 3.2, 1], [0.96, 0.5, 0.2, 0.34], 0, true);
      this.items[this.items.length - 1]!.rotation = 1.15;
    } else {
      const side = Math.ceil(Math.sqrt(settings.count));
      const step = 12 / side;
      for (let i = 0; i < settings.count; i++) {
        const mesh =
          settings.mode === 'meshes' || (settings.mode === 'hybrid' && i % 4 === 0) || (settings.mode === 'mixed' && i % 2 === 0);
        const geometry: GeometryName = mesh && !(settings.geometryCount > 1 && i % 3 === 0) ? 'cube' : 'quad';
        const scale = Math.min(0.65, step * 0.72);
        this.items.push({
          id: i,
          geometry,
          texture: i % settings.textureCount,
          position: [((i % side) - (side - 1) / 2) * step, (i % 7) * scale * 0.1, (Math.floor(i / side) - (side - 1) / 2) * step],
          scale: [scale, scale, scale],
          color: [0.16 + (i % 3) * 0.12, 0.6 + (i % 2) * 0.16, 0.88, settings.transparent ? 0.45 : 1],
          billboard: geometry === 'quad' ? 1 : 0,
          cutout: 0,
          lit: geometry === 'cube' ? 1 : 0,
          transparent: settings.transparent,
        });
      }
    }
    // Match stock Sprite's byte tint conversion in the common raster fixture.
    // Diagnostic/pixel-oracle objects can still supply explicit linear values.
    if (!settings.diagnostic) {
      const quantize = (value: number): number => {
        const encoded = Math.round((value <= 0.0031308 ? 12.92 * value : 1.055 * Math.pow(value, 1 / 2.4) - 0.055) * 255) / 255;
        return encoded <= 0.04045 ? encoded / 12.92 : Math.pow((encoded + 0.055) / 1.055, 2.4);
      };
      for (let i = 0; i < this.items.length; i++) {
        const item = this.items[i]!;
        this.items[i] = {
          ...item,
          color: [quantize(item.color[0]), quantize(item.color[1]), quantize(item.color[2]), Math.round(item.color[3] * 255) / 255],
        };
      }
    }
    this.packed = new Float32Array(this.items.length * 24);
    for (const item of this.items) this.animatedPositions.push([...item.position]);
  }

  private add(
    geometry: GeometryName,
    position: Vec3,
    scale: Vec3,
    color: readonly [number, number, number, number],
    billboard: 0 | 1 | 2,
    fixed: boolean,
  ): void {
    this.items.push({
      id: this.items.length,
      geometry,
      texture: 0,
      position,
      scale,
      color,
      billboard,
      cutout: 0,
      lit: geometry === 'cube' ? 1 : 0,
      transparent: color[3] < 1,
      fixed,
    });
  }

  public position(item: SpatialItem, time: number): Vec3 {
    if (!this.settings.dynamic || item.fixed === true) return item.position;
    const position = this.animatedPositions[item.id]!;
    position[0] = item.position[0];
    position[1] = item.position[1] + Math.sin(time + item.id * 0.17) * 0.35;
    position[2] = item.position[2];
    return position;
  }

  public prepare(camera: SpatialCamera, time: number): boolean {
    this.sortMs = 0;
    this.transformMs = 0;
    this.cullMs = 0;
    if (this.revision === 0) this.hasTransparent = this.items.some(item => item.transparent);
    const cameraChanged = this.lastCamera !== camera.revision;
    const needsOrdering = this.hasTransparent || this.settings.culling;
    if (this.revision > 0 && !this.settings.dynamic && !(cameraChanged && needsOrdering)) return false;
    this.lastCamera = camera.revision;
    const reorder = this.revision === 0 || this.settings.culling || (this.hasTransparent && (cameraChanged || this.settings.dynamic));
    if (reorder) {
      const start = performance.now();
      this.order.length = 0;
      this.culled = 0;
      for (let i = 0; i < this.items.length; i++) {
        const item = this.items[i]!;
        if (
          this.settings.culling &&
          !sphereInFrustum(this.position(item, time), Math.hypot(...item.scale) * 0.5, camera.viewProjection, camera.depthRange)
        ) {
          this.culled++;
          continue;
        }
        this.order.push(i);
      }
      this.cullMs = this.settings.culling ? performance.now() - start : 0;
      const sortStart = performance.now();
      this.order.sort((a, b) => {
        const left = this.items[a]!;
        const right = this.items[b]!;
        if (left.transparent !== right.transparent) return Number(left.transparent) - Number(right.transparent);
        if (left.transparent) {
          const lp = this.position(left, time);
          const rp = this.position(right, time);
          const v = camera.view;
          return (lp[0] - rp[0]) * v[2]! + (lp[1] - rp[1]) * v[6]! + (lp[2] - rp[2]) * v[10]! || a - b;
        }
        return Number(left.geometry === 'quad') - Number(right.geometry === 'quad') || left.texture - right.texture || a - b;
      });
      this.sortMs = performance.now() - sortStart;
    }
    const transformStart = performance.now();
    if (reorder) this.groups.length = 0;
    let group: SpatialGroup | undefined;
    for (let output = 0; output < this.order.length; output++) {
      const item = this.items[this.order[output]!]!;
      const angle = item.rotation ?? (this.settings.dynamic && item.fixed !== true && item.billboard === 0 ? time * 0.4 : 0);
      this.quaternion[1] = Math.sin(angle / 2);
      this.quaternion[3] = Math.cos(angle / 2);
      compose(this.position(item, time), this.quaternion, item.scale, this.matrix);
      this.packed.set(this.matrix, output * 24);
      this.packed.set(item.color, output * 24 + 16);
      this.packed[output * 24 + 20] = item.billboard;
      this.packed[output * 24 + 21] = item.cutout;
      this.packed[output * 24 + 22] = item.lit;
      this.packed[output * 24 + 23] = 0;
      if (reorder) {
        if (
          group === undefined ||
          group.geometry !== item.geometry ||
          group.texture !== item.texture ||
          group.transparent !== item.transparent
        ) {
          group = { geometry: item.geometry, texture: item.texture, transparent: item.transparent, offset: output, count: 0 };
          this.groups.push(group);
        }
        group.count++;
      }
    }
    this.submitted = this.order.length;
    this.transformMs = performance.now() - transformStart;
    this.revision++;
    return true;
  }

  public destroy(): void {
    for (const texture of this.textures) texture.destroy();
  }
}
