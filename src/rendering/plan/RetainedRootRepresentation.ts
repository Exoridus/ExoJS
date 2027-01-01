import { type ReadonlyRectangle, Rectangle } from '#math/Rectangle';
import type { RenderBackend } from '#rendering/RenderBackend';
import type { RenderNode } from '#rendering/RenderNode';
import type { View } from '#rendering/View';

import { DerivedRootProduct } from './DerivedRootProduct';
import type { DerivedSelectionState } from './DerivedSelectionState';
import {
  type PersistentSlotBackend,
  type PersistentSlotBundle,
  type PersistentSlotDrawRecord,
  sourceShapeAllowsPersistentSlots,
  supportsPersistentSlots,
} from './persistentSlotDraw';
import { RenderRootSource } from './RenderRootSource';
import type { ScopeEntry } from './RenderScope';
import { type RenderTargetIdentity, RetainedCaptureSlot } from './RetainedCaptureSlot';
import type { RetainedGroupFragment } from './RetainedGroupFragment';

/** Four simultaneous presentations retain independent captures; further keys use bounded LRU eviction. */
const MAX_CAPTURE_SLOTS = 4;

/**
 * The automatic persistent render representation of one **render root** - the
 * node handed to `RenderingContext.render()` / `renderTo()` / `capture()` or
 * to `RenderNode.render()`. Created lazily by the node
 * ({@link RenderNode._retainedRootRepresentation}) and disposed with it.
 *
 * It reuses {@link RetainedGroupFragment} as its derived product (the entry
 * snapshot plus the recorded instruction set) and adds the keys a root needs
 * that a {@link RetainedContainer} deliberately does not:
 *
 * - the subtree's TRANSFORM revision - a plain container has no group matrix;
 *   safe row patches reconcile descendant movement, otherwise it re-collects;
 * - the root's own global-transform stamp - a render root is not a closed
 *   dependency boundary, so an ancestor ABOVE it moving must invalidate even
 *   though it stamps none of the root's revisions;
 * - the backend's render target - compiled products are pass/target-specific,
 *   so a root drawn to more than one target holds one product per target (see
 *   {@link selectCaptureSlot});
 * - the view SELECTION (see {@link isClean}) - per-child culling is view
 *   dependent even though the captured records are not.
 *
 * Unlike a `RetainedContainer` this changes no scene-graph semantics: children
 * keep world-space transforms, per-child culling, and their own bounds
 * convention. The representation only decides whether the frame is rebuilt from
 * the scene graph or replayed.
 * @internal
 */
export class RetainedRootRepresentation {
  /**
   * The products this root holds, most recently used first, one per
   * (backend, render target, presentation) key. Kept as a short array rather than a map: it
   * is at most {@link MAX_CAPTURE_SLOTS} long, so a linear scan is the whole
   * lookup and the order doubles as the eviction order.
   */
  private readonly _captureSlots: RetainedCaptureSlot[];
  /** The slot the current draw reads and writes; see {@link selectCaptureSlot}. */
  private _capture: RetainedCaptureSlot;
  /** The render root this representation belongs to; every product below it answers for that subtree. */
  private readonly _root: RenderNode;

  public constructor(root: RenderNode) {
    this._root = root;
    this._captureSlots = [new RetainedCaptureSlot(root)];
    this._capture = this._captureSlots[0]!;
  }

