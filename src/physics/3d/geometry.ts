import type { QuaternionLike } from '#math/Quaternion';
import type { Vector3Like } from '#math/Vector3';

import { checkedHull, type ConvexHull3D, convexMetadata } from './ConvexHull3D';
import type { CookedConvexMeta } from './convexMetadata';
import { dot, Rot, scalar, validate, Vec } from './math';
import { type Surface, surfaceData, type SurfaceShape3D } from './surface3D';

/** Positive sphere radius or box half extents. A capsule extends its radius past both ends of a local Y segment. */
export type Shape3D = SurfaceShape3D | SolidShape3D;
/** Describes a solid collision volume, such as a convex hull or a box with half extents. */
export type SolidShape3D =
  | ConvexHull3D
  | { readonly type: 'box'; readonly halfExtents: Vector3Like }
  | { readonly type: 'sphere'; readonly radius: number }
  | {
      readonly type: 'capsule';
      readonly radius: number;
      /** Half the length of the straight section along local Y. */ readonly halfHeight: number;
    };
/** Closed world-space bounds, including the minimum and maximum corners. */
export interface Aabb3D {
  readonly min: Vector3Like;
  readonly max: Vector3Like;
}
export const overlaps = (a: Aabb3D, b: Aabb3D): boolean =>
  a.max.x >= b.min.x && a.min.x <= b.max.x && a.max.y >= b.min.y && a.min.y <= b.max.y && a.max.z >= b.min.z && a.min.z <= b.max.z;
const size = (x: number): number => scalar(x, 1e-6, 1e9);

/** Defines an immutable collision box by its half extents. A box two units wide has an x half extent of one. */
export class BoxShape3D {
  public readonly type = 'box';
  public readonly halfExtents;

  public constructor({ x, y, z }: Vector3Like) {
    this.halfExtents = Object.freeze({ x: size(x), y: size(y), z: size(z) });
    Object.freeze(this);
  }
}

/** Defines an immutable sphere collider by its radius in world units. */
export class SphereShape3D {
  public readonly type = 'sphere';

  public constructor(public readonly radius: number) {
    size(radius);
    Object.freeze(this);
  }
}

/** Defines a capsule by its radius and the half length of the central segment. A zero half height removes the straight section. */
export class CapsuleShape3D {
  public readonly type = 'capsule';

  public constructor(
    public readonly radius: number,
    public readonly halfHeight: number,
  ) {
    size(radius);
    scalar(halfHeight, 0, 1e9);
    Object.freeze(this);
  }
}

export const shapeCopy = (shape: Shape3D): Shape3D => {
  switch (shape.type) {
    case 'box':
      return shape instanceof BoxShape3D ? shape : new BoxShape3D(shape.halfExtents);
    case 'heightfield':
    case 'mesh':
      surfaceData(shape);

      return shape;
    case 'convex':
      return checkedHull(shape);
    case 'sphere':
      return shape instanceof SphereShape3D ? shape : new SphereShape3D(shape.radius);
    case 'capsule':
      return shape instanceof CapsuleShape3D ? shape : new CapsuleShape3D(shape.radius, shape.halfHeight);
    default:
      throw new TypeError('Unknown 3D shape.');
  }
};

export class Hull {
  public readonly colliderPosition = new Vec();
  public readonly colliderRotation = new Rot();
  public readonly axes = [new Vec(), new Vec(), new Vec()] as const;
  public readonly extent = [0, 0, 0];
  public readonly bounds = { min: new Vec(), max: new Vec() };
  private _upper?: Vec;
  private readonly _width = new Vec();
  private _aabbQuat?: Float64Array;
  private _aabbValid = false;
  public radius = -0;
  public half = -0;
  public reach = -0;
  public minThickness = -0;
  public aspectRatio = 1;
  public box = false;
  public surface: Surface | null = null;
  public convex: ConvexHull3D | null = null;
  public meta: CookedConvexMeta | null = null;

  public configure(s: Shape3D): void {
    this.box = s.type === 'box';
    this.convex = s.type === 'convex' ? s : null;
    this.meta = s.type === 'convex' ? convexMetadata(s) : null;
    this.surface = s.type === 'mesh' || s.type === 'heightfield' ? surfaceData(s) : null;
    this.radius = s.type === 'sphere' || s.type === 'capsule' ? s.radius : 0;
    this.half = s.type === 'capsule' ? s.halfHeight : 0;
    this._aabbValid = false;
    const e = this.extent;

    if (s.type === 'box') {
      const v = s.halfExtents;
      e[0] = v.x;
      e[1] = v.y;
      e[2] = v.z;
      this.reach = Math.sqrt(dot(v, v));
      const minHalf = Math.min(v.x, v.y, v.z);
      this.minThickness = 2 * minHalf;
      this.aspectRatio = minHalf > 1e-12 ? this.reach / minHalf : Infinity;
    } else {
      e[0] = 0;
      e[1] = this.half;
      e[2] = 0;
      this.reach = this.meta ? this.meta.outerRadius : this.radius + this.half;

      if (this.surface) {
        this.minThickness = 0;
        this.aspectRatio = Infinity;
      } else if (this.meta) {
        const inR = Math.max(0, this.meta.inRadius);
        this.minThickness = 2 * inR;
        this.aspectRatio = inR > 1e-12 ? this.meta.outerRadius / inR : Infinity;
      } else {
        this.minThickness = 2 * this.radius;
        this.aspectRatio = this.radius > 1e-12 ? this.reach / this.radius : 1;
      }
    }
  }

