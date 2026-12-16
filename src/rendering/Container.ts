import type { LoaderScope } from '#assets/LoaderScope';
import type { Component } from '#core/Component';
import type { ComponentAnchor, ComponentRuntime } from '#core/ComponentRuntime';
import { invariant } from '#core/dev';
import { synchronizeNode, synchronizeNodeStructure } from '#core/nodeDemand';
import { assertRangeNodeMove, assertRangeRemoval, hasStructuralAncestor, repositionNodeRange } from '#core/nodeRanges';
import type { Stage } from '#core/Stage';
import { removeArrayItems } from '#core/utils';
import { Bounds } from '#math/Bounds';
import { Rectangle } from '#math/Rectangle';
import { RenderEntryKind } from '#rendering/plan/renderCommand';
import type { RenderPlanBuilder } from '#rendering/plan/RenderPlanBuilder';
import { RetainedPlanCache } from '#rendering/plan/RetainedPlanCache';
import { blendModeNeedsBackdrop } from '#rendering/types';

import { type AssetScopeValidation, RenderBarrierFlags, RenderNode } from './RenderNode';
import type { VisualModulation } from './visualModulation';

/** Narrows {@link Container.find} and {@link Container.findAll} beyond the node type. */
export interface FindNodeOptions<T extends RenderNode> {
  /** Matches only nodes whose {@link SceneNode.name} equals this exactly. */
  readonly name?: string;
  /** Matches only nodes for which this returns `true`; called after the type and name checks passed. */
  readonly where?: (node: T) => boolean;
}

const matchesFindOptions = <T extends RenderNode>(node: T, options: FindNodeOptions<T> | undefined): boolean =>
  options === undefined ||
  ((options.name === undefined || node.name === options.name) && (options.where === undefined || options.where(node)));

interface ChildState {
  children: RenderNode[] | null;
  renderBounds: Bounds | null;
  renderBoundsTransformVersion: number;
  assetScope: LoaderScope | null;
  assetScopeRevision: number;
  assetScopeChanges: number;
  scopeKeptFor: RenderNode | null;
  retainedPlan: RetainedPlanCache | null;
  childrenView: readonly RenderNode[] | null;
  paintChildrenView: readonly RenderNode[] | null;
  childIndexView: ReadonlyMap<RenderNode, number> | null;
  componentRootAnchor: ComponentAnchor | null;
  parentChangeListeners: Set<() => void> | null;
  renderBarrierChildren: Set<RenderNode> | null;
  renderBarrierRevision: number;
}

const noChildren: readonly RenderNode[] = Object.freeze([]);

/**
 * Scene-graph node that owns child {@link RenderNode}s. Renders its
 * subtree in document order with local `zIndex` ordering resolved inside
 * the internal render plan at playback time.
 *
 * Bounds aggregate the local bounds + every visible child's bounds, so
 * `container.getBounds()` returns a conservative axis-aligned rectangle
 * covering visible subtree bounds. The size and edge accessors
 * report that rectangle;
 * writing to `width`/`height` rescales `scale` to fit.
 *
 * Adding a child re-parents it: the previous parent is detached
 * automatically. Removing a child cascades bounds invalidation up the
 * ancestor chain so further-up containers also rebuild on next read.
 *
 * Subclassed by {@link Sprite}, {@link Mesh}, {@link Graphics}, {@link Text},
 * etc. - the base `Container` is a non-drawing grouping node.
 * @stable
 */
export class Container extends RenderNode {
  // Absent on a leaf, including after a read of children. Groups pay only when
  // they acquire hierarchy-owned state, never merely by being renderable.
  declare private _childState: ChildState | undefined;

  private _ensureChildState(): ChildState {
    return (this._childState ??= {
      // Listeners, asset scopes and component anchors can need this state on
      // leaves. Only an actual first insertion allocates the mutable child list.
      children: null,
      renderBounds: null,
      renderBoundsTransformVersion: -1,
      assetScope: this.parent?._getAssetScope() ?? null,
      assetScopeRevision: 0,
      assetScopeChanges: 0,
      scopeKeptFor: null,
      retainedPlan: null,
      childrenView: null,
      paintChildrenView: null,
      childIndexView: null,
      componentRootAnchor: null,
      parentChangeListeners: null,
      renderBarrierChildren: null,
      renderBarrierRevision: 0,
    });
  }

  private get _childList(): readonly RenderNode[] {
    return this._childState?.children ?? noChildren;
  }

  /** @internal */
  public override _hasRenderChildren(): boolean {
    return (this._childState?.children?.length ?? 0) > 0;
  }

  private get _renderBounds(): Bounds | null {
    return this._childState?.renderBounds ?? null;
  }

  private set _renderBounds(value: Bounds | null) {
    if (value !== null || this._childState !== undefined) {
      this._ensureChildState().renderBounds = value;
    }
  }

  private get _renderBoundsTransformVersion(): number {
    return this._childState?.renderBoundsTransformVersion ?? -1;
  }

  private set _renderBoundsTransformVersion(value: number) {
    if (value !== -1 || this._childState !== undefined) {
      this._ensureChildState().renderBoundsTransformVersion = value;
    }
  }

  private get _assetScope(): LoaderScope | null {
    return this._childState?.assetScope ?? null;
  }

  private set _assetScope(value: LoaderScope | null) {
    if (value !== null || this._childState !== undefined) {
      this._ensureChildState().assetScope = value;
    }
  }

  private get _assetScopeRevision(): number {
    return this._childState?.assetScopeRevision ?? 0;
  }

  private set _assetScopeRevision(value: number) {
    if (value !== 0 || this._childState !== undefined) {
      this._ensureChildState().assetScopeRevision = value;
    }
  }

  private get _assetScopeChanges(): number {
    return this._childState?.assetScopeChanges ?? 0;
  }

  private set _assetScopeChanges(value: number) {
    if (value !== 0 || this._childState !== undefined) {
      this._ensureChildState().assetScopeChanges = value;
    }
  }

  private get _scopeKeptFor(): RenderNode | null {
    return this._childState?.scopeKeptFor ?? null;
  }

  private set _scopeKeptFor(value: RenderNode | null) {
    if (value !== null || this._childState !== undefined) {
      this._ensureChildState().scopeKeptFor = value;
    }
  }

  private get _retainedPlan(): RetainedPlanCache | null {
    return this._childState?.retainedPlan ?? null;
  }

