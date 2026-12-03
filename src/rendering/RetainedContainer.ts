import { logger } from '#core/Logger';
import { nextNodeRevision } from '#core/NodeRevision';
import type { Stage } from '#core/Stage';
import { Bounds } from '#math/Bounds';
import type { RenderPlanBuilder } from '#rendering/plan/RenderPlanBuilder';
import { RetainedGroupFragment } from '#rendering/plan/RetainedGroupFragment';
import { reconcileRetainedTransformRows } from '#rendering/plan/retainedTransformRowPatch';
import type { RenderBackend } from '#rendering/RenderBackend';
import { blendModeNeedsBackdrop } from '#rendering/types';
import type { View } from '#rendering/View';

import { Container } from './Container';
import type { RenderNode } from './RenderNode';

/** Observation window for the retention diagnostic, in fragment builds (~frames). */
const retainedDiagnosticWindow = 120;
/** Invalidated builds within one window that trigger the warning (90% - "effectively every frame"). */
const retainedDiagnosticThreshold = 108;

/**
 * A {@link Container} that declares its subtree "mostly static and/or moves
 * as a whole". While the subtree is unchanged, its whole
 * previously-collected command range is spliced into the render plan - no
 * walk, no per-child culling, no material keys - and moving the container
 * (or the camera) changes only one per-group GPU matrix instead of touching
 * every descendant. Descendants that derive content from the view are
 * recollected when that view changes.
 *
 * Opt-in at construction; there is no runtime toggle. The existing
 * revision contract ({@link RenderNode.invalidateContent} and the automatic
 * bumps on built-in mutation paths) is the entire authoring surface: any
 * content or structure mutation recaptures the subtree, while an eligible
 * transform-only move patches the affected baked transform rows in place when
 * the recording can be reconciled, and recaptures otherwise.
 *
 * Trade-offs of the group-local space convention: descendants
 * resolve group-relative transforms and `getBounds()` inside the group stays
 * group-local; public containment and collision queries use world coordinates.
 * Per-child view culling is disabled inside the group
 * (the group is culled as a whole); particle-extension drawables bake their own
 * transforms and are not group-transform-aware. `PixelSnapMode.Position` IS
 * group-aware - the shader applies the group matrix before rounding the composed
 * device origin, so a position-snapped node inside a translated/scaled group
 * still lands on the device-pixel grid (and stays recordable). Group-wide fades are done
 * per-drawable tint (the engine has no inherited alpha) or via
 * {@link RenderNode.cacheAsTexture}. Nodes with filters/mask/clip/
 * cacheAsTexture are supported as DIRECT children (they stay world-space and
 * re-collect every frame); nesting one deeper pushes ONLY the direct child
 * branch containing it out of the group - that sub-branch renders
 * world-space and re-collects every frame like a direct barrier child, while
 * retention and the group transform stay active for the rest of the group -
 * and warns once in dev builds. Note that any escaped branch keeps the
 * group's fragment off the recorded-instruction tier (barrier entries are
 * not batch-recordable); the group stays on entry replay.
 *
 * World-space queries against nodes inside the group (picking, spatial
 * audio, physics, cross-group math) go through
 * {@link SceneNode.getWorldTransform}, which composes through the boundary
 * and returns the true world matrix.
 *
 * @advanced
 * @example
 * ```ts
 * const world = new RetainedContainer(); // large static tilemap decor
 * world.addChild(...thousandsOfSprites);
 * scene.root.addChild(world);
 * world.setPosition(-cameraX, -cameraY); // one matrix update per frame
 * ```
 */
export class RetainedContainer extends Container {
  private readonly _fragment = new RetainedGroupFragment(this);
  private _fragmentView: View | null = null;
  private _fragmentViewUpdateId = -1;
  private _destroying = false;
  private _groupVersion = 0;
  private _devFragmentBuilds = 0;
  private _devFragmentInvalidations = 0;
  private _devRetentionWarned = false;

  public constructor() {
    super();
    // Arm the transform-move seam on this tree's index: while at least one
    // boundary is live there, own-transform mutations below it record
    // themselves for the group. Balanced by destroy(), and carried to another
    // tree by _setStage().
    this._dirtyIndex().retainConsumer();
  }

