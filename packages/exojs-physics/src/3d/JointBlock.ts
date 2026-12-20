import type { Vector3Like as V } from '@codexo/exojs/spatial';

import { AngularResponse, type Body } from './Body';
import type { JointDrive3D } from './Joint3D';
import { dot, Vec } from './math';
import { rowDot } from './SoftStep';

/** One scalar velocity constraint. Angular Jacobians use lever arms about the current mass centers. */
export class Equation {
  public readonly _axis = new Vec();
  public readonly _ja = new Vec();
  public readonly _jb = new Vec();
  public readonly _ia = new AngularResponse();
  public readonly _ib = new AngularResponse();
  public _mass = -0;
  private _invMass = -0;
  public _impulse = -0;
  private _split = -0;
  public _angular = false;
  public low = -Infinity;
  public high = Infinity;
  public target = -0;
  public bias = -0;
  public gamma = -0;
  public error = -0;
  public delta = -0;

  public prepare(a: Body, b: Body, axis: V, ra: Vec, rb: Vec, angular: boolean, target: number): void {
    if (dot(this._axis, axis) < 0.95 || angular !== this._angular) {
      this._impulse = 0;
    }

    this._axis.copy(axis);
    this._angular = angular;

    if (angular) {
      this._ja.copy(axis);
      this._jb.copy(axis);
    }

    this.response(a, b, ra, rb);
    this.target = target;
    this.bias = 0;
    this._split = 0;
    this.low = -Infinity;
    this.high = Infinity;
    this.gamma = 0;
  }

  public response(a: Body, b: Body, ra: Vec, rb: Vec): void {
    if (!this._angular) {
      this._ja.cross(ra, this._axis);
      this._jb.cross(rb, this._axis);
    }

    a.inverseRow(this._ia, this._ja);
    b.inverseRow(this._ib, this._jb);
    const mass = (this._angular ? 0 : a.invMass + b.invMass) + this._ia.inverseMass + this._ib.inverseMass;
    this._mass = mass;
    const inv = mass > 0 ? 1 / mass : 0;

    if (inv > 0 && Number.isFinite(inv)) {
      this._invMass = inv;
    } else {
      this._invMass = 0;
      this._impulse = 0;
    }
  }

  public drive(h: number, position: number, drive: JointDrive3D): void {
    // Evaluate the spring at position + h * solvedSpeed, with the supplied target held fixed.
    const d = drive.damping + h * drive.stiffness;
    this.gamma = 1 / (h * d);
    this.target = (drive.stiffness * (drive.position - position) + drive.damping * (drive.velocity ?? 0)) / d;
    this._softMass();
  }

  // Implicit spring with stiffness m_eff * omega^2 and damping 2*m_eff*zeta*omega.
  public soften(h: number, omega: number, zeta: number, error: number): void {
    const d = 2 * zeta + omega * h;
    this.gamma = this._mass / (h * omega * d);
    this.target = (-omega * error) / d;
    this._softMass();
  }

  private _softMass(): void {
    const denominator = this._mass + this.gamma;
    const inv = denominator > 0 ? 1 / denominator : 0;

    if (inv > 0 && Number.isFinite(inv)) {
      this._invMass = inv;
    } else {
      this._invMass = 0;
      this._impulse = 0;
    }
  }

  public reset(): void {
    this._impulse = 0;
    this._split = 0;
  }

  public warm(a: Body, b: Body): void {
    if (!this._invMass) {
      return;
    }

    // Bleeding support impulses each substep forces stacked joints and
    // unilateral stops to rebuild their equilibrium under gravity.
    const driven = this.gamma > 0 || (Number.isFinite(this.low) && Number.isFinite(this.high));
    const value = Math.min(this.high, Math.max(this.low, this._impulse * (driven ? 0.8 : 1)));

    if (value === 0 || !Number.isFinite(value)) {
      this._impulse = 0;

      return;
    }

    this._impulse = value;

    if (!this._angular) {
      const da = value * a.invMass;
      const db = value * b.invMass;
      a.linearVelocity.x -= this._axis.x * da;
      a.linearVelocity.y -= this._axis.y * da;
      a.linearVelocity.z -= this._axis.z * da;
      b.linearVelocity.x += this._axis.x * db;
      b.linearVelocity.y += this._axis.y * db;
      b.linearVelocity.z += this._axis.z * db;
    }

    a.angularVelocity.x -= this._ia.x * value;
    a.angularVelocity.y -= this._ia.y * value;
    a.angularVelocity.z -= this._ia.z * value;
    b.angularVelocity.x += this._ib.x * value;
    b.angularVelocity.y += this._ib.y * value;
    b.angularVelocity.z += this._ib.z * value;
  }

