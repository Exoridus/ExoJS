import { AngularResponse, type Body } from './Body';
import type { Child } from './Collider3D';
import type { Manifold } from './Manifold';
import { dot, squared, Vec } from './math';

/** One row of the contact Jacobian and its inverse-mass weighted transpose. */
class Row {
  public readonly ia = new AngularResponse();
  public readonly ib = new AngularResponse();
  public mass = -0;
  public impulse = -0;
  // Keep the new accumulated impulse on the row. Passing a fourth,
  // numeric argument boxed each solver update in Chromium profiles.
  public value = -0;

  public prepare(a: Body, b: Body, ra: Vec, rb: Vec, n: Vec, ja: Vec, jb: Vec): void {
    a.inverseRow(this.ia, ja.cross(ra, n));
    b.inverseRow(this.ib, jb.cross(rb, n));
    this.mass = 1 / (a.invMass + b.invMass + this.ia.inverseMass + this.ib.inverseMass);
  }

  public apply(a: Body, b: Body, n: Vec): void {
    const value = this.value;
    const delta = value - this.impulse;
    this.impulse = value;

    if (delta === 0) {
      return;
    }

    a.linearVelocity.add(n, -a.invMass * delta);
    b.linearVelocity.add(n, b.invMass * delta);
    a.angularVelocity.add(this.ia, -delta);
    b.angularVelocity.add(this.ib, delta);
  }
}

class Contact {
  /** Stable within the pair while this witness matches, independent of row order. */
  public id = 0;
  public triangle = -1;
  public readonly p = new Vec();
  // World-space offsets from the two mass centers at preparation, before pose integration.
  public readonly r = new Vec();
  public readonly s = new Vec();
  public readonly ja = new Vec();
  public readonly jb = new Vec();
  public depth = -0;
  public bounce = -0;
  public bias = -0;
  public split = -0;
  public readonly normal = new Row();
  public readonly t = new Row();
  public readonly u = new Row();

  public normalSpeed(a: Body, b: Body, n: Vec): number {
    return dot(b.linearVelocity, n) - dot(a.linearVelocity, n) + dot(b.angularVelocity, this.jb) - dot(a.angularVelocity, this.ja);
  }
}

/** Reused between pairs during one world's contact preparation pass. */
export class ContactScratch {
  public readonly anchors = [new Vec(), new Vec(), new Vec(), new Vec()];
  public readonly tangents = [new Vec(), new Vec(), new Vec(), new Vec()];
  public readonly ids = new Float64Array(4);
  public readonly weights = new Float64Array(4);
  public readonly axis = new Vec();
}

export class Pair {
  public readonly n = new Vec();
  public readonly t = new Vec();
  public readonly u = new Vec();
  public readonly points: Contact[] = [];
  public count = 0;
  public stamp = 0;
  public index = -1;
  public patches?: Pair[];
  public patchCount = 0;
  public readonly sensor;
  private readonly _friction;
  private readonly _restitution;

  public constructor(
    public readonly a: Body,
    public readonly b: Body,
    public readonly x: Body | Child = a,
    public readonly y: Body | Child = b,
  ) {
    this.sensor = x.sensor || y.sensor;
    this._friction = Math.sqrt(a.friction * b.friction);
    this._restitution = Math.max(a.restitution, b.restitution);
  }

  private readonly _next = new Vec();
  private _length = 0;
  private _previousStep = 0;
  private _nextId = 0;

  public invalidate(): void {
    this.count = 0;
    this.resizePatches(0);
  }

  public resizePatches(count: number): void {
    // Unused rows are retained at high water, but cannot warm-start a later patch.
    for (let i = count; i < this.patchCount; i++) {
      this.patches![i]!.count = 0;
    }

    this.patchCount = count;
  }

  public capture(m: Manifold): void {
    // Only solid contacts allocate rows. Retain the high-water mark
    // through feature changes (one to four witnesses).
    while (this.points.length < m.count) {
      this.points.push(new Contact());
    }

    this._next.copy(m.normal);
    this._length = m.count;

    for (let i = 0; i < m.count; i++) {
      const c = this.points[i]!;
      c.p.copy(m.points[i]!);
      c.depth = m.depths[i]!;
      c.triangle = m.triangles[i]!;
    }
  }