  private set _retainedPlan(value: RetainedPlanCache | null) {
    if (value !== null || this._childState !== undefined) {
      this._ensureChildState().retainedPlan = value;
    }
  }

  private get _childrenView(): readonly RenderNode[] | null {
    return this._childState?.childrenView ?? null;
  }

  private set _childrenView(value: readonly RenderNode[] | null) {
    if (value !== null || this._childState !== undefined) {
      this._ensureChildState().childrenView = value;
    }
  }

  private get _paintChildrenView(): readonly RenderNode[] | null {
    return this._childState?.paintChildrenView ?? null;
  }

  private set _paintChildrenView(value: readonly RenderNode[] | null) {
    if (value !== null || this._childState !== undefined) {
      this._ensureChildState().paintChildrenView = value;
    }
  }

  private get _childIndexView(): ReadonlyMap<RenderNode, number> | null {
    return this._childState?.childIndexView ?? null;
  }

  private set _childIndexView(value: ReadonlyMap<RenderNode, number> | null) {
    if (value !== null || this._childState !== undefined) {
      this._ensureChildState().childIndexView = value;
    }
  }

  private get _componentRootAnchor(): ComponentAnchor | null {
    return this._childState?.componentRootAnchor ?? null;
  }

  private set _componentRootAnchor(value: ComponentAnchor | null) {
    if (value !== null || this._childState !== undefined) {
      this._ensureChildState().componentRootAnchor = value;
    }
  }

  private get _parentChangeListeners(): Set<() => void> | null {
    return this._childState?.parentChangeListeners ?? null;
  }

  private set _parentChangeListeners(value: Set<() => void> | null) {
    if (value !== null || this._childState !== undefined) {
      this._ensureChildState().parentChangeListeners = value;
    }
  }

  protected get _renderBarrierChildren(): Set<RenderNode> | null {
    return this._childState?.renderBarrierChildren ?? null;
  }

  protected set _renderBarrierChildren(value: Set<RenderNode> | null) {
    if (value !== null || this._childState !== undefined) {
      this._ensureChildState().renderBarrierChildren = value;
    }
  }

  protected get _renderBarrierRevision(): number {
    return this._childState?.renderBarrierRevision ?? 0;
  }

  protected set _renderBarrierRevision(value: number) {
    if (value !== 0 || this._childState !== undefined) {
      this._ensureChildState().renderBarrierRevision = value;
    }
  }

  /** @internal */
  public override _hasPotentialRenderBarriers(): boolean {
    return this._renderBarrierChildren !== null || super._hasPotentialRenderBarriers();
  }

  /** Update the sparse branch index after an applied effect or an effect-bearing branch moves. @internal */
  public _updateChildRenderBarriers(child: RenderNode, present: boolean): void {
    if (present) {
      (this._renderBarrierChildren ??= new Set()).add(child);
    } else if (!this._renderBarrierChildren?.delete(child)) {
      return;
    } else if (this._renderBarrierChildren.size === 0) {
      this._renderBarrierChildren = null;
    }

    this._renderBarrierRevision++;
    this.parent?._updateChildRenderBarriers(this, this._hasPotentialRenderBarriers());
  }

  /** Query only branches containing a possible barrier on the current destination. @internal */
  public _hasDescendantRenderBarriers(mask: RenderBarrierFlags): boolean {
    if (this._renderBarrierChildren !== null) {
      for (const child of this._renderBarrierChildren) {
        const flags = mask === RenderBarrierFlags.CustomClip ? child._renderBarrierFlags : child._readRenderBarrierFlags();

        if ((flags & mask) !== 0 || (child instanceof Container && child._hasDescendantRenderBarriers(mask))) {
          return true;
        }
      }
    }

    return false;
  }

  /** @internal */
  protected static _notifyBranchSpaceFlipped(node: RenderNode): void {
    // Only the applied tree changed space. Demand here could mutate the branch mid-notification.
    node._getStage()?.interaction._notifyBoundsInvalidated(node);

    if (node instanceof Container) {
      for (const child of node._childList) {
        Container._notifyBranchSpaceFlipped(child);
      }
    }
  }

  /** @internal - observe parent changes without walking the subtree. */
  public _addParentChangeListener(listener: () => void): void {
    (this._parentChangeListeners ??= new Set()).add(listener);
  }

  /** @internal - stop observing parent changes. */
  public _removeParentChangeListener(listener: () => void): void {
    this._parentChangeListeners?.delete(listener);

    if (this._parentChangeListeners?.size === 0) {
      this._parentChangeListeners = null;
    }
  }

  /** @internal */
  public override _setParent(parent: Container | null): void {
    super._setParent(parent);

    if (this._parentChangeListeners !== null) {
      // A listener can replace its ancestor subscriptions while handling this change.
      for (const listener of [...this._parentChangeListeners]) {
        listener();
      }
    }
  }

  /** @internal */
  public override _refreshVisualModulation(parent: VisualModulation | undefined, force = false): boolean {
    if (!super._refreshVisualModulation(parent, force)) {
      return false;
    }

    for (const child of this._childList) {
      child._refreshVisualModulation(this._effectiveModulation, true);
    }

    return true;
  }

  /**
   * The live child list, readable by subclasses and mutable only from here.
   *
   * Typed `readonly` on purpose: the public {@link children} snapshot and the
   * paint-order/child-index caches derived from it are invalidated by the
   * mutation methods below, so a subclass splicing the array directly would
   * leave all three silently stale. Unlike {@link children} this is the array
   * itself - no copy, no freeze - so reading it in a hot path costs nothing.
   * Go through `addChild`/`removeChild`/`setChildIndex` to change it.
   */
  protected get _children(): readonly RenderNode[] {
    return this._childList;
  }

  /**
   * Snapshot of the current children in document order. Frozen and cached -
   * repeated reads return the same array reference until the next
   * structural change (`addChild`/`removeChild`/`setChildIndex`/
   * `swapChildren`/etc.), which invalidates it. A reference to a previous
   * snapshot is unaffected by later changes - it keeps reflecting the child
   * list as it was at the time of the read. Mutating methods (`push`,
   * `splice`, ...) throw in normal (strict-mode) usage; go through
   * `addChild`/`removeChild` instead so parent linkage, stage propagation,
   * and bounds invalidation stay consistent.
   */
  public get children(): readonly RenderNode[] {
    synchronizeNodeStructure(this);

    const children = this._childList;

    return children.length === 0 ? noChildren : (this._childrenView ??= Object.freeze([...children]));
  }

