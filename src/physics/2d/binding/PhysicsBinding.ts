import { logger } from '#core/Logger';
import type { SceneNode } from '#core/SceneNode';
import type { Matrix } from '#math/Matrix';
import { radiansToDegrees } from '#math/utils';

import type { PhysicsBody } from '#physics/2d/PhysicsBody';

const supportedTransform = (node: SceneNode, parent: Matrix | undefined): boolean => {
  const scale = (node as Partial<SceneNode>).scale;

  if (
    node.shearX !== 0 ||
    node.shearY !== 0 ||
    (scale !== undefined && (!(scale.x > 0 && scale.y > 0) || !Number.isFinite(scale.x + scale.y)))
  ) {
    return false;
  }

  if (parent === undefined) {
    return true;
  }

  // A rotation has orthonormal columns and positive determinant.
  const { a, b, c, d, x, y } = parent;
  const epsilon = 1e-6;

  return (
    Number.isFinite(x) &&
    Number.isFinite(y) &&
    Math.abs(a * a + c * c - 1) <= epsilon &&
    Math.abs(a - d) <= epsilon &&
    Math.abs(b + c) <= epsilon
  );
};

/** Selects which side of a body-to-node link supplies the pose. */
export interface PhysicsBindingOptions {
  /**
   * Defaults to 'body'. Use 'node' to sample a live node's world pose for a
   * kinematic sensor before each fixed step. This changes neither the node's
   * authored transform nor the collider's shape, scale or handedness.
   */
  readonly authority?: 'body' | 'node';
}

const transformError =
  'PhysicsBinding: expected a node with positive finite scale and zero shear, under a rigid (translated or rotated) parent.';

/**
 * A link between a {@link PhysicsBody} and a {@link SceneNode}. By default the body's world
 * position **and rotation** are written onto the node, so the node renders
 * at the simulation pose. Translated and rotated parents are supported.
 * Node scale is visual. Shear, reflection and non-rigid parent transforms
 * are rejected on bind. If introduced later, sync reports the problem
 * once and skips presentation until the transform is supported again.
 *
 * The two angles have opposite signs: a body angle turns clockwise on the Y-down
 * screen, a `SceneNode.rotation` counter-clockwise, so a body at `+30°` (in
 * radians) shows as a node rotation of `-30°`.
 *
 * By default the node snaps to the latest fixed-step state after each step. With
 * `PhysicsWorld`'s interpolation enabled the node is instead placed between the
 * body's previous and current fixed states, which smooths motion when the fixed
 * rate is below the frame rate. Either way this is presentation: nothing written
 * onto the node is read back into the simulation.
 *
 * With node authority, the world reads the node's pivot and world X-axis
 * orientation before contact detection. The body must be kinematic with only
 * sensor colliders, zero velocity and no active movement controller or CCD.
 * This synchronizes overlap at the sampled pose. Use explicit shape queries for
 * sweeps and the existing kinematic movement APIs for solid motion.
 */
export class PhysicsBinding {
  /** @internal - the last registry presentation pass that visited this binding. */
  public _syncStamp = 0;

  private _reportedTransform = false;
  private _poseVersion = 0;
  private _nodePoseActive = true;

  public constructor(
    public readonly body: PhysicsBody,
    public readonly node: SceneNode,
    options: PhysicsBindingOptions = {},
  ) {
    this.authority = options.authority ?? 'body';

    if (this.authority === 'body' && !supportedTransform(node, node.parent?.getWorldTransform())) {
      throw new Error(transformError);
    }
  }

  /** The side that supplies the linked pose. */
  public readonly authority: NonNullable<PhysicsBindingOptions['authority']>;

  /** Synchronize the current pose in the direction selected by {@link authority}. */
  public sync(): void {
    if (this.authority === 'node') {
      this._readNodePose();
    } else {
      this._writePose(this.body.x, this.body.y, this.body.angle);
    }
  }

