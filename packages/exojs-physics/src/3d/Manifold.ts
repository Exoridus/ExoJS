import { Vec } from './math';

/** World-owned output scratch. Contact normals point from A to B. */
export class Manifold {
  public readonly normal = new Vec();
  public readonly points = Array.from({ length: 8 }, () => new Vec());
  public readonly depths = new Float64Array(8);
  public count = 0;

  public point(depth: number): Vec {
    this.depths[this.count] = depth;

    return this.points[this.count++]!;
  }
}
