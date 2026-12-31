/* eslint-disable @typescript-eslint/no-non-null-assertion -- Fixed-capacity typed-array indices and copied path indices are bounded by validated counts. */
import { Color } from '#core/Color';
import type { Seconds } from '#core/units';
import type { Vector3Like } from '#math/Vector3';
import type { Material3D } from '#rendering/3d/Material3D';
import { Mesh3D } from '#rendering/3d/Mesh3D';
import { UnlitMaterial3D } from '#rendering/3d/UnlitMaterial3D';
import { VERTEX3D_FLOATS } from '#rendering/3d/Geometry3D';
import type { ColorGradient } from '#vfx/particles/distributions/ColorGradient';
import type { LifetimeFunction } from '#vfx/particles/distributions/Distribution';

import {
  appendRibbonTriangle3D,
  createRibbonGeometry3D,
  publishRibbonGeometry3D,
  type RibbonGeometry3D,
  validateRibbonAppearance3D,
} from './ribbonGeometry3D';

const sampleStride = 8;

/** Bounded history and borrowed native appearance for {@link SweptTrail3D}. */
export interface SweptTrailOptions3D {
  /** Recorded cross-sections, excluding the live head. Default 64; maximum 16384. */
  readonly capacity?: number;
  /** Retained time in seconds. Default 0.3. */
  readonly duration?: number;
  /** Distance travelled by the faster endpoint between observations. Default 0.05. */
  readonly distance?: number;
  /** Width multiplier from head (0) to tail (1). */
  readonly widthCurve?: LifetimeFunction<number>;
  /** Authored sRGB colors, converted once to native linear vertex color. */
  readonly colorGradient?: ColorGradient;
  /** Local distance per U repetition. Omit to stretch once across retained geometry. */
  readonly textureLength?: number;
  readonly uvOffset?: number;
  /** Borrowed material. Default is an owned, double-sided, unlit weighted-transparent material. */
  readonly material?: Material3D;
}

/**
 * A spatial ribbon between two moving attachment points on the native Mesh3D renderer.
 *
 * Call update(dt), then sample(base, tip) in this node's local space. The endpoint pair controls
 * ribbon orientation, independent of every camera; the same geometry serves simultaneous views.
 * Keep the node under an unmoving world parent for a detached weapon wake. clear() breaks teleports.
 * Rotation between observations follows a chord; it does not reconstruct unobserved rotation.
 *
 * History advances independently of rendering and survives the source attachment's disappearance.
 * Distance resampling and expiry cost O(capacity), including very large moves. Geometry uploads only
 * the active range. This CPU implementation does not read GPU particle data. Material and texture
 * are borrowed; the ribbon owns its geometry and its default material.
 */
export class SweptTrail3D extends Mesh3D {
  public readonly capacity: number;
  public readonly duration: number;
  public readonly distance: number;
  public uvOffset: number;
  private readonly _storage: RibbonGeometry3D;
  private readonly _history: Float64Array;
  private readonly _path: Float64Array;
  private readonly _widthCurve: LifetimeFunction<number> | undefined;
  private readonly _colorGradient: ColorGradient | undefined;
  private readonly _textureLength: number | undefined;
  private readonly _color = new Color(0xffffff);
  private _ownedMaterial: Material3D | null;
  private _head = 0;
  private _count = 0;
  private _clock = 0;
  private _sampleTime = 0;
  private _liveTime = 0;
  private _travelled = 0;
  private _remainder = 0;
  private _hasSample = false;
  private _bx = 0;
  private _by = 0;
  private _bz = 0;
  private _tx = 0;
  private _ty = 0;
  private _tz = 0;

  public constructor(options: SweptTrailOptions3D = {}) {
    const capacity = options.capacity ?? 64;
    const duration = options.duration ?? 0.3;
    const distance = options.distance ?? 0.05;

    if (!Number.isInteger(capacity) || capacity < 2 || capacity > 16384) {
      throw new RangeError('SweptTrail3D capacity must be an integer in [2, 16384].');
    }

    if (!(duration > 0) || !Number.isFinite(duration) || !(distance > 0) || !Number.isFinite(distance)) {
      throw new RangeError('SweptTrail3D duration and distance must be finite and positive.');
    }

    validateRibbonAppearance3D(options.textureLength, options.uvOffset ?? 0, options.material);

    const storage = createRibbonGeometry3D((capacity + 1) * 2, capacity * 2, 'swept-trail3d');
    super(storage.geometry, options.material ?? new UnlitMaterial3D({ transparency: 'wboit', cullMode: 'none', castShadow: false }));
    this._storage = storage;
    this._ownedMaterial = options.material === undefined ? this.material : null;
    this.capacity = capacity;
    this.duration = duration;
    this.distance = distance;
    this.uvOffset = options.uvOffset ?? 0;
    this._history = new Float64Array(capacity * sampleStride);
    this._path = new Float64Array((capacity + 1) * sampleStride);
    this._widthCurve = options.widthCurve;
    this._colorGradient = options.colorGradient;
    this._textureLength = options.textureLength;
  }