  /**
   * Point this representation at the product held for `backend` drawing into
   * `target` through `view`, evicting the least recently used one when a new incompatible presentation arrives and
   * the set is full. Call once per draw, before anything else on the capture
   * tier is asked or told.
   *
   * Everything from here to {@link commitCapture} then reads one product and is
   * unaware of the others, which is what keeps the tier's reasoning about views,
   * cull rects and thrash unchanged from when there was a single field.
   */
  public selectCaptureSlot(backend: RenderBackend, target: RenderTargetIdentity | null, view: View = backend.view): void {
    const slots = this._captureSlots;
    // Authored presentations have a stable identity. Legacy ad-hoc projections
    // (including a new View per camera step) retain target-keyed source promotion.
    const presentation = view.root === this._root ? view : null;
    let emptyIndex = -1;

    for (let index = 0; index < slots.length; index++) {
      const slot = slots[index]!;

      if (slot.matchesKey(backend, target, presentation)) {
        this._promote(index);
        this._capture = slot;

        return;
      }

      if (!slot.hasCapture && emptyIndex === -1) {
        emptyIndex = index;
      }
    }

    // Compatible static captures still share their instructions. A different
    // camera only needs its own slot when selection or generated geometry differs.
    for (let index = 0; index < slots.length; index++) {
      const slot = slots[index]!;

      if (slot.matchesKey(backend, target) && slot.acceptsView(view)) {
        this._promote(index);
        this._capture = slot;

        return;
      }
    }

    // Reuse an aborted/empty product before allocating or evicting valid work.
    let reused: RetainedCaptureSlot;

    if (emptyIndex !== -1) {
      reused = slots[emptyIndex]!;
    } else {
      reused = slots.length < MAX_CAPTURE_SLOTS ? this._addSlot() : slots[slots.length - 1]!;
    }

    reused.retarget(backend, target, presentation);
    this._promote(slots.indexOf(reused));
    this._capture = reused;
  }

  /** Move the slot at `index` to the front of the eviction order. */
  private _promote(index: number): void {
    if (index > 0) {
      const slot = this._captureSlots[index]!;

      for (let at = index; at > 0; at--) {
        this._captureSlots[at] = this._captureSlots[at - 1]!;
      }

      this._captureSlots[0] = slot;
    }
  }

  private _addSlot(): RetainedCaptureSlot {
    const slot = new RetainedCaptureSlot(this._root);

    this._captureSlots.push(slot);

    return slot;
  }

  /** The product the selected slot holds - the recorded entries and instruction set. */
  public get fragment(): RetainedGroupFragment {
    return this._capture.fragment;
  }

  public reconcileContent(contentRevision: number, root: RenderNode, destinationOpaque: boolean): boolean {
    if (!this._capture.reconcileContent(contentRevision, root, destinationOpaque)) {
      return false;
    }

    // A change the capture absorbed - a tint written into its rows, the effect
    // of a live entry it re-dispatches anyway - leaves the products describing
    // the scene, so the build gate counts the frame as one whose content it
    // already knew. Without this a mask that moves on every frame would never
    // repeat a content key, and the root it clips could never earn a source.
    if (this._capture.rebuildContent !== -1) {
      this._capture.rebuildContent = contentRevision;
    }

    return true;
  }

  public isCleanIgnoringTransform(contentRevision: number, structureRevision: number, ancestryStamp: number, view: View): boolean {
    return this._capture.isCleanIgnoringTransform(contentRevision, structureRevision, ancestryStamp, view);
  }

  public reconcileTransform(transformRevision: number, view: View, backend: RenderBackend, root: RenderNode): boolean {
    return this._capture.reconcileTransform(transformRevision, view, backend, root);
  }

  public markReplayed(): void {
    this._capture.markReplayed();
  }

  public shouldSuppressCapture(contentRevision: number, structureRevision: number, transformRevision: number, view: View): boolean {
    return this._capture.shouldSuppressCapture(contentRevision, structureRevision, transformRevision, view);
  }

  public beginCapture(cullRect: ReadonlyRectangle): void {
    this._capture.beginCapture(cullRect);
  }

  /** A failed collection is neither a reusable capture nor source-promotion evidence. */
  public abortCapture(): void {
    this._capture.invalidate();
    this._capture.rebuildStreak = 0;
    this._capture.rebuildContent = -1;
    this._capture.rebuildStructure = -1;
    this._capture.rebuildAncestry = -1;
    this._capture.rebuildTransform = -1;
  }

  public noteViewRead(): void {
    this._capture.noteViewRead();
  }

  public noteKept(rect: ReadonlyRectangle): void {
    this._capture.noteKept(rect);
  }

  public noteKeptCoords(minX: number, minY: number, maxX: number, maxY: number): void {
    this._capture.noteKeptCoords(minX, minY, maxX, maxY);
  }

  public noteCulled(): void {
    this._capture.noteCulled();
  }