  public solve(a: Body, b: Body): void {
    const invMass = this._invMass;

    if (!invMass) {
      return;
    }

    let speed = rowDot(this._jb, b.angularVelocity) - rowDot(this._ja, a.angularVelocity);

    if (!this._angular) {
      speed += rowDot(this._axis, b.linearVelocity) - rowDot(this._axis, a.linearVelocity);
    }

    const next = this._impulse + (this.target - speed - this.gamma * this._impulse) * invMass;
    const value = Math.min(this.high, Math.max(this.low, next));
    const delta = value - this._impulse;

    if (delta !== 0 && Number.isFinite(delta)) {
      this._impulse = value;

      // Keep scaled additions in the row. Calls with a scalar argument box
      // impulses when the outer iteration exhausts the JIT inlining budget.
      if (!this._angular) {
        const da = delta * a.invMass;
        const db = delta * b.invMass;
        a.linearVelocity.x -= this._axis.x * da;
        a.linearVelocity.y -= this._axis.y * da;
        a.linearVelocity.z -= this._axis.z * da;
        b.linearVelocity.x += this._axis.x * db;
        b.linearVelocity.y += this._axis.y * db;
        b.linearVelocity.z += this._axis.z * db;
      }

      a.angularVelocity.x -= this._ia.x * delta;
      a.angularVelocity.y -= this._ia.y * delta;
      a.angularVelocity.z -= this._ia.z * delta;
      b.angularVelocity.x += this._ib.x * delta;
      b.angularVelocity.y += this._ib.y * delta;
      b.angularVelocity.z += this._ib.z * delta;
    }

    // Keep split recovery out of the main velocity body (and without scalar args)
    // so V8 keeps solve() within its inlining budget without heap-boxing numbers.
    if (this.bias || this._split) {
      this._solveSplit(a, b);
    }
  }

  public coupling(row: Equation): number {
    return rowDot(this._ja, row._ia) + rowDot(this._jb, row._ib);
  }

  public measure(a: Body, b: Body, split: boolean): void {
    let speed = rowDot(this._jb, split ? b.turn : b.angularVelocity) - rowDot(this._ja, split ? a.turn : a.angularVelocity);

    if (!this._angular) {
      speed += rowDot(this._axis, split ? b.push : b.linearVelocity) - rowDot(this._axis, split ? a.push : a.linearVelocity);
    }

    this.error = (split ? this.target : 0) - speed;
  }

  public converged(a: Body, b: Body, rigid: boolean, tolerance: number): boolean {
    this.measure(a, b, false);
    const physical = this.error;

    if (rigid) {
      this.measure(a, b, true);

      return Math.abs(physical) <= tolerance && Math.abs(this.error) <= tolerance;
    }

    // Only the outward residual is admissible at an active impulse bound.
    const residual = this.target + physical - this.gamma * this._impulse;

    if (!(residual <= tolerance || this._impulse >= this.high) || !(residual >= -tolerance || this._impulse <= this.low)) {
      return false;
    }

    if (!this.bias && !this._split) {
      return true;
    }

    this.measure(a, b, true);
    const split = this.bias + physical + this.error - this.target;

    return (split <= tolerance || this._split >= this.high) && (split >= -tolerance || this._split <= this.low);
  }

  public applyRigid(a: Body, b: Body, split: boolean): void {
    const delta = this.delta;

    if (!delta || !Number.isFinite(delta)) {
      return;
    }

    if (split) {
      if (a.invMass) {
        a.split = true;
      }

      if (b.invMass) {
        b.split = true;
      }
    } else {
      this._impulse += delta;
    }

    if (!this._angular) {
      const va = split ? a.push : a.linearVelocity,
        vb = split ? b.push : b.linearVelocity;
      const da = -a.invMass * delta,
        db = b.invMass * delta;
      va.x += this._axis.x * da;
      va.y += this._axis.y * da;
      va.z += this._axis.z * da;
      vb.x += this._axis.x * db;
      vb.y += this._axis.y * db;
      vb.z += this._axis.z * db;
    }

    const wa = split ? a.turn : a.angularVelocity,
      wb = split ? b.turn : b.angularVelocity;
    wa.x -= this._ia.x * delta;
    wa.y -= this._ia.y * delta;
    wa.z -= this._ia.z * delta;
    wb.x += this._ib.x * delta;
    wb.y += this._ib.y * delta;
    wb.z += this._ib.z * delta;
  }