  /**
   * Place the node `alpha` of the way from the body's previous fixed state to
   * its current one. `alpha` is the host's leftover sub-step fraction, so `0`
   * renders the state the last fixed step started from and values approaching
   * `1` render the state it produced.
   *
   * A plain lerp is correct for the angle too: body angles are continuous and
   * unbounded, never wrapped into a range, so there is no shortest-arc case to
   * resolve. A node-authoritative link does not interpolate.
   */
  public syncInterpolated(alpha: number): void {
    if (this.authority === 'node') {
      return;
    }

    const body = this.body;
    const previousX = body.previousX;
    const previousY = body.previousY;
    const previousAngle = body.previousAngle;

    this._writePose(
      previousX + (body.x - previousX) * alpha,
      previousY + (body.y - previousY) * alpha,
      previousAngle + (body.angle - previousAngle) * alpha,
    );
  }

  /** @internal - a rejected replacement can restore its previous link. */
  public _activatePose(): void {
    this._nodePoseActive = true;
  }

  /** @internal - end a node input and cancel any pose synchronization in progress. */
  public _invalidatePose(): void {
    ++this._poseVersion;
    this._nodePoseActive = false;
  }

  private _nodePoseAvailable(): boolean {
    return this._nodePoseActive && !this.node.destroyed && !this.body.destroyed;
  }

  private _assertSensorBody(): void {
    const body = this.body;

    if (body.type !== 'kinematic' || body.colliders.length === 0 || body.colliders.some(collider => !collider.isSensor)) {
      throw new TypeError('PhysicsBinding: node authority requires a kinematic body with only sensor colliders.');
    }

    if (
      body.isBullet ||
      body._movement?.active === true ||
      body.linearVelocityX !== 0 ||
      body.linearVelocityY !== 0 ||
      body.angularVelocity !== 0
    ) {
      throw new Error('PhysicsBinding: node authority requires zero velocity and no active movement controller or CCD.');
    }
  }

  private _readNodePose(): void {
    if (!this._nodePoseAvailable()) {
      return;
    }

    const { body, node } = this;
    const version = this._poseVersion;
    const world = node.getWorldTransform();

    if (version !== this._poseVersion || !this._nodePoseAvailable()) {
      return;
    }

    const { x: originX, y: originY } = node.origin;
    const x = world.a * originX + world.b * originY + world.x;
    const y = world.c * originX + world.d * originY + world.y;
    const angle = Math.atan2(world.c, world.a);

    if (version !== this._poseVersion || !this._nodePoseAvailable()) {
      return;
    }

    this._assertSensorBody();

    if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(angle) || (world.a === 0 && world.c === 0)) {
      throw new RangeError('PhysicsBinding: node authority requires a finite world pivot and nonzero world X-axis.');
    }

    if (x !== body.x || y !== body.y || angle !== body.angle) {
      body.setTransform({ x, y }, angle);
    }
  }

  private _writePose(x: number, y: number, angle: number): void {
    const version = this._poseVersion;
    const node = this.node;
    const parent = node.parent?.getWorldTransform();

    if (version !== this._poseVersion || this.node.destroyed) {
      return;
    }

    if (!supportedTransform(node, parent)) {
      if (!this._reportedTransform) {
        this._reportedTransform = true;
        logger.warn(transformError, { source: 'physics' });
      }

      return;
    }

    this._reportedTransform = false;

    if (parent !== undefined) {
      const dx = x - parent.x;
      const dy = y - parent.y;

      node.setPosition(parent.a * dx + parent.c * dy, parent.b * dx + parent.d * dy);

      if (parent.c !== 0 || parent.a !== 1) {
        angle -= Math.atan2(parent.c, parent.a);
      }
    } else {
      node.setPosition(x, y);
    }

    // A position listener can replace or remove this binding synchronously.
    if (version === this._poseVersion && !node.destroyed) {
      node.setRotation(-radiansToDegrees(angle));
    }
  }
}