  /** Cached renderer-compatible child order. @internal */
  public _childrenInPaintOrder(): readonly RenderNode[] {
    if (this._childState === undefined) {
      return noChildren;
    }

    if (this._paintChildrenView !== null) {
      return this._paintChildrenView;
    }

    const children = this.children;
    const first = children[0];

    if (first === undefined) {
      return noChildren;
    }

    for (let i = 1; i < children.length; i++) {
      if (children[i]!.zIndex !== first.zIndex) {
        return (this._paintChildrenView = Object.freeze([...children].sort((a, b) => a.zIndex - b.zIndex)));
      }
    }

    return (this._paintChildrenView = children);
  }

  /** Invalidate document-order, paint-order and child-index views. @internal */
  public _invalidateChildOrder(): void {
    this._childrenView = null;
    this._paintChildrenView = null;
    this._childIndexView = null;
  }

  /**
   * Invalidate only the paint-order view - for a child's `zIndex` write, which
   * reorders painting but leaves document order and every child index exactly
   * as they were, so the {@link children} snapshot stays valid (and keeps its
   * documented reference stability).
   * @internal
   */
  public _invalidatePaintOrder(): void {
    this._paintChildrenView = null;
  }

  /**
   * Iterate the same frozen, cached document-order snapshot {@link children}
   * returns - mutating the container after obtaining this iterator does not
   * change what it yields (see {@link children}'s doc comment for the full
   * snapshot/invalidation contract).
   */
  public [Symbol.iterator](): IterableIterator<RenderNode> {
    return this.children[Symbol.iterator]();
  }

  /**
   * Rendered width of the whole subtree, in the node's global-transform space.
   *
   * Unlike {@link Sprite.width} - which scales an unscaled texture frame - a
   * container has no intrinsic local size, so this reads the aggregate bounds
   * directly. Those are already scaled, so multiplying by `scale` again would
   * count it twice. Writing rescales `scale.x` to make the subtree render at
   * the requested width.
   */
  public get width(): number {
    return this.getBounds().width;
  }

  public set width(value: number) {
    this._rescaleToFit('x', value, this.getBounds().width);
  }

  /** Rendered height of the whole subtree - see {@link width}. */
  public get height(): number {
    return this.getBounds().height;
  }

  public set height(value: number) {
    this._rescaleToFit('y', value, this.getBounds().height);
  }

  /**
   * Rescale one axis so the subtree's rendered extent along it becomes
   * `target`.
   *
   * `current` is a world-space measurement and therefore already linear in
   * `scale[axis]`, so the new scale is the old one times the ratio. Dividing
   * `target` by `current` instead - as if `current` were an unscaled local
   * size - makes the assigned value relate quadratically to the rendered
   * result. Going through the ratio also preserves a negative (mirrored)
   * scale, which an absolute division would silently flip.
   */
  private _rescaleToFit(axis: 'x' | 'y', target: number, current: number): void {
    // An empty container (or one collapsed to zero by a zero scale) has no
    // extent to scale from; dividing by it would poison scale with NaN or
    // Infinity, and being NaN it would never recover. Keep the current scale
    // until the subtree has a real extent.
    if (current !== 0) {
      this.scale[axis] = (this.scale[axis] * target) / current;
    }
  }

  /**
   * Leftmost edge of the subtree in the node's global-transform space.
   *
   * These four edges are read straight off the aggregate bounds so they always
   * span exactly {@link width}/{@link height} and agree with each other. They
   * cannot be reconstructed from `position` and `origin`: `origin` is in local
   * pixels and a container's own local bounds are empty, so the rendered
   * extent comes entirely from the children.
   */
  public get left(): number {
    return this.getBounds().left;
  }

  /** Topmost edge of the subtree - see {@link left}. */
  public get top(): number {
    return this.getBounds().top;
  }

  /** Rightmost edge of the subtree - see {@link left}. */
  public get right(): number {
    return this.getBounds().right;
  }

  /** Bottommost edge of the subtree - see {@link left}. */
  public get bottom(): number {
    return this.getBounds().bottom;
  }

  /**
   * Append one or more children to the end of the child list. Each child
   * is detached from its previous parent (if any) before being added.
   */
  public addChild(...children: RenderNode[]): this {
    for (const child of children) {
      this._validateChild(child);
      assertRangeNodeMove(child);
    }

    for (const child of children) {
      this._attachChild(child, null);
    }

    return this;
  }

  /**
   * Insert `child` at `index` in the child list. The child is detached
   * from any previous parent first. Throws if `index` is out of bounds, if
   * `child` has already been `destroy()`ed, or if `child` is an ancestor of
   * this container (would create a cycle). Self-as-child is a no-op.
   *
   * When `child` already belongs to this container the call is a pure reorder:
   * the node keeps its parent, its stage and its keyboard focus.
   */
  public addChildAt(child: RenderNode, index: number): this {
    this._validateChild(child);
    assertRangeNodeMove(child);

    if (!Number.isInteger(index) || index < 0 || index > this._childList.length) {
      throw new Error(`The index ${index} is out of bounds ${this._childList.length}`);
    }

    return this._attachChild(child, index);
  }

  /**
   * Shared insert path for {@link addChild} and {@link addChildAt}. A `null`
   * index means "append", and the position is resolved only after the child is
   * detached from its previous parent - that detach dispatches focus and
   * interaction callbacks, i.e. arbitrary user code that can grow or shrink
   * this container's list while the insert is still in flight.
   */
  private _validateChild(child: RenderNode): void {
    if (!(child instanceof RenderNode) || child.transformDimension !== '2d') {
      throw new TypeError('Node2D.addChild(): expected a native 2D RenderNode. Use an explicit view for cross-dimensional presentation.');
    }

    invariant(!this.destroyed, 'Node2D.addChild(): a destroyed parent cannot own children.');
    invariant(!child.destroyed, 'Node2D.addChild(): cannot attach a destroyed child.');
    invariant(child === this || !hasStructuralAncestor(this, child), 'Node2D.addChild(): an ancestor would create a cycle.');
  }

