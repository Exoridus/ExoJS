import type { Body } from './Body';
import { ChainSolver } from './ChainSolver';
import type { Joint } from './joint3D';
import { scalar } from './math';
import type { Pair } from './Pair';
import { solve } from './softStep';
import { SolverIslands } from './SolverIslands';
import type { PhysicsWorldOptions3D } from './PhysicsWorldOptions3D';

export interface AdaptiveSolverDiagnostics {
  substepsSolved: number;
  totalIterations: number;
  earlyExits: number;
  escalatedSubsteps: number;
  extraIterations: number;
  minIterationsUsed: number;
  maxIterationsUsed: number;
}

const DEEP_PENETRATION_THRESHOLD = 0.004;

/**
 * Residual-gated adaptive solver budget controller (Stage IV-D).
 *
 * Measures exact worst-case (L-infinity) squared linear, rotational-tip, and split-velocity
 * deltas across all active bodies at periodic checkpoints without adding per-row scalar overhead
 * or V8 boxing to `Pair.solve` / `Block.solve`. Preserves the `4x5` default fixed budget verbatim,
 * never changes substep duration `h` mid-flight, and preserves deterministic iteration ordering.
 */
export class AdaptiveSolver {
  public enabled = true;
  public readonly diagnostics: AdaptiveSolverDiagnostics = {
    substepsSolved: 0,
    totalIterations: 0,
    earlyExits: 0,
    escalatedSubsteps: 0,
    extraIterations: 0,
    minIterationsUsed: Infinity,
    maxIterationsUsed: 0,
  };

  private _snap = new Float64Array(0);
  private _chain?: ChainSolver;
  private _islands?: SolverIslands;

  private readonly _stride;
  private readonly _firstCheck;
  private readonly _minBudget;
  private readonly _jointTolSq;
  private readonly _contactTolSq;
  private readonly _precision;

  public constructor(quality: PhysicsWorldOptions3D['quality'] = 'precision') {
    this._precision = quality === 'precision';

    if (typeof quality === 'object') {
      if (!Number.isInteger(quality.checkInterval)) {
        throw new RangeError('Expected an integer solver check interval.');
      }

      this._stride = scalar(quality.checkInterval, 1, 128);
      this._jointTolSq = scalar(quality.jointTolerance, 0, 0.001) ** 2;
      this._contactTolSq = scalar(quality.contactTolerance, 0, 0.001) ** 2;
    } else {
      if (!this._precision && quality !== 'balanced' && quality !== 'performance') {
        throw new RangeError('Unknown physics quality profile.');
      }

      this._stride = quality === 'performance' ? 2 : 4;
      this._jointTolSq = quality === 'performance' ? 1e-8 : 1e-10;
      this._contactTolSq = quality === 'performance' ? 1e-10 : 1e-12;
    }

    this._firstCheck = this._precision ? 8 : this._stride;
    this._minBudget = this._precision ? 12 : this._firstCheck + 1;
  }

  public resetDiagnostics(): void {
    const d = this.diagnostics;
    d.substepsSolved = 0;
    d.totalIterations = 0;
    d.earlyExits = 0;
    d.escalatedSubsteps = 0;
    d.extraIterations = 0;
    d.minIterationsUsed = Infinity;
    d.maxIterationsUsed = 0;
  }

  public solveSubstep(nominalIterations: number, active: readonly Body[], joints: Joint[] | undefined, contacts: Pair[]): void {
    const hasJoints = (joints?.length ?? 0) > 0;

    if (!hasJoints && contacts.length === 0) {
      return;
    }

    this._precondition(joints);
    this.diagnostics.substepsSolved++;

    if (!this._precision && this.enabled && nominalIterations >= this._minBudget && (joints?.length ?? 0) + contacts.length > 1) {
      const islands = (this._islands ??= new SolverIslands());

      if (islands.collect(active, joints, contacts)) {
        try {
          for (let i = 0; i < islands.count; i++) {
            const island = islands.groups[i]!;
            this._solveGroup(nominalIterations, island.bodies, island.joints, island.contacts);
          }
        } finally {
          islands.clear();
        }

        return;
      }
    }

    this._solveGroup(nominalIterations, active, joints, contacts);
  }

  private _solveGroup(nominalIterations: number, active: readonly Body[], joints: Joint[] | undefined, contacts: Pair[]): void {
    const hasJoints = (joints?.length ?? 0) > 0;

    if (!this.enabled || nominalIterations < this._minBudget || this._hasDeepPenetration(contacts)) {
      solve(nominalIterations, joints, contacts);
      this._record(nominalIterations, false, 0);

      return;
    }

    const velTolSq = hasJoints ? this._jointTolSq : this._contactTolSq;
    const tolerance = Math.sqrt(velTolSq);
    const contactTolerance = this._precision ? tolerance : Math.sqrt(this._contactTolSq);
    let used = 0;
    let early = false;

    for (let i = 0; i < nominalIterations; i++) {
      const check = i + 1 >= this._firstCheck && (i + 1) % this._stride === 0 && i + 1 < nominalIterations;

      if (check) {
        this._captureSnapshot(active);
      }

      this._solvePass(joints, contacts);
      used++;

      if (check && this._withinDeltaBounds(active, velTolSq) && this._constraintsConverged(joints, contacts, tolerance, contactTolerance)) {
        early = true;
        break;
      }
    }

    if (joints) {
      for (let j = joints.length - 1; j >= 0; j--) {
        const joint = joints[j]!;

        if (joint.a.split || joint.b.split) {
          joint.coupleSplit();
        }
      }
    }

    this._record(used, early, 0);
  }

