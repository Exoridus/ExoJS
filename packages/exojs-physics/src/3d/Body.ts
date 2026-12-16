import type { QuaternionLike as Q, Vector3Like as V } from '@codexo/exojs/spatial';

import { bits, Child, type ColliderOptions3D, Compound, moments, type PhysicsCollider3D, primary } from './Collider3D';
import { Hull, shapeCopy } from './geometry';
import type { Joint } from './Joint3D';
import { dot, identity, Rot, scalar, validate, Vec, zero } from './math';
import type { Pair } from './Pair';
import type { BodyOptions3D, PhysicsBody3D } from './PhysicsBody3D';

export interface Owner {
  nextCollider(): number;
  detach(child: Child): void;
  change(body: Body, kind: 'wake' | 'move' | 'teleport' | 'disable' | 'enable' | 'remove'): void;
}

const mode = (o: BodyOptions3D): 'static' | 'discrete' => {
  const value = o.ccd ?? 'discrete';

  if (
    !['static', 'discrete'].includes(value) ||
    (value === 'static' && ((o.type ?? 'dynamic') !== 'dynamic' || o.sensor === true || o.shape.type !== 'sphere'))
  ) {
    throw new TypeError('Static CCD requires a single dynamic solid sphere.');
  }

  return value;
};

export class AngularResponse extends Vec {
  public inverseMass = -0;
}

export class Body extends Hull implements PhysicsBody3D {
  public joints?: Set<Joint>;
  public readonly shape;
  public readonly type;
  public mass: number;
  public readonly primaryMass;
  public readonly primaryReach;
  public compound: Compound | null = null;
  private _primary?: PhysicsCollider3D;
  private _single?: readonly PhysicsCollider3D[];

  public get collider(): PhysicsCollider3D {
    return (this._primary ??= primary(this));
  }

  public get colliders(): readonly PhysicsCollider3D[] {
    return this.compound?.colliders ?? (this._single ??= Object.freeze([this.collider]));
  }

  public get primaryBounds(): Hull['bounds'] {
    return this.compound?.primaryBounds ?? this.bounds;
  }

  public get centerOfMass(): Vec {
    return this.compound?.center ?? this.colliderPosition;
  }

  public addCollider(options: ColliderOptions3D): Child {
    const owner = this._live();

    if (this.ccd === 'static') {
      throw new TypeError('Continuous spheres must remain single colliders.');
    }

    if (this.surface) {
      throw new TypeError('A surface must be the only collider of its body.');
    }

    const child = new Child(this, owner.nextCollider(), options);
    this._edit(new Compound(this, [...(this.compound?.children ?? []), child]));

    return child;
  }

  public removeChild(child: Child): void {
    const owner = this._live();
    const left = this.compound!.children.filter(c => c !== child);
    this._edit(left.length > 0 ? new Compound(this, left) : null);
    owner.detach(child);
    child.destroyed = true;
  }

  private _edit(parts: Compound | null): void {
    const owner = this._live();
    owner.change(this, 'wake');
    const delta = new Vec().copy(this.centerOfMass);
    this.compound = parts;
    this.reach = parts?.reach ?? this.primaryReach;

    if (this.invMass) {
      this.mass = parts?.mass ?? this.primaryMass;
      this.invMass = 1 / this.mass;
      this.inertia.copy(parts?.inertia ?? moments(this.shape, this.mass));
      this._updateInverseMoments();
    }

    this.refresh();
    delta.sub(this.centerOfMass, delta);
    this.linearVelocity.add(this._scratch.cross(this.angularVelocity, delta));
    this.torque.add(this._scratch.cross(this.force, delta));
    owner.change(this, 'move');
  }