  private _attachChild(child: RenderNode, index: number | null): this {
    if (child === this) {
      return this;
    }

    // Attaching an already-destroyed node used to be silent in production: it
    // rendered nothing (the collect dev-guard skips it) or replayed freed
    // state, and only a __DEV__-only warning ever fired - the check evaporated
    // in production builds while the node was linked into the tree regardless.
    // pre-1.0 favours a clean break over a use-after-destroy that half-works,
    // so this is an always-on rejection (like the cycle guard below), not a
    // dev diagnostic.
    invariant(
      !child.destroyed,
      'Container.addChild(): cannot attach a child that has already been destroy()ed — its pooled state (transform/bounds) is gone, so reusing it renders nothing or replays stale state. Create a fresh node instead of re-adding a destroyed one.',
    );

    // Reject reparenting an ancestor of this container as a child: it would
    // close a cycle in the scene graph, and every recursive walk over it
    // (bounds cascade, updateParentTransform, subtree destroy) would loop
    // forever instead of terminating at the root.
    invariant(
      !hasStructuralAncestor(this, child),
      'Container.addChild(): cannot add an ancestor of this container as a child — that would create a cycle in the scene graph.',
    );

    if (child.parent === this) {
      return this._reorderChild(child, index);
    }

    // Validate the entire subtree before removing its old claims or publishing
    // parent/stage links. One foreign leaf must reject all of its siblings too.
    child._validateAssetScope(this._getAssetScope());

    const source = child.parent;
    const sourceIndex = source?._getChildIndex(child) ?? 0;
    const previousScope = source?._getAssetScope() ?? (child instanceof Container ? child._getAssetScope() : null);
    let preserved: ComponentRuntime | null = null;

    try {
      if (source !== null) {
        if (child._componentNodes > 0) {
          const runtime = source._componentRuntime(false);

          preserved = runtime !== null && runtime === this._componentRuntime(false) ? runtime : null;
        }

        // Hold the old claims until the new owner has acquired them. This also
        // keeps a failed move's payload resident while its tree is restored.
        const kept = source._scopeKeptFor;
        source._scopeKeptFor = child;

        try {
          if (preserved === null) {
            source.removeChild(child);
          } else {
            source._detachChild(child, preserved);
          }
        } finally {
          source._scopeKeptFor = kept;
        }

        // Removal can call user code. A reentrant reparent/destroy supersedes
        // this move and must never leave the node in two child arrays.
        if (child.parent !== null || child.destroyed) {
          return this;
        }
      }

      // Detachment dispatches user callbacks. They can destroy this destination
      // or move it below the child while leaving the child unattached.
      this._validateChild(child);
      const insertAt = this._resolveInsertIndex(index);

      (this._ensureChildState().children ??= []).splice(insertAt, 0, child);
      this._invalidateChildOrder();
      this._adjustComponentNodes(child._componentNodes);
      child._setParent(this);
      this.invalidateCache();
      this._markStructureDirty();

      if (child.parent !== this || child.destroyed) {
        return this;
      }

      child._invalidateSubtreeTransform();
      this._invalidateBoundsCascade();
      child._setStage(this._stage);

      if (child.parent !== this || child.destroyed) {
        return this;
      }

      child._setAssetScope(this._getAssetScope());

      if (child.parent !== this || child.destroyed) {
        return this;
      }

      this._stage?.interaction._notifyNodeAdded(child);

      if (child.parent !== this || child.destroyed) {
        return this;
      }

      if (child._componentNodes > 0) {
        this._adoptComponents(child, preserved);
      }

      this._onChildListChanged();
    } catch (error) {
      const failures: unknown[] = [error];

      if (child.parent === this) {
        const kept = this._scopeKeptFor;
        this._scopeKeptFor = child;

        try {
          this.removeChild(child);
        } catch (cleanupError) {
          failures.push(cleanupError);
        } finally {
          this._scopeKeptFor = kept;
        }
      }

      if (child.parent === null && !child.destroyed) {
        try {
          if (source !== null && !source.destroyed) {
            source.addChildAt(child, Math.min(sourceIndex, source._childList.length));
          } else {
            child._setAssetScope(previousScope);
          }
        } catch (restoreError) {
          failures.push(restoreError);
        }
      }

      if (failures.length > 1) {
        throw new AggregateError(failures, 'Container.addChild(): attach and rollback failed.', { cause: error });
      }

      throw error;
    }

    return this;
  }

  /**
   * Move a node that already belongs to this container to `index`. Routing a
   * same-parent insert through `removeChild()` would tear the node off the
   * stage and blur it, so a pure reorder used to steal keyboard focus and
   * re-announce the node to the interaction system. Neither the child's
   * transform nor the aggregate bounds change, so only the order-dependent
   * caches are invalidated.
   */
  private _reorderChild(child: RenderNode, index: number | null): this {
    const previousIndex = this._getChildIndex(child);
    // The successful lookup guarantees an existing, non-empty mutable list.
    const children = this._childState!.children!;

    removeArrayItems(children, previousIndex, 1);
    children.splice(this._resolveInsertIndex(index), 0, child);
    this._invalidateChildOrder();
    repositionNodeRange(child);
    this.invalidateCache();
    this._markStructureDirty();
    this._onChildListChanged();

    return this;
  }

  /**
   * Called after this container's child list changed - an insert, a removal or
   * a reorder - once the list and the caches derived from it are consistent
   * again. Override in containers whose own state is derived from their
   * children, such as a layout container that re-flows them.
   */
  protected _onChildListChanged(): void {
    // Overridden by containers that derive state from their child list.
  }

  /**
   * The first descendant that is an instance of `type` (subclasses included)
   * and matches `options`, or `null`. The search walks the subtree depth-first
   * in child-list order, visiting a node before its children, and never matches
   * this container itself; paint order and `zIndex` play no part. Names need
   * not be unique: the first match in that order wins.
   *
   * The walk reads the hierarchy live and keeps no index, so it costs one visit
   * per descendant. A `where` callback must not add or remove nodes.
   *
   * ```ts
   * const player = scene.root.find(Sprite, { name: 'player' });
   * ```
   */
  public find<T extends RenderNode>(type: abstract new (...args: never[]) => T, options?: FindNodeOptions<T>): T | null {
    synchronizeNodeStructure(this);

    for (const child of this._childList) {
      if (child instanceof type && matchesFindOptions(child, options)) {
        return child;
      }

      if (child instanceof Container) {
        const found = child.find(type, options);

        if (found !== null) {
          return found;
        }
      }
    }

    return null;
  }

