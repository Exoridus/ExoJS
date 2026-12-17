import type { QuaternionLike, Vector3Like } from '@codexo/exojs/spatial';

import { checkedHull, type ConvexHull3D, convexMetadata } from './ConvexHull3D';
import { dot, Rot, scalar, validate, Vec } from './math';
import { type Surface, surfaceData, type SurfaceShape3D } from './Surface3D';

/** Positive sphere radius or box half extents. A capsule extends its radius past both ends of a local Y segment. */
export type Shape3D = SurfaceShape3D | SolidShape3D;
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

export class BoxShape3D {
  public readonly type = 'box';
  public readonly halfExtents;

  public constructor({ x, y, z }: Vector3Like) {
    this.halfExtents = Object.freeze({ x: size(x), y: size(y), z: size(z) });
    Object.freeze(this);
  }
}

export class SphereShape3D {
  public readonly type = 'sphere';

  public constructor(public readonly radius: number) {
    size(radius);
    Object.freeze(this);
  }
}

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
  public radius = 0;
  public half = 0;
  public reach = 0;
  public box = false;
  public surface: Surface | null = null;
  public convex: ConvexHull3D | null = null;

  public configure(s: Shape3D): void {
    this.box = s.type === 'box';
    this.convex = s.type === 'convex' ? s : null;
    this.surface = s.type === 'mesh' || s.type === 'heightfield' ? surfaceData(s) : null;
    this.radius = s.type === 'sphere' || s.type === 'capsule' ? s.radius : 0;
    this.half = s.type === 'capsule' ? s.halfHeight : 0;
    const e = this.extent;

    if (s.type === 'box') {
      const v = s.halfExtents;
      e[0] = v.x;
      e[1] = v.y;
      e[2] = v.z;
      this.reach = Math.sqrt(dot(v, v));
    } else {
      e[0] = 0;
      e[1] = this.half;
      e[2] = 0;
      this.reach = this.radius + this.half;

      if (s.type === 'convex') {
        this.reach = convexMetadata(s).outerRadius;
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

    const [x, y, z] = this.axes;
    x.set(1, 0, 0).rotate(x, q);
    y.set(0, 1, 0).rotate(y, q);
    z.set(0, 0, 1).rotate(z, q);
    const a = this.extent[0]!,
      b = this.extent[1]!,
      c = this.extent[2]!,
      r = this.radius;
    const dx = Math.abs(x.x) * a + Math.abs(y.x) * b + Math.abs(z.x) * c + r,
      dy = Math.abs(x.y) * a + Math.abs(y.y) * b + Math.abs(z.y) * c + r,
      dz = Math.abs(x.z) * a + Math.abs(y.z) * b + Math.abs(z.z) * c + r;

    if (this.convex) {
      const high = (this._upper ??= new Vec());
      high.set(-Infinity, -Infinity, -Infinity);
      let lx = Infinity,
        ly = Infinity,
        lz = Infinity;

      for (const v of this.convex.vertices) {
        const t = this._width.rotate(v, q);
        high.set(Math.max(high.x, t.x), Math.max(high.y, t.y), Math.max(high.z, t.z));
        lx = Math.min(lx, t.x);
        ly = Math.min(ly, t.y);
        lz = Math.min(lz, t.z);
      }

      this._width.set(-lx, -ly, -lz);
    } else {
      this._width.set(dx, dy, dz);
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