  /**
   * @internal - hand this boundary's registration to the index of the tree it
   * is joining. A boundary outlives any single attachment, so the arming has to
   * travel with it; leaving it on the old index would arm an application whose
   * consumers are gone and leave the new one unarmed, which is the one
   * direction that renders stale.
   */
  public override _setStage(stage: Stage | null): void {
    if (this._stage === stage) {
      return;
    }

    const previous = this._dirtyIndex();

    super._setStage(stage);

    const next = this._dirtyIndex();

    if (next !== previous) {
      previous.releaseConsumer();
      next.retainConsumer();
    }
  }

  /**
   * The boundary is ALWAYS engaged: a deep barrier now pushes
   * only its own direct-child branch out of the group via
   * {@link _childEscapesTransformGroup}, and affected descendants pick a flip
   * up lazily through the getGlobalTransform parent-version seam.
   * @internal
   */
  public override get _isTransformGroupBoundary(): boolean {
    return true;
  }

  /**
   * Monotonic stamp of the container's own transform mutations.
   * The retained fragment does not key on it - the group matrix is read live
   * at playback - but diagnostics and tests observe decoupling through it.
   * @internal
   */
  public get _groupMatrixVersion(): number {
    return this._groupVersion;
  }

  /**
   * Own-transform mutations move the whole group: bump the group-matrix
   * version and refresh ancestor bounds flags (the group's world AABB
   * moved), but do NOT content-dirty the fragment - that decoupling is the
   * entire point of the retained tier.
   */
  protected override _markOwnTransformDirty(): void {
    this._groupVersion = nextNodeRevision();
    this._invalidateBoundsFlags();

    // The whole group moved: anchored interactive descendants are hit-tested
    // live, but world-space (escaped) ones are indexed in the world quadtree
    // with bounds captured at insert time and must be re-indexed. The system
    // resolves exactly that set in O(1) (no-op when the group has none).
    this._getStage()?.interaction._notifyTransformGroupMoved(this);
  }

  // ── Group-local bounds aggregate cache ──────────────────────────────────
  // The group-local child aggregate only changes when the SUBTREE changes,
  // which the content/structure revisions already key exactly - a group move
  // (camera pan, every frame) only changes the lift matrix. Cache the
  // aggregate and pay O(1) per move instead of O(children).
  private readonly _groupAggregate = new Bounds();
  /**
   * Direct children whose rects must be re-read on EVERY updateBounds because
   * their bounds move without bumping this container's revisions: barrier
   * children are world-space and follow world ancestors; nested transform
   * groups decouple their own moves from the content revision.
   * Membership is revision-keyed: effect toggles and reparenting bump
   * content/structure, so the list rebuilds exactly when it can change.
   */
  private readonly _liveBoundsChildren: RenderNode[] = [];
  private _aggregateContentRevision = -1;
  private _aggregateStructureRevision = -1;
  private _aggregateTransformRevision = -1;
  private _groupAggregateEmpty = true;
  private _renderGroupAggregate: Bounds | null = null;
  private _renderAggregateContentRevision = -1;
  private _renderAggregateStructureRevision = -1;
  private _renderAggregateTransformRevision = -1;
  private _renderGroupAggregateEmpty = true;

