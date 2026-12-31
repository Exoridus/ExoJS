import type { Joint } from './Joint3D';
import { rowDot } from './SoftStep';

// Three Cartesian rows per pivot. In path order only neighboring blocks share a dynamic body.
const stride = 6;

export class ChainSolver {
  private readonly _path: Joint[] = [];
  private _factor = new Float64Array(0);
  private _scale = new Float64Array(0);
  private _physical = new Float64Array(0);
  private _split = new Float64Array(0);

  public precondition(root: Joint): void {
    const path = this._path;

    if (this._collect(root) && this._factorize() && this._solve(this._physical, false) && this._solve(this._split, true)) {
      this._apply(this._physical, false);
      this._apply(this._split, true);
      let changed = false;

      // A symmetric sweep damps unresolved bending waves without favoring either end.
      for (let i = 1; i < path.length; i++) {
        changed = path[i]!.stabilizeTension() || changed;
      }

      for (let i = path.length - 1; i > 0; i--) {
        changed = path[i]!.stabilizeTension() || changed;
      }

      if (changed && this._solve(this._physical, false)) {
        this._apply(this._physical, false);
      }
    }

    path.length = 0;
  }

  private _collect(root: Joint): boolean {
    let joint = root;
    let previous = root.a.type === 'static' ? root.a : root.b;
    let lightest = 0;

    while (joint.type === 'ball' && joint.stamp === root.stamp) {
      const body = joint.other(previous);
      const list = body.joints;

      if (!body.invMass || body.inertiaClass !== 'isotropic' || !list || list.length > 2) {
        return false;
      }

      this._path.push(joint);

      if (list.length === 1) {
        // At 100:1 even five scalar exchanges retain over 95% of the axial load error.
        return lightest >= 100 * body.invMass;
      }

      lightest = Math.max(lightest, body.invMass);
      previous = body;
      joint = list[0] === joint ? list[1]! : list[0]!;
    }

    return false;
  }

  private _factorize(): boolean {
    const path = this._path;
    const n = path.length * 3;

    if (this._scale.length < n) {
      this._factor = new Float64Array(n * stride);
      this._scale = new Float64Array(n);
      this._physical = new Float64Array(n);
      this._split = new Float64Array(n);
    }

    const a = this._factor;
    const scale = this._scale;
    const threshold = Math.sqrt(Number.EPSILON) * n;

    // Jacobi-scaled LDL^T. Store D on the diagonal and the unit lower factor below it.
    for (let i = 0; i < n; i++) {
      const block = Math.floor(i / 3);
      const joint = path[block]!;
      const row = joint._rows[i % 3]!;
      const offset = i * stride;
      const lo = Math.max(0, 3 * (block - 1));
      scale[i] = 1 / Math.sqrt(row._mass);

      for (let j = lo; j <= i; j++) {
        const other = path[Math.floor(j / 3)]!;
        const r = other._rows[j % 3]!;
        let entry: number;

        if (joint === other) {
          entry = i === j ? row._mass : row.coupling(r);
        } else {
          const left = joint.a === other.a || joint.a === other.b;
          const shared = left ? joint.a : joint.b;
          const right = shared === other.a;
          const angular = rowDot(left ? row._ja : row._jb, right ? r._ia : r._ib);
          entry = (left === right ? 1 : -1) * (angular + (i % 3 === j % 3 ? shared.invMass : 0));
        }

        let value = entry * scale[i]! * scale[j]!;

        for (let k = lo; k < j; k++) {
          value -= a[offset + i - k]! * a[k * stride]! * a[j * stride + j - k]!;
        }

        if (i === j) {
          if (!(value > threshold) || !Number.isFinite(value)) {
            return false;
          }

          a[offset] = value;
        } else {
          a[offset + i - j] = value / a[j * stride]!;
        }
      }
    }

    return true;
  }

  private _solve(rhs: Float64Array, split: boolean): boolean {
    const n = this._path.length * 3;
    const a = this._factor;
    const scale = this._scale;

    for (let i = 0; i < n; i++) {
      const block = Math.floor(i / 3);
      const joint = this._path[block]!;
      const row = joint._rows[i % 3]!;
      row.measure(joint.a, joint.b, split);
      let value = row.error * scale[i]!;

      for (let j = Math.max(0, 3 * (block - 1)); j < i; j++) {
        value -= a[i * stride + i - j]! * rhs[j]!;
      }

      rhs[i] = value;
    }

    for (let i = n - 1; i >= 0; i--) {
      let value = rhs[i]! / a[i * stride]!;
      const end = Math.min(n, 3 * (Math.floor(i / 3) + 2));

      for (let j = i + 1; j < end; j++) {
        value -= a[j * stride + j - i]! * rhs[j]!;
      }

      if (!Number.isFinite(value * scale[i]!)) {
        return false;
      }

      rhs[i] = value;
    }

    return true;
  }

  private _apply(rhs: Float64Array, split: boolean): void {
    for (let i = 0; i < this._path.length * 3; i++) {
      const joint = this._path[Math.floor(i / 3)]!;
      const row = joint._rows[i % 3]!;
      row.delta = rhs[i]! * this._scale[i]!;
      row.applyRigid(joint.a, joint.b, split);
    }
  }
}