  /**
   * Every descendant that is an instance of `type` (subclasses included) and
   * matches `options`, in the order {@link find} visits them. Returns a new
   * array each call; an empty one when nothing matches.
   *
   * ```ts
   * const enemies = scene.root.findAll(Sprite, { name: 'enemy', where: sprite => sprite.hasComponent(Health) });
   * ```
   */
  public findAll<T extends RenderNode>(type: abstract new (...args: never[]) => T, options?: FindNodeOptions<T>): T[] {
    synchronizeNodeStructure(this);
    const found: T[] = [];

    this._collectMatches(type, options, found);

    return found;
  }

  private _collectMatches<T extends RenderNode>(
    type: abstract new (...args: never[]) => T,
    options: FindNodeOptions<T> | undefined,
    found: T[],
  ): void {
    for (const child of this._childList) {
      if (child instanceof type && matchesFindOptions(child, options)) {
        found.push(child);
      }

      if (child instanceof Container) {
        child._collectMatches(type, options, found);
      }
    }
  }

  /** Clamp an insert position against the CURRENT list length; `null` appends. */
  private _resolveInsertIndex(index: number | null): number {
    return index === null ? this._childList.length : Math.min(index, this._childList.length);
  }

  public swapChildren(firstChild: RenderNode, secondChild: RenderNode): this {
    assertRangeNodeMove(firstChild);
    assertRangeNodeMove(secondChild);

    if (firstChild !== secondChild) {
      const firstIndex = this._getChildIndex(firstChild);
      const secondIndex = this._getChildIndex(secondChild);
      const children = this._childState!.children!;

      children[firstIndex] = secondChild;
      children[secondIndex] = firstChild;
      this._invalidateChildOrder();
      repositionNodeRange(firstChild);
      repositionNodeRange(secondChild);
      this.invalidateCache();
      this._markStructureDirty();
      this._onChildListChanged();
    }

    return this;
  }

  public getChildIndex(child: RenderNode): number {
    synchronizeNodeStructure(this);

    return this._getChildIndex(child);
  }

  /** Native mutation paths do not demand a pending structural update. @internal */
  public _getChildIndex(child: RenderNode): number {
    const children = this._childList;

    if (children.length === 0) {
      throw new Error('Drawable is not a child of the container.');
    }

    if (this._childIndexView === null) {
      const map = new Map<RenderNode, number>();

      for (let i = 0; i < children.length; i++) {
        map.set(children[i]!, i);
      }

      this._childIndexView = map;
    }

    const index = this._childIndexView.get(child);

    if (index === undefined) {
      throw new Error('Drawable is not a child of the container.');
    }

    return index;
  }

  public setChildIndex(child: RenderNode, index: number): this {
    assertRangeNodeMove(child);

    if (!Number.isInteger(index) || index < 0 || index >= this._childList.length) {
      throw new Error(`The index ${index} is out of bounds ${this._childList.length}`);
    }

    const previousIndex = this._getChildIndex(child);
    const children = this._childState!.children!;

    removeArrayItems(children, previousIndex, 1);
    children.splice(index, 0, child);
    this._invalidateChildOrder();
    repositionNodeRange(child);
    this.invalidateCache();
    this._markStructureDirty();
    this._onChildListChanged();

    return this;
  }

  public getChildAt(index: number): RenderNode {
    synchronizeNodeStructure(this);

    if (!Number.isInteger(index) || index < 0 || index >= this._childList.length) {
      throw new Error(`getChildAt: Index (${index}) does not exist.`);
    }

    // Bounds-checked above.
    return this._childList[index]!;
  }

  /** Remove `child` from this container. No-op if not present. */
  public removeChild(child: RenderNode): this {
    assertRangeNodeMove(child);
    this._detachChild(child, null);

    return this;
  }

  /** Remove an existing index; an integer beyond the list is a no-op. */
  public removeChildAt(index: number): this {
    if (!Number.isInteger(index) || index < 0) {
      throw new RangeError('removeChildAt requires a nonnegative integer index.');
    }

    const child = this._childList[index];

    if (child === undefined) {
      return this;
    }

    assertRangeNodeMove(child);
    this._detachChildAt(index, null);

    return this;
  }

  /**
   * Remove `child` as the first half of a move into another container of the
   * component runtime `keep`: its components stay members of that runtime
   * instead of being disabled and re-enabled around the move.
   */
  private _detachChild(child: RenderNode, keep: ComponentRuntime | null): void {
    const list = this._childList;
    // Teardown commonly removes the newest child first; checking the end keeps that pattern linear.
    const index = list.at(-1) === child ? list.length - 1 : list.indexOf(child);

    if (index !== -1) {
      this._detachChildAt(index, keep);
    }
  }

  private _detachChildAt(index: number, keep: ComponentRuntime | null): void {
    const child = this._childList[index];
    const children = this._childState?.children;

    if (children != null) {
      removeArrayItems(children, index, 1);
    }

    // Invalidate the children-view cache immediately after the array write,
    // before any of the notify calls below can run user code (e.g. an
    // onBlur handler) that reads `container.children` - otherwise that read
    // would observe a stale snapshot still containing `child`.
    this._invalidateChildOrder();

    try {
      if (child?.parent === this) {
        const componentRuntime = child._componentNodes > 0 ? this._componentRuntime(false) : null;

        this._invalidateBoundsCascade();
        this._detachChildState(child, componentRuntime === keep ? null : componentRuntime);
      }
    } finally {
      this.invalidateCache();
      this._markStructureDirty();
      this._onChildListChanged();
    }
  }

  private _detachChildState(child: RenderNode, runtime: ComponentRuntime | null): void {
    // Debit the departing subtree while its count still belongs to this parent.
    // Parent/blur callbacks may add or remove components after the unlink.
    this._adjustComponentNodes(-child._componentNodes);

    try {
      child._setParent(null);
      child._invalidateSubtreeTransform();

      try {
        this._stage?.interaction._notifyNodeRemoved(child);
      } finally {
        this._stage?.focus._notifyNodeRemoved(child);
      }
    } finally {
      try {
        if (child.parent === null) {
          child._setStage(null);
        }
      } finally {
        try {
          if (child.parent === null && this._assetScope !== null && this._scopeKeptFor !== child) {
            child._setAssetScope(null);
          }
        } finally {
          if (child._componentNodes > 0 && (child.parent === null || child._componentRuntime(false) !== runtime)) {
            runtime?.detachSubtree(child);
          }
        }
      }
    }
  }

