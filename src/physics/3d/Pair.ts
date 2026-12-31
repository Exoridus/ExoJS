import { coefficient } from '#physics/ContactMaterial';

import { AngularResponse, type Body } from './Body';
import type { Child } from './Collider3D';
import type { Manifold } from './Manifold';
import type { ContactModifier3D } from './Material3D';
import { clamp, Rot, squared, Vec, zero } from './math';
import { rowDot } from './softStep';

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

  public apply(a: Body, b: Body, n: typeof zero | Vec): void {
    const value = this.value;
    const delta = value - this.impulse;
    this.impulse = value;

    if (delta === 0) {
      return;
    }

    const da = -a.invMass * delta,
      db = b.invMass * delta;
    a.linearVelocity.x += n.x * da;
    a.linearVelocity.y += n.y * da;
    a.linearVelocity.z += n.z * da;
    b.linearVelocity.x += n.x * db;
    b.linearVelocity.y += n.y * db;
    b.linearVelocity.z += n.z * db;
    a.angularVelocity.x -= this.ia.x * delta;
    a.angularVelocity.y -= this.ia.y * delta;
    a.angularVelocity.z -= this.ia.z * delta;
    b.angularVelocity.x += this.ib.x * delta;
    b.angularVelocity.y += this.ib.y * delta;
    b.angularVelocity.z += this.ib.z * delta;
  }
}

class Contact {
  /** Stable within the pair while this witness matches, independent of row order. */
  public id = 0;
  public triangle = -1;
  public priorTriangle = -1;
  public readonly p = new Vec();
  // World-space offsets from the two mass centers at preparation, before pose integration.
  public readonly r = new Vec();
  public readonly s = new Vec();
  public readonly ja = new Vec();
  public readonly jb = new Vec();
  public depth = -0;
  public bounce = -0;
  public bias = -0;
  public scale = 1;
  public radius = 0;
  public split = 0;
  public readonly localA = new Vec();
  public readonly localB = new Vec();
  public referenceDepth = 0;

  public readonly normal = new Row();

  public normalSpeed(a: Body, b: Body, n: Vec): number {
    return (
      rowDot(b.linearVelocity, n) - rowDot(a.linearVelocity, n) + rowDot(b.angularVelocity, this.jb) - rowDot(a.angularVelocity, this.ja)
    );
  }
}

/** Reused between pairs during one world's contact preparation pass. */
export class ContactScratch {
  public modify?: (pair: Pair) => void;
  public readonly anchors = [new Vec(), new Vec(), new Vec(), new Vec()];
  public readonly tangent = new Vec();
  public readonly inverseA = new Rot();
  public readonly inverseB = new Rot();

  public readonly ids = new Float64Array(4);
  public readonly weights = new Float64Array(4);
  public readonly axis = new Vec();
  public readonly triangles = new Int32Array(4);

  public match(c: Contact, old: number, limit: number): number {
    const { anchors, weights } = this;
    let at = -1,
      best = limit;

    for (let j = 0; j < old; j++) {
      const dist = squared(anchors[j]!, c.r);

      if (this.triangles[j] === c.triangle && weights[j]! >= 0 && dist < best) {
        at = j;
        best = dist;
      }
    }

    return at;
  }
}