  /**
   * World AABB of the group: children aggregate in group-local space, so
   * the aggregate rect is lifted by the group's own world matrix
   * (group-local aggregate × group matrix). Barrier-bearing direct children
   * escape the group convention and are already world-space.
   *
   * The group-local aggregate is served from a revision-keyed cache;
   * under a rotated group the lifted AABB of the cached union is a slightly
   * looser (still conservative) cover than per-child lifting - fine for the
   * culling/hit-prefilter consumers of container bounds.
   */
  public override updateBounds(): this {
    // Escape membership feeds the live-children split below; refresh it first
    // (revision-keyed, O(1) when the subtree is unchanged).
    this._refreshBranchEscapes();

    const world = this.getGlobalTransform();

    // Single read each: `_contentRevision`/`_structureRevision`/`_transformRevision`
    // are side-effecting getters (they advance the dirty-walk epoch, see
    // SceneNode), so reading each twice here would double that bump for no
    // reason.
    const contentRevision = this._contentRevision;
    const structureRevision = this._structureRevision;
    const transformRevision = this._transformRevision;

    // Keyed on the transform channel too: a descendant transform-only
    // move changes its group-local rect but no longer stamps content,
    // so without the transform key the cached aggregate would go stale.
    if (
      this._aggregateContentRevision !== contentRevision ||
      this._aggregateStructureRevision !== structureRevision ||
      this._aggregateTransformRevision !== transformRevision
    ) {
      this._rebuildGroupAggregate();
      this._aggregateContentRevision = contentRevision;
      this._aggregateStructureRevision = structureRevision;
      this._aggregateTransformRevision = transformRevision;
    }

    this._bounds.reset();

    if (!this._groupAggregateEmpty) {
      this._bounds.addRect(this._groupAggregate.getRect(), world);
    }

    // Index loop, no iterator allocation: this runs on every group move.
    for (let index = 0; index < this._liveBoundsChildren.length; index++) {
      const child = this._liveBoundsChildren[index]!;

      if (child._renderPlanHasBarrierEffects() || this._backdropEscapedChildren.has(child) || this._escapedBranches.has(child)) {
        // World-space escape (own barrier, or a deep-barrier branch): no lift.
        this._bounds.addRect(child.getBounds());
      } else {
        // Nested transform group: group-local rect, lift like the aggregate.
        this._bounds.addRect(child.getBounds(), world);
      }
    }

    // No aggregate and no live children: keep a degenerate rect at the group's
    // own transform instead of the untouched Infinity/-Infinity accumulator.
    if (this._groupAggregateEmpty && this._liveBoundsChildren.length === 0) {
      this._bounds.addRect(this.getLocalBounds(), world);
    }

    return this;
  }

  /** Rebuild the cached group-local aggregate + the live-children list (see the block comment above {@link updateBounds}). */
  private _rebuildGroupAggregate(): void {
    const localBounds = this.getLocalBounds();
    // Same origin-pinning trap as `Container.updateBounds`: a group without own
    // geometry must not seed its aggregate with the empty local rect.
    const hasLocalContent = localBounds.width !== 0 || localBounds.height !== 0;

    this._groupAggregate.reset();
    this._groupAggregateEmpty = !hasLocalContent;
    this._liveBoundsChildren.length = 0;

    if (hasLocalContent) {
      this._groupAggregate.addRect(localBounds);
    }

    for (let index = 0; index < this._children.length; index++) {
      const child = this._children[index]!;

      if (!child.visible) {
        continue;
      }

      // Escaped branches are world-space: they follow the container's own
      // moves, which bump no revision - like barrier children they must be
      // re-read live. Nested groups decouple their own moves the same way.
      if (
        child._renderPlanHasBarrierEffects() ||
        this._backdropEscapedChildren.has(child) ||
        this._escapedBranches.has(child) ||
        child instanceof RetainedContainer ||
        child._isTransformGroupBoundary
      ) {
        this._liveBoundsChildren.push(child);
      } else {
        this._groupAggregate.addRect(child.getBounds());
        this._groupAggregateEmpty = false;
      }
    }
  }

  /** @internal */
  protected override _updateRenderBounds(bounds: Bounds): void {
    // Reuse the public aggregate's revision-keyed escape/live-child split.
    this.getBounds();
    const world = this.getGlobalTransform();

    if (
      this._renderGroupAggregate === null ||
      this._renderAggregateContentRevision !== this._aggregateContentRevision ||
      this._renderAggregateStructureRevision !== this._aggregateStructureRevision ||
      this._renderAggregateTransformRevision !== this._aggregateTransformRevision
    ) {
      this._renderGroupAggregate ??= new Bounds();
      this._renderGroupAggregate.reset();
      const local = this.getLocalBounds();
      this._renderGroupAggregateEmpty = local.width === 0 && local.height === 0;

      if (!this._renderGroupAggregateEmpty) {
        this._renderGroupAggregate.addRect(local);
      }

      for (let index = 0; index < this._children.length; index++) {
        const child = this._children[index]!;

        if (
          child.visible &&
          !child._renderPlanHasBarrierEffects() &&
          !this._backdropEscapedChildren.has(child) &&
          !this._escapedBranches.has(child) &&
          !child._isTransformGroupBoundary
        ) {
          this._renderGroupAggregate.addRect(child._getRenderBounds());
          this._renderGroupAggregateEmpty = false;
        }
      }

      this._renderAggregateContentRevision = this._aggregateContentRevision;
      this._renderAggregateStructureRevision = this._aggregateStructureRevision;
      this._renderAggregateTransformRevision = this._aggregateTransformRevision;
    }

    bounds.reset();

    if (!this._renderGroupAggregateEmpty) {
      bounds.addRect(this._renderGroupAggregate.getRect(), world);
    }

    for (let index = 0; index < this._liveBoundsChildren.length; index++) {
      const child = this._liveBoundsChildren[index]!;
      const escaped = child._renderPlanHasBarrierEffects() || this._backdropEscapedChildren.has(child) || this._escapedBranches.has(child);
      bounds.addRect(child._getRenderBounds(), escaped ? undefined : world);
    }

    if (this._renderGroupAggregateEmpty && this._liveBoundsChildren.length === 0) {
      bounds.addRect(this.getLocalBounds(), world);
    }
  }