  public readonly inertia;
  public invMass: number;
  public readonly friction;
  public readonly restitution;
  public readonly layer;
  public readonly mask;
  public readonly sensor;
  public readonly allowSleep;
  public readonly ccd;
  public readonly gravityScale;
  public readonly linearDamping;
  public readonly angularDamping;
  public readonly position = new Vec();
  public readonly rotation = new Rot();
  public readonly previousPosition = new Vec();
  public readonly previousRotation = new Rot();
  public readonly linearVelocity = new Vec();
  public readonly angularVelocity = new Vec();
  public readonly push = new Vec();
  public readonly turn = new Vec();
  public readonly force = new Vec();
  public readonly torque = new Vec();
  public readonly links = new Map<Body | Pair, Pair>();
  public readonly offset = new Vec();
  public readonly localRotation = new Rot();
  public readonly target = new Vec();
  public readonly targetRotation = new Rot();
  public targetPending = false;
  public active = true;
  public sleeping = false;
  public destroyed = false;
  public quiet = 0;
  public proxy = -1;
  public slot = -1;
  public index = -1;
  public dirty = -1;
  public stamp = 0;
  public island: Body = this;
  public rank = 0;
  public ready = false;
  public supported = false;
  public split = false;
  private readonly _scratch = new Vec();
  private readonly _q = new Rot();
  private readonly _inverseMoments = new Vec();
  private _isotropic = false;
  private readonly _hasOffset;

  public constructor(
    private _owner: Owner | null,
    public readonly id: number,
    o: BodyOptions3D,
  ) {
    super();
    this.type = o.type ?? 'dynamic';

    if (!['dynamic', 'static', 'kinematic'].includes(this.type)) {
      throw new TypeError('Unknown body type.');
    }

    this.shape = shapeCopy(o.shape);
    this.configure(this.shape);

    if (this.surface && this.type !== 'static') {
      throw new TypeError('Mesh and heightfield colliders must be static.');
    }

    const m = scalar(o.mass ?? 1, 1e-9, 1e9);
    this.mass = this.type === 'dynamic' ? m : Infinity;
    this.invMass = 1 / this.mass;
    this.primaryMass = m;
    this.primaryReach = this.reach;
    this.inertia = moments(this.shape, m);
    this._updateInverseMoments();
    this.layer = bits(o.layer ?? 1);
    this.mask = bits(o.mask ?? 0xffffffff);
    this.sensor = o.sensor ?? false;
    this.ccd = mode(o);
    this.allowSleep = o.allowSleep ?? true;
    this.friction = scalar(o.friction ?? 0.5, 0, 1e4);
    this.restitution = scalar(o.restitution ?? 0, 0, 1);
    this.gravityScale = scalar(o.gravityScale ?? 1, -1e6, 1e6);
    this.linearDamping = scalar(o.linearDamping ?? 0, 0);
    this.angularDamping = scalar(o.angularDamping ?? 0, 0);
    this.offset.copy(validate(o.offset ?? zero));
    this._hasOffset = !!(this.offset.x || this.offset.y || this.offset.z);
    this._initialize(o);
  }

  private _initialize(o: BodyOptions3D): void {
    this.localRotation.read(o.localRotation ?? identity);
    this.position.copy(validate(o.position ?? zero));
    this.rotation.read(o.rotation ?? identity);
    this.linearVelocity.copy(validate(o.linearVelocity ?? zero));
    this.angularVelocity.copy(validate(o.angularVelocity ?? zero));

    if (this.type === 'static' && this.moving()) {
      throw new RangeError('Static body cannot move by velocity.');
    }

    this.snapshot();
    this.refresh();
  }

  public moving(): boolean {
    return dot(this.linearVelocity, this.linearVelocity) + dot(this.angularVelocity, this.angularVelocity) > 0;
  }

  public snapshot(): void {
    this.previousPosition.copy(this.position);
    this.previousRotation.copy(this.rotation);
  }

  public refresh(): void {
    const position = this._hasOffset ? this._scratch.rotate(this.offset, this.rotation).add(this.position) : this.position;
    this.update(position, this._q.mul(this.rotation, this.localRotation));

    this.compound?.update(this);

    if (!this.invMass) {
      return;
    }

    const [a, b, c] = this.compound?.axes ?? this.axes;

    if (this.compound || this.convex) {
      const rot = this.compound
        ? this._q.mul(this.rotation, this.compound.rotation)
        : this._q.mul(this.colliderRotation, this.convex!.principalRotation);
      a.set(1, 0, 0).rotate(a, rot);
      b.set(0, 1, 0).rotate(b, rot);
      c.set(0, 0, 1).rotate(c, rot);
    }
  }