const separateBias = (a: Body, b: Body): boolean =>
  (a.joints?.length ?? 0) > 0 ||
  (b.joints?.length ?? 0) > 0 ||
  (a.invMass * b.invMass > 0 && Math.max(a.invMass, b.invMass) > 32 * Math.min(a.invMass, b.invMass));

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
  private _friction = 0;
  private _static = 0;
  private _torsion = 0;
  private _resists = false;
  private _rolling = 0;
  private _roll?: Rolling;
  private _restitution = 0;
  private _beltT = 0;
  private _beltU = 0;

  public constructor(
    public a: Body,
    public b: Body,
    public x: Body | Child = a,
    public y: Body | Child = b,
  ) {
    this.sensor = x.sensor || y.sensor;
    this.mixMaterial();
  }

  public mixMaterial(): void {
    const a = this.a.material,
      b = this.b.material;
    this._friction = a.sliding(b);
    this._static = a.sticking(b);
    this._torsion = a.torsion(b, this._friction);
    this._resists = this._static > 0 || this._torsion > 0;
    this._rolling = a.rolling(b);
    this._restitution = a.bounce(b);
  }

  public modify(modifier: ContactModifier3D): void {
    const oldFriction = this._friction,
      oldStatic = this._static,
      oldSpin = this._torsion,
      oldBounce = this._restitution,
      oldRoll = this._rolling;
    const previousStep = this._previousStep;
    this._previousStep = 0;
    this.mixMaterial();
    const context = {
      bodyA: this.a.id,
      bodyB: this.b.id,
      colliderA: this.x.id,
      colliderB: this.y.id,
      normal: { x: this._next.x, y: this._next.y, z: this._next.z },
      pointCount: this._length,
      friction: this._friction,
      staticFriction: this._static,
      restitution: this._restitution,
      rollingResistance: this._rolling,
      torsionalFriction: this._torsion,
    };
    modifier(context);
    const friction = coefficient(context.friction);
    const sticking = coefficient(context.staticFriction);
    const torsion = coefficient(context.torsionalFriction);
    const rolling = coefficient(context.rollingResistance);
    const bounce = coefficient(context.restitution, 1);

    if (sticking < friction) {
      throw new RangeError('Static friction must cover sliding friction.');
    }

    this._friction = friction;
    this._static = sticking;
    this._torsion = torsion;
    this._rolling = rolling;
    this._restitution = bounce;
    this._resists = sticking > 0 || torsion > 0;

    if (friction === oldFriction && sticking === oldStatic && torsion === oldSpin && rolling === oldRoll && bounce === oldBounce) {
      this._previousStep = previousStep;
    }
  }

  public get driven(): boolean {
    return this._static > 0 && (this._beltT !== 0 || this._beltU !== 0);
  }

  private _prepareSurface(): void {
    const a = this.a.material,
      b = this.b.material;
    const dx = b.vx - a.vx,
      dy = b.vy - a.vy,
      dz = b.vz - a.vz;
    const t = this.t,
      u = this.u;
    this._beltT = dx * t.x + dy * t.y + dz * t.z;
    this._beltU = dx * u.x + dy * u.y + dz * u.z;

    if (this._rolling) {
      const roll = (this._roll ??= new Rolling());
      roll.prepare(this);
    }
  }

  /** Rebind a pooled transient speculative constraint with zero friction, restitution, or warm-start state. */
  public rebindSpeculative(a: Body, b: Body, x: Body | Child, y: Body | Child): void {
    this.a = a;
    this.b = b;
    this.x = x;
    this.y = y;
    this._friction = this._rolling = this._static = this._torsion = 0;
    this._resists = false;
    this._restitution = 0;
    this.count = 0;
    this.impact = false;
    this._t.impulse = 0;
    this._u.impulse = 0;
    this._spin.impulse = 0;
  }

  private readonly _next = new Vec();
  private readonly _t = new Row();
  private readonly _u = new Row();
  private readonly _spin = new Row();
  private readonly _r = new Vec();
  private readonly _s = new Vec();
  private readonly _ta = new Vec();
  private readonly _tb = new Vec();
  private readonly _ua = new Vec();
  private readonly _ub = new Vec();
  private _cross = -0;
  public impact = false;
  private _updated = false;
  private _separate = false;
  public readonly originA = new Vec();
  public readonly originB = new Vec();
  public readonly rotationA = new Rot();
  public readonly rotationB = new Rot();
  private _length = 0;
  private _previousStep = 0;
  private _nextId = 0;

  public invalidate(): void {
    this.count = 0;
    this.resizePatches(0);
  }

  public zeroImpulses(): void {
    for (let i = 0; i < this.count; i++) {
      this.points[i]!.normal.impulse = 0;
    }

    this._t.impulse = 0;
    this._u.impulse = 0;
    this._spin.impulse = 0;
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

    this._updated = false;
    this.originA.copy(this.a.centerOfMass);
    this.originB.copy(this.b.centerOfMass);
    this.rotationA.copy(this.a.rotation);
    this.rotationB.copy(this.b.rotation);
    this._next.copy(m.normal);
    this._length = m.count;

    for (let i = 0; i < m.count; i++) {
      const c = this.points[i]!;
      c.p.copy(m.points[i]!);
      c.referenceDepth = c.depth = m.depths[i]!;
      c.priorTriangle = c.triangle;
      c.triangle = m.triangles[i]!;
    }
  }

  public updateAnchors(scratch: ContactScratch): void {
    const { a, b, n } = this;
    // Both local arms started at the same world witness. Only their change
    // in relative displacement contributes to the reference penetration.
    const delta = scratch.axis.sub(b.centerOfMass, this.originB).add(scratch.tangent.sub(a.centerOfMass, this.originA), -1);
    delta.add(scratch.tangent.sub(this.originB, this.originA));

    for (let i = 0; i < this.count; i++) {
      const c = this.points[i]!;
      const ra = c.r.rotate(c.localA, a.rotation);
      const rb = c.s.rotate(c.localB, b.rotation);
      const gap = scratch.tangent.sub(rb, ra).add(delta);
      c.depth = c.referenceDepth - rowDot(n, gap);
      c.p.copy(a.centerOfMass).add(ra).add(gap, 0.5);
      c.priorTriangle = c.triangle;
    }

    this._updated = true;
  }

  private _arms(c: Contact, scratch: ContactScratch): void {
    c.r.sub(c.p, this.a.centerOfMass);
    c.s.sub(c.p, this.b.centerOfMass);

    if (!this._updated) {
      c.localA.rotate(c.r, scratch.inverseA);
      c.localB.rotate(c.s, scratch.inverseB);
    }
  }

  public prepare(h: number, threshold: number, scratch: ContactScratch): void {
    const { a, b, n, t, u } = this;
    scratch.modify?.(this);
    const { anchors, tangent, weights, axis } = scratch;
    tangent.copy(t).scale(this._t.impulse).add(u, this._u.impulse);
    scratch.inverseA.inverse(this.rotationA);
    scratch.inverseB.inverse(this.rotationB);
    const reuse = !this.impact && h === this._previousStep;
    const old = rowDot(n, this._next) > 0.98 ? this.count : 0;
    this._previousStep = h;

    for (let i = 0; i < old; i++) {
      const c = this.points[i]!;
      anchors[i]!.copy(c.r);

      scratch.ids[i] = c.id;
      scratch.triangles[i] = c.priorTriangle;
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

    const r = this._r.copy(zero),
      s = this._s.copy(zero);
    const omega = Math.min(2 * Math.PI * 60, Math.PI / h);
    const damping = 2 + h * omega;
    const gain = h * omega * damping;
    let matched = false;
    this.impact = false;
    this._separate = separateBias(a, b);

    for (let i = 0; i < this.count; i++) {
      const c = this.points[i]!;
      this._arms(c, scratch);
      r.add(c.r);
      s.add(c.s);
      c.normal.prepare(a, b, c.r, c.s, n, c.ja, c.jb);
      const approach = -c.normalSpeed(a, b, n);
      c.bounce = c.depth >= 0 && approach > threshold ? this._restitution * approach : 0;

      if (c.bounce) {
        this.impact = true;
      }

      const bias = (Math.max(0, c.depth - 0.001) * omega) / damping;
      c.bias = c.depth < 0 ? c.depth / h : Math.min(3, bias);
      c.split = 0;
      c.scale = bias > 0 && bias < 3 ? gain / (1 + gain) : 1;
      const at = scratch.match(c, old, limit);

      if (at >= 0) {
        c.id = scratch.ids[at]!;
        c.normal.impulse = reuse ? weights[at]! : 0;
        matched = true;
        weights[at] = -1;
      } else {
        c.id = ++this._nextId;
        c.normal.impulse = 0;
      }
    }

    this._prepareSurface();
    this._frictionRows(reuse && matched, tangent, axis);
  }

  private _frictionRows(reuse: boolean, tangent: Vec, axis: Vec): void {
    const { n, t, u, _r: r, _s: s } = this;
    const tx = this._t,
      ty = this._u,
      spin = this._spin;
    tx.impulse = reuse ? rowDot(tangent, t) : 0;
    ty.impulse = reuse ? rowDot(tangent, u) : 0;

    if (!reuse || this.count < 2) {
      spin.impulse = 0;
    }

    if (!this.count || !this._resists) {
      return;
    }

    r.scale(1 / this.count);
    s.scale(1 / this.count);
    this._frictionResponse();

    if (this.count > 1) {
      for (let i = 0; i < this.count; i++) {
        const c = this.points[i]!;
        axis.sub(c.r, r);
        c.radius = Math.sqrt(Math.max(0, rowDot(axis, axis) - rowDot(axis, n) ** 2));
      }
    } else {
      this.points[0]!.radius = 0;
    }
  }

  private _frictionResponse(): void {
    const { a, b, n, t, u, _r: r, _s: s } = this;
    const tx = this._t,
      ty = this._u,
      spin = this._spin;
    tx.prepare(a, b, r, s, t, this._ta, this._tb);
    ty.prepare(a, b, r, s, u, this._ua, this._ub);
    const off = rowDot(this._ta, ty.ia) + rowDot(this._tb, ty.ib);
    const factor = 1 - off * off * tx.mass * ty.mass;

    if (factor > 1e-10) {
      this._cross = (-off * tx.mass * ty.mass) / factor;
      tx.mass /= factor;
      ty.mass /= factor;
    } else {
      // Rank-one fallback along the better resolved tangent.
      this._cross = 0;

      if (tx.mass < ty.mass) {
        ty.mass = ty.impulse = 0;
      } else {
        tx.mass = tx.impulse = 0;
      }
    }

    if (this.count > 1) {
      a.inverseRow(spin.ia, n);
      b.inverseRow(spin.ib, n);
      const k = spin.ia.inverseMass + spin.ib.inverseMass;
      spin.mass = k > 0 ? 1 / k : 0;
    }
  }

  public converged(tolerance: number): boolean {
    const { a, b, n } = this;
    let loaded = false;

    for (let i = 0; i < this.count; i++) {
      const c = this.points[i]!,
        row = c.normal;
      const separate = this._separate && c.bias >= 0;
      const scale = separate || c.bounce ? 1 : c.scale;
      const target = c.bounce || (separate ? 0 : c.bias);
      // The soft fixed point is vn = target - (1/s - 1) lambda / mEff.
      const error = target - c.normalSpeed(a, b, n) - ((1 / scale - 1) * row.impulse) / row.mass;

      if (!(error <= tolerance && (row.impulse === 0 || error >= -tolerance))) {
        return false;
      }

      if (separate) {
        const speed = rowDot(b.push, n) - rowDot(a.push, n) + rowDot(b.turn, c.jb) - rowDot(a.turn, c.ja);
        const split = c.bias - speed - ((1 / c.scale - 1) * c.split) / row.mass;

        if (!(split <= tolerance && (c.split === 0 || split >= -tolerance))) {
          return false;
        }
      }

      loaded ||= row.impulse > 0;
    }

    if (loaded && this._rolling) {
      return false;
    }

    if (!loaded || !this._resists) {
      return true;
    }

    return this._sticking(tolerance);
  }

  private _sticking(tolerance: number): boolean {
    const { a, b, n } = this;
    // Sticking is sufficient. Keep the full budget for sliding and spinning patches.
    const vx =
      rowDot(b.linearVelocity, this.t) -
      rowDot(a.linearVelocity, this.t) +
      rowDot(b.angularVelocity, this._tb) -
      rowDot(a.angularVelocity, this._ta);
    const vy =
      rowDot(b.linearVelocity, this.u) -
      rowDot(a.linearVelocity, this.u) +
      rowDot(b.angularVelocity, this._ub) -
      rowDot(a.angularVelocity, this._ua);

    return (
      Math.abs(vx + this._beltT) <= tolerance &&
      Math.abs(vy + this._beltU) <= tolerance &&
      (this.count < 2 || Math.abs(rowDot(b.angularVelocity, n) - rowDot(a.angularVelocity, n)) <= tolerance)
    );
  }

  public relax(): void {
    // Freeze the contact Jacobian for this sweep. Rotating a rolling
    // sphere's material witness would introduce a fictitious slip.
    const { a, b, n } = this;

    if (a.rotatingInertia || b.rotatingInertia) {
      for (let i = 0; i < this.count; i++) {
        const c = this.points[i]!;
        c.normal.prepare(a, b, c.r, c.s, n, c.ja, c.jb);
      }

      if (this._rolling) {
        this._roll!.refresh(this);
      }

      if (this._resists && this.count) {
        this._frictionResponse();
      }
    }

    this.solve(false);
  }

  public warm(): void {
    const { a, b, n } = this;

    for (let i = 0; i < this.count; i++) {
      const row = this.points[i]!.normal;
      row.value = row.impulse;
      row.impulse = 0;
      row.apply(a, b, n);
    }

    const x = this._t,
      y = this._u,
      z = this._spin;
    x.value = x.impulse;
    y.value = y.impulse;
    z.value = z.impulse;
    x.impulse = y.impulse = z.impulse = 0;
    x.apply(a, b, this.t);
    y.apply(a, b, this.u);
    z.apply(a, b, zero);
  }

  private _solveSplit(c: Contact, row: Row, invA: number, invB: number): void {
    const { a, b, n } = this;
    const speed = rowDot(b.push, n) - rowDot(a.push, n) + rowDot(b.turn, c.jb) - rowDot(a.turn, c.ja);
    const next = Math.max(0, c.scale * (c.split + row.mass * (c.bias - speed)));
    const delta = next - c.split;
    c.split = next;

    if (!delta) {
      return;
    }

    if (invA) {
      const da = -invA * delta;
      a.push.x += n.x * da;
      a.push.y += n.y * da;
      a.push.z += n.z * da;
      a.turn.x -= row.ia.x * delta;
      a.turn.y -= row.ia.y * delta;
      a.turn.z -= row.ia.z * delta;
      a.split = true;
    }

    if (invB) {
      const db = invB * delta;
      b.push.x += n.x * db;
      b.push.y += n.y * db;
      b.push.z += n.z * db;
      b.turn.x += row.ib.x * delta;
      b.turn.y += row.ib.y * delta;
      b.turn.z += row.ib.z * delta;
      b.split = true;
    }
  }

  private _frictionScale(lengthSquared: number, load: number): number {
    const cap = this._static * load;

    return lengthSquared > cap * cap ? (this._friction * load) / Math.sqrt(lengthSquared) : 1;
  }

  public solve(biased: boolean): void {
    const { a, b, n } = this;
    const invA = a.invMass;
    const invB = b.invMass;
    const va = a.linearVelocity;
    const vb = b.linearVelocity;
    const wa = a.angularVelocity;
    const wb = b.angularVelocity;
    let vax = va.x,
      vay = va.y,
      vaz = va.z;
    let vbx = vb.x,
      vby = vb.y,
      vbz = vb.z;
    let wax = wa.x,
      way = wa.y,
      waz = wa.z;
    let wbx = wb.x,
      wby = wb.y,
      wbz = wb.z;
    const nx = n.x,
      ny = n.y,
      nz = n.z;
    const separatePair = biased && this._separate;
    const count = this.count;
    let load = 0,
      moment = 0;

    for (let i = 0; i < count; i++) {
      const c = this.points[i]!,
        row = c.normal;
      const separate = separatePair && c.bias >= 0;
      let target = c.bounce;

      if (separate) {
        this._solveSplit(c, row, invA, invB);
      } else if (!target && (biased || c.bias < 0)) {
        target = c.bias;
      }

      const ja = c.ja,
        jb = c.jb;
      const vn =
        (vbx - vax) * nx +
        (vby - vay) * ny +
        (vbz - vaz) * nz +
        (wbx * jb.x + wby * jb.y + wbz * jb.z) -
        (wax * ja.x + way * ja.y + waz * ja.z);
      const scale = biased && !separate && !c.bounce ? c.scale : 1;
      const next = Math.max(0, scale * (row.impulse + row.mass * (target - vn)));
      const delta = next - row.impulse;
      row.impulse = next;

      if (delta !== 0) {
        const da = invA * delta;
        const db = invB * delta;
        vax -= nx * da;
        vay -= ny * da;
        vaz -= nz * da;
        wax -= row.ia.x * delta;
        way -= row.ia.y * delta;
        waz -= row.ia.z * delta;
        vbx += nx * db;
        vby += ny * db;
        vbz += nz * db;
        wbx += row.ib.x * delta;
        wby += row.ib.y * delta;
        wbz += row.ib.z * delta;
      }

      if (c.depth >= 0) {
        load += next;
        moment += next * c.radius;
      }
    }

    if (this._resists) {
      const tx = this._t,
        ty = this._u;
      const t = this.t,
        u = this.u;
      const ta = this._ta,
        tb = this._tb,
        ua = this._ua,
        ub = this._ub;
      const dvx = vbx - vax,
        dvy = vby - vay,
        dvz = vbz - vaz;
      const vx =
        dvx * t.x + dvy * t.y + dvz * t.z + (wbx * tb.x + wby * tb.y + wbz * tb.z) - (wax * ta.x + way * ta.y + waz * ta.z) + this._beltT;
      const vy =
        dvx * u.x + dvy * u.y + dvz * u.z + (wbx * ub.x + wby * ub.y + wbz * ub.z) - (wax * ua.x + way * ua.y + waz * ua.z) + this._beltU;
      const x = tx.impulse - tx.mass * vx - this._cross * vy;
      const y = ty.impulse - ty.mass * vy - this._cross * vx;
      const scale = this._frictionScale(x * x + y * y, load);
      const dx = x * scale - tx.impulse;
      const dy = y * scale - ty.impulse;
      tx.impulse += dx;
      ty.impulse += dy;

      if (dx !== 0 || dy !== 0) {
        const fx = t.x * dx + u.x * dy;
        const fy = t.y * dx + u.y * dy;
        const fz = t.z * dx + u.z * dy;
        vax -= invA * fx;
        vay -= invA * fy;
        vaz -= invA * fz;
        wax -= tx.ia.x * dx + ty.ia.x * dy;
        way -= tx.ia.y * dx + ty.ia.y * dy;
        waz -= tx.ia.z * dx + ty.ia.z * dy;
        vbx += invB * fx;
        vby += invB * fy;
        vbz += invB * fz;
        wbx += tx.ib.x * dx + ty.ib.x * dy;
        wby += tx.ib.y * dx + ty.ib.y * dy;
        wbz += tx.ib.z * dx + ty.ib.z * dy;
      }

      if (count > 1) {
        // Sum the individual Coulomb torques. A point contact has no area.
        const spin = this._spin;
        const ds =
          clamp(spin.impulse - spin.mass * ((wbx - wax) * nx + (wby - way) * ny + (wbz - waz) * nz), this._torsion * moment) - spin.impulse;
        spin.impulse += ds;
        wax -= spin.ia.x * ds;
        way -= spin.ia.y * ds;
        waz -= spin.ia.z * ds;
        wbx += spin.ib.x * ds;
        wby += spin.ib.y * ds;
        wbz += spin.ib.z * ds;
      }
    }

    if (invA) {
      va.x = vax;
      va.y = vay;
      va.z = vaz;
      wa.x = wax;
      wa.y = way;
      wa.z = waz;
    }

    if (invB) {
      vb.x = vbx;
      vb.y = vby;
      vb.z = vbz;
      wb.x = wbx;
      wb.y = wby;
      wb.z = wbz;
    }

    if (this._rolling) {
      this._roll!.solve(this, this._rolling * load);
    }
  }
}