  /** @internal */
  protected override _collectContent(builder: RenderPlanBuilder): void {
    if (this._children.length === 0) {
      return;
    }

    const view = builder._retentionView;
    const viewMatches = this._fragmentView === null || (this._fragmentView === view && this._fragmentViewUpdateId === view.updateId);

    // A recorded draw can no longer outlive its drawable: `SceneNode.destroy`
    // unlinks the node, and that removal stamps every ancestor up to this
    // boundary structure-dirty, so a destroyed descendant always fails the key
    // check below instead of being replayed out of the recorded bundle.
    // Clean, or dirty only on or below a live re-dispatch record - a child
    // mask's rect moved - which the capture holds nothing about.
    if (
      viewMatches &&
      (this._fragment.isClean(this._contentRevision, this._structureRevision, builder.backend) ||
        this._fragment.reconcileLiveEntryChanges(
          this._contentRevision,
          this._structureRevision,
          builder.backend,
          this,
          builder._destinationOpaque(),
        ))
    ) {
      if (this._fragmentView !== null) {
        // Enclosing captures inherit the dependency even when this group replays.
        builder._noteViewRead();
      }

      // A content/structure-clean frame may still carry transform-only
      // descendant moves, since an own-transform move no longer content-
      // dirties. The recorded instruction set's baked transform rows are stale
      // for those nodes - patch the changed rows in place (O(k)), or drop the
      // recording so entry replay re-reads live transforms this frame.
      if (!this._fragment.transformMarksProvable || this._fragment.hasUnseenTransformMarks()) {
        this._reconcileTransformRows(builder.backend);
      }

      // Fast tier: a valid recorded instruction set splices
      // as an EMPTY scope - the player replays O(batches), the optimizer sees
      // nothing. Falls through the ladder: instruction replay -> entry replay
      // -> plain collect; every gate failure degrades to today's
      // correct behavior, never to wrong pixels.
      const set = this._fragment.instructions;

      if (set !== null && builder._markCurrentScopeRetained(set)) {
        this._fragment.markReplayed();

        if (__DEV__) {
          this._trackRetention(false);
        }

        return;
      }

      // The whole-range splice: no walk, no cull, no material
      // keys. The key deliberately omits View.updateId (group-level culling
      // makes the fragment view-independent - the camera-pan win) and the
      // container's own transform (a move only changes the group matrix).
      builder._replayRetainedFragment(this._fragment.entries, this._fragment.entryCount);
      this._fragment.markReplayed();
      // Record-on-first-clean-frame: this clean playback
      // is the recording source; the player captures it if the backend
      // implements the hooks and the fragment is recordable.
      builder._armRetainedRecord(this._fragment);

      if (__DEV__) {
        this._trackRetention(false);
      }

      return;
    }

    // For the retention diagnostic, a dirty build "invalidates" whenever prior
    // retention state existed - a live capture OR an active suppression
    // window - so per-frame thrash keeps counting as invalidation
    // even while suppressed frames no longer carry a capture.
    const invalidated = this._fragment.hasCapture || this._fragment.captureSuppressed;
    // Thrash suppression: when the previous captures were
    // never replayed, this dirty frame skips the snapshot entirely and pays
    // only the plain collect.
    const suppressCapture = this._fragment.shouldSuppressCapture(this._contentRevision, this._structureRevision);

    const viewReadVersion = builder._viewReadVersion;

    for (let index = 0; index < this._children.length; index++) {
      // In-bounds: index < length.
      this._children[index]!.collect(builder, index);
    }

    if (__DEV__) {
      this._trackRetention(invalidated);
    }

    if (!suppressCapture) {
      this._fragmentView = builder._viewReadVersion === viewReadVersion ? null : view;
      this._fragmentViewUpdateId = view.updateId;
      this._fragment.capture(
        this._contentRevision,
        this._structureRevision,
        builder.backend,
        builder._peekCurrentScopeEntries(),
        builder._peekCurrentScopeEntryCount(),
      );
    }
  }