  public commitCapture(
    contentRevision: number,
    structureRevision: number,
    transformRevision: number,
    ancestryStamp: number,
    view: View,
    backend: RenderBackend,
    entries: readonly ScopeEntry[],
    entryCount: number,
  ): void {
    this._capture.commitCapture(contentRevision, structureRevision, transformRevision, ancestryStamp, view, backend, entries, entryCount);
  }

  /**
   * The persistent items this root can re-select from, or `null` while it has
   * never needed them.
   *
   * Lazily created on purpose: the items are the dominant new memory cost at a
   * large node count (one record per drawable in the WHOLE subtree, on screen or
   * not), and a root whose camera never leaves its capture margin never has a
   * use for them. Only a root that actually re-selects pays for one.
   *
   * Owned here rather than beside the fragment because the source is the
   * backend- and frame-NEUTRAL half: the keys that are not - view selection,
   * render target, backend identity - stay on this class.
   *
   * Root-only, and not for want of a second consumer: a `RetainedContainer`
   * suppresses per-child culling inside its boundary, so it has no re-selection
   * to make and holds none of this (see {@link RenderRootSource}). The layer the
   * two tiers do share is the one below - the fragment's pooled records and the
   * capture-thrash rule.
   */
  private _source: RenderRootSource | null = null;
  /**
   * The view-dependent half of the persistent state: which items this root's
   * camera admits, and the delta against the previous selection.
   *
   * Owned HERE rather than on the source for the same reason the view key is:
   * the source describes what the subtree contains and is valid for any camera,
   * membership is an answer about one. Created together with the first
   * selection, released with the source.
   */
  private _derivedProduct: DerivedRootProduct | null = null;
  private _slotBundle: PersistentSlotBundle | null = null;
  private _slotBackend: RenderBackend | null = null;
  private _slotGeneration = -1;
  /** Remembered refusal, so an ineligible source is not re-examined every frame. */
  private _slotsRefused = false;
  private _slotRecord: PersistentSlotDrawRecord | null = null;
  private readonly _slotCullRect = new Rectangle();
  private _hasSlotCullRect = false;
  /**
   * The root producer itself read the view during discovery, so there is no
   * persistable source at any granularity - attribution to the outermost
   * producer covers the entire subtree.
   *
   * Sticky across invalidation: it is a property of what the root node DOES
   * during collect, not of the content it holds, so re-running the walk on the
   * next view change would reach the same conclusion at the same cost.
   */
  private _sourceUnbuildable = false;

  /** The persistent items, or `null` while this root has never built any. */
  public get source(): RenderRootSource | null {
    return this._source;
  }

  /** The persistent items, created on first use. */
  public ensureSource(): RenderRootSource {
    return (this._source ??= new RenderRootSource(this._root));
  }

  /** This root's membership state, or `null` while it has never selected. */
  public get derivedProduct(): DerivedRootProduct | null {
    return this._derivedProduct;
  }

  /** This root's membership state, created on first use. */
  public ensureDerivedProduct(): DerivedRootProduct {
    return (this._derivedProduct ??= new DerivedRootProduct());
  }

  /**
   * The backend's persistent slot store for the current source, acquiring it on
   * first use, or `null` when this root does not qualify for the indexed path.
   *
   * Decided once per source rather than per frame. Eligibility is a property of
   * the source's content - its draw order, its materials, its texture set - and
   * none of that changes while the source stays usable; asking again every frame
   * would put a walk over every item back on the path the whole design exists to
   * keep off it. A refusal is remembered for the same reason.
   *
   * A backend switch drops the answer along with the resources: which draws
   * batch together is the new backend's rule, and the old one's GPU objects mean
   * nothing to it.
   */
  public persistentSlots(source: RenderRootSource, backend: RenderBackend): PersistentSlotBundle | null {
    if (this._slotBackend !== backend) {
      this.releasePersistentSlots();
      this._slotBackend = backend;
    }

    if (this._slotBundle !== null) {
      return this._slotBundle.generation === this._slotGeneration ? this._slotBundle : this._reacquirePersistentSlots(source, backend);
    }

    if (this._slotsRefused) {
      return null;
    }

    return this._reacquirePersistentSlots(source, backend);
  }

  /**
   * Whether every slot the backend holds is still the one the plan believes it
   * wrote. False after a generation bump - device restore, a store the backend
   * had to reallocate - which is the signal that the next selection must treat
   * every visible item as entering.
   */
  public get persistentSlotsIntact(): boolean {
    return this._slotBundle !== null && this._slotBundle.generation === this._slotGeneration;
  }