  public prepare(h: number, threshold: number, scratch: ContactScratch): void {
    const { a, b, n, t, u } = this;
    const { anchors, tangents, weights, axis } = scratch;
    const reuse = h === this._previousStep;
    const old = dot(n, this._next) > 0.98 ? this.count : 0;
    this._previousStep = h;

    for (let i = 0; i < old; i++) {
      const c = this.points[i]!;
      anchors[i]!.copy(c.r);
      tangents[i]!.copy(t).scale(c.t.impulse).add(u, c.u.impulse);
      scratch.ids[i] = c.id;
      weights[i] = c.normal.impulse;
    }

    n.copy(this._next);

    if (Math.abs(n.x) > 0.7) {
      t.set(-n.y, n.x, 0);
    } else {
      t.set(0, -n.z, n.y);
    }

    t.normalize();
    u.cross(n, t);
    this.count = this._length;
    const match = 0.06 * (a.reach < b.reach ? a.reach : b.reach);
    const limit = match * match;

    for (let i = 0; i < this.count; i++) {
      const c = this.points[i]!;

      c.r.sub(c.p, a.centerOfMass);
      c.s.sub(c.p, b.centerOfMass);
      c.normal.prepare(a, b, c.r, c.s, n, c.ja, c.jb);
      // Tangent rows use shared contact-point velocity during solving.
      c.t.prepare(a, b, c.r, c.s, t, axis, axis);
      c.u.prepare(a, b, c.r, c.s, u, axis, axis);
      const approach = -c.normalSpeed(a, b, n);
      c.bounce = approach > threshold ? this._restitution * approach : 0;
      c.bias = Math.min(3, (Math.max(0, c.depth - 0.001) * 0.22) / h);
      c.split = 0;
      let at = -1,
        best = limit;

      for (let j = 0; j < old; j++) {
        const dist = squared(anchors[j]!, c.r);

        if (weights[j]! >= 0 && dist < best) {
          at = j;
          best = dist;
        }
      }

      if (at >= 0) {
        c.id = scratch.ids[at]!;
        c.normal.impulse = reuse ? weights[at]! : 0;
        c.t.impulse = reuse ? dot(tangents[at]!, t) : 0;
        c.u.impulse = reuse ? dot(tangents[at]!, u) : 0;
        weights[at] = -1;
      } else {
        c.id = ++this._nextId;
        c.normal.impulse = c.t.impulse = c.u.impulse = 0;
      }
    }
  }

  public warm(): void {
    for (let i = 0; i < this.count; i++) {
      const c = this.points[i]!;
      const x = c.normal.impulse,
        y = c.t.impulse,
        z = c.u.impulse;
      c.normal.impulse = c.t.impulse = c.u.impulse = 0;
      c.normal.value = x;
      c.normal.apply(this.a, this.b, this.n);
      c.t.value = y;
      c.t.apply(this.a, this.b, this.t);
      c.u.value = z;
      c.u.apply(this.a, this.b, this.u);
    }
  }

  public solve(): void {
    const { a, b, n, t, u } = this;

    for (let i = 0; i < this.count; i++) {
      const c = this.points[i]!,
        r = c.normal;
      const impulse = Math.max(0, r.impulse + r.mass * (c.bounce - c.normalSpeed(a, b, n)));
      r.value = impulse;
      r.apply(a, b, n);

      const av = a.angularVelocity,
        bv = b.angularVelocity,
        al = a.linearVelocity,
        bl = b.linearVelocity;
      const ra = c.r,
        rb = c.s;
      const vx = bl.x - al.x + (bv.y * rb.z - bv.z * rb.y) - (av.y * ra.z - av.z * ra.y);
      const vy = bl.y - al.y + (bv.z * rb.x - bv.x * rb.z) - (av.z * ra.x - av.x * ra.z);
      const vz = bl.z - al.z + (bv.x * rb.y - bv.y * rb.x) - (av.x * ra.y - av.y * ra.x);
      // Project the accumulated tangent vector onto the Coulomb disk.
      const x = c.t.impulse - c.t.mass * (t.x * vx + t.y * vy + t.z * vz),
        y = c.u.impulse - c.u.mass * (u.x * vx + u.y * vy + u.z * vz);
      const cap = impulse * this._friction,
        len = x * x + y * y,
        scale = len > cap * cap ? cap / Math.sqrt(len) : 1;
      c.t.value = x * scale;
      c.t.apply(a, b, t);
      c.u.value = y * scale;
      c.u.apply(a, b, u);

      // Pseudo velocities correct overlap without injecting kinetic energy.
      if (c.bias || c.split) {
        const speed = dot(b.push, n) - dot(a.push, n) + dot(b.turn, c.jb) - dot(a.turn, c.ja);
        const delta = Math.max(-c.split, (c.bias - speed) * r.mass);
        c.split += delta;
        a.push.add(n, -a.invMass * delta);
        b.push.add(n, b.invMass * delta);
        a.turn.add(r.ia, -delta);
        b.turn.add(r.ib, delta);

        if (delta !== 0) {
          if (a.invMass) {
            a.split = true;
          }

          if (b.invMass) {
            b.split = true;
          }
        }
      }
    }
  }
}