  public solveRigid(a: Body, b: Body, split: boolean): void {
    if (this._invMass) {
      this.measure(a, b, split);
      this.delta = this.error * this._invMass;
      this.applyRigid(a, b, split);
    }
  }

  private _solveSplit(a: Body, b: Body): void {
    this.measure(a, b, false);
    const physical = this.error;
    this.measure(a, b, true);
    const splitNext = this._split + (this.bias + physical + this.error - this.target) * this._invMass;
    const splitValue = Math.min(this.high, Math.max(this.low, splitNext));
    const splitDelta = splitValue - this._split;

    if (splitDelta !== 0 && Number.isFinite(splitDelta)) {
      this._split = splitValue;

      this.delta = splitDelta;
      this.applyRigid(a, b, true);
    }
  }
}

/**
 * Orthonormal linear or angular rows share one symmetric response.
 * Reject small relative pivots before cancellation can amplify a thin body's spin.
 */
export class Block {
  private _xx = -0;
  private _yy = -0;
  private _zz = -0;
  private _xy = -0;
  private _xz = -0;
  private _yz = -0;
  private _valid = false;
  // 1: 3-row basis linear, 2: 3-row basis angular, 3: 2-row angular, 4: 2-row linear, 0: general 3-row
  private _kind = 0;

  public constructor(
    private readonly _x: Equation,
    private readonly _y: Equation,
    private readonly _z?: Equation,
  ) {}

  public prepare(): void {
    const rowX = this._x,
      rowY = this._y,
      rowZ = this._z;
    const a = rowX._mass,
      b = rowY._mass,
      c = rowZ?._mass ?? 1;
    const d = rowX.coupling(rowY),
      e = rowZ ? rowX.coupling(rowZ) : 0,
      f = rowZ ? rowY.coupling(rowZ) : 0;
    const xx = b * c - f * f,
      xy = e * f - d * c,
      xz = d * f - e * b,
      zz = a * b - d * d;
    const det = a * xx + d * xy + e * xz;
    this._valid = det > 1e-10 * a * b * c && zz > 0 && Number.isFinite(1 / det);

    if (!this._valid) {
      return;
    }

    const invDet = 1 / det;
    this._xx = xx * invDet;
    this._yy = (a * c - e * e) * invDet;
    this._zz = zz * invDet;
    this._xy = xy * invDet;
    this._xz = xz * invDet;
    this._yz = (d * e - a * f) * invDet;

    if (rowZ) {
      const basisAxes = rowX._axis.x === 1 && rowY._axis.y === 1 && rowZ._axis.z === 1;

      if (!basisAxes) {
        this._kind = 0;
      } else {
        this._kind = rowX._angular ? 2 : 1;
      }
    } else {
      this._kind = rowX._angular ? 3 : 4;
    }
  }

  public solve(a: Body, b: Body, split: boolean): void {
    const rowX = this._x,
      rowY = this._y,
      rowZ = this._z;

    if (!this._valid) {
      rowX.solveRigid(a, b, split);
      rowY.solveRigid(a, b, split);
      rowZ?.solveRigid(a, b, split);

      return;
    }

    const kind = this._kind;

    if (kind === 1) {
      this._solveLin3(a, b, split, rowX, rowY, rowZ!);
    } else if (kind === 2) {
      this._solveAng3(a, b, split, rowX, rowY, rowZ!);
    } else if (kind === 3) {
      this._solveAng2(a, b, split, rowX, rowY);
    } else if (kind === 4) {
      this._solveLin2(a, b, split, rowX, rowY);
    } else {
      rowX.measure(a, b, split);
      rowY.measure(a, b, split);
      rowZ!.measure(a, b, split);
      const u = rowX.error,
        v = rowY.error,
        w = rowZ!.error;
      rowX.delta = this._xx * u + this._xy * v + this._xz * w;
      rowY.delta = this._xy * u + this._yy * v + this._yz * w;
      rowZ!.delta = this._xz * u + this._yz * v + this._zz * w;
      rowX.applyRigid(a, b, split);
      rowY.applyRigid(a, b, split);
      rowZ!.applyRigid(a, b, split);
    }
  }

