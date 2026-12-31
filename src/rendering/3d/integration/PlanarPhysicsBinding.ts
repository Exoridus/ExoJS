import { Vector } from '#math/Vector';
import type { PhysicsBody } from '#physics/2d/PhysicsBody';

import type { Node3D } from '#rendering/3d/Node3D';

import { SpatialPlane } from './SpatialPlane';

/**
 * Borrowed 2D body -> spatial node presentation. The plane is local to the node's
 * parent; moving that parent moves the presentation without changing the simulation.
 * Call sync after PhysicsWorld steps, or with its interpolation factor before drawing.
 * This adapter neither steps nor owns the world, body or node.
 */
export class PlanarPhysicsBinding {
  public elevation = 0;
  private readonly _point = new Vector();
  private _destroyed = false;

  public constructor(
    public readonly body: PhysicsBody,
    public readonly node: Node3D,
    public readonly plane = new SpatialPlane(),
  ) {}

  public get destroyed(): boolean {
    return this._destroyed;
  }

  /** `alpha=1` uses the latest simulation pose; [0,1] interpolates the last fixed step. */
  public sync(alpha = 1): this {
    this._assertLive();

    if (!Number.isFinite(alpha) || alpha < 0 || alpha > 1) {
      throw new RangeError('Physics interpolation must be in [0, 1].');
    }

    const body = this.body;
    this._point.set(body.previousX + (body.x - body.previousX) * alpha, body.previousY + (body.y - body.previousY) * alpha);
    this.plane.toSpatial(this._point, this.node.position, this.elevation);
    this.plane.rotation(body.previousAngle + (body.angle - body.previousAngle) * alpha, this.node.rotation);

    return this;
  }

  /** Explicitly teleport the borrowed simulation body to the node's local planar pose. */
  public syncToPhysics(): this {
    this._assertLive();
    const angle = this.plane.angle(this.node.rotation);
    this.body.setTransform(this.plane.toPlanar(this.node.position, this._point), angle);

    return this;
  }

  /** Stops the adapter without destroying the borrowed simulation or presentation. */
  public destroy(): void {
    this._destroyed = true;
  }

  private _assertLive(): void {
    if (this._destroyed || this.body.destroyed || this.node.destroyed) {
      throw new Error('PlanarPhysicsBinding requires a live body, node and binding.');
    }
  }
}
