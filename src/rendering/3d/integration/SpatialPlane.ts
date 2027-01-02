import type { PointLike } from '#math/PointLike';
import { Quaternion, type QuaternionLike } from '#math/Quaternion';
import { Vector } from '#math/Vector';
import { Vector3, type Vector3Like } from '#math/Vector3';

/** Selects the coordinate pair used to lay out a plane. For example, xz places both axes along the ground in a Y-up world. */
export type SpatialPlaneAxes = 'xy' | 'xz' | 'yz';

/** An explicit local coordinate mapping for a planar simulation, field or effect. Angles are radians. */
export class SpatialPlane {
  public readonly axes: SpatialPlaneAxes;
  public readonly scale: number;
  public readonly origin: Readonly<Vector3Like>;

  public constructor(axes: SpatialPlaneAxes = 'xz', scale = 1, origin?: Vector3Like) {
    const x = origin?.x ?? 0;
    const y = origin?.y ?? 0;
    const z = origin?.z ?? 0;

    if (!['xy', 'xz', 'yz'].includes(axes) || !Number.isFinite(scale) || scale <= 0 || ![x, y, z].every(Number.isFinite)) {
      throw new RangeError('SpatialPlane requires XY, XZ or YZ axes, a positive finite scale and a finite origin.');
    }

    this.axes = axes;
    this.scale = scale;
    this.origin = Object.freeze({ x, y, z });
  }

  /** Map planar coordinates and a spatial elevation into the node parent's coordinate space. */
  public toSpatial(point: PointLike, out = new Vector3(), elevation = 0): Vector3 {
    if (!Number.isFinite(point.x) || !Number.isFinite(point.y) || !Number.isFinite(elevation)) {
      throw new RangeError('Plane coordinates must be finite.');
    }

    const x = point.x * this.scale;
    const y = point.y * this.scale;
    const o = this.origin;
    const sx = o.x + (this.axes === 'yz' ? elevation : x);
    let sy = o.y + x;

    if (this.axes === 'xy') {
      sy = o.y + y;
    } else if (this.axes === 'xz') {
      sy = o.y + elevation;
    }

    const sz = o.z + (this.axes === 'xy' ? elevation : y);

    if (!Number.isFinite(sx) || !Number.isFinite(sy) || !Number.isFinite(sz)) {
      throw new RangeError('Spatial plane conversion exceeded finite coordinates.');
    }

    return out.set(sx, sy, sz);
  }

  /** Drop the explicitly selected elevation axis. No true three-dimensional simulation is implied. */
  public toPlanar(point: Vector3Like, out = new Vector()): Vector {
    if (!Number.isFinite(point.x) || !Number.isFinite(point.y) || !Number.isFinite(point.z)) {
      throw new RangeError('Spatial coordinates must be finite.');
    }

    const o = this.origin;
    const x = (this.axes === 'yz' ? point.y - o.y : point.x - o.x) / this.scale;
    const y = (this.axes === 'xy' ? point.y - o.y : point.z - o.z) / this.scale;

    if (!Number.isFinite(x) || !Number.isFinite(y)) {
      throw new RangeError('Planar conversion exceeded finite coordinates.');
    }

    return out.set(x, y);
  }

  /** Positive planar rotation follows the ordered basis: XY +Z, XZ -Y, YZ +X. */
  public rotation(angle: number, out = new Quaternion()): Quaternion {
    if (!Number.isFinite(angle)) {
      throw new RangeError('Planar angles must be finite radians.');
    }

    const s = Math.sin(angle * 0.5);
    const c = Math.cos(angle * 0.5);

    if (this.axes === 'xy') {
      return out.set(0, 0, s, c);
    }

    if (this.axes === 'xz') {
      return out.set(0, -s, 0, c);
    }

    return out.set(s, 0, 0, c);
  }

  /** Inverse rotation mapping; refuses a rotation that tilts outside this plane. */
  public angle(rotation: QuaternionLike): number {
    const scale = Math.max(Math.abs(rotation.x), Math.abs(rotation.y), Math.abs(rotation.z), Math.abs(rotation.w));

    if (!(scale > 0) || !Number.isFinite(scale)) {
      throw new RangeError('A planar rotation must be a finite nonzero quaternion.');
    }

    const x = rotation.x / scale;
    const y = rotation.y / scale;
    const z = rotation.z / scale;
    const w = rotation.w / scale;
    const length = Math.hypot(x, y, z, w);
    let normal: number;
    let tilt: number;

    if (this.axes === 'xy') {
      normal = z;
      tilt = Math.hypot(x, y);
    } else if (this.axes === 'xz') {
      normal = -y;
      tilt = Math.hypot(x, z);
    } else {
      normal = x;
      tilt = Math.hypot(y, z);
    }

    if (tilt / length > 1e-8) {
      throw new RangeError('The spatial rotation tilts outside the selected physics plane.');
    }

    return 2 * Math.atan2(normal, w);
  }
}
