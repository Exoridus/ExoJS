import { Color } from '#core/Color';
import type { SceneNode } from '#core/SceneNode';
import type { PointLike } from '#math/PointLike';
import { Mesh, type MeshOptions } from '#rendering/mesh/Mesh';
import { BlendModes } from '#rendering/types';

/** Fixed geometry limits and native appearance for {@link EnergyBeam}. */
export interface EnergyBeamOptions {
  /** Segments per arc, from 2 through 256. Default `48`. */
  readonly segments?: number;
  /** Bounded secondary arcs, from 0 through 16. Default `3`. */
  readonly branches?: number;
  /** Local-space core thickness across the beam. Default `3`. */
  readonly thickness?: number;
  /** Local-space lateral displacement. Zero produces a straight beam. Default `22`. */
  readonly amplitude?: number;
  /** Arc changes per second. Zero holds one deterministic shape. Default `16`. */
  readonly frequency?: number;
  /** Stable uint32 identity for analytic evaluation. Default `1`. */
  readonly seed?: number;
  /** Authored outer tint. Copied; the core is white. Default cyan. */
  readonly color?: Color;
  /** Native material/texture are borrowed. */
  readonly material?: MeshOptions['material'];
  readonly texture?: MeshOptions['texture'];
}

/**
 * A stateless, bounded multi-layer beam or branching electrical arc on the native Mesh renderer.
 *
 * `evaluate(time)` computes the same geometry for the same endpoints, seed and time, including
 * backwards scrubbing. This is analytic geometry, not numerical particle or fluid simulation.
 * Connect copied local points or borrowed native nodes (including BoneSocket). Each endpoint is
 * resolved through its true world transform, so reparenting and retained-container boundaries work.
 * Destroying either attachment hides the connection; it never destroys an attachment or material.
 * Geometry updates allocate no arrays. Rendering and culling use the ordinary WebGL2/WebGPU paths.
 */
export class EnergyBeam extends Mesh {
  public readonly segments: number;
  public readonly branches: number;
  public readonly seed: number;
  /** Local-space core thickness across the beam; `width` stays the inherited geometry width. */
  public thickness: number;
  public amplitude: number;
  public frequency: number;

  private readonly _points: Float64Array;
  private readonly _normals: Float64Array;
  private readonly _beamColor: number;
  private _start: SceneNode | null = null;
  private _end: SceneNode | null = null;
  private _ax = 0;
  private _ay = 0;
  private _bx = 100;
  private _by = 0;
  private _drawCount = 0;
  private _minX = 0;
  private _minY = 0;
  private _maxX = 0;
  private _maxY = 0;

  public constructor(options: EnergyBeamOptions = {}) {
    const segments = options.segments ?? 48;
    const branches = options.branches ?? 3;
    const seed = options.seed ?? 1;

    if (!Number.isInteger(segments) || segments < 2 || segments > 256 || !Number.isInteger(branches) || branches < 0 || branches > 16) {
      throw new RangeError('EnergyBeam segments must be 2..256 and branches 0..16.');
    }

    if (!Number.isInteger(seed) || seed < 0 || seed > 0xffffffff) {
      throw new RangeError('EnergyBeam seed must be a uint32.');
    }

    const vertices = segments * (branches + 1) * 3 * 6;
    super({
      vertices: new Float32Array(vertices * 2),
      uvs: new Float32Array(vertices * 2),
      colors: new Uint32Array(vertices),
      texture: options.texture ?? null,
      ...(options.material === undefined ? {} : { material: options.material }),
    });
    this.segments = segments;
    this.branches = branches;
    this.seed = seed;
    this.thickness = options.thickness ?? 3;
    this.amplitude = options.amplitude ?? 22;
    this.frequency = options.frequency ?? 16;
    this._beamColor = (options.color ?? new Color(65, 160, 255)).toRgba8();
    this._points = new Float64Array((segments + 1) * 2);
    this._normals = new Float64Array((segments + 1) * 2);
    this.blendMode = BlendModes.Additive;
    this.evaluate(0);
  }

  public override get vertexCount(): number {
    return this._drawCount;
  }

  /** Copy local endpoints and release any previously borrowed attachments. */
  public connect(start: PointLike, end: PointLike): this {
    if (![start.x, start.y, end.x, end.y].every(value => Number.isFinite(value) && Math.abs(value) <= 1e9)) {
      throw new RangeError('EnergyBeam endpoints must be finite and within +/-1e9.');
    }

    this._start = null;
    this._end = null;
    this._ax = start.x;
    this._ay = start.y;
    this._bx = end.x;
    this._by = end.y;

    return this;
  }

  /** Borrow node origins; their full hierarchy transforms are evaluated on every call to `evaluate`. */
  public connectAttachments(start: SceneNode, end: SceneNode): this {
    this._start = start;
    this._end = end;

    return this;
  }