  public get sampleCount(): number {
    return this._count;
  }

  public override get material(): Material3D {
    return super.material;
  }

  public override set material(value: Material3D) {
    const owned = this._ownedMaterial;
    super.material = value;

    if (owned !== null && owned !== value) {
      this._ownedMaterial = null;
      owned.destroy();
    }
  }

  public update(dt: Seconds): void {
    if (this.destroyed) {
      return;
    }

    if (!Number.isFinite(dt) || dt < 0 || !Number.isFinite(this._clock + dt)) {
      throw new RangeError('SweptTrail3D update requires finite, nonnegative seconds.');
    }

    this._clock += dt;
    this._rebuild();
  }

  /** Copies observed local attachment points; the caller retains their ownership. */
  public sample(base: Vector3Like, tip: Vector3Like): void {
    if (this.destroyed) {
      return;
    }

    const bx = base.x;
    const by = base.y;
    const bz = base.z;
    const tx = tip.x;
    const ty = tip.y;
    const tz = tip.z;

    if (
      !validCoordinate(bx) ||
      !validCoordinate(by) ||
      !validCoordinate(bz) ||
      !validCoordinate(tx) ||
      !validCoordinate(ty) ||
      !validCoordinate(tz)
    ) {
      throw new RangeError('SweptTrail3D points must be finite and within +/-1e12.');
    }

    if (!this._hasSample) {
      this.clear();
      this._push(bx, by, bz, tx, ty, tz, this._clock, 0);
      this._hasSample = true;
      this._liveTime = this._clock;
    } else {
      const travel = Math.max(
        Math.hypot(bx - this._bx, by - this._by, bz - this._bz),
        Math.hypot(tx - this._tx, ty - this._ty, tz - this._tz),
      );

      if (travel > 0) {
        this._liveTime = this._clock;

        if (this._count === 0) {
          this._push(this._bx, this._by, this._bz, this._tx, this._ty, this._tz, this._sampleTime, this._travelled);
        }
      }

      const complete = this._remainder + travel;

      if (!Number.isFinite(complete) || !Number.isFinite(this._travelled + travel)) {
        this.clear();

        return;
      }

      const samples = Math.min(this.capacity, Math.floor(complete / this.distance));
      const remaining = complete % this.distance;

      for (let sample = 0; sample < samples; sample++) {
        const travelled = travel - remaining - (samples - 1 - sample) * this.distance;
        const ratio = Math.max(0, Math.min(1, travelled / travel));
        this._push(
          this._bx + (bx - this._bx) * ratio,
          this._by + (by - this._by) * ratio,
          this._bz + (bz - this._bz) * ratio,
          this._tx + (tx - this._tx) * ratio,
          this._ty + (ty - this._ty) * ratio,
          this._tz + (tz - this._tz) * ratio,
          this._sampleTime + (this._clock - this._sampleTime) * ratio,
          this._travelled + travelled,
        );
      }

      this._travelled += travel;
      this._remainder = remaining;
    }

    this._bx = bx;
    this._by = by;
    this._bz = bz;
    this._tx = tx;
    this._ty = ty;
    this._tz = tz;
    this._sampleTime = this._clock;
    this._rebuild();
  }

  /** Erase the wake and disconnect the next observation, without resetting the history clock. */
  public clear(): void {
    this._head = this._count = 0;
    this._hasSample = false;
    this._travelled = this._remainder = 0;

    if (!this.destroyed) {
      publishRibbonGeometry3D(this._storage, 0, 0);
    }
  }

  public override destroy(): void {
    if (this.destroyed) {
      return;
    }

    try {
      super.destroy();
    } finally {
      try {
        this._storage.geometry.destroy();
      } finally {
        this._ownedMaterial?.destroy();
        this._ownedMaterial = null;
        this._storage.vertexViews.clear();
        this._storage.indexViews.clear();
        this._count = 0;
      }
    }
  }

  private _push(bx: number, by: number, bz: number, tx: number, ty: number, tz: number, time: number, distance: number): void {
    const offset = this._head * sampleStride;
    const history = this._history;
    history[offset] = bx;
    history[offset + 1] = by;
    history[offset + 2] = bz;
    history[offset + 3] = tx;
    history[offset + 4] = ty;
    history[offset + 5] = tz;
    history[offset + 6] = time;
    history[offset + 7] = distance;
    this._head = (this._head + 1) % this.capacity;
    this._count = Math.min(this.capacity, this._count + 1);
  }