  /**
   * Reconcile the marked transform-only moves against the recorded instruction
   * set before replay.
   *
   * This group owns a move exactly when it is the NEAREST enclosing boundary:
   * a move below a nested group belongs to that group's own rows, and one
   * outside this subtree belongs to another consumer entirely. Of the moves it
   * does own, only DIRECT drawable children are in its patch contract - a
   * deeper one has no row here, so the recording is dropped and the frame
   * entry-replays with live transforms and re-records. The mechanics live in
   * {@link reconcileRetainedTransformRows}; the render-root representation
   * shares them with a wider ownership rule.
   */
  private _reconcileTransformRows(backend: RenderBackend): void {
    reconcileRetainedTransformRows(
      this._fragment,
      backend,
      node => this._ownsMove(node),
      node => (node.parent as unknown as RetainedContainer) === this,
    );
  }

  /** Whether this group is the nearest transform-group boundary above `node`. */
  private _ownsMove(node: RenderNode): boolean {
    let parent = node.parent;

    while (parent !== null) {
      if (parent._isTransformGroupBoundary) {
        return (parent as unknown as RetainedContainer) === this;
      }

      parent = parent.parent;
    }

    return false;
  }

  /**
   * Release the retained GPU instruction set and fragment cache, then destroy
   * this container and its subtree.
   *
   * A retained fragment keeps the whole previously-collected command range -
   * including a child's resources - until a structural change drops it.
   * Destroying a descendant on its own is safe regardless of call order:
   * {@link SceneNode.destroy} unlinks the node from its parent, and that
   * removal bumps the structure revision up to this boundary, which drops the
   * fragment instead of replaying freed resources.
   */
  public override destroy(): void {
    if (this.destroyed || this._destroying) {
      return;
    }

    this._destroying = true;

    try {
      // dispose(): invalidates AND releases the retained GPU bundle.
      this._fragment.dispose();
      this._groupAggregate.destroy();
      this._renderGroupAggregate?.destroy();
      this._renderGroupAggregate = null;
      this._liveBoundsChildren.length = 0;
      this._escapedBranches.clear();
      this._backdropEscapedChildren.clear();

      super.destroy();
    } finally {
      this._destroying = false;

      // Unlinking transfers the registration; release it on the final index even if a child teardown throws.
      if (this.destroyed) {
        this._dirtyIndex().releaseConsumer();
      }
    }
  }

  /**
   * Dev diagnostic: count fragment builds vs invalidations over a
   * tumbling window and warn ONCE when this container invalidates on
   * effectively every frame - the retention is pure overhead there (the
   * reference's retained arm measured 1.5x slower than immediate mode on
   * fully-dynamic content). Dev builds only; stripped from production via
   * the __DEV__ guard at the call sites.
   */
  private _trackRetention(invalidated: boolean): void {
    if (this._devRetentionWarned) {
      return;
    }

    this._devFragmentBuilds++;

    if (invalidated) {
      this._devFragmentInvalidations++;
    }

    if (this._devFragmentBuilds < retainedDiagnosticWindow) {
      return;
    }

    if (this._devFragmentInvalidations >= retainedDiagnosticThreshold) {
      this._devRetentionWarned = true;
      logger.warn(
        `RetainedContainer${this.name ? ` '${this.name}'` : ''} invalidated its retained fragment on ` +
          `${this._devFragmentInvalidations} of the last ${this._devFragmentBuilds} frames — the retention is pure ` +
          `overhead here. Remove the RetainedContainer boundary or split the dynamic children out of the group.`,
        { source: 'rendering' },
      );
    }

    this._devFragmentBuilds = 0;
    this._devFragmentInvalidations = 0;
  }