  private _updateInverseMoments(): void {
    if (this.invMass) {
      const i = this.inertia;
      const x = 1 / i.x,
        y = 1 / i.y,
        z = 1 / i.z;
      this._inverseMoments.set(x, y, z);
      this._isotropic = x === y && y === z;
    } else {
      this._isotropic = false;
    }
  }

  public inverse(out: Vec, v: V): Vec {
    if (!this.invMass) {
      return out.copy(zero);
    }

    const d = this._inverseMoments;

    if (this._isotropic) {
      const k = d.x;

      return out.set(v.x * k, v.y * k, v.z * k);
    }

    const axes = this.compound?.axes ?? this.axes;
    const a = axes[0],
      b = axes[1],
      c = axes[2];
    const x = a.x * v.x + a.y * v.y + a.z * v.z,
      y = b.x * v.x + b.y * v.y + b.z * v.z,
      z = c.x * v.x + c.y * v.y + c.z * v.z;
    const ix = x * d.x,
      iy = y * d.y,
      iz = z * d.z;

    return out.set(a.x * ix + b.x * iy + c.x * iz, a.y * ix + b.y * iy + c.y * iz, a.z * ix + b.z * iy + c.z * iz);
  }

  // Compute (R^T v)^T D (R^T v) before rotation back can cancel small components.
  // Dedicated monomorphic entry point avoids polymorphic dispatch and boxing in hot row preparation.
  public inverseRow(out: AngularResponse, v: V): void {
    if (!this.invMass) {
      out.inverseMass = 0;
      out.copy(zero);

      return;
    }

    const d = this._inverseMoments;

    if (this._isotropic) {
      const k = d.x;
      const vx = v.x,
        vy = v.y,
        vz = v.z;
      out.inverseMass = k * (vx * vx + vy * vy + vz * vz);
      out.set(vx * k, vy * k, vz * k);

      return;
    }

    const axes = this.compound?.axes ?? this.axes;
    const a = axes[0],
      b = axes[1],
      c = axes[2];
    const x = a.x * v.x + a.y * v.y + a.z * v.z,
      y = b.x * v.x + b.y * v.y + b.z * v.z,
      z = c.x * v.x + c.y * v.y + c.z * v.z;
    const ix = x * d.x,
      iy = y * d.y,
      iz = z * d.z;
    out.inverseMass = x * ix + y * iy + z * iz;
    out.set(a.x * ix + b.x * iy + c.x * iz, a.y * ix + b.y * iy + c.y * iz, a.z * ix + b.z * iy + c.z * iz);
  }

  public begin(dt: number): void {
    this.snapshot();

    if (!this.targetPending) {
      return;
    }

    this.linearVelocity
      .rotate(this.compound?.offset ?? this.offset, this.targetRotation)
      .add(this.target)
      .add(this.centerOfMass, -1)
      .scale(1 / dt);
    const r = this._q.inverse(this.rotation);
    r.mul(this.targetRotation, r);
    const l = Math.sqrt(dot(r, r));
    this.angularVelocity.copy(r).scale(l > 0 ? (2 * Math.atan2(l, Math.abs(r.w)) * (r.w < 0 ? -1 : 1)) / (l * dt) : 0);
  }

  public accelerate(g: V, h: number): void {
    if (!this.invMass) {
      return;
    }

    this.linearVelocity
      .add(g, h * this.gravityScale)
      .add(this.force, h * this.invMass)
      .scale(1 / (1 + h * this.linearDamping));
    this.angularVelocity.add(this.inverse(this._scratch, this.torque), h).scale(1 / (1 + h * this.angularDamping));
  }

