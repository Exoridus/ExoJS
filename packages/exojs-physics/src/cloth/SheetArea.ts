import { type ClothGrid, range } from './ClothGrid';

/** Signed double triangle area retains an orientation gradient even at a reflected rest pose. */
export class SheetArea {
  private readonly _lambda;
  private readonly _compliance;

  public constructor(
    private readonly _grid: ClothGrid,
    compliance: number,
  ) {
    this._lambda = new Float64Array(_grid.indices.length / 3);
    this._compliance = range(compliance, 0);
  }

  public solve(h: number, first: boolean): number {
    if (first) {
      this._lambda.fill(0);
    }

    const { indices, weights: w, dx, dy } = this._grid;
    const x = this._grid.x.p,
      y = this._grid.y.p;
    const alpha = this._compliance / (h * h);
    let peak = 0;

    for (let i = 0, j = 0; i < indices.length; i += 3, j++) {
      const a = indices[i]!,
        b = indices[i + 1]!,
        c = indices[i + 2]!;
      const ax = y[b]! - y[c]!,
        ay = x[c]! - x[b]!,
        bx = y[c]! - y[a]!,
        by = x[a]! - x[c]!,
        cx = y[a]! - y[b]!,
        cy = x[b]! - x[a]!;
      const ga = ax * ax + ay * ay,
        gb = bx * bx + by * by,
        gc = cx * cx + cy * cy;
      const total = w[a]! * ga + w[b]! * gb + w[c]! * gc;

      if (!total) {
        continue;
      }

      const area = cy * bx - by * cx;
      const change = (dx * dy - area - alpha * this._lambda[j]!) / (total + alpha);
      this._lambda[j]! += change;
      const u = w[a]! * change,
        v = w[b]! * change,
        t = w[c]! * change;
      x[a]! += u * ax;
      y[a]! += u * ay;
      x[b]! += v * bx;
      y[b]! += v * by;
      x[c]! += t * cx;
      y[c]! += t * cy;
      peak = Math.max(peak, u * u * ga, v * v * gb, t * t * gc);
    }

    return Math.sqrt(peak);
  }
}
