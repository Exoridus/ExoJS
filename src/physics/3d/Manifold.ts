import { Vec } from './math';

/** World-owned output scratch. Contact normals point from A to B. */
export class Manifold {
  public readonly normal = new Vec();
  public readonly points = Array.from({ length: 8 }, () => new Vec());
  /** Surface triangle per witness. A convex pair has no triangle. */
  public readonly triangles = new Int32Array(8).fill(-1);
  /** Positive for penetration, negative for speculative separation. */
  public readonly depths = new Float64Array(8);
  public count = 0;

  public point(depth: number, triangle = -1): Vec {
    this.triangles[this.count] = triangle;
    this.depths[this.count] = depth;

    return this.points[this.count++]!;
  }
}