  private _solveLin3(a: Body, b: Body, split: boolean, rowX: Equation, rowY: Equation, rowZ: Equation): void {
    const va = split ? a.push : a.linearVelocity;
    const vb = split ? b.push : b.linearVelocity;
    const wa = split ? a.turn : a.angularVelocity;
    const wb = split ? b.turn : b.angularVelocity;
    const wax = wa.x,
      way = wa.y,
      waz = wa.z;
    const wbx = wb.x,
      wby = wb.y,
      wbz = wb.z;
    const ja0 = rowX._ja,
      jb0 = rowX._jb;
    const ja1 = rowY._ja,
      jb1 = rowY._jb;
    const ja2 = rowZ._ja,
      jb2 = rowZ._jb;
    const u =
      (split ? rowX.target : 0) - (jb0.x * wbx + jb0.y * wby + jb0.z * wbz - (ja0.x * wax + ja0.y * way + ja0.z * waz) + vb.x - va.x);
    const v =
      (split ? rowY.target : 0) - (jb1.x * wbx + jb1.y * wby + jb1.z * wbz - (ja1.x * wax + ja1.y * way + ja1.z * waz) + vb.y - va.y);
    const w =
      (split ? rowZ.target : 0) - (jb2.x * wbx + jb2.y * wby + jb2.z * wbz - (ja2.x * wax + ja2.y * way + ja2.z * waz) + vb.z - va.z);
    const dx = this._xx * u + this._xy * v + this._xz * w;
    const dy = this._xy * u + this._yy * v + this._yz * w;
    const dz = this._xz * u + this._yz * v + this._zz * w;

    if ((!dx && !dy && !dz) || !Number.isFinite(dx + dy + dz)) {
      return;
    }

    if (!split) {
      rowX._impulse += dx;
      rowY._impulse += dy;
      rowZ._impulse += dz;
    }

    const invA = a.invMass;

    if (invA) {
      va.x -= invA * dx;
      va.y -= invA * dy;
      va.z -= invA * dz;
      wa.x = wax - (rowX._ia.x * dx + rowY._ia.x * dy + rowZ._ia.x * dz);
      wa.y = way - (rowX._ia.y * dx + rowY._ia.y * dy + rowZ._ia.y * dz);
      wa.z = waz - (rowX._ia.z * dx + rowY._ia.z * dy + rowZ._ia.z * dz);

      if (split) {
        a.split = true;
      }
    }

    const invB = b.invMass;

    if (invB) {
      vb.x += invB * dx;
      vb.y += invB * dy;
      vb.z += invB * dz;
      wb.x = wbx + (rowX._ib.x * dx + rowY._ib.x * dy + rowZ._ib.x * dz);
      wb.y = wby + (rowX._ib.y * dx + rowY._ib.y * dy + rowZ._ib.y * dz);
      wb.z = wbz + (rowX._ib.z * dx + rowY._ib.z * dy + rowZ._ib.z * dz);

      if (split) {
        b.split = true;
      }
    }
  }

  private _solveAng3(a: Body, b: Body, split: boolean, rowX: Equation, rowY: Equation, rowZ: Equation): void {
    const wa = split ? a.turn : a.angularVelocity;
    const wb = split ? b.turn : b.angularVelocity;
    const u = (split ? rowX.target : 0) - (wb.x - wa.x);
    const v = (split ? rowY.target : 0) - (wb.y - wa.y);
    const w = (split ? rowZ.target : 0) - (wb.z - wa.z);
    const dx = this._xx * u + this._xy * v + this._xz * w;
    const dy = this._xy * u + this._yy * v + this._yz * w;
    const dz = this._xz * u + this._yz * v + this._zz * w;

    if ((!dx && !dy && !dz) || !Number.isFinite(dx + dy + dz)) {
      return;
    }

    if (!split) {
      rowX._impulse += dx;
      rowY._impulse += dy;
      rowZ._impulse += dz;
    }

    if (a.invMass) {
      wa.x -= rowX._ia.x * dx + rowY._ia.x * dy + rowZ._ia.x * dz;
      wa.y -= rowX._ia.y * dx + rowY._ia.y * dy + rowZ._ia.y * dz;
      wa.z -= rowX._ia.z * dx + rowY._ia.z * dy + rowZ._ia.z * dz;

      if (split) {
        a.split = true;
      }
    }

    if (b.invMass) {
      wb.x += rowX._ib.x * dx + rowY._ib.x * dy + rowZ._ib.x * dz;
      wb.y += rowX._ib.y * dx + rowY._ib.y * dy + rowZ._ib.y * dz;
      wb.z += rowX._ib.z * dx + rowY._ib.z * dy + rowZ._ib.z * dz;

      if (split) {
        b.split = true;
      }
    }
  }