  /**
   * Remove children in the half-open range `[begin, end)`. Defaults to
   * the entire child list. Throws if the range is invalid.
   */
  public removeChildren(begin = 0, end: number = this._childList.length): this {
    const range = end - begin;

    if (!Number.isInteger(begin) || !Number.isInteger(end) || range < 0 || range > end) {
      throw new Error('Values are outside the acceptable range.');
    }

    if (range === 0) {
      return this;
    }

    // Cascade bounds before clearing any parent references.
    this._invalidateBoundsCascade();

    const children = this._childState?.children;
    const removed = children == null ? noChildren : children.slice(begin, end);
    assertRangeRemoval(removed);

    // Same ordering rule as `removeChildAt`: commit the array write and drop
    // the children-view cache BEFORE any notify below can run user code (an
    // `onBlur` handler reading `container.children`). Running every notify
    // first and splicing afterwards handed that handler a list that still held
    // every node being removed.
    if (children != null) {
      removeArrayItems(children, begin, range);
    }

    this._invalidateChildOrder();

    const componentRuntime = this._componentNodes > 0 ? this._componentRuntime(false) : null;

    const errors: unknown[] = [];

    for (const child of removed) {
      if (child.parent === this) {
        try {
          this._detachChildState(child, componentRuntime);
        } catch (error) {
          errors.push(error);
        }
      }
    }

    this.invalidateCache();
    this._markStructureDirty();
    this._onChildListChanged();

    if (errors.length > 0) {
      throw errors[0];
    }

    return this;
  }

  /**
   * @internal - whether `child` (a DIRECT child of this container) opts out of
   * this container's transform-group boundary and resolves world-space
   * transforms. Always `false` on plain containers; {@link RetainedContainer}
   * overrides it with its revision-keyed deep-barrier branch-escape set.
   * Every caller guards on the parent being an engaged boundary (or
   * on the collect-scope's `transformNode`), so the base implementation is
   * never on a hot path.
   */
  public _childEscapesTransformGroup(_child: RenderNode): boolean {
    return false;
  }

  /** Mark this container as the top of a scene-owned component tree. @internal */
  public _setComponentAnchor(anchor: ComponentAnchor | null): void {
    this._componentRootAnchor = anchor;
  }

  /** @internal */
  public override _componentAnchor(): ComponentAnchor | null {
    return this._componentRootAnchor;
  }

  /** @internal */
  public override _forEachComponent(visit: (component: Component) => void): void {
    super._forEachComponent(visit);

    if (this._componentNodes === 0 || this._childList.length === 0) {
      return;
    }

    for (const child of [...this._childList]) {
      if (child._componentNodes > 0) {
        child._forEachComponent(visit);
      }
    }
  }

  /**
   * A child subtree carrying components joined this container's tree. `preserved`
   * is the runtime the subtree kept its membership in across the move; it is
   * released here only if this container no longer reaches it, which a hook
   * that ran during the unlink can cause.
   */
  private _adoptComponents(child: RenderNode, preserved: ComponentRuntime | null): void {
    const runtime = this._componentRuntime(true);

    runtime?.attachSubtree(child);

    if (preserved !== null && preserved !== runtime) {
      preserved.detachSubtree(child);
    }
  }

  /** @internal */
  public override _validateAssetScope(scope: LoaderScope | null, validation?: AssetScopeValidation): void {
    if (scope === null || (this._assetScope === scope && this._assetScopeChanges === 0)) {
      return;
    }

    for (const child of this._childList) {
      child._validateAssetScope(scope, validation);
    }

    validation?.revisions.set(this, this._contentRevision);
  }

  /** @internal */
  public override _setAssetScope(scope: LoaderScope | null, validation?: AssetScopeValidation): void {
    if (this._childState === undefined && (scope === null || this.parent?._getAssetScope() === scope)) {
      return;
    }

    if (this._assetScope === scope && this._assetScopeChanges === 0) {
      return;
    }

    if (scope === null) {
      validation = undefined;
    } else {
      const content = validation?.revisions.get(this);

      // A forwarded entry is single-use. Independent/reentrant calls have no
      // context; changed descendants or foreign first claims require a fresh
      // whole-subtree preflight before any new handle can become bound.
      validation?.revisions.delete(this);

      if (validation?.scope !== scope || validation.ownershipRevision !== scope._ownershipRevision || content !== this._contentRevision) {
        validation = { scope, ownershipRevision: scope._ownershipRevision, revisions: new Map() };
        this._validateAssetScope(scope, validation);
        validation.revisions.delete(this);
      }
    }

    const previous = this._assetScope;
    const revision = ++this._assetScopeRevision;
    this._assetScope = scope;
    this._assetScopeChanges++;

    try {
      for (const child of this.children) {
        if (child.parent === this) {
          child._setAssetScope(scope, validation);
        }

        if (this._assetScopeRevision !== revision) {
          return;
        }
      }
    } catch (error) {
      // A nested move owns the current tree. An older transaction may report
      // its failure, but must not roll the newer scope back.
      if (this._assetScopeRevision !== revision) {
        throw error;
      }

      const rollbackRevision = ++this._assetScopeRevision;
      this._assetScope = previous;

      const failures: unknown[] = [error];

      for (const child of this.children) {
        try {
          if (child.parent === this) {
            child._setAssetScope(previous);
          }
        } catch (restoreError) {
          failures.push(restoreError);
        }

        if (this._assetScopeRevision !== rollbackRevision) {
          break;
        }
      }

      if (failures.length > 1) {
        throw new AggregateError(failures, 'Container: asset scope change and rollback failed.', { cause: error });
      }

      throw error;
    } finally {
      this._assetScopeChanges--;
    }
  }

  /** @internal */
  public _getAssetScope(): LoaderScope | null {
    return this._childState === undefined ? (this.parent?._getAssetScope() ?? null) : this._assetScope;
  }

  /** @internal - propagate the owning stage down the whole subtree. */
  public override _setStage(stage: Stage | null): void {
    if (this._stage === stage) {
      return;
    }

    super._setStage(stage);

    for (const child of this._childList) {
      child._setStage(stage);
    }
  }

  /**
   * @internal - a grouping node gets the automatic persistent render
   * representation, both as the node handed to `render()` and as the content of
   * its own barrier (filters, clipping, `cacheAsTexture`, backdrop blending).
   * One exclusion: a transform-group boundary ({@link RetainedContainer})
   * already owns the group-level retention tier, and wrapping a second one
   * around the same scope would fight it over the scope's record target.
   */
  public override _supportsRootRetention(): boolean {
    return !this._isTransformGroupBoundary && !this._isDrawableForRenderPlan();
  }