class Rolling {
  private readonly _x = new Row();
  private readonly _y = new Row();
  private _mass = 0;

  public prepare(p: Pair): void {
    this._x.impulse = this._y.impulse = 0;
    this.refresh(p);
  }

  public refresh(p: Pair): void {
    const x = this._x,
      y = this._y;
    p.a.inverseRow(x.ia, p.t);
    p.b.inverseRow(x.ib, p.t);
    p.a.inverseRow(y.ia, p.u);
    p.b.inverseRow(y.ib, p.u);
    // The largest eigenvalue bounds the angular response for a projected gradient step.
    const xx = x.ia.inverseMass + x.ib.inverseMass,
      yy = y.ia.inverseMass + y.ib.inverseMass;
    const xy = rowDot(p.t, y.ia) + rowDot(p.t, y.ib);
    const bound = 0.5 * (xx + yy + Math.hypot(xx - yy, 2 * xy));
    this._mass = bound > 0 ? 1 / bound : 0;
  }

  public solve(p: Pair, cap: number): void {
    const a = p.a.angularVelocity,
      b = p.b.angularVelocity;
    const x = this._x.impulse - this._mass * (rowDot(b, p.t) - rowDot(a, p.t));
    const y = this._y.impulse - this._mass * (rowDot(b, p.u) - rowDot(a, p.u));
    const norm = Math.hypot(x, y);
    const scale = norm > cap ? cap / norm : 1;
    this._x.value = x * scale;
    this._y.value = y * scale;
    this._x.apply(p.a, p.b, zero);
    this._y.apply(p.a, p.b, zero);
  }
}
