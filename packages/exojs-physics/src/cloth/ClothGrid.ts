/** A rectangular lattice, row-major from the top left. Counts include both endpoints. */
export interface ClothOptions {
  columns: number;
  rows: number;
  width: number;
  height: number;
  /** Mass per particle. Supply one value or a positive mass for each particle. */
  mass?: number | ArrayLike<number>;
  /** Inverse stiffness. Zero is rigid. Null disables the constraint family. */
  stretch?: number;
  /** Optional maximum distance to a pinned top-row particle in the same column, as a multiple of rest length (1 to 10). */
  tether?: number;
  shear?: number | null;
  /** Second difference along warp and weft. Larger compliance makes folds easier. */
  bend?: number | null;
  /** Velocity damping rate per second. */
  damping?: number;
  /** Minimum substeps. Long ticks are subdivided further, up to 32. */
  substeps?: number;
  /** Maximum sweeps per substep (1 to 16). */
  iterations?: number;
  /** Stop when the largest particle correction is this small, in world units. Zero disables early exit. */
  tolerance?: number;
  /** Limit reconstructed velocity components after contact or abrupt pin motion. */
  maxSpeed?: number;
  /** Particles initially attached at their rest positions. */
  pins?: readonly number[];
}

export const range = (n: number, min = -1e9, max = 1e9): number => {
  if (!(n >= min && n <= max)) {
    throw new RangeError('Cloth parameter outside supported range.');
  }

  return n;
};

const count = (n: number, min: number, max: number): number => {
  if (!Number.isInteger(n)) {
    throw new RangeError('Expected an integer cloth count.');
  }

  return range(n, min, max);
};

export class Axis {
  public readonly p;
  public readonly v;
  public readonly before;
  public readonly previous;
  public readonly target;
  public readonly lambda;
  public acceleration = 0;

  public constructor(size: number) {
    this.p = new Float64Array(size);
    this.v = new Float64Array(size);
    this.previous = new Float64Array(size);
    this.before = new Float64Array(size);
    this.target = new Float64Array(size);
    this.lambda = new Float64Array(size * 2);
  }

  public predict(w: Float64Array, h: number, fraction: number, decay: number): void {
    const { p, before, previous, target, v, acceleration } = this;
    before.set(p);

    for (let i = 0; i < p.length; i++) {
      p[i] = w[i] === 0 ? previous[i]! * (1 - fraction) + target[i]! * fraction : p[i]! + h * decay * (v[i]! + h * acceleration);
    }

    this.lambda.fill(0);
  }

  public finish(h: number, max: number): void {
    const { v, p, before } = this;

    for (let i = 0; i < p.length; i++) {
      v[i] = Math.max(-max, Math.min(max, (p[i]! - before[i]!) / h));
    }
  }

  public sample(i: number, alpha: number): number {
    return this.previous[i]! * (1 - alpha) + alpha * this.p[i]!;
  }
}

/** Internal scalar lattice constraints. XY and XYZ have the same material coordinates. */
export class ClothGrid {
  public readonly columns;
  public readonly rows;
  public readonly dx;
  public readonly dy;
  public readonly weights;
  public readonly indices;
  public readonly axes: readonly Axis[];
  public readonly x;
  public readonly y;
  public readonly z;
  public readonly substeps;
  public readonly iterations;
  public readonly tolerance;
  public readonly damping;
  public readonly maxSpeed;
  private readonly _tether;
  private readonly _mass;
  private readonly _a;
  private readonly _b;
  private readonly _rest;
  private readonly _compliance;
  private readonly _lambda;
  private readonly _bend;
  private readonly _middle;
  private readonly _stride;

