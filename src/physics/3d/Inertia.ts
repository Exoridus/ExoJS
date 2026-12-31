import type { QuaternionLike } from '#math/Quaternion';
import type { Vector3Like } from '#math/Vector3';

import { Rot, Vec } from './math';

/** Symmetric moment tensor in the authoring frame. Used only while cooking or editing colliders. */
export class Inertia {
  private readonly _m = new Float64Array(9);

  public outer(v: Vector3Like, k: number): void {
    const { x, y, z } = v;
    const a = this._m;
    a[0]! += k * x * x;
    a[1]! += k * x * y;
    a[2]! += k * x * z;
    a[4]! += k * y * y;
    a[5]! += k * y * z;
    a[8]! += k * z * z;
  }

  /** Add the parallel axis term m (|r|^2 I - rr^T). */
  public translate(v: Vector3Like, m: number): void {
    const { x, y, z } = v;
    const a = this._m;
    a[0]! += m * (y * y + z * z);
    a[4]! += m * (x * x + z * z);
    a[8]! += m * (x * x + y * y);
    a[1]! -= m * x * y;
    a[2]! -= m * x * z;
    a[5]! -= m * y * z;
  }

  public add(moments: Vector3Like, q: QuaternionLike): void {
    const axis = new Vec();
    this.outer(axis.rotate(axis.set(1, 0, 0), q), moments.x);
    this.outer(axis.rotate(axis.set(0, 1, 0), q), moments.y);
    this.outer(axis.rotate(axis.set(0, 0, 1), q), moments.z);
  }

  /** Jacobi similarity rotations. Rotate eigenvectors in tandem, preserving a proper frame. */
  public principal(): { inertia: Vec; principalRotation: Rot } {
    const a = this._m;
    a[3] = a[1]!;
    a[6] = a[2]!;
    a[7] = a[5]!;
    const q = new Rot(),
      axis = new Vec();

    for (let i = 0; i < 36; i++) {
      const u = Math.abs(a[1]!),
        v = Math.abs(a[2]!),
        w = Math.abs(a[5]!);
      const p = w > Math.max(u, v) ? 1 : 0,
        r = p || v > u ? 2 : 1;
      const b = a[3 * p + r]!,
        x = a[4 * p]!,
        y = a[4 * r]!;

      if (Math.abs(b) <= Number.EPSILON * Math.max(a[0]!, a[4]!, a[8]!)) {
        break;
      }

      const angle = 0.5 * Math.atan2(2 * b, x - y),
        c = Math.cos(angle),
        s = Math.sin(angle);
      const j = 3 - p - r;
      const f = a[3 * j + p]!,
        g = a[3 * j + r]!;
      a[3 * j + p] = a[3 * p + j] = c * f + s * g;
      a[3 * j + r] = a[3 * r + j] = c * g - s * f;
      a[3 * p + r] = a[3 * r + p] = 0;
      a[4 * p] = c * c * x + 2 * c * s * b + s * s * y;
      a[4 * r] = s * s * x - 2 * c * s * b + c * c * y;
      axis.set(j === 0 ? 1 : 0, j === 1 ? -1 : 0, j === 2 ? 1 : 0);
      q.integrate(axis.rotate(axis, q), angle);
    }

    const inertia = new Vec(a[0], a[4], a[8]);

    if (
      !(Math.min(inertia.x, inertia.y, inertia.z) > 1e-12 * Math.max(inertia.x, inertia.y, inertia.z)) ||
      !Number.isFinite(inertia.x + inertia.y + inertia.z)
    ) {
      throw new RangeError('Singular mass distribution.');
    }

    return { inertia, principalRotation: q };
  }
}