  private _escapeCheckContent = -1;
  private _escapeCheckStructure = -1;
  /**
   * The destination coverage guarantee {@link _refreshBranchEscapes} last
   * observed, and the key the refresh is held to. `true` until a collect
   * reports otherwise, so a boundary that has never been collected answers as
   * it did before backdrop routing existed.
   */
  private _escapeDestinationOpaque = true;
  private _escapeDestinationKey = true;

  private _deepBarrierWarned = false;
  /**
   * Direct children whose subtrees contain a deep barrier: they
   * escape the group - world-space transforms, effect-less barrier wrap at
   * collect, live re-dispatch on fragment replay - while their siblings keep
   * retention and the group transform. Membership is revision-keyed by
   * {@link _refreshBranchEscapes}.
   */
  private readonly _escapedBranches = new Set<RenderNode>();
  /**
   * Direct children that have no barrier effect of their own but do draw under
   * a {@link BlendModes.Multiply} equation the
   * destination cannot be trusted to make exact - the backdrop compositor has to
   * evaluate them, and its composite happens in world space, so they escape the
   * group for as long as that holds. Held here rather than on the node because
   * the answer belongs to the target being collected into, which only a collect
   * knows, while the escape is read from transform resolution and world-space
   * queries at any time. Re-derived by {@link _refreshBranchEscapes} whenever
   * the revisions or the observed coverage guarantee move.
   */
  private readonly _backdropEscapedChildren = new Set<RenderNode>();

  /** @internal */
  public override collect(builder: RenderPlanBuilder, seq?: number): void {
    // Re-evaluate branch escapes BEFORE culling/bounds run, so an escape
    // flip never mixes spaces within one frame. Skipped entirely
    // while the subtree revisions are unchanged.
    this._refreshBranchEscapes(builder);
    super.collect(builder, seq);
  }

  /**
   * @internal - the transform-seam and collect-time query for the sub-branch
   * escape. Lazily refreshes the revision-keyed escape set so every
   * consumer (getGlobalTransform seam, plan builder, interaction anchors)
   * observes the same membership.
   */
  public override _childEscapesTransformGroup(child: RenderNode): boolean {
    this._refreshBranchEscapes();

    return this._escapedBranches.has(child) || this._backdropEscapedChildren.has(child);
  }