  public constructor(o: ClothOptions, spatial: boolean) {
    const c = (this.columns = count(o.columns, 2, 32768));
    const r = (this.rows = count(o.rows, 2, 32768));
    // The last Uint16 index is reserved for primitive restart in WebGL2.
    const n = count(c * r, 4, 65535);
    this.dx = range(o.width / (c - 1), 1e-6, 1e6);
    this.dy = range(o.height / (r - 1), 1e-6, 1e6);
    this._tether = o.tether === undefined ? 0 : range(o.tether, 1, 10);
    this.iterations = count(o.iterations ?? 2, 1, 16);
    this.substeps = count(o.substeps ?? 4, 1, 32);
    this.tolerance = range(o.tolerance ?? 0, 0);
    this.damping = range(o.damping ?? 1, 0);
    this.maxSpeed = range(o.maxSpeed ?? (spatial ? 100 : 10000), 1e-6);
    const mass = o.mass ?? 1;

    if (typeof mass !== 'number' && mass.length !== n) {
      throw new RangeError('Expected one mass per particle.');
    }

    this._mass = Float64Array.from({ length: n }, (_, i) => range(typeof mass === 'number' ? mass : mass[i]!, 1e-9, 1e9));
    this.weights = this._mass.map(m => 1 / m);
    this.x = new Axis(n);
    this.y = new Axis(n);
    this.z = spatial ? new Axis(n) : null;
    this.axes = this.z ? [this.x, this.y, this.z] : [this.x, this.y];
    const { a, b, rest, compliance, middle, stride, bend, indices } = topology(this, o, spatial);
    this._bend = bend;
    this.indices = indices;
    this._a = Uint16Array.from(a);
    this._b = Uint16Array.from(b);
    this._rest = Float64Array.from(rest);
    this._compliance = Float64Array.from(compliance);
    this._lambda = new Float64Array(a.length);
    this._middle = Uint16Array.from(middle);
    this._stride = Uint16Array.from(stride);

    for (const i of o.pins ?? []) {
      this.weights[this.index(i)] = 0;
    }
  }

  public initialize(axis: Axis, offset: number): void {
    range(offset);

    for (let i = 0; i < axis.p.length; i++) {
      axis.p[i]! += offset;
    }

    axis.previous.set(axis.p);
    axis.target.set(axis.p);
  }

  public index(i: number): number {
    return count(i, 0, this.weights.length - 1);
  }

  public release(i: number): void {
    this.weights[this.index(i)] = 1 / this._mass[i]!;
  }

  public begin(seconds: number): number {
    range(seconds, 1e-6, 0.25);

    for (const axis of this.axes) {
      axis.previous.set(axis.p);
    }

    return Math.max(this.substeps, Math.ceil(seconds * 120));
  }

  public predict(h: number, fraction: number): void {
    for (const axis of this.axes) {
      axis.predict(this.weights, h, fraction, 1 / (1 + h * this.damping));
    }

    this._lambda.fill(0);
  }

  // Reset multipliers once per substep. Keep them between Gauss-Seidel sweeps.
  public solve(h: number, reverse: boolean): number {
    const x = this.x.p,
      y = this.y.p,
      z = this.z?.p,
      w = this.weights;
    const invH2 = 1 / (h * h);
    let peak = 0;
    const size = this._a.length;

    for (let k = 0; k < size; k++) {
      const j = reverse ? size - 1 - k : k;
      const a = this._a[j]!,
        b = this._b[j]!;
      const wa = w[a]!,
        wb = w[b]!;

      if (wa + wb === 0) {
        continue;
      }

      let dx = x[b]! - x[a]!,
        dy = y[b]! - y[a]!;
      const dz = z ? z[b]! - z[a]! : 0;
      const length = Math.sqrt(dx * dx + dy * dy + dz * dz);

      if (length === 0) {
        // A collapsed edge has no gradient. Recover its material direction.
        dx = (((b % this.columns) - (a % this.columns)) * this.dx) / this._rest[j]!;
        dy = ((Math.floor(b / this.columns) - Math.floor(a / this.columns)) * this.dy * (z ? -1 : 1)) / this._rest[j]!;
      }

      const alpha = this._compliance[j]! * invH2;
      const change = (this._rest[j]! - length - alpha * this._lambda[j]!) / (wa + wb + alpha);
      this._lambda[j]! += change;
      const factor = length === 0 ? change : change / length;
      const u = wa * factor,
        v = wb * factor;
      x[a]! -= u * dx;
      y[a]! -= u * dy;
      x[b]! += v * dx;
      y[b]! += v * dy;

      if (z) {
        z[a]! -= u * dz;
        z[b]! += v * dz;
      }

      peak = Math.max(peak, Math.max(wa, wb) * Math.abs(change));
    }

    if (this._bend !== null) {
      for (const axis of this.axes) {
        peak = Math.max(peak, this._curvature(axis, this._bend * invH2, reverse));
      }
    }

    return this._tether > 0 ? Math.max(peak, this._limitReach()) : peak;
  }

