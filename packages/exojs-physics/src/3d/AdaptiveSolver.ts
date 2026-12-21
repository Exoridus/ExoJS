import type { Body } from './Body';
import { ChainSolver } from './ChainSolver';
import type { Joint } from './Joint3D';
import type { Pair } from './Pair';
import { solve } from './SoftStep';

export interface AdaptiveSolverDiagnostics {
  substepsSolved: number;
  totalIterations: number;
  earlyExits: number;
  escalatedSubsteps: number;
  extraIterations: number;
  minIterationsUsed: number;
  maxIterationsUsed: number;
}

const MIN_ADAPTIVE_NOMINAL = 12;
const CHECK_STRIDE = 4;
const JOINT_VEL_TOL_SQ = 1e-10;
const CONTACT_VEL_TOL_SQ = 1e-12;
const SPLIT_TOL_SQ = 1e-10;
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

    if (!this.enabled || nominalIterations < MIN_ADAPTIVE_NOMINAL || this._hasDeepPenetration(contacts)) {
      solve(nominalIterations, joints, contacts);
      this._record(nominalIterations, false, 0);

      return;
    }

    const velTolSq = hasJoints ? JOINT_VEL_TOL_SQ : CONTACT_VEL_TOL_SQ;
    const tolerance = Math.sqrt(velTolSq);
    let used = 0;
    let early = false;

    for (let i = 0; i < nominalIterations; i++) {
      const check = i >= CHECK_STRIDE && (i + 1) % CHECK_STRIDE === 0 && i + 1 < nominalIterations;

      if (check) {
        this._captureSnapshot(active);
      }

      this._solvePass(joints, contacts);
      used++;

      if (check && this._withinDeltaBounds(active, velTolSq) && this._constraintsConverged(joints, contacts, tolerance)) {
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

  private _constraintsConverged(joints: Joint[] | undefined, contacts: Pair[], tolerance: number): boolean {
    // A later row can undo an earlier correction with zero net body change.
    if (joints) {
      for (let i = 0; i < joints.length; i++) {
        if (!joints[i]!.converged(tolerance)) {
          return false;
        }
      }
    }

    for (let i = 0; i < contacts.length; i++) {
      if (!contacts[i]!.converged(tolerance)) {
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

        if (dpx * dpx + dpy * dpy + dpz * dpz + r2 * (dtx * dtx + dty * dty + dtz * dtz) > SPLIT_TOL_SQ) {
          return false;
        }
      }
    }

    return true;
  }

  private _record(used: number, early: boolean, extra: number): void {
    const d = this.diagnostics;
    d.substepsSolved++;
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