  /**
   * Sub-branch escape decision. Re-scans the subtree only when its
   * content/structure revisions changed since the last check - every effect
   * toggle and attach/detach bumps them, so the runtime-toggle path
   * invalidates for free, and the scan cost lands only on frames that
   * already pay an O(subtree) re-collect. The destination coverage guarantee is
   * part of the key for the same reason: it is what decides whether a
   * {@link BlendModes.Multiply} child is drawn
   * through the backdrop compositor at all.
   *
   * `builder` is the collect in progress. Without it - a transform resolution
   * or a world-space query calling in - the guarantee observed by the last
   * collect is kept, which is the one that is still true of the frame being
   * resolved: a target is only ever drawn into by a collect.
   */
  private _refreshBranchEscapes(builder?: RenderPlanBuilder): void {
    const destinationOpaque = builder === undefined ? this._escapeDestinationOpaque : builder._destinationOpaque();

    if (
      this._escapeCheckContent === this._contentRevision &&
      this._escapeCheckStructure === this._structureRevision &&
      this._escapeDestinationKey === destinationOpaque
    ) {
      return;
    }

    this._escapeCheckContent = this._contentRevision;
    this._escapeCheckStructure = this._structureRevision;
    this._escapeDestinationKey = destinationOpaque;
    this._escapeDestinationOpaque = destinationOpaque;

    let changed = false;
    let escapedCount = 0;

    for (let index = 0; index < this._children.length; index++) {
      const child = this._children[index]!;
      // A direct barrier child escapes on its own (supported, world-space
      // wholesale), so its subtree is skipped, and so is one already out of the
      // group over this destination. Only Containers can hold a deep barrier.
      const escapes =
        !child._renderPlanHasBarrierEffects() &&
        !this._needsBackdropCompositor(child, destinationOpaque) &&
        child instanceof Container &&
        this._scanForBarriers(child, destinationOpaque);

      const backdropEscapes = this._needsBackdropCompositor(child, destinationOpaque);

      if (backdropEscapes !== this._backdropEscapedChildren.has(child)) {
        if (backdropEscapes) {
          this._backdropEscapedChildren.add(child);
        } else {
          this._backdropEscapedChildren.delete(child);
        }

        this._notifyBranchSpaceFlipped(child);
        changed = true;
      }

      if (escapes) {
        escapedCount++;

        if (!this._escapedBranches.has(child)) {
          this._escapedBranches.add(child);
          this._notifyBranchSpaceFlipped(child);
          changed = true;
        }
      } else if (this._escapedBranches.delete(child)) {
        this._notifyBranchSpaceFlipped(child);
        changed = true;
      }
    }

    // Drop members that are no longer children (the reparent/removal is what
    // bumped the structure revision and got us here). Their new space is the
    // new parent's business; the removal path already notified interaction.
    if (this._escapedBranches.size > escapedCount) {
      for (const branch of this._escapedBranches) {
        if (branch.parent !== this) {
          this._escapedBranches.delete(branch);
          changed = true;
        }
      }
    }

    // Same for the backdrop set, which has no count to compare against - its
    // membership is a per-child test rather than a branch's subtree scan.
    for (const child of this._backdropEscapedChildren) {
      if (child.parent !== this) {
        this._backdropEscapedChildren.delete(child);
        changed = true;
      }
    }

    if (!changed) {
      return;
    }

    // Spaces flipped under at least one branch: the fragment (captured in
    // the other space) and the aggregate bounds must drop immediately. While
    // any branch is escaped the fragment can never record instructions
    // (barrier records are not batch-recordable), so the retained GPU bundle
    // is released with it; a fully re-engaged group keeps the grow-only
    // bundle for the next recording.
    if (this._escapedBranches.size > 0) {
      this._fragment.dispose();
    } else {
      this._fragment.invalidate();
    }

    this._invalidateBoundsFlags();

    if (__DEV__ && this._escapedBranches.size > 0 && !this._deepBarrierWarned) {
      this._deepBarrierWarned = true;
      logger.warn(
        `RetainedContainer${this.name ? ` '${this.name}'` : ''} contains a node with filters/mask/clip/cacheAsTexture ` +
          'nested deeper than one level below the group boundary. That sub-branch leaves the transform group and ' +
          're-collects in world space every frame — retention and the group transform stay active for the rest of ' +
          'the group — until the effect-bearing node is moved up to a direct child of the group or out of it.',
        { source: 'rendering' },
      );
    }
  }

  /**
   * An escape flip changes the transform SPACE of the whole branch without
   * touching its bounds flags or revisions, so spatial-index consumers
   * (InteractionSystem buckets nodes by group anchor) must be told per-node.
   * The system filters to tracked interactive nodes (O(1) Set-miss for the
   * rest); flips are rare and already pay an O(subtree) barrier scan, so the
   * walk is in budget - and it is scoped to the flipped branch only,
   * never the whole group.
   */
  private _notifyBranchSpaceFlipped(branch: RenderNode): void {
    branch._getStage()?.interaction._notifyBoundsInvalidated(branch);

    if (branch instanceof Container) {
      this._notifySubtreeBoundsInvalidated(branch);
    }
  }

  /** Depth-first bounds-invalidation notification for every descendant (see the flip comment above). */
  private _notifySubtreeBoundsInvalidated(container: Container): void {
    for (const child of container.children) {
      child._getStage()?.interaction._notifyBoundsInvalidated(child);

      if (child instanceof Container) {
        this._notifySubtreeBoundsInvalidated(child);
      }
    }
  }

  private _scanForBarriers(container: Container, destinationOpaque: boolean): boolean {
    // Uses the public `children` getter: protected `_children` of OTHER
    // Container instances is not accessible from a subclass in TypeScript.
    for (const child of container.children) {
      if (child._renderPlanHasBarrierEffects() || this._needsBackdropCompositor(child, destinationOpaque)) {
        return true;
      }

      if (child instanceof Container && this._scanForBarriers(child, destinationOpaque)) {
        return true;
      }
    }

    return false;
  }

  /**
   * Whether `child` is drawn through the backdrop compositor rather than the
   * fixed-function pipeline, because of what it is (a barrier effect) or where
   * it is going (a destination that cannot prove full coverage under a
   * {@link BlendModes.Multiply} equation).
   */
  private _needsBackdropCompositor(child: RenderNode, destinationOpaque: boolean): boolean {
    return blendModeNeedsBackdrop(child._renderPlanGetBlendMode(), destinationOpaque);
  }
}