  private _solveAng2(a: Body, b: Body, split: boolean, rowX: Equation, rowY: Equation): void {
    const wa = split ? a.turn : a.angularVelocity;
    const wb = split ? b.turn : b.angularVelocity;
    const dwx = wb.x - wa.x;
    const dwy = wb.y - wa.y;
    const dwz = wb.z - wa.z;
    const ax0 = rowX._axis,
      ax1 = rowY._axis;
    const u = (split ? rowX.target : 0) - (ax0.x * dwx + ax0.y * dwy + ax0.z * dwz);
    const v = (split ? rowY.target : 0) - (ax1.x * dwx + ax1.y * dwy + ax1.z * dwz);
    const dx = this._xx * u + this._xy * v;
    const dy = this._xy * u + this._yy * v;

    if ((!dx && !dy) || !Number.isFinite(dx + dy)) {
      return;
    }

    if (!split) {
      rowX._impulse += dx;
      rowY._impulse += dy;
    }

    if (a.invMass) {
      wa.x -= rowX._ia.x * dx + rowY._ia.x * dy;
      wa.y -= rowX._ia.y * dx + rowY._ia.y * dy;
      wa.z -= rowX._ia.z * dx + rowY._ia.z * dy;

      if (split) {
        a.split = true;
      }
    }

    if (b.invMass) {
      wb.x += rowX._ib.x * dx + rowY._ib.x * dy;
      wb.y += rowX._ib.y * dx + rowY._ib.y * dy;
      wb.z += rowX._ib.z * dx + rowY._ib.z * dy;

      if (split) {
        b.split = true;
      }
    }
  }

  private _solveLin2(a: Body, b: Body, split: boolean, rowX: Equation, rowY: Equation): void {
    const va = split ? a.push : a.linearVelocity;
    const vb = split ? b.push : b.linearVelocity;
    const wa = split ? a.turn : a.angularVelocity;
    const wb = split ? b.turn : b.angularVelocity;
    const dvx = vb.x - va.x,
      dvy = vb.y - va.y,
      dvz = vb.z - va.z;
    const ax0 = rowX._axis,
      ax1 = rowY._axis;
    const ja0 = rowX._ja,
      jb0 = rowX._jb;
    const ja1 = rowY._ja,
      jb1 = rowY._jb;
    const u =
      (split ? rowX.target : 0) -
      (jb0.x * wb.x + jb0.y * wb.y + jb0.z * wb.z - (ja0.x * wa.x + ja0.y * wa.y + ja0.z * wa.z) + ax0.x * dvx + ax0.y * dvy + ax0.z * dvz);
    const v =
      (split ? rowY.target : 0) -
      (jb1.x * wb.x + jb1.y * wb.y + jb1.z * wb.z - (ja1.x * wa.x + ja1.y * wa.y + ja1.z * wa.z) + ax1.x * dvx + ax1.y * dvy + ax1.z * dvz);
    const dx = this._xx * u + this._xy * v;
    const dy = this._xy * u + this._yy * v;

    if ((!dx && !dy) || !Number.isFinite(dx + dy)) {
      return;
    }

    if (!split) {
      rowX._impulse += dx;
      rowY._impulse += dy;
    }

    const invA = a.invMass;

    if (invA) {
      va.x -= invA * (ax0.x * dx + ax1.x * dy);
      va.y -= invA * (ax0.y * dx + ax1.y * dy);
      va.z -= invA * (ax0.z * dx + ax1.z * dy);
      wa.x -= rowX._ia.x * dx + rowY._ia.x * dy;
      wa.y -= rowX._ia.y * dx + rowY._ia.y * dy;
      wa.z -= rowX._ia.z * dx + rowY._ia.z * dy;

      if (split) {
        a.split = true;
      }
    }

    const invB = b.invMass;

    if (invB) {
      vb.x += invB * (ax0.x * dx + ax1.x * dy);
      vb.y += invB * (ax0.y * dx + ax1.y * dy);
      vb.z += invB * (ax0.z * dx + ax1.z * dy);
      wb.x += rowX._ib.x * dx + rowY._ib.x * dy;
      wb.y += rowX._ib.y * dx + rowY._ib.y * dy;
      wb.z += rowX._ib.z * dx + rowY._ib.z * dy;

      if (split) {
        b.split = true;
      }
    }
  }
}