  /** The store this root currently holds, without acquiring one. */
  public get heldPersistentSlots(): PersistentSlotBundle | null {
    return this.persistentSlotsIntact ? this._slotBundle : null;
  }

  private _reacquirePersistentSlots(source: RenderRootSource, backend: RenderBackend): PersistentSlotBundle | null {
    this.releasePersistentSlots();
    this._slotBackend = backend;

    const hooks = backend as PersistentSlotBackend;

    if (!supportsPersistentSlots(hooks) || !sourceShapeAllowsPersistentSlots(source)) {
      this._slotsRefused = true;

      return null;
    }

    const bundle = hooks._acquirePersistentSlots!(source);

    if (bundle === null) {
      this._slotsRefused = true;

      return null;
    }

    this._slotBundle = bundle;
    this._slotGeneration = bundle.generation;

    return bundle;
  }

  /**
   * Drop the slot store and refuse the indexed path for as long as this source
   * lives - the backend has answered that it cannot represent the root.
   *
   * Sticky for the same reason an acquisition refusal is: the answer is a
   * property of the source and the device, so asking again next frame would
   * re-run the backend's walk over every item to be told the same thing. A
   * rebuilt source releases the representation and with it the refusal.
   */
  public refusePersistentSlots(backend: RenderBackend): void {
    this.releasePersistentSlots();
    this._slotBackend = backend;
    this._slotsRefused = true;
  }

  /** Drop the slot store (source invalidation, backend switch, root destroy). */
  public releasePersistentSlots(): void {
    this._slotBundle?.destroy?.();
    this._slotBundle = null;
    this._slotBackend = null;
    this._slotGeneration = -1;
    this._slotsRefused = false;
    this._hasSlotCullRect = false;
    this._slotRecord = null;
    this._derivedProduct?.slots.release();
  }

  /**
   * The draw record handed to the player, mutated in place across frames.
   *
   * `order` and the mark arrays are the selection state's own, whose identities
   * survive every update, so the record is written once per selection rather
   * than allocated per frame.
   */
  public persistentDrawRecord(bundle: PersistentSlotBundle, slots: DerivedSelectionState): PersistentSlotDrawRecord {
    bundle.invalidateOrder?.();

    const record = (this._slotRecord ??= {
      bundle,
      order: slots.order,
      count: slots.orderCount,
      markPositions: slots.markPositions,
      markEntries: slots.markEntries,
      markCount: slots.markCount,
    });

    record.bundle = bundle;
    record.order = slots.order;
    record.count = slots.orderCount;
    record.markPositions = slots.markPositions;
    record.markEntries = slots.markEntries;
    record.markCount = slots.markCount;

    return record;
  }

  /** The record from the last selection, or `null` when there has been none. */
  public get lastPersistentDraw(): PersistentSlotDrawRecord | null {
    return this._slotRecord;
  }

  /**
   * Whether `view` still lies inside the rect the last indexed selection
   * admitted against - i.e. whether its order stream is still the right answer.
   *
   * Same argument as the capture margin, applied one tier down: a selection that
   * culled against a rect ENCLOSING the view admitted everything any view inside
   * that rect admits, so a camera step that stays within it re-issues the same
   * draw unchanged. That is what keeps the common frame at one draw call instead
   * of a membership query over the whole source.
   */
  public persistentSelectionCovers(view: View): boolean {
    return this._hasSlotCullRect && this._slotCullRect.containsRect(view.getBounds());
  }

  /** Remember the rect the indexed selection admitted against. */
  public notePersistentSelection(cullRect: ReadonlyRectangle): void {
    this._slotCullRect.set(cullRect.x, cullRect.y, cullRect.width, cullRect.height);
    this._hasSlotCullRect = true;
  }

  /** Force the next frame back through a full membership query. */
  public invalidatePersistentSelection(): void {
    this._hasSlotCullRect = false;
  }

