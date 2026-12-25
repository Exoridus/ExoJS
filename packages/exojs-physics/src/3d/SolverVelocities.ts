import type { Body } from './Body';

// Linear velocity, angular velocity, inverse mass, principal inverse moments.
export const velocityStride = 10;

/** One uninterrupted solver pass. Gather after force integration and scatter before pose integration or publication. */
export class SolverVelocities {
  public data = new Float64Array(0);
  private readonly _bodies: Body[] = [];

  public gather(active: readonly Body[]): void {
    if (this._bodies.length > 0) {
      throw new Error('Unfinished solver pass.');
    }

    const needed = active.length * velocityStride;

    if (needed > this.data.length) {
      this.data = new Float64Array(Math.max(needed, this.data.length * 2));
    }

    const data = this.data;
    let i = 0;

    for (const body of active) {
      this._bodies.push(body);
      const v = body.linearVelocity,
        w = body.angularVelocity,
        d = body.inverseMoments;
      data[i++] = v.x;
      data[i++] = v.y;
      data[i++] = v.z;
      data[i++] = w.x;
      data[i++] = w.y;
      data[i++] = w.z;
      data[i++] = body.invMass;
      data[i++] = d.x;
      data[i++] = d.y;
      data[i++] = d.z;
    }
  }

  public scatter(): void {
    const data = this.data;
    let i = 0;

    for (const b of this._bodies) {
      if (b.invMass) {
        b.linearVelocity.set(data[i]!, data[i + 1]!, data[i + 2]!);
        b.angularVelocity.set(data[i + 3]!, data[i + 4]!, data[i + 5]!);
      }

      i += velocityStride;
    }

    this._bodies.length = 0;
  }
}