  /** Evaluate directly at finite seconds; no hidden clock, scheduler, history or GPU readback. */
  public evaluate(time: number): this {
    if (this.destroyed) {
      return this;
    }

    if (
      !Number.isFinite(time) ||
      Math.abs(time) > 1e9 ||
      !Number.isFinite(this.thickness) ||
      this.thickness <= 0 ||
      this.thickness > 4096 ||
      !Number.isFinite(this.amplitude) ||
      this.amplitude < 0 ||
      this.amplitude > 1e6 ||
      !Number.isFinite(this.frequency) ||
      this.frequency < 0 ||
      this.frequency > 1000
    ) {
      throw new RangeError('Invalid EnergyBeam time, thickness, amplitude or frequency.');
    }

    this._drawCount = 0;

    if (!this._resolveAttachments()) {
      this.setLocalBounds(0, 0, 0, 0);
      this.invalidateCache();

      return this;
    }

    this._minX = Infinity;
    this._minY = Infinity;
    this._maxX = -Infinity;
    this._maxY = -Infinity;
    const tick = Math.floor(time * this.frequency);
    this._arc(this._ax, this._ay, this._bx, this._by, this.amplitude, this.thickness, tick, 0);
    const dx = this._bx - this._ax;
    const dy = this._by - this._ay;
    const length = Math.hypot(dx, dy);
    const nx = length > 0 ? -dy / length : 0;
    const ny = length > 0 ? dx / length : 1;

    for (let branch = 1; branch <= this.branches; branch++) {
      const point = Math.min(this.segments - 1, Math.max(1, Math.floor((0.2 + hash(this.seed, branch, 0) * 0.55) * this.segments)));
      const t = point / this.segments;
      const fraction = 0.1 + hash(this.seed, branch, 1) * 0.25;
      const side = hash(this.seed, branch, 2) * 2 - 1;
      const displacement = (hash(this.seed, tick, point) * 2 - 1) * this.amplitude * Math.sin(Math.PI * t);
      const ax = this._ax + dx * t + nx * displacement;
      const ay = this._ay + dy * t + ny * displacement;
      this._arc(
        ax,
        ay,
        ax + dx * fraction + nx * this.amplitude * side * 3,
        ay + dy * fraction + ny * this.amplitude * side * 3,
        this.amplitude * 0.6,
        this.thickness * 0.55,
        tick,
        branch,
      );
    }

    this.setLocalBounds(this._minX, this._minY, this._maxX - this._minX, this._maxY - this._minY);
    this.invalidateCache();

    return this;
  }

  public override destroy(): void {
    this._start = null;
    this._end = null;
    super.destroy();
  }

  private _resolveAttachments(): boolean {
    if (this._start === null || this._end === null) {
      return true;
    }

    if (this._start.destroyed || this._end.destroyed) {
      return false;
    }

    const start = this._start.getWorldTransform();
    const end = this._end.getWorldTransform();
    const local = this.getWorldTransform();
    const det = local.a * local.d - local.b * local.c;

    if (!Number.isFinite(det) || Math.abs(det) < 1e-12) {
      return false;
    }

    const sx = start.x - local.x;
    const sy = start.y - local.y;
    const ex = end.x - local.x;
    const ey = end.y - local.y;
    this._ax = (local.d * sx - local.b * sy) / det;
    this._ay = (-local.c * sx + local.a * sy) / det;
    this._bx = (local.d * ex - local.b * ey) / det;
    this._by = (-local.c * ex + local.a * ey) / det;

    return (
      Number.isFinite(this._ax) &&
      Math.abs(this._ax) <= 1e9 &&
      Number.isFinite(this._ay) &&
      Math.abs(this._ay) <= 1e9 &&
      Number.isFinite(this._bx) &&
      Math.abs(this._bx) <= 1e9 &&
      Number.isFinite(this._by) &&
      Math.abs(this._by) <= 1e9
    );
  }

  private _arc(ax: number, ay: number, bx: number, by: number, amplitude: number, width: number, tick: number, branch: number): void {
    const dx = bx - ax;
    const dy = by - ay;
    const length = Math.hypot(dx, dy);
    const nx = length > 0 ? -dy / length : 0;
    const ny = length > 0 ? dx / length : 1;

    for (let point = 0; point <= this.segments; point++) {
      const t = point / this.segments;
      const displacement =
        point === 0 || point === this.segments ? 0 : (hash(this.seed ^ branch, tick, point) * 2 - 1) * amplitude * Math.sin(Math.PI * t);
      this._points[point * 2] = ax + dx * t + nx * displacement;
      this._points[point * 2 + 1] = ay + dy * t + ny * displacement;
    }

    this._writeNormals(length > 0 ? dx / length : 1, length > 0 ? dy / length : 0);
    this._writeRibbons(width);
  }

