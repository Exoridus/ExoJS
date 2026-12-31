import type { SceneNode } from '#core/SceneNode';
import type { PhysicsBody } from '#physics/2d/PhysicsBody';
import type { PhysicsWorld } from '#physics/2d/PhysicsWorld';

import { PhysicsBinding, type PhysicsBindingOptions } from './PhysicsBinding';

/**
 * Owns pose links and sequences sampling and presentation around physics steps.
 */
export class BindingRegistry {
  private readonly _bindings = new Map<PhysicsBody, PhysicsBinding>();
  private readonly _nodeInputs = new Set<PhysicsBinding>();
  private readonly _boundNodes = new Map<SceneNode, PhysicsBinding>();
  private _syncStamp = 0;
  private _nodeReads = 0;

  public constructor(private readonly _world?: PhysicsWorld) {}

  /** Link a live node with a supported transform to the body. */
  public bind(body: PhysicsBody, node: SceneNode, options?: PhysicsBindingOptions): PhysicsBinding {
    if (options?.authority === 'node' && this._world !== undefined && !body._isMemberOf(this._world)) {
      throw new Error('PhysicsWorld.bind: add a node-authoritative body to this world before binding it.');
    }

    this._assertBindable(body, node);
    const binding = new PhysicsBinding(body, node, options);
    this._assertBindable(body, node);
    const previous = this._bindings.get(body);

    if (previous !== undefined) {
      previous._invalidatePose();
      this._boundNodes.delete(previous.node);
      this._nodeInputs.delete(previous);
    }

    // Publish before calling node setters so reentrant unbind or teardown can cancel it.
    this._setBinding(binding);

    try {
      if (binding.authority === 'node') {
        this._readNodePose(binding, ++this._syncStamp);
      } else {
        binding.sync();
      }
    } catch (error) {
      if (this._bindings.get(body) === binding) {
        this.unbind(body);

        if (previous !== undefined && !previous.node.destroyed && !this._boundNodes.has(previous.node)) {
          this._setBinding(previous);
        }
      }

      throw error;
    }

    if (node.destroyed && this._bindings.get(body) === binding) {
      this.unbind(body);
    }

    return binding;
  }

  private _setBinding(binding: PhysicsBinding): void {
    this._bindings.set(binding.body, binding);
    this._boundNodes.set(binding.node, binding);
    binding._activatePose();

    if (binding.authority === 'node') {
      this._nodeInputs.add(binding);
    }
  }

  private _assertBindable(body: PhysicsBody, node: SceneNode): void {
    if (node.destroyed) {
      throw new Error('PhysicsBinding: cannot bind a destroyed node — its pooled transform has already been released.');
    }

    const existing = this._boundNodes.get(node);

    if (existing !== undefined && existing.body !== body) {
      throw new Error('PhysicsBinding: this node is already bound to a different body in this world.');
    }
  }

  /** Remove the link for `body`, if any. */
  public unbind(body: PhysicsBody): void {
    const binding = this._bindings.get(body);

    if (binding !== undefined) {
      binding._invalidatePose();
      this._bindings.delete(body);
      this._nodeInputs.delete(binding);
      this._boundNodes.delete(binding.node);
    }
  }

  /**
   * Write every bound node's transform from its body, dropping links whose node
   * has been destroyed.
   *
   * `SceneNode.destroy()` returns the node's position/rotation state to a shared
   * pool, so a `sync()` that kept writing would not merely update a dead node -
   * it would write through recycled state into whichever live node next takes
   * that slot. Pruning here (rather than only on an explicit `unbind`) is what
   * makes destroying a bound node safe from THAT hazard without a
   * physics-side call.
   *
   * It does not remove the body: pruning only drops this registry's link, so
   * a destroyed node's body stays in {@link PhysicsWorld}, keeps being
   * integrated, and keeps generating contacts and query results with nothing
   * on screen. The body's owner is responsible for destroying it (or calling
   * {@link unbind} first) when the node it was driving is destroyed.
   */
  public sync(): void {
    this._syncAll(undefined);
  }

  /**
   * Like {@link sync}, but places each node `alpha` of the way from its body's
   * previous fixed state to its current one - see
   * {@link PhysicsBinding.syncInterpolated}. Same destroyed-node pruning.
   */
  public syncInterpolated(alpha: number): void {
    this._syncAll(alpha);
  }

  /** Sample scene-authored sensor poses before contact detection. */
  public syncNodeInputs(): void {
    if (this._nodeInputs.size === 0) {
      return;
    }

    const stamp = ++this._syncStamp;

    for (const binding of this._nodeInputs) {
      if (binding.node.destroyed) {
        this.unbind(binding.body);
      } else {
        this._readNodePose(binding, stamp);
      }
    }
  }

  /** Scene-node callbacks must not advance the world while a pose is being sampled. */
  public assertNotSamplingNodePose(): void {
    if (this._nodeReads !== 0) {
      throw new Error('PhysicsWorld: cannot advance while sampling a node pose.');
    }
  }

  private _readNodePose(binding: PhysicsBinding, stamp: number): void {
    this._nodeReads++;

    try {
      this._syncBinding(binding, undefined, stamp, true);
    } finally {
      this._nodeReads--;
    }
  }

  private _syncAll(alpha: number | undefined): void {
    const stamp = ++this._syncStamp;

    for (const binding of this._bindings.values()) {
      if (binding.node.destroyed) {
        this.unbind(binding.body);
      } else {
        this._syncBinding(binding, alpha, stamp);
      }
    }
  }

  private _syncBinding(binding: PhysicsBinding, alpha: number | undefined, stamp: number, readNode = false): void {
    if (binding._syncStamp === stamp || (binding.authority === 'node' && !readNode)) {
      return;
    }

    binding._syncStamp = stamp;

    // Sample or present descendants against the ancestor's pose for this pass.
    for (let parent = binding.node.parent; parent; parent = parent.parent) {
      const ancestor = this._boundNodes.get(parent);

      if (ancestor?.authority === 'body' && !parent.destroyed) {
        this._syncBinding(ancestor, alpha, stamp);

        // The ancestor's transform setter can unlink or destroy the child.
        if (this._bindings.get(binding.body) !== binding) {
          return;
        }

        if (binding.node.destroyed) {
          this.unbind(binding.body);

          return;
        }

        break;
      }
    }

    if (alpha === undefined) {
      binding.sync();
    } else {
      binding.syncInterpolated(alpha);
    }
  }

  /** Number of active bindings. */
  public get size(): number {
    return this._bindings.size;
  }

  /** Drop all links. */
  public clear(): void {
    for (const binding of this._bindings.values()) {
      binding._invalidatePose();
    }

    this._bindings.clear();
    this._boundNodes.clear();
    this._nodeInputs.clear();
  }
}