  public integrate(h: number, last: boolean): void {
    if (last && this.targetPending) {
      this.position.copy(this.target);
      this.rotation.copy(this.targetRotation);
      this.targetPending = false;
      this.linearVelocity.copy(zero);
      this.angularVelocity.copy(zero);
    } else if (
      !this.angularVelocity.x &&
      !this.angularVelocity.y &&
      !this.angularVelocity.z &&
      !this.turn.x &&
      !this.turn.y &&
      !this.turn.z
    ) {
      // Translation leaves the world principal and support axes unchanged.
      const d = this._scratch.copy(this.linearVelocity).add(this.push).scale(h);
      this.position.add(d);

      if (this._hasOffset) {
        this.colliderPosition.rotate(this.offset, this.rotation).add(this.position);
      } else {
        this.colliderPosition.copy(this.position);
      }

      this.updateBounds();
      this.compound?.update(this);
      this.push.copy(zero);
      this.split = false;

      return;
    } else {
      this.rotation.integrate(this._scratch.copy(this.angularVelocity).add(this.turn), h);
      this.position.copy(this.centerOfMass).add(this.linearVelocity, h).add(this.push, h);

      if (this.compound) {
        this.position.add(this._scratch.rotate(this.compound.offset, this.rotation), -1);
      } else if (this._hasOffset) {
        this.position.add(this._scratch.rotate(this.offset, this.rotation), -1);
      }
    }

    this.push.copy(zero);
    this.turn.copy(zero);
    this.split = false;
    this.refresh();
  }

  public setVelocity(linear: V, angular: V = this.angularVelocity): void {
    if (this.type === 'static') {
      throw new Error('Static body has no velocity.');
    }

    validate(linear);
    validate(angular);
    this.wake();
    this.targetPending = false;
    this._scratch.copy(angular);
    this.linearVelocity.copy(linear);
    this.angularVelocity.copy(this._scratch);
  }

  public teleport(p: V, q: Q = this.rotation): void {
    validate(p);
    this._q.read(q);
    const owner = this._live();

    if (this.type === 'static' && this._samePose(p)) {
      return;
    }

    owner.change(this, 'wake');
    this.targetPending = false;
    this.position.copy(p);
    this.rotation.copy(this._q);
    this.snapshot();
    this.refresh();
    owner.change(this, 'teleport');
  }

  public setTarget(p: V, q: Q = this.rotation): void {
    if (this.type !== 'kinematic') {
      throw new Error('Targets require a kinematic body.');
    }

    validate(p);
    this._q.read(q);
    this._live();

    if (!this.targetPending && !this.moving() && this._samePose(p)) {
      return;
    }

    this.wake();
    this.target.copy(p);
    this.targetRotation.copy(this._q);
    this.targetPending = true;
  }

  public applyImpulse(v: V, p?: V): void {
    this._apply(v, p, true);
  }

  public applyForce(v: V, p?: V): void {
    this._apply(v, p, false);
  }

  public applyAngularImpulse(v: V): void {
    this._dynamic(v);
    this.angularVelocity.add(this.inverse(this._scratch, v));
  }

  public applyTorque(v: V): void {
    this._dynamic(v);
    this.torque.add(v);
  }

  public wake(): void {
    this._live().change(this, 'wake');
  }

  public setActive(active: boolean): void {
    const w = this._live();

    if (this.active !== active) {
      w.change(this, active ? 'enable' : 'disable');
    }
  }

  public destroy(): void {
    if (this._owner) {
      this._owner.change(this, 'remove');
      this._owner = null;
    }
  }

  private _samePose(p: V): boolean {
    const a = this.rotation,
      b = this._q;

    return (
      p.x === this.position.x &&
      p.y === this.position.y &&
      p.z === this.position.z &&
      a.x === b.x &&
      a.y === b.y &&
      a.z === b.z &&
      a.w === b.w
    );
  }

  private _live(): Owner {
    if (!this._owner) {
      throw new Error('Destroyed physics body.');
    }

    return this._owner;
  }

  private _dynamic(v: V): void {
    validate(v);

    if (!this.invMass || !this.active) {
      throw new Error('Expected an active dynamic body.');
    }

    this.wake();
  }

  private _apply(v: V, p: V | undefined, instant: boolean): void {
    if (p) {
      validate(p);
    }

    this._dynamic(v);
    const t = this._scratch;

    if (p) {
      t.sub(p, this.centerOfMass).cross(t, v);
    }

    if (instant) {
      this.linearVelocity.add(v, this.invMass);

      if (p) {
        this.angularVelocity.add(this.inverse(t, t));
      }
    } else {
      this.force.add(v);

      if (p) {
        this.torque.add(t);
      }
    }
  }
}