  private _limitReach(): number {
    const x = this.x.p,
      y = this.y.p,
      z = this.z?.p,
      w = this.weights,
      c = this.columns;
    let peak = 0;

    for (let i = c; i < w.length; i++) {
      const anchor = i % c;

      if (w[anchor] !== 0 || w[i] === 0) {
        continue;
      }

      const reach = Math.floor(i / c) * this.dy * this._tether;
      const dx = x[i]! - x[anchor]!,
        dy = y[i]! - y[anchor]!,
        dz = z ? z[i]! - z[anchor]! : 0;
      const d2 = dx * dx + dy * dy + dz * dz;

      if (d2 > reach * reach) {
        const d = Math.sqrt(d2);
        const ratio = reach / d;
        x[i] = x[anchor]! + ratio * dx;
        y[i] = y[anchor]! + ratio * dy;

        if (z) {
          z[i] = z[anchor]! + ratio * dz;
        }

        peak = Math.max(peak, d - reach);
      }
    }

    return peak;
  }

  // The straight rest stencil is rotation invariant and has no singularity at a flat fold.
  private _curvature({ p, lambda }: Axis, alpha: number, reverse: boolean): number {
    const w = this.weights,
      size = this._middle.length;
    let peak = 0;

    for (let k = 0; k < size; k++) {
      const i = reverse ? size - 1 - k : k;
      const m = this._middle[i]!,
        d = this._stride[i]!,
        a = m - d,
        b = m + d;
      const total = w[a]! + 4 * w[m]! + w[b]!;

      if (total === 0) {
        continue;
      }

      const change = (p[m]! - p[a]! + (p[m]! - p[b]!) - alpha * lambda[i]!) / (total + alpha);
      lambda[i]! += change;
      p[a]! += w[a]! * change;
      p[m]! -= 2 * w[m]! * change;
      p[b]! += w[b]! * change;
      peak = Math.max(peak, Math.abs(change) * Math.max(w[a]!, 2 * w[m]!, w[b]!));
    }

    return peak;
  }
}

interface Topology {
  a: number[];
  b: number[];
  rest: number[];
  compliance: number[];
  middle: number[];
  stride: number[];
  bend: number | null;
  indices: Uint16Array;
}

const topology = ({ x, y, columns: c, rows: r, dx, dy }: ClothGrid, o: ClothOptions, spatial: boolean): Topology => {
  const n = c * r;
  const a: number[] = [],
    b: number[] = [],
    rest: number[] = [],
    compliance: number[] = [],
    middle: number[] = [],
    stride: number[] = [];

  const link = (i: number, j: number, length: number, alpha: number): void => {
    a.push(i);
    b.push(j);
    rest.push(length);
    compliance.push(alpha);
  };

  const stretch = range(o.stretch ?? 0, 0);
  const shear = o.shear === null ? null : range(o.shear ?? 1e-5, 0);
  const bend = o.bend === null ? null : range(o.bend ?? 0.002, 0);
  const diagonal = Math.sqrt(dx * dx + dy * dy);
  const indices = new Uint16Array((c - 1) * (r - 1) * 6);
  let next = 0;

  for (let i = 0; i < n; i++) {
    const col = i % c,
      row = Math.floor(i / c);
    x.p[i] = col * dx;
    y.p[i] = row * dy * (spatial ? -1 : 1);

    if (col) {
      link(i - 1, i, dx, stretch);
    }

    if (col && row) {
      if (shear !== null) {
        link(i - c - 1, i, diagonal, shear);
        link(i - c, i - 1, diagonal, shear);
      }

      indices.set(spatial ? [i - c - 1, i - 1, i, i - c - 1, i, i - c] : [i - c - 1, i - c, i, i - c - 1, i, i - 1], next);
      next += 6;
    }

    if (col > 1) {
      middle.push(i - 1);
      stride.push(1);
    }

    if (row > 1) {
      middle.push(i - c);
      stride.push(c);
    }
  }

  for (let i = c; i < n; i++) {
    link(i - c, i, dy, stretch);
  }

  return { a, b, rest, compliance, middle, stride, bend, indices };
};
