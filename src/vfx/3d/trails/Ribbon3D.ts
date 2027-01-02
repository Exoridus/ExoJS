/* eslint-disable @typescript-eslint/no-non-null-assertion -- Fixed-capacity typed-array indices and copied path indices are bounded by validated counts. */
import { Color } from '#core/Color';
import type { Vector3Like } from '#math/Vector3';
import { VERTEX3D_FLOATS } from '#rendering/3d/Geometry3D';
import type { Material3D } from '#rendering/3d/Material3D';
import { Mesh3D } from '#rendering/3d/Mesh3D';
import { UnlitMaterial3D } from '#rendering/3d/UnlitMaterial3D';
import type { ColorGradient } from '#vfx/particles/distributions/ColorGradient';
import type { LifetimeFunction } from '#vfx/particles/distributions/Distribution';

import {
  appendRibbonTriangle3D,
  createRibbonGeometry3D,
  publishRibbonGeometry3D,
  type RibbonGeometry3D,
  validateRibbonAppearance3D,
} from './ribbonGeometry3D';

/** Controls how a trail becomes a ribbon, including point capacity, thickness, corner joins and width and color along its length. */
export interface RibbonOptions3D {
  /** Maximum observed path points. Default 128, at most 16384. */
  readonly capacity?: number;
  /** Local thickness across the path. Default 0.05. */
  readonly thickness?: number;
  /** Initial ribbon plane normal. Copied; transported orientation stays independent of cameras. */
  readonly normal?: Vector3Like;
  /** Bounded turn expansion as a multiple of half-width. Default 4. */
  readonly miterLimit?: number;
  /** Width multiplier along each continuous path, by arc length. */
  readonly widthCurve?: LifetimeFunction<number>;
  readonly colorGradient?: ColorGradient;
  /** Authored sRGB tint, multiplied with the gradient and native material. Copied. */
  readonly color?: Color;
  readonly textureLength?: number;
  readonly uvOffset?: number;
  readonly material?: Material3D;
}

/**
 * A bounded spatial polyline rendered as an indexed native ribbon.
 *
 * setPath copies local points. Consecutive duplicates are removed; explicit breaks split teleports
 * without bridging them. Orientation transports the previous width direction through each tangent
 * plane, preserving its sign. Acute turns have bounded miters; reversals never divide by zero.
 *
 * Default transport is camera-independent and works unchanged in simultaneous spatial views.
 * faceCamera(localEye) explicitly prepares a camera-facing ribbon. Reapply it before each different
 * view; the caller owns this ordering because the native renderer consumes ordinary mesh geometry.
 * Material and textures remain caller-owned; geometry and the default material belong to the ribbon.
 */
export class Ribbon3D extends Mesh3D {
  public readonly capacity: number;
  public readonly miterLimit: number;
  public thickness: number;
  public uvOffset: number;
  private readonly _storage: RibbonGeometry3D;
  private readonly _positions: Float64Array;
  private readonly _breaks: Uint8Array;
  private readonly _lengths: Float64Array;
  private readonly _widthCurve: LifetimeFunction<number> | undefined;
  private readonly _colorGradient: ColorGradient | undefined;
  private readonly _textureLength: number | undefined;
  private readonly _tint: Color;
  private readonly _color = new Color();
  private readonly _widthDirection = { x: 0, y: 0, z: 0 };
  private readonly _normal = { x: 0, y: 1, z: 0 };
  private readonly _eye = { x: 0, y: 0, z: 0 };
  private _ownedMaterial: Material3D | null;
  private _count = 0;
  private _cameraFacing = false;