  private _rebuild(): void {
    if (!Number.isFinite(this.uvOffset)) {
      throw new RangeError('SweptTrail3D UV offset must be finite.');
    }

    if (!this._hasSample || this._clock - this._liveTime >= this.duration) {
      this._count = 0;
      publishRibbonGeometry3D(this._storage, 0, 0);

      return;
    }

    const path = this._path;
    const history = this._history;
    const cutoff = this._clock - this.duration;
    path[0] = this._bx;
    path[1] = this._by;
    path[2] = this._bz;
    path[3] = this._tx;
    path[4] = this._ty;
    path[5] = this._tz;
    path[6] = this._liveTime;
    path[7] = this._travelled;
    let count = 1;

    for (let index = 0; index < this._count; index++) {
      const source = ((this._head - 1 - index + this.capacity) % this.capacity) * sampleStride;
      const previous = (count - 1) * sampleStride;
      const target = count * sampleStride;

      if (history[source + 7] === path[previous + 7]) {
        continue;
      }

      const time = history[source + 6]!;
      const ratio = time < cutoff ? (path[previous + 6]! - cutoff) / (path[previous + 6]! - time) : 1;

      for (let field = 0; field < sampleStride; field++) {
        path[target + field] = path[previous + field]! + (history[source + field]! - path[previous + field]!) * ratio;
      }

      count++;

      if (time <= cutoff) {
        break;
      }
    }

    if (count < 2) {
      publishRibbonGeometry3D(this._storage, 0, 0);

      return;
    }

    this._writePath(count);
  }

  private _writePath(count: number): void {
    const path = this._path;
    const fullLength = path[7]! - path[(count - 1) * sampleStride + 7]!;
    const vertices = this._storage.vertices;

    for (let section = 0; section < count; section++) {
      const offset = section * sampleStride;
      const age = Math.max(0, Math.min(1, (this._clock - path[offset + 6]!) / this.duration));
      const width = Math.max(0, this._widthCurve?.evaluate(age) ?? 1);

      if (!Number.isFinite(width) || width > 1e6) {
        throw new RangeError('SweptTrail3D width curve must return a finite multiplier no greater than 1e6.');
      }

      const mx = (path[offset]! + path[offset + 3]!) * 0.5;
      const my = (path[offset + 1]! + path[offset + 4]!) * 0.5;
      const mz = (path[offset + 2]! + path[offset + 5]!) * 0.5;
      const hx = (path[offset + 3]! - path[offset]!) * width * 0.5;
      const hy = (path[offset + 4]! - path[offset + 1]!) * width * 0.5;
      const hz = (path[offset + 5]! - path[offset + 2]!) * width * 0.5;
      const before = Math.max(0, section - 1) * sampleStride;
      const after = Math.min(count - 1, section + 1) * sampleStride;
      const dx = path[after]! + path[after + 3]! - path[before]! - path[before + 3]!;
      const dy = path[after + 1]! + path[after + 4]! - path[before + 1]! - path[before + 4]!;
      const dz = path[after + 2]! + path[after + 5]! - path[before + 2]! - path[before + 5]!;
      const nx = hy * dz - hz * dy;
      const ny = hz * dx - hx * dz;
      const nz = hx * dy - hy * dx;
      const length = Math.hypot(nx, ny, nz);
      const u =
        this.uvOffset +
        (this._textureLength === undefined ? (path[7]! - path[offset + 7]!) / fullLength : path[offset + 7]! / this._textureLength);

      if (this._colorGradient !== undefined) {
        this._colorGradient.evaluate(age, this._color);
      } else {
        this._color.set(255, 255, 255, 1);
      }

      this._color.a *= 1 - age;

      for (let side = 0; side < 2; side++) {
        const vertex = (section * 2 + side) * VERTEX3D_FLOATS;
        const sign = side === 0 ? -1 : 1;
        vertices[vertex] = mx + hx * sign;
        vertices[vertex + 1] = my + hy * sign;
        vertices[vertex + 2] = mz + hz * sign;
        vertices[vertex + 3] = length > 1e-12 ? nx / length : 0;
        vertices[vertex + 4] = length > 1e-12 ? ny / length : 0;
        vertices[vertex + 5] = length > 1e-12 ? nz / length : 1;
        vertices[vertex + 6] = u;
        vertices[vertex + 7] = side;
        this._color.writeLinear(vertices, vertex + 8);
      }
    }

    let indices = 0;

    for (let section = 0; section < count - 1; section++) {
      const first = section * 2;
      indices = appendRibbonTriangle3D(this._storage, indices, first, first + 1, first + 2);
      indices = appendRibbonTriangle3D(this._storage, indices, first + 1, first + 3, first + 2);
    }

    publishRibbonGeometry3D(this._storage, count * 2, indices);
  }
}

const validCoordinate = (value: number): boolean => Number.isFinite(value) && Math.abs(value) <= 1e12;
