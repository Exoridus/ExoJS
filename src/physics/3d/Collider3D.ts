import type { QuaternionLike } from '#math/Quaternion';
import type { Vector3Like } from '#math/Vector3';

import type { Body } from './Body';
import { type Aabb3D, Hull, type Shape3D, shapeCopy } from './geometry';
import { Inertia } from './Inertia';
import { dot, identity, Rot, scalar, validate, Vec, zero } from './math';
import type { Pair } from './Pair';
import type { PhysicsBody3D } from './PhysicsBody3D';

/** Collider in the body's authoring frame. Children inherit filter defaults from the primary collider. */
export interface ColliderOptions3D {
  shape: Shape3D;
  offset?: Vector3Like;
  localRotation?: QuaternionLike;
  /** Mass in kilograms. Defaults to one, except added sensors default to zero. Primary mass must be positive. */
  mass?: number;
  layer?: number;
  mask?: number;
  /** Identical nonzero groups override both masks. Positive allows and negative denies. */
  group?: number;
  sensor?: boolean;
}

/** Construct with `new Collider3D({ shape })` and attach to one body. Body and world-space views require attachment. The primary collider lives as long as its body. */
export interface Collider3D {
  readonly attached: boolean;
  readonly body: PhysicsBody3D;
  readonly id: number;
  readonly shape: Shape3D;
  readonly colliderPosition: Vector3Like;
  readonly colliderRotation: QuaternionLike;
  readonly bounds: Aabb3D;
  readonly sensor: boolean;
  readonly layer: number;
  readonly mask: number;
  readonly group: number;
  /** Update only the specified fields. Active pairs are reconsidered on the next step. */
  setFilter(filter: Pick<ColliderOptions3D, 'layer' | 'mask' | 'group'>): void;
  readonly destroyed: boolean;
  /** Remove an added child. The primary collider can only be removed by destroying the body. */
  destroy(): void;
}

export const bits = (n: number): number => {
  if (!Number.isInteger(n)) {
    throw new RangeError('Expected a 32-bit mask.');
  }

  return scalar(n, -2147483648, 4294967295) >>> 0;
};

export const signedGroup = (n: number): number => {
  if (!Number.isInteger(n)) {
    throw new RangeError('Expected a signed 32-bit group.');
  }

  return scalar(n, -2147483648, 2147483647);
};

export class Child extends Hull {
  public readonly offset;
  public readonly localRotation;
  public readonly shape;
  public readonly mass;
  public layer;
  public mask;
  public group;
  public readonly sensor;
  public readonly links = new Map<Body | Child, Pair>();
  public destroyed = false;

  public constructor(
    public readonly body: Body,
    public id: number,
    public readonly collider: ColliderHandle,
    o: ColliderOptions3D,
  ) {
    super();
    this.shape = shapeCopy(o.shape);
    this.configure(this.shape);

    if (this.surface) {
      throw new TypeError('Create a dedicated static body for a surface.');
    }

    this.offset = new Vec().copy(validate(o.offset ?? zero));
    this.localRotation = new Rot().read(o.localRotation ?? identity);
    this.layer = bits(o.layer ?? body.layer);
    this.mask = bits(o.mask ?? body.mask);
    this.group = signedGroup(o.group ?? body.group);
    this.sensor = o.sensor ?? false;
    this.mass = scalar(o.mass ?? (this.sensor ? 0 : 1), 0, 1e9);
  }

  public destroy(): void {
    if (!this.destroyed) {
      this.body.removeChild(this);
    }
  }

  public refresh(): void {
    const b = this.body;
    this.update(
      this.colliderPosition.rotate(this.offset, b.rotation).add(b.position),
      this.colliderRotation.mul(b.rotation, this.localRotation),
    );
  }
}

export class ColliderHandle implements Collider3D {
  public readonly options;
  public readonly shape;
  private _body?: Body;
  public child?: Child;

  public constructor(options: ColliderOptions3D) {
    this.shape = shapeCopy(options.shape);
    this.options = {
      shape: this.shape,
      ...(options.offset && { offset: new Vec().copy(validate(options.offset)) }),
      ...(options.localRotation && { localRotation: new Rot().read(options.localRotation) }),
      ...(options.mass !== undefined && { mass: scalar(options.mass, 0, 1e9) }),
      ...(options.layer !== undefined && { layer: bits(options.layer) }),
      ...(options.mask !== undefined && { mask: bits(options.mask) }),
      ...(options.group !== undefined && { group: signedGroup(options.group) }),
      ...(options.sensor !== undefined && { sensor: options.sensor }),
    };
  }

  public get attached(): boolean {
    return !!this._body;
  }

  public attach(body: Body, child?: Child): void {
    if (this.attached) {
      throw new Error('Collider already belongs to a body.');
    }

    this._body = body;

    if (child) {
      this.child = child;
    }
  }

  public get body(): Body {
    if (!this._body) {
      throw new Error('Collider has no body.');
    }

    return this._body;
  }

  public get id(): number {
    return this.child?.id ?? this._body?.id ?? 0;
  }

  public get bounds(): Aabb3D {
    return this.child?.bounds ?? this.body.primaryBounds;
  }

  public get colliderPosition(): Vector3Like {
    return (this.child ?? this.body).colliderPosition;
  }