  public constructor(options: RibbonOptions3D = {}) {
    const capacity = options.capacity ?? 128;
    const miterLimit = options.miterLimit ?? 4;
    const thickness = options.thickness ?? 0.05;
    const normal = options.normal ?? { x: 0, y: 1, z: 0 };
    const normalLength = Math.hypot(normal.x, normal.y, normal.z);

    validateRibbonDimensions(capacity, miterLimit, thickness, normalLength);

    validateRibbonAppearance3D(options.textureLength, options.uvOffset ?? 0, options.material);

    const storage = createRibbonGeometry3D(capacity * 2, (capacity - 1) * 2, 'ribbon3d');
    super(storage.geometry, options.material ?? new UnlitMaterial3D({ transparency: 'wboit', cullMode: 'none', castShadow: false }));
    this.capacity = capacity;
    this.miterLimit = miterLimit;
    this.thickness = thickness;
    this.uvOffset = options.uvOffset ?? 0;
    this._storage = storage;
    this._ownedMaterial = options.material === undefined ? this.material : null;
    this._positions = new Float64Array(capacity * 3);
    this._breaks = new Uint8Array(capacity);
    this._lengths = new Float64Array(capacity);
    this._normal.x = normal.x / normalLength;
    this._normal.y = normal.y / normalLength;
    this._normal.z = normal.z / normalLength;
    this._widthCurve = options.widthCurve;
    this._colorGradient = options.colorGradient;
    this._textureLength = options.textureLength;
    this._tint = options.color?.clone() ?? new Color(0xffffff);
  }