  /**
   * Consecutive rebuild frames whose STRUCTURE revision had moved since the
   * previous one - the signature of a scene adding and removing nodes.
   *
   * The second gate into a source, and the one the current capture streak cannot
   * be: a churning scene never produces two frames that found the subtree
   * unchanged, so without this it could never earn the items its frames would
   * then be served from. Structure specifically, and not content or transform,
   * because the structure delta is the only thing that can absorb such a frame -
   * a scene that merely moves is already better served by a collect that replays
   * each container's unchanged drawables.
   */
  private _churnStreak = 0;
  /**
   * Consecutive frames whose structure delta could not be applied.
   *
   * A root that keeps failing pays a discovery walk on top of the frame it was
   * going to have anyway, so after a few it stops asking. Sticky: what refuses
   * the delta is the SHAPE of the scene's changes - churn mixed with movement,
   * a producer the splice cannot express - and that does not usually stop being
   * true a few frames later.
   */
  private _deltaFailures = 0;
  private _deltaRefused = false;

  /**
   * Fold one rebuild frame into this presentation's source-promotion history.
   * Two rebuilds over unchanged content distinguish continued camera movement
   * from a single step that stopped. Transform changes reset the streak, so a
   * dynamic scene does not pay for a source it would discard on the next frame.
   * This history remains independent of whether capture was eligible.
   */
  public noteRebuildKeys(contentRevision: number, structureRevision: number, ancestryStamp: number, transformRevision: number): void {
    const same =
      this._capture.rebuildContent === contentRevision &&
      this._capture.rebuildStructure === structureRevision &&
      this._capture.rebuildAncestry === ancestryStamp &&
      this._capture.rebuildTransform === transformRevision;

    this._churnStreak =
      this._capture.rebuildStructure !== -1 && this._capture.rebuildStructure !== structureRevision ? this._churnStreak + 1 : 0;
    this._capture.rebuildStreak = same ? this._capture.rebuildStreak + 1 : 0;
    this._capture.rebuildContent = contentRevision;
    this._capture.rebuildStructure = structureRevision;
    this._capture.rebuildAncestry = ancestryStamp;
    this._capture.rebuildTransform = transformRevision;
  }

  /**
   * Whether these keys are the ones the last rebuild frame noted - i.e. whether
   * a rebuild frame with them would extend the streak {@link shouldBuildSource}
   * reads, rather than reset it.
   */
  public rebuildKeysRepeat(contentRevision: number, structureRevision: number, ancestryStamp: number, transformRevision: number): boolean {
    return (
      this._capture.rebuildContent === contentRevision &&
      this._capture.rebuildStructure === structureRevision &&
      this._capture.rebuildAncestry === ancestryStamp &&
      this._capture.rebuildTransform === transformRevision
    );
  }

  /** Whether a missing source is worth one culling-free discovery walk now. */
  public shouldBuildSource(): boolean {
    return !this._sourceUnbuildable && (this._capture.rebuildStreak >= 1 || (!this._deltaRefused && this._churnStreak >= 2));
  }

  /** Whether a source could be built for this root at all - false once discovery found the root itself reads the view. */
  public get canBuildSource(): boolean {
    return !this._sourceUnbuildable;
  }

  /** Whether a structural frame should still be offered to the delta. */
  public shouldApplyStructureDelta(): boolean {
    return !this._deltaRefused;
  }

  /** A structure delta re-keyed the items in place. */
  public noteStructureDeltaApplied(): void {
    this._deltaFailures = 0;
  }

  /** A structure delta could not be applied; the frame rebuilds instead. */
  public noteStructureDeltaRefused(): void {
    this._deltaFailures++;

    if (this._deltaFailures >= 3) {
      this._deltaRefused = true;
    }
  }

  /** Discovery found the ROOT itself view-dependent (see {@link _sourceUnbuildable}). */
  public markSourceUnbuildable(): void {
    this._sourceUnbuildable = true;
  }

  /** Release every product AND the retained GPU resources (node destroy). */
  public dispose(): void {
    this.releasePersistentSlots();

    for (const slot of this._captureSlots) {
      slot.dispose();
    }

    this._source?.invalidate();
    this._source = null;
    this._derivedProduct?.release();
    this._derivedProduct = null;
    this._sourceUnbuildable = false;
    this._churnStreak = 0;
    this._deltaFailures = 0;
    this._deltaRefused = false;
  }
}
