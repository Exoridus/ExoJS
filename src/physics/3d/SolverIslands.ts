import type { Body } from './Body';
import type { Joint } from './Joint3D';
import type { Pair } from './Pair';

export const root = (b: Body): Body => {
  while (b.island !== b) {
    b.island = b.island.island;
    b = b.island;
  }

  return b;
};

export const union = (a: Body, b: Body): void => {
  if (a.invMass && b.invMass) {
    const x = root(a),
      y = root(b);

    if (x !== y) {
      if (x.rank > y.rank) {
        y.island = x;
      } else {
        x.island = y;

        if (x.rank === y.rank) {
          y.rank++;
        }
      }
    }
  }
};

interface SolverIsland {
  bodies: Body[];
  joints: Joint[];
  contacts: Pair[];
}

export class SolverIslands {
  public readonly groups: SolverIsland[] = [];
  public count = 0;
  private _indices = new Int32Array(0);

  public collect(active: readonly Body[], joints: Joint[] | undefined, contacts: Pair[]): boolean {
    if (this._indices.length < active.length) {
      this._indices = new Int32Array(Math.max(active.length, this._indices.length * 2));
    }

    this._indices.fill(-1, 0, active.length);

    for (const body of active) {
      body.island = body;
      body.rank = 0;
    }

    if (joints) {
      for (const joint of joints) {
        if (!this._connect(joint.a, joint.b)) {
          return false;
        }
      }
    }

    for (const pair of contacts) {
      if (!this._connect(pair.a, pair.b)) {
        return false;
      }
    }

    // Only dynamic endpoints couple constraints. Sharing the floor cannot transfer an impulse.
    if (joints) {
      for (const joint of joints) {
        this._group(joint.a.invMass ? joint.a : joint.b).joints.push(joint);
      }
    }

    for (const pair of contacts) {
      this._group(pair.a.invMass ? pair.a : pair.b).contacts.push(pair);
    }

    for (const body of active) {
      if (body.invMass) {
        const index = this._indices[root(body).slot]!;

        if (index >= 0) {
          this.groups[index]!.bodies.push(body);
        }
      }
    }

    return true;
  }

  private _connect(a: Body, b: Body): boolean {
    if ((!a.invMass && !b.invMass) || (a.invMass && a.slot < 0) || (b.invMass && b.slot < 0)) {
      return false;
    }

    union(a, b);

    return true;
  }

  private _group(body: Body): SolverIsland {
    const slot = root(body).slot;
    let index = this._indices[slot]!;

    if (index < 0) {
      index = this.count++;
      this._indices[slot] = index;
    }

    return (this.groups[index] ??= { bodies: [], joints: [], contacts: [] });
  }

  public clear(): void {
    for (let i = 0; i < this.count; i++) {
      const group = this.groups[i]!;
      group.bodies.length = group.joints.length = group.contacts.length = 0;
    }

    this.count = 0;
  }
}