  /** @internal */
  public override _prepareViewGeometry(builder: RenderPlanBuilder): void {
    if (this.destroyed || !this.visible || this._viewGeometryNodes === 0) {
      return;
    }

    for (const child of this._childList) {
      if (child._viewGeometryNodes > 0) {
        builder._prepareNodeViewGeometry(child);
      }
    }
  }

  /** Part of the renderer SDK contract for extension renderers. */
  protected override _collectContent(builder: RenderPlanBuilder): void {
    if (this._childList.length === 0) {
      this._retainedPlan?.invalidate();

      return;
    }

    if (builder._isCollectingSource) {
      // Source discovery walks every child unconditionally and produces no
      // frame-local draws, so neither half of the retained-slot cache applies:
      // replaying a slot would allocate exactly the pooled `DrawCommand` and
      // transform row the discovery invariant forbids, and capturing one would
      // key this cache against a scope that never received the entries it peeks
      // for - throwing away a valid capture in the process.
      for (let index = 0; index < this._childList.length; index++) {
        // In-bounds: index < length.
        this._childList[index]!.collect(builder, index);
      }

      return;
    }

    // The cache-key accessor, deliberately not `builder.view`: reading the view
    // marks the surrounding capture view-dependent, and keying a slot cache on
    // the view is not deriving content from it.
    const viewUpdateId = builder.viewUpdateId;

    // A captured slot can no longer outlive its drawable: `SceneNode.destroy`
    // unlinks the node, and the removal stamps this container structure-dirty,
    // so a destroyed direct child always fails the key check above rather than
    // being replayed from a stale slot.
    if (
      this._retainedPlan?.isClean(
        this._contentRevision,
        this._structureRevision,
        this._transformRevision,
        viewUpdateId,
        builder.backend,
        builder._retentionView,
      )
    ) {
      this._replayRetainedChildren(builder);

      return;
    }

    try {
      this._collectAndCaptureChildren(builder, viewUpdateId);
    } catch (error) {
      this._retainedPlan?.invalidate();

      throw error;
    }
  }

  /**
   * Fast path: this subtree's content/structure revision, the view, and the
   * backend are all unchanged since the last full collect. Direct Drawable
   * children with a captured slot are replayed without cull/bounds/
   * material-key work; every other direct child (Container, or a
   * barrier-having Drawable, or a child that was culled/invisible last
   * capture) still goes through a normal `collect` call, which recurses into
   * its own independent skip decision.
   */
  private _replayRetainedChildren(builder: RenderPlanBuilder): void {
    // Non-null: only called from the isClean-guarded fast path above.
    const cache = this._retainedPlan!;
    const slotCount = cache.slotCount;
    let slotIndex = 0;

    for (let index = 0; index < this._childList.length; index++) {
      const slot = slotIndex < slotCount ? cache.slotAt(slotIndex) : null;

      if (slot !== null && slot.childIndex === index) {
        if (slot.viewDependent) {
          builder._noteViewRead();
        }

        builder._replayRetainedDraw(slot);
        slotIndex++;
      } else {
        // In-bounds: index < length.
        this._childList[index]!.collect(builder, index);
      }
    }
  }

  /**
   * Slow path (today's unmodified behavior): collect every child normally,
   * then snapshot exactly the direct-Drawable children that produced a single
   * `Draw`-kind entry (a plain, non-barrier, visible Drawable) into the
   * cache's pooled retained slots for next frame's fast path: a steady-state
   * recapture allocates zero slot records.
   */
  private _collectAndCaptureChildren(builder: RenderPlanBuilder, viewUpdateId: number): void {
    let sawSlotCandidate = false;

    // Rewind an existing cache's slot pool; a cache created lazily below
    // starts already-begun.
    this._retainedPlan?._beginCapture();

    // Hoisted: every child of this scope is collected at the same depth, so the
    // coverage guarantee is one read for the whole loop.
    const destinationOpaque = builder._destinationOpaque();

    for (let index = 0; index < this._childList.length; index++) {
      // In-bounds: index < length.
      const child = this._childList[index]!;

      // Only a plain, non-barrier drawable can ever produce a retained slot
      // (exactly one Draw entry for itself). Every other child skips the
      // peek/capture bookkeeping entirely -- most containers have no direct
      // drawable children and would otherwise pay pure overhead here. A child
      // whose blend mode only the backdrop compositor can evaluate for this
      // destination is such a child even though it carries no barrier effect.
      if (
        !child._isDrawableForRenderPlan() ||
        child._renderPlanHasBarrierEffects() ||
        (!destinationOpaque && blendModeNeedsBackdrop(child._renderPlanGetBlendMode(), destinationOpaque))
      ) {
        child.collect(builder, index);

        continue;
      }

      sawSlotCandidate = true;

      // The scope is still open, so its entry COUNT is the collected length -
      // the array itself may run past it (see `_peekCurrentScopeEntries`).
      const beforeCount = builder._peekCurrentScopeEntryCount();
      const viewReadVersion = builder._viewReadVersion;

      child.collect(builder, index);

      const afterCount = builder._peekCurrentScopeEntryCount();

      if (afterCount === beforeCount + 1) {
        const entry = builder._peekCurrentScopeEntries()[afterCount - 1]!;

        if (entry.kind === RenderEntryKind.Draw && entry.command.drawable === child) {
          (this._retainedPlan ??= new RetainedPlanCache())._appendSlot(index, entry.command, builder._viewReadVersion !== viewReadVersion);
        }
      }
    }

    // Allocate/refresh the cache only when there is (or once was) anything to
    // retain: a slot candidate this frame, or an already-live cache that must
    // be re-keyed so it cannot go stale-clean.
    if (sawSlotCandidate || this._retainedPlan !== null) {
      (this._retainedPlan ??= new RetainedPlanCache())._commitCapture(
        this._contentRevision,
        this._structureRevision,
        this._transformRevision,
        viewUpdateId,
        builder.backend,
        builder._retentionView,
      );
    }
  }