  public get colliderRotation(): QuaternionLike {
    return (this.child ?? this.body).colliderRotation;
  }

  public get layer(): number {
    return this.child?.layer ?? this._body?.layer ?? bits(this.options.layer ?? 1);
  }

  public get mask(): number {
    return this.child?.mask ?? this._body?.mask ?? bits(this.options.mask ?? 0xffffffff);
  }

  public get group(): number {
    return this.child?.group ?? this._body?.group ?? this.options.group ?? 0;
  }

  public setFilter(filter: Pick<ColliderOptions3D, 'layer' | 'mask' | 'group'>): void {
    if (this.destroyed) {
      throw new Error('Collider is destroyed.');
    }

    const layer = filter.layer === undefined ? undefined : bits(filter.layer);
    const mask = filter.mask === undefined ? undefined : bits(filter.mask);
    const group = filter.group === undefined ? undefined : signedGroup(filter.group);
    const target = this.child ?? this._body ?? this.options;

    if (
      (layer === undefined || layer === target.layer) &&
      (mask === undefined || mask === target.mask) &&
      (group === undefined || group === target.group)
    ) {
      return;
    }

    this._body?.invalidateContacts();

    if (layer !== undefined) {
      target.layer = layer;
    }

    if (mask !== undefined) {
      target.mask = mask;
    }

    if (group !== undefined) {
      target.group = group;
    }
  }

  public get sensor(): boolean {
    return this.options.sensor ?? false;
  }

  public get destroyed(): boolean {
    return this.child?.destroyed ?? this._body?.destroyed ?? false;
  }

  public destroy(): void {
    if (this.child) {
      this.child.destroy();
    } else if (!this.body.destroyed) {
      throw new Error('Cannot remove the primary collider.');
    }
  }
}

export const Collider3D: new (options: ColliderOptions3D) => Collider3D = ColliderHandle;

export class Compound {
  public readonly center = new Vec();
  public readonly offset = new Vec();
  public readonly primaryBounds = { min: new Vec(), max: new Vec() };
  public readonly axes = [new Vec(), new Vec(), new Vec()] as const;
  public readonly inertia;
  public readonly rotation;
  public readonly mass;
  public readonly colliders;
  public readonly reach;

  public constructor(
    b: Body,
    public readonly children: readonly Child[],
  ) {
    this.colliders = Object.freeze([b.collider, ...children.map(child => child.collider)]);
    const parts = [b, ...children];
    const center = this.offset;
    let total = 0;

    for (const p of parts) {
      const m = p === b ? b.primaryMass : p.mass;
      center.add(p.offset, m);
      total += m;
    }

    this.mass = scalar(total, 1e-9, 1e9);
    center.scale(1 / total);
    const tensor = new Inertia();
    let reach = 0;

    for (const p of parts) {
      const d = new Vec().sub(p.offset, center);
      const mass = p === b ? b.primaryMass : p.mass;
      const q = p.convex ? new Rot().mul(p.localRotation, p.convex.principalRotation) : p.localRotation;
      tensor.add(moments(p.shape, mass), q);
      tensor.translate(d, mass);
      reach = Math.max(reach, Math.sqrt(dot(d, d)) + (p === b ? b.primaryReach : p.reach));
    }

    const result = tensor.principal();
    this.inertia = result.inertia;
    this.rotation = result.principalRotation;
    this.reach = reach;
  }

  public update(b: Body): void {
    const { min, max } = b.bounds;
    this.primaryBounds.min.copy(min);
    this.primaryBounds.max.copy(max);
    this.center.rotate(this.offset, b.rotation).add(b.position);

    for (const c of this.children) {
      c.refresh();
      const l = c.bounds.min,
        h = c.bounds.max;
      min.set(Math.min(l.x, min.x), Math.min(l.y, min.y), Math.min(l.z, min.z));
      max.set(Math.max(h.x, max.x), Math.max(h.y, max.y), Math.max(h.z, max.z));
    }
  }
}

export const moments = (s: Shape3D, m: number): Vec => {
  if (!('radius' in s) && s.type !== 'box' && s.type !== 'convex') {
    return new Vec();
  }

  if (s.type === 'convex') {
    return new Vec().copy(s.inertia).scale(m);
  }

  if (s.type === 'box') {
    const { x, y, z } = s.halfExtents;

    return new Vec(y * y + z * z, x * x + z * z, x * x + y * y).scale(m / 3);
  }

  // Integrate each hemisphere around the cylinder midpoint. Its centroid
  // lies 3r/8 beyond the end, giving a 2h * 3r/8 cross term.
  const h = s.type === 'capsule' ? s.halfHeight : 0,
    r = s.radius;

  if (h === 0) {
    // Different product groupings can misclassify an exact sphere as axisymmetric.
    const moment = 0.4 * m * r * r;

    return new Vec(moment, moment, moment);
  }

  const caps = (m * (2 * r)) / (3 * h + 2 * r),
    cylinder = m - caps;
  const side = cylinder * ((h * h) / 3 + (r * r) / 4) + caps * (0.4 * r * r + h * h + 0.75 * h * r);

  return new Vec(side, (0.5 * cylinder + 0.4 * caps) * r * r, side);
};