  public get pointCount(): number {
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

  /** Copies observed points. Break indices identify the first point of each new disconnected path. */
  public setPath(points: readonly Vector3Like[], breaks: readonly number[] = []): this {
    if (this.destroyed) {
      return this;
    }

    if (points.length > this.capacity) {
      throw new RangeError('Ribbon3D path exceeds capacity.');
    }

    for (const point of points) {
      if (!validCoordinate(point.x) || !validCoordinate(point.y) || !validCoordinate(point.z)) {
        throw new RangeError('Ribbon3D points must be finite and within +/-1e12.');
      }
    }

    validateBreaks(breaks, points.length);

    this._breaks.fill(0);
    this._count = 0;
    let nextBreak = 0;

    for (let index = 0; index < points.length; index++) {
      const point = points[index]!;
      const offset = this._count * 3;
      const isBreak = index === 0 || breaks[nextBreak] === index;

      if (breaks[nextBreak] === index) {
        nextBreak++;
      }

      if (
        !isBreak &&
        this._positions[offset - 3] === point.x &&
        this._positions[offset - 2] === point.y &&
        this._positions[offset - 1] === point.z
      ) {
        continue;
      }

      this._positions[offset] = point.x;
      this._positions[offset + 1] = point.y;
      this._positions[offset + 2] = point.z;
      this._breaks[this._count] = isBreak ? 1 : 0;
      this._count++;
    }

    return this.refresh();
  }

  /** Explicit per-view preparation. The eye is already in this ribbon's local space. */
  public faceCamera(localEye: Vector3Like): this {
    if (!validCoordinate(localEye.x) || !validCoordinate(localEye.y) || !validCoordinate(localEye.z)) {
      throw new RangeError('Ribbon3D camera position must be finite and within +/-1e12.');
    }

    this._eye.x = localEye.x;
    this._eye.y = localEye.y;
    this._eye.z = localEye.z;
    this._cameraFacing = true;

    return this.refresh();
  }

  /** Restore camera-independent transported orientation. */
  public useTransport(): this {
    this._cameraFacing = false;

    return this.refresh();
  }

  /** Republish copied points after changing thickness, UV offset or a borrowed style curve. */
  public refresh(): this {
    if (this.destroyed) {
      return this;
    }

    if (!Number.isFinite(this.thickness) || this.thickness < 0 || this.thickness > 1e6 || !Number.isFinite(this.uvOffset)) {
      throw new RangeError('Ribbon3D thickness and UV offset must be finite and bounded.');
    }

    if (this._count < 2 || this.thickness === 0) {
      publishRibbonGeometry3D(this._storage, 0, 0);

      return this;
    }

    let blockStart = 0;
    let indices = 0;

    for (let index = 1; index <= this._count; index++) {
      if (index === this._count || this._breaks[index] === 1) {
        indices = this._writeBlock(blockStart, index, indices);
        blockStart = index;
      }
    }

    publishRibbonGeometry3D(this._storage, this._count * 2, indices);

    return this;
  }

  public clear(): void {
    this._count = 0;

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

  private _writeBlock(start: number, end: number, indices: number): number {
    const points = this._positions;
    const lengths = this._lengths;
    const vertices = this._storage.vertices;
    lengths[start] = 0;

    for (let point = start + 1; point < end; point++) {
      const offset = point * 3;
      lengths[point] =
        lengths[point - 1]! +
        Math.hypot(
          points[offset]! - points[offset - 3]!,
          points[offset + 1]! - points[offset - 2]!,
          points[offset + 2]! - points[offset - 1]!,
        );
    }

    const fullLength = lengths[end - 1]!;
    this._widthDirection.x = this._widthDirection.y = this._widthDirection.z = 0;

    for (let point = start; point < end; point++) {
      const offset = point * 3;
      const before = Math.max(start, point - 1) * 3;
      const after = Math.min(end - 1, point + 1) * 3;
      let ix = points[offset]! - points[before]!;
      let iy = points[offset + 1]! - points[before + 1]!;
      let iz = points[offset + 2]! - points[before + 2]!;
      let ox = points[after]! - points[offset]!;
      let oy = points[after + 1]! - points[offset + 1]!;
      let oz = points[after + 2]! - points[offset + 2]!;
      const inLength = Math.hypot(ix, iy, iz);
      const outLength = Math.hypot(ox, oy, oz);

      if (inLength > 0) {
        ix /= inLength;
        iy /= inLength;
        iz /= inLength;
      }

      if (outLength > 0) {
        ox /= outLength;
        oy /= outLength;
        oz /= outLength;
      }

      if (inLength === 0) {
        ix = ox;
        iy = oy;
        iz = oz;
      }

      if (outLength === 0) {
        ox = ix;
        oy = iy;
        oz = iz;
      }

      let tx = ix + ox;
      let ty = iy + oy;
      let tz = iz + oz;
      const tangentLength = Math.hypot(tx, ty, tz);

      if (tangentLength > 1e-10) {
        tx /= tangentLength;
        ty /= tangentLength;
        tz /= tangentLength;
      } else {
        tx = ix;
        ty = iy;
        tz = iz;
      }

      this._orient(point, start, tx, ty, tz);
      const wx = this._widthDirection.x;
      const wy = this._widthDirection.y;
      const wz = this._widthDirection.z;
      const ratio = fullLength > 0 ? lengths[point]! / fullLength : 0;
      const width = Math.max(0, this._widthCurve?.evaluate(ratio) ?? 1);

      if (!Number.isFinite(width) || width > 1e6) {
        throw new RangeError('Ribbon3D width curve must return a finite multiplier no greater than 1e6.');
      }

      const miter = Math.min(this.miterLimit, 1 / Math.max(1e-6, Math.abs(tx * ix + ty * iy + tz * iz)));
      const halfWidth = this.thickness * width * miter * 0.5;
      const nx = wy * tz - wz * ty;
      const ny = wz * tx - wx * tz;
      const nz = wx * ty - wy * tx;
      const u = this.uvOffset + (this._textureLength === undefined ? ratio : lengths[point]! / this._textureLength);

      if (this._colorGradient === undefined) {
        this._color.copy(this._tint);
      } else {
        this._colorGradient.evaluate(ratio, this._color);
        this._color.set(
          (this._color.r * this._tint.r) / 255,
          (this._color.g * this._tint.g) / 255,
          (this._color.b * this._tint.b) / 255,
          this._color.a * this._tint.a,
        );
      }

      for (let side = 0; side < 2; side++) {
        const vertex = (point * 2 + side) * VERTEX3D_FLOATS;
        const sign = side === 0 ? -1 : 1;
        vertices[vertex] = points[offset]! + wx * halfWidth * sign;
        vertices[vertex + 1] = points[offset + 1]! + wy * halfWidth * sign;
        vertices[vertex + 2] = points[offset + 2]! + wz * halfWidth * sign;
        vertices[vertex + 3] = nx;
        vertices[vertex + 4] = ny;
        vertices[vertex + 5] = nz;
        vertices[vertex + 6] = u;
        vertices[vertex + 7] = side;
        this._color.writeLinear(vertices, vertex + 8);
      }
    }

    for (let point = start; point < end - 1; point++) {
      const first = point * 2;
      indices = appendRibbonTriangle3D(this._storage, indices, first, first + 1, first + 2);
      indices = appendRibbonTriangle3D(this._storage, indices, first + 1, first + 3, first + 2);
    }

    return indices;
  }

  private _orient(point: number, start: number, tx: number, ty: number, tz: number): void {
    const previousX = this._widthDirection.x;
    const previousY = this._widthDirection.y;
    const previousZ = this._widthDirection.z;
    const points = this._positions;
    const offset = point * 3;
    const projection = previousX * tx + previousY * ty + previousZ * tz;
    let wx = previousX - tx * projection;
    let wy = previousY - ty * projection;
    let wz = previousZ - tz * projection;

    if (point === start || this._cameraFacing) {
      const nx = this._cameraFacing ? this._eye.x - points[offset]! : this._normal.x;
      const ny = this._cameraFacing ? this._eye.y - points[offset + 1]! : this._normal.y;
      const nz = this._cameraFacing ? this._eye.z - points[offset + 2]! : this._normal.z;
      wx = ny * tz - nz * ty;
      wy = nz * tx - nx * tz;
      wz = nx * ty - ny * tx;
    }

    let widthLength = Math.hypot(wx, wy, wz);

    if (widthLength <= 1e-10) {
      if (Math.abs(ty) < 0.9) {
        wx = tz;
        wy = 0;
        wz = -tx;
      } else {
        wx = 0;
        wy = -tz;
        wz = ty;
      }

      widthLength = Math.hypot(wx, wy, wz);
    }

    if (widthLength > 0) {
      wx /= widthLength;
      wy /= widthLength;
      wz /= widthLength;
    }

    if (point > start && wx * previousX + wy * previousY + wz * previousZ < 0) {
      wx = -wx;
      wy = -wy;
      wz = -wz;
    }

    this._widthDirection.x = wx;
    this._widthDirection.y = wy;
    this._widthDirection.z = wz;
  }
}

const validCoordinate = (value: number): boolean => Number.isFinite(value) && Math.abs(value) <= 1e12;

const validateBreaks = (breaks: readonly number[], count: number): void => {
  let previous = -1;

  for (const index of breaks) {
    if (!Number.isInteger(index) || index < 0 || index >= count || index <= previous) {
      throw new RangeError('Ribbon3D breaks must be strictly increasing valid point indices.');
    }

    previous = index;
  }
};

const validateRibbonDimensions = (capacity: number, miterLimit: number, thickness: number, normalLength: number): void => {
  if (!Number.isInteger(capacity) || capacity < 2 || capacity > 16384) {
    throw new RangeError('Ribbon3D capacity must be an integer in [2, 16384].');
  }

  if (
    !Number.isFinite(miterLimit) ||
    miterLimit < 1 ||
    miterLimit > 16 ||
    !Number.isFinite(thickness) ||
    thickness < 0 ||
    thickness > 1e6 ||
    !(normalLength > 0) ||
    !Number.isFinite(normalLength)
  ) {
    throw new RangeError('Invalid Ribbon3D dimensions, orientation, texture length or material.');
  }
};