  private _precondition(joints: Joint[] | undefined): void {
    if (!joints || joints.length < 2) {
      return;
    }

    for (let i = 0; i < joints.length; i++) {
      const joint = joints[i]!;

      if (joint.type === 'ball' && (joint.a.type === 'static' || joint.b.type === 'static')) {
        (this._chain ??= new ChainSolver()).precondition(joint);
      }
    }
  }

  private _solvePass(joints: Joint[] | undefined, contacts: Pair[]): void {
    if (joints) {
      for (let j = 0; j < joints.length; j++) {
        joints[j]!.solve();
      }
    }

    for (let j = 0; j < contacts.length; j++) {
      contacts[j]!.solve(true);
    }
  }

  private _constraintsConverged(joints: Joint[] | undefined, contacts: Pair[], tolerance: number, contactTolerance: number): boolean {
    // A later row can undo an earlier correction with zero net body change.
    if (joints) {
      for (let i = 0; i < joints.length; i++) {
        if (!joints[i]!.converged(tolerance)) {
          return false;
        }
      }
    }

    for (let i = 0; i < contacts.length; i++) {
      if (!contacts[i]!.converged(contactTolerance)) {
        return false;
      }
    }

    return true;
  }

  private _hasDeepPenetration(contacts: readonly Pair[]): boolean {
    for (let i = 0; i < contacts.length; i++) {
      const p = contacts[i]!;

      for (let k = 0; k < p.count; k++) {
        if (p.points[k]!.depth > DEEP_PENETRATION_THRESHOLD) {
          return true;
        }
      }
    }

    return false;
  }

  private _captureSnapshot(active: readonly Body[]): void {
    const need = active.length * 12;

    if (this._snap.length < need) {
      this._snap = new Float64Array(Math.max(need, 256));
    }

    const s = this._snap;

    for (let i = 0; i < active.length; i++) {
      const b = active[i]!;

      if (!b.invMass) {
        continue;
      }

      const o = i * 12;
      s[o] = b.linearVelocity.x;
      s[o + 1] = b.linearVelocity.y;
      s[o + 2] = b.linearVelocity.z;
      s[o + 3] = b.angularVelocity.x;
      s[o + 4] = b.angularVelocity.y;
      s[o + 5] = b.angularVelocity.z;

      if (b.split) {
        s[o + 6] = b.push.x;
        s[o + 7] = b.push.y;
        s[o + 8] = b.push.z;
        s[o + 9] = b.turn.x;
        s[o + 10] = b.turn.y;
        s[o + 11] = b.turn.z;
      } else {
        s[o + 6] = 0;
        s[o + 7] = 0;
        s[o + 8] = 0;
        s[o + 9] = 0;
        s[o + 10] = 0;
        s[o + 11] = 0;
      }
    }
  }

  private _withinDeltaBounds(active: readonly Body[], velTolSq: number): boolean {
    const s = this._snap;

    for (let i = 0; i < active.length; i++) {
      const b = active[i]!;

      if (!b.invMass) {
        continue;
      }

      const o = i * 12;
      const dvx = b.linearVelocity.x - s[o]!;
      const dvy = b.linearVelocity.y - s[o + 1]!;
      const dvz = b.linearVelocity.z - s[o + 2]!;
      const dwx = b.angularVelocity.x - s[o + 3]!;
      const dwy = b.angularVelocity.y - s[o + 4]!;
      const dwz = b.angularVelocity.z - s[o + 5]!;
      const r2 = b.reach * b.reach;

      if (dvx * dvx + dvy * dvy + dvz * dvz + r2 * (dwx * dwx + dwy * dwy + dwz * dwz) > velTolSq) {
        return false;
      }

      if (b.split) {
        const dpx = b.push.x - s[o + 6]!;
        const dpy = b.push.y - s[o + 7]!;
        const dpz = b.push.z - s[o + 8]!;
        const dtx = b.turn.x - s[o + 9]!;
        const dty = b.turn.y - s[o + 10]!;
        const dtz = b.turn.z - s[o + 11]!;

        if (dpx * dpx + dpy * dpy + dpz * dpz + r2 * (dtx * dtx + dty * dty + dtz * dtz) > this._jointTolSq) {
          return false;
        }
      }
    }

    return true;
  }

  private _record(used: number, early: boolean, extra: number): void {
    const d = this.diagnostics;
    d.totalIterations += used;

    if (early) {
      d.earlyExits++;
    }

    if (extra > 0) {
      d.escalatedSubsteps++;
      d.extraIterations += extra;
    }

    if (used < d.minIterationsUsed) {
      d.minIterationsUsed = used;
    }

    if (used > d.maxIterationsUsed) {
      d.maxIterationsUsed = used;
    }
  }
}
