import type { Body } from './Body';
import type { Child } from './Collider3D';
import type { Manifold } from './Manifold';
import { dot, squared, Vec } from './math';

/** One row of the contact Jacobian and its inverse-mass weighted transpose. */
class Row {
  public readonly a = new Vec();
  public readonly b = new Vec();
  public readonly ia = new Vec();
  public readonly ib = new Vec();
  public mass = -0;
  public impulse = -0;
  // Keep the new accumulated impulse on the row. Passing a fourth,
  // numeric argument boxed each solver update in Chromium profiles.
  public value = -0;

  public prepare(a: Body, b: Body, ra: Vec, rb: Vec, n: Vec): void {
    a.inverse(this.ia, this.a.cross(ra, n));
    b.inverse(this.ib, this.b.cross(rb, n));
    this.mass = 1 / (a.invMass + b.invMass + dot(this.a, this.ia) + dot(this.b, this.ib));
  }

  public speed(a: Body, b: Body, n: Vec): number {
    return dot(b.linearVelocity, n) - dot(a.linearVelocity, n) + dot(b.angularVelocity, this.b) - dot(a.angularVelocity, this.a);
  }

  public apply(a: Body, b: Body, n: Vec): void {
    const value = this.value;
    const delta = value - this.impulse;
    this.impulse = value;
    a.linearVelocity.add(n, -a.invMass * delta);
    b.linearVelocity.add(n, b.invMass * delta);
    a.angularVelocity.add(this.ia, -delta);
    b.angularVelocity.add(this.ib, delta);
  }
}

class Contact {
  public readonly p = new Vec();
  public readonly r = new Vec();
  public readonly s = new Vec();
  public depth = -0;
  public bounce = -0;
  public bias = -0;
  public split = -0;
  public readonly normal = new Row();
  public readonly t = new Row();
  public readonly u = new Row();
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
  private readonly _cache: Vec[] = [];
  private readonly _anchors: Vec[] = [];
  private readonly _weights = new Float64Array(4);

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

  public capture(m: Manifold): void {
    // Only solid contacts allocate rows. Retain the high-water mark
    // through feature changes (one to four witnesses).
    while (this.points.length < m.count) {
      this.points.push(new Contact());
      this._anchors.push(new Vec());
      this._cache.push(new Vec());
    }

    this._next.copy(m.normal);
    this._length = m.count;

    for (let i = 0; i < m.count; i++) {
      const c = this.points[i]!;
      c.p.copy(m.points[i]!);
      c.depth = m.depths[i]!;
    }
  }

  public prepare(h: number, threshold: number): void {
    const { a, b, n, t, u } = this;
    const old = dot(n, this._next) > 0.98 ? this.count : 0;

    for (let i = 0; i < old; i++) {
      const c = this.points[i]!;
      this._anchors[i]!.copy(c.r);
      this._cache[i]!.copy(t).scale(c.t.impulse).add(u, c.u.impulse);
      this._weights[i] = c.normal.impulse;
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
    const limit = (0.06 * Math.min(a.reach, b.reach)) ** 2;

    for (let i = 0; i < this.count; i++) {
      const c = this.points[i]!;

      c.r.sub(c.p, a.centerOfMass);
      c.s.sub(c.p, b.centerOfMass);
      c.normal.prepare(a, b, c.r, c.s, n);
      c.t.prepare(a, b, c.r, c.s, t);
      c.u.prepare(a, b, c.r, c.s, u);
      const approach = -c.normal.speed(a, b, n);
      c.bounce = approach > threshold ? this._restitution * approach : 0;
      c.bias = Math.min(3, (Math.max(0, c.depth - 0.001) * 0.22) / h);
      c.split = 0;
      let at = -1,
        best = limit;

      for (let j = 0; j < old; j++) {
        const dist = squared(this._anchors[j]!, c.r);

        if (this._weights[j]! >= 0 && dist < best) {
          at = j;
          best = dist;
        }
      }

      c.normal.impulse = at < 0 ? 0 : this._weights[at]!;
      c.t.impulse = at < 0 ? 0 : dot(this._cache[at]!, t);
      c.u.impulse = at < 0 ? 0 : dot(this._cache[at]!, u);

      if (at >= 0) {
        this._weights[at] = -1;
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
      const impulse = Math.max(0, r.impulse + r.mass * (c.bounce - r.speed(a, b, n)));
      r.value = impulse;
      r.apply(a, b, n);
      // Project the accumulated tangent vector onto the Coulomb disk.
      const x = c.t.impulse - c.t.mass * c.t.speed(a, b, t),
        y = c.u.impulse - c.u.mass * c.u.speed(a, b, u);
      const cap = impulse * this._friction,
        len = x * x + y * y,
        scale = len > cap * cap ? cap / Math.sqrt(len) : 1;
      c.t.value = x * scale;
      c.t.apply(a, b, t);
      c.u.value = y * scale;
      c.u.apply(a, b, u);

      // Pseudo velocities correct overlap without injecting kinetic energy.
      if (c.bias || c.split) {
        const speed = dot(b.push, n) - dot(a.push, n) + dot(b.turn, r.b) - dot(a.turn, r.a);
        const delta = Math.max(-c.split, (c.bias - speed) * r.mass);
        c.split += delta;
        a.push.add(n, -a.invMass * delta);
        b.push.add(n, b.invMass * delta);
        a.turn.add(r.ia, -delta);
        b.turn.add(r.ib, delta);
      }
    }
  }
}