  public update(p: Vector3Like, q: QuaternionLike): void {
    this.colliderPosition.copy(p);
    this.colliderRotation.copy(q);

    if (this.surface) {
      this.surface.bounds(this);

      return;
    }

    // Compute 3x3 rotation columns directly from unit quaternion without intermediate Vec writes.
    const qx = q.x;
    const qy = q.y;
    const qz = q.z;
    const qw = q.w;
    const x2 = qx + qx;
    const y2 = qy + qy;
    const z2 = qz + qz;
    const xx = qx * x2;
    const xy = qx * y2;
    const xz = qx * z2;
    const yy = qy * y2;
    const yz = qy * z2;
    const zz = qz * z2;
    const wx = qw * x2;
    const wy = qw * y2;
    const wz = qw * z2;

    const r00 = 1 - (yy + zz);
    const r10 = xy + wz;
    const r20 = xz - wy;
    const r01 = xy - wz;
    const r11 = 1 - (xx + zz);
    const r21 = yz + wx;
    const r02 = xz + wy;
    const r12 = yz - wx;
    const r22 = 1 - (xx + yy);

    const [ax, ay, az] = this.axes;
    ax.set(r00, r10, r20);
    ay.set(r01, r11, r21);
    az.set(r02, r12, r22);

    const meta = this.meta;

    if (meta) {
      const cached = (this._aabbQuat ??= new Float64Array(4));

      if (!this._aabbValid || cached[0] !== qx || cached[1] !== qy || cached[2] !== qz || cached[3] !== qw) {
        const vx = meta.vx;
        const vy = meta.vy;
        const vz = meta.vz;
        const n = meta.vertexCount;
        const v0x = vx[0]!;
        const v0y = vy[0]!;
        const v0z = vz[0]!;
        let lx = r00 * v0x + r01 * v0y + r02 * v0z;
        let ly = r10 * v0x + r11 * v0y + r12 * v0z;
        let lz = r20 * v0x + r21 * v0y + r22 * v0z;
        let hx = lx;
        let hy = ly;
        let hz = lz;

        for (let i = 1; i < n; i++) {
          const px = vx[i]!;
          const py = vy[i]!;
          const pz = vz[i]!;
          const tx = r00 * px + r01 * py + r02 * pz;
          const ty = r10 * px + r11 * py + r12 * pz;
          const tz = r20 * px + r21 * py + r22 * pz;

          if (tx < lx) {
            lx = tx;
          } else if (tx > hx) {
            hx = tx;
          }

          if (ty < ly) {
            ly = ty;
          } else if (ty > hy) {
            hy = ty;
          }

          if (tz < lz) {
            lz = tz;
          } else if (tz > hz) {
            hz = tz;
          }
        }

        // Conservative 4-ULP pad ensures matrix-form AABB never under-encloses quaternion-rotated vertices.
        const pad = 4 * Number.EPSILON * meta.outerRadius;
        (this._upper ??= new Vec()).set(hx + pad, hy + pad, hz + pad);
        this._width.set(-lx + pad, -ly + pad, -lz + pad);
        cached[0] = qx;
        cached[1] = qy;
        cached[2] = qz;
        cached[3] = qw;
        this._aabbValid = true;
      }
    } else {
      const a = this.extent[0]!;
      const b = this.extent[1]!;
      const c = this.extent[2]!;
      const r = this.radius;
      this._width.set(
        Math.abs(r00) * a + Math.abs(r01) * b + Math.abs(r02) * c + r,
        Math.abs(r10) * a + Math.abs(r11) * b + Math.abs(r12) * c + r,
        Math.abs(r20) * a + Math.abs(r21) * b + Math.abs(r22) * c + r,
      );
    }

    this.updateBounds();
  }

  public updateBounds(): void {
    this.bounds.min.sub(this.colliderPosition, this._width);
    this.bounds.max.copy(this.colliderPosition).add(this.convex ? this._upper! : this._width);
  }

  public project(n: Vector3Like): number {
    return (
      Math.abs(dot(n, this.axes[0])) * this.extent[0]! +
      Math.abs(dot(n, this.axes[1])) * this.extent[1]! +
      Math.abs(dot(n, this.axes[2])) * this.extent[2]! +
      this.radius
    );
  }

  public read(s: Shape3D, p: Vector3Like, q: QuaternionLike): void {
    if (s.type === 'mesh' || s.type === 'heightfield') {
      throw new TypeError('Expected a moving solid shape.');
    }

    this.configure(shapeCopy(s));
    this.update(validate(p), this.colliderRotation.read(q));
  }
}
