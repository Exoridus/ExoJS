import type { Node3D } from '@codexo/exojs/spatial';

import { dot, identity, Rot, scalar, Vec } from './math';
import type { PhysicsBody3D } from './PhysicsBody3D';

/**
 * Borrowed rigid presentation. Bind a unit-scale node and size the geometry
 * of its children independently. Reparenting is resolved on the next sync.
 */
export class PhysicsBinding3D {
  private readonly _parent = new Rot();
  private readonly _rotation = new Rot();
  private readonly _point = new Vec();
  private readonly _translation = new Vec();
  private _destroyed = false;

  public constructor(
    public readonly body: PhysicsBody3D,
    public readonly node: Node3D,
  ) {}

  public get destroyed(): boolean {
    return this._destroyed;
  }

  public destroy(): void {
    this._destroyed = true;
  }

  /** Interpolate the last two fixed poses on the shortest quaternion arc. */
  public sync(alpha = 1): this {
    scalar(alpha, 0, 1);
    this._readParent();
    const b = this.body,
      p = this._point,
      q = this._rotation;
    const a = b.previousRotation,
      r = b.rotation;
    const cos = dot(a, r) + a.w * r.w;
    const angle = Math.acos(Math.min(1, Math.abs(cos)));
    const left = angle < 1e-6 ? 1 - alpha : Math.sin((1 - alpha) * angle) / Math.sin(angle);
    const right = (cos < 0 ? -1 : 1) * (angle < 1e-6 ? alpha : Math.sin(alpha * angle) / Math.sin(angle));

    if (a.x === r.x && a.y === r.y && a.z === r.z && a.w === r.w) {
      q.copy(r);
    } else {
      q.set(a.x * left + r.x * right, a.y * left + r.y * right, a.z * left + r.z * right, a.w * left + r.w * right);
    }

    const inv = this._parent.inverse(this._parent);
    q.mul(inv, q).read(q);
    p.sub(b.position, b.previousPosition).scale(alpha).add(b.previousPosition).add(this._translation, -1).rotate(p, inv);

    if (this.node.position.x !== p.x || this.node.position.y !== p.y || this.node.position.z !== p.z) {
      this.node.position.copy(p);
    }

    const current = this.node.rotation;

    if (current.x !== q.x || current.y !== q.y || current.z !== q.z || current.w !== q.w) {
      current.copy(q);
    }

    return this;
  }

  /** Submit the node's world pose as a kinematic target or explicitly relocate a static body. */
  public syncToPhysics(): this {
    this._readParent();

    if (this.body.type === 'dynamic') {
      throw new Error('Use teleport to relocate a dynamic body.');
    }

    const p = this._point.rotate(this.node.position, this._parent).add(this._translation);
    const q = this._rotation.read(this.node.rotation);
    q.mul(this._parent, q);

    if (this.body.type === 'static') {
      this.body.teleport(p, q);
    } else {
      this.body.setTarget(p, q);
    }

    return this;
  }

  private _readParent(): void {
    if (this.destroyed || this.node.destroyed || this.body.destroyed) {
      throw new Error('Physics binding needs live participants.');
    }

    const origin = this.node.transform.origin;

    if (origin.x || origin.y || origin.z) {
      throw new RangeError('Bind a node with zero origin.');
    }

    this._parent.copy(identity);

    for (let n: Node3D | null = this.node; n; n = n.parent) {
      if (n.scale.x !== 1 || n.scale.y !== 1 || n.scale.z !== 1) {
        throw new RangeError('Physics binding requires rigid unit-scale ancestry.');
      }

      if (n !== this.node) {
        this._parent.mul(this._rotation.read(n.rotation), this._parent);
      }
    }

    const m = this.node.parent?.getWorldMatrix().elements;
    this._translation.set(m?.[12] ?? 0, m?.[13] ?? 0, m?.[14] ?? 0);
  }
}