  private _writeNormals(fallbackX: number, fallbackY: number): void {
    for (let point = 0; point <= this.segments; point++) {
      const previous = Math.max(0, point - 1) * 2;
      const current = point * 2;
      const next = Math.min(this.segments, point + 1) * 2;
      let ax = (this._points[current] ?? 0) - (this._points[previous] ?? 0);
      let ay = (this._points[current + 1] ?? 0) - (this._points[previous + 1] ?? 0);
      let bx = (this._points[next] ?? 0) - (this._points[current] ?? 0);
      let by = (this._points[next + 1] ?? 0) - (this._points[current + 1] ?? 0);
      const aLength = Math.hypot(ax, ay);
      const bLength = Math.hypot(bx, by);
      ax = aLength > 1e-12 ? ax / aLength : fallbackX;
      ay = aLength > 1e-12 ? ay / aLength : fallbackY;
      bx = bLength > 1e-12 ? bx / bLength : ax;
      by = bLength > 1e-12 ? by / bLength : ay;

      if (point === 0) {
        ax = bx;
        ay = by;
      }

      const normalX = -(ay + by);
      const normalY = ax + bx;
      const normalLength = Math.hypot(normalX, normalY);
      const mx = normalLength > 1e-12 ? normalX / normalLength : -by;
      const my = normalLength > 1e-12 ? normalY / normalLength : bx;
      const scale = 1 / Math.max(0.5, mx * -by + my * bx);
      this._normals[current] = mx * scale;
      this._normals[current + 1] = my * scale;
    }
  }

  private _writeRibbons(width: number): void {
    for (let layer = 0; layer < 3; layer++) {
      const halfWidth = width * (ribbonWidths[layer] as number);
      const alpha = Math.round(((ribbonAlphas[layer] as number) * (this._beamColor >>> 24)) / 255);
      const color = layer === 2 ? ((alpha << 24) | 0xffffff) >>> 0 : ((alpha << 24) | (this._beamColor & 0xffffff)) >>> 0;

      for (let segment = 0; segment < this.segments; segment++) {
        const x0 = this._points[segment * 2] ?? 0;
        const y0 = this._points[segment * 2 + 1] ?? 0;
        const x1 = this._points[segment * 2 + 2] ?? 0;
        const y1 = this._points[segment * 2 + 3] ?? 0;
        const ox0 = (this._normals[segment * 2] ?? 0) * halfWidth;
        const oy0 = (this._normals[segment * 2 + 1] ?? 0) * halfWidth;
        const ox1 = (this._normals[segment * 2 + 2] ?? 0) * halfWidth;
        const oy1 = (this._normals[segment * 2 + 3] ?? 0) * halfWidth;
        const u0 = segment / this.segments;
        const u1 = (segment + 1) / this.segments;
        this._vertex(x0 + ox0, y0 + oy0, u0, 0, color);
        this._vertex(x0 - ox0, y0 - oy0, u0, 1, color);
        this._vertex(x1 + ox1, y1 + oy1, u1, 0, color);
        this._vertex(x0 - ox0, y0 - oy0, u0, 1, color);
        this._vertex(x1 - ox1, y1 - oy1, u1, 1, color);
        this._vertex(x1 + ox1, y1 + oy1, u1, 0, color);
      }
    }
  }

  private _vertex(x: number, y: number, u: number, v: number, color: number): void {
    const index = this._drawCount++;
    x = Math.fround(x);
    y = Math.fround(y);
    this.vertices[index * 2] = x;
    this.vertices[index * 2 + 1] = y;
    const uvs = this.uvs;
    const colors = this.colors;

    if (uvs === null || colors === null) {
      throw new Error('EnergyBeam requires its owned UV and color geometry.');
    }

    uvs[index * 2] = u;
    uvs[index * 2 + 1] = v;
    colors[index] = color;
    this._minX = Math.min(this._minX, x);
    this._minY = Math.min(this._minY, y);
    this._maxX = Math.max(this._maxX, x);
    this._maxY = Math.max(this._maxY, y);
  }
}

const ribbonWidths = [2.8, 1.15, 0.35] as const;
const ribbonAlphas = [25, 95, 230] as const;

const hash = (seed: number, tick: number, index: number): number => {
  let value = (seed ^ Math.imul(tick, 0x9e3779b9) ^ Math.imul(index + 1, 0x85ebca6b)) >>> 0;
  value = Math.imul(value ^ (value >>> 16), 0x7feb352d);
  value = Math.imul(value ^ (value >>> 15), 0x846ca68b);

  return ((value ^ (value >>> 16)) >>> 0) / 4294967296;
};