  /**
   * A container has no geometry of its own, so a point hits it when it hits any
   * child. A {@link RenderNode.hitArea} replaces that union with the shape,
   * which is how a bare layout container becomes clickable in its own right.
   */
  public override contains(x: number, y: number): boolean {
    synchronizeNode(this);

    if (this.hitArea !== null || this._isDrawableForRenderPlan()) {
      return super.contains(x, y);
    }

    const children = this._childList;

    for (let i = 0; i < children.length; i++) {
      // In-bounds: i < length.
      if (children[i]!.contains(x, y)) {
        return true;
      }
    }

    return false;
  }

  /** Child aggregates use a conservative world AABB; childless local geometry keeps its oriented box. @internal */
  public override _isWorldAligned(): boolean {
    return (!this._isDrawableForRenderPlan() && this._childList.length > 0) || super._isWorldAligned();
  }

  /**
   * Keep the child aggregate when lifting container bounds into world space.
   * A rotated aggregate remains a conservative AABB, as in {@link getBounds}.
   * @internal
   */
  public override _getWorldBounds(out?: Rectangle): Rectangle {
    if (this._isDrawableForRenderPlan()) {
      return this._childList.length === 0
        ? super._getWorldBounds(out)
        : this.getLocalBounds().transform(this.getWorldTransform(), out ?? (this._worldBounds ??= new Rectangle()));
    }

    const anchor = this._resolveTransformGroupAnchor();

    if (anchor === null) {
      return this.getBounds(out);
    }

    return this.getBounds().transform(anchor.getWorldTransform(), out ?? (this._worldBounds ??= new Rectangle()));
  }

  public override updateBounds(): this {
    if (this._childList.length === 0) {
      return super.updateBounds();
    }

    const localBounds = this.getLocalBounds();
    // A plain container carries no geometry of its own: its local rect is the
    // empty 0x0 box at the local origin. Merging that unconditionally pins the
    // origin into every aggregate, so a container whose children all sit far
    // away would report an AABB stretching back to its own position.
    const hasLocalContent = localBounds.width !== 0 || localBounds.height !== 0;
    let hasContent = hasLocalContent;

    this._bounds.reset();

    if (hasLocalContent) {
      this._bounds.addRect(localBounds, this.getGlobalTransform());
    }

    // Indexed rather than `for...of`: this runs once per container per frame from
    // the cull walk, and V8 does not scalar-replace the array iterator here -
    // the iterator result objects show up as the single largest steady-state
    // allocation of a scene whose transforms are dirty every frame.
    for (let i = 0; i < this._childList.length; i++) {
      const child = this._childList[i]!;

      if (child.visible) {
        this._bounds.addRect(child.getBounds());
        hasContent = true;
      }
    }

    // Nothing contributed an extent. Fall back to the degenerate local rect so
    // the aggregate stays a real rectangle at this container's own transform -
    // handing out the untouched accumulator would leak its Infinity/-Infinity
    // seed into width/height and every edge accessor.
    if (!hasContent) {
      this._bounds.addRect(localBounds, this.getGlobalTransform());
    }

    return this;
  }

  /** @internal */
  public override _getRenderBounds(): Rectangle {
    if (this._childList.length === 0) {
      return super._getRenderBounds();
    }

    // Viewport/layout containers and external subclasses may intentionally
    // replace the child aggregate with a clipping box. Keep that contract
    // unless the subclass also supplies its own rendering aggregate.
    if (
      this._updateRenderBounds === Container.prototype._updateRenderBounds &&
      (this.updateBounds !== Container.prototype.updateBounds || this.getBounds !== Container.prototype.getBounds)
    ) {
      return this.getBounds();
    }

    this.getGlobalTransform();

    if (this._renderBounds === null || this._renderBoundsDirty || this._renderBoundsTransformVersion !== this._globalTransformVersion) {
      this._renderBounds ??= new Bounds();
      this._updateRenderBounds(this._renderBounds);
      this._renderBoundsTransformVersion = this._globalTransformVersion;
      this._renderBoundsDirty = false;
    }

    return this._renderBounds.getRect();
  }

  /** @internal */
  protected _updateRenderBounds(bounds: Bounds): void {
    const local = this.getLocalBounds();
    let hasContent = local.width !== 0 || local.height !== 0;
    bounds.reset();

    if (hasContent) {
      bounds.addRect(local, this.getGlobalTransform());
    }

    for (let index = 0; index < this._childList.length; index++) {
      const child = this._childList[index]!;

      if (child.visible) {
        bounds.addRect(child._getRenderBounds());
        hasContent = true;
      }
    }

    if (!hasContent) {
      bounds.addRect(local, this.getGlobalTransform());
    }
  }

  /**
   * Destroy this container and every node beneath it.
   *
   * Ownership is by containment: detaching a subtree only unlinks it, so the
   * descendants' GPU-backed resources (cached textures, render
   * textures) and signal listeners would outlive the tree that owned them and
   * leak on every scene change.
   *
   * Idempotent: a second call is a no-op.
   */
  public override destroy(): void {
    // Guarded here as well as in the base: this override's own subtree walk
    // runs before the super call, so the base guard cannot cover it.
    if (this.destroyed) {
      return;
    }

    // Admission and reentrant public calls must see this node as unavailable
    // before a detach or descendant callback can try to reuse it.
    this._lifetimePhase = 1;

    if (this._childState === undefined) {
      super.destroy();

      return;
    }

    // Snapshot before detaching: removeChildren() empties the live array, and a
    // child's own destroy() walks its subtree, so iterating the live list while
    // it is being mutated would skip entries.
    const children = this._childList.length === 0 ? noChildren : [...this._childList];

    // Detach first, so every child leaves the interaction/focus registries and
    // drops its stage while it is still a valid node; only then tear it down.
    let errors: unknown[] | undefined;

    try {
      this.removeChildren();
    } catch (error) {
      (errors ??= []).push(error);
    }

    // A throwing child teardown (a component's onDestroy, a subclass override)
    // must not leave its siblings and this container alive; the first error
    // surfaces once everything is torn down.

    for (const child of children) {
      // A child the caller already destroyed stays destroyed - re-entering its
      // teardown would double-release resources it no longer owns.
      if (!child.destroyed) {
        try {
          child.destroy();
        } catch (error) {
          (errors ??= []).push(error);
        }
      }
    }

    this._retainedPlan?.invalidate();
    this._renderBounds?.destroy();
    this._renderBounds = null;

    try {
      super.destroy();
    } catch (error) {
      (errors ??= []).push(error);
    }

    if (errors !== undefined) {
      throw errors[0];
    }
  }
}
