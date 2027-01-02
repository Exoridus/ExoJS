import { registerLayoutRoot, synchronizeNode } from '#core/nodeDemand';
import { isNodeRange } from '#core/nodeRanges';
import type { RenderNode } from '#rendering/RenderNode';

import { Widget } from './Widget';

/** Arranges stack children horizontally in a row or vertically in a column. */
export type StackDirection = 'row' | 'column';

/** Where a stack places its children on the axis it does not flow along. */
export type StackAlign = 'start' | 'center' | 'end' | 'stretch';

/** Sets how a stack lays out its children, including spacing between them, outer padding and cross-axis alignment. */
export interface StackOptions {
  /** Flow direction. Default `'column'`. */
  direction?: StackDirection;
  /** Gap between items in pixels. Default `8`. */
  spacing?: number;
  /** Inner padding around all items in pixels. Default `0`. */
  padding?: number;
  /** Cross-axis placement of the items. Default `'start'`. */
  align?: StackAlign;
}

/** The extents a child had before the stack grew or stretched it. */
interface NaturalSize {
  readonly width: number;
  readonly height: number;
}

/**
 * Linear layout container that flows its children in a row or column with even
 * spacing and optional padding.
 *
 * The stack re-flows itself whenever anything it lays out changes: a child is
 * added, removed or reordered, a child widget resizes, or one of the layout
 * properties below is set. {@link Stack.layout} exists for the cases the
 * container cannot observe - a non-widget child whose drawn extent changed.
 *
 * A stack sizes itself to its content until {@link Stack.setSize} gives it an
 * explicit box. From then on it keeps that box, and the leftover space along
 * the flow direction is what {@link Stack.setGrow} distributes.
 */
export class Stack extends Widget {
  private _direction: StackDirection;
  private _spacing: number;
  private _padding: number;
  private _align: StackAlign;
  private readonly _grow = new WeakMap<RenderNode, number>();
  private readonly _natural = new WeakMap<RenderNode, NaturalSize>();
  private _explicitSize = false;
  private _flowing = false;
  private _childResized = false;
  private _naturalChanged = false;
  private _imposedChild: Widget | null = null;
  private _imposedWidth = 0;
  private _imposedHeight = 0;
  private _imposedConsumed = false;

  public constructor(options: StackOptions = {}) {
    super();

    this._direction = options.direction ?? 'column';
    this._spacing = options.spacing ?? 8;
    this._padding = options.padding ?? 0;
    this._align = options.align ?? 'start';
    registerLayoutRoot(this);
  }

  /** Flow direction (`'row'` or `'column'`). */
  public get direction(): StackDirection {
    return this._direction;
  }

  public set direction(direction: StackDirection) {
    if (this._direction !== direction) {
      this._direction = direction;
      this._invalidateLayout();
    }
  }

  /** Gap between items in pixels. */
  public get spacing(): number {
    return this._spacing;
  }

  public set spacing(spacing: number) {
    if (this._spacing !== spacing) {
      this._spacing = spacing;
      this._invalidateLayout();
    }
  }

  /** Inner padding around all items in pixels. */
  public get padding(): number {
    return this._padding;
  }

  public set padding(padding: number) {
    if (this._padding !== padding) {
      this._padding = padding;
      this._invalidateLayout();
    }
  }

  /**
   * Cross-axis placement of the items. `'stretch'` resizes widget children to
   * the full cross extent; leaving it restores the size they had before.
   */
  public get align(): StackAlign {
    return this._align;
  }

  public set align(align: StackAlign) {
    if (this._align !== align) {
      this._align = align;
      this._invalidateLayout();
    }
  }

  /**
   * Give `child` a share of the leftover space along the flow direction,
   * proportional to `factor` against every other growing child. `0` drops the
   * share and restores the size the child had before it grew.
   *
   * Growing needs space to distribute, so it only applies once the stack has
   * an explicit size; a stack that sizes itself to its content has none.
   */
  public setGrow(child: RenderNode, factor: number): this {
    const grow = Math.max(0, factor);

    if (grow === 0) {
      this._grow.delete(child);
    } else {
      this._grow.set(child, grow);
    }

    this._invalidateLayout();

    return this;
  }

  /** The grow factor `child` carries, or `0` when it does not grow. */
  public growOf(child: RenderNode): number {
    return this._grow.get(child) ?? 0;
  }

  /** Add a child; the stack re-flows on its own. */
  public addItem(child: RenderNode): this {
    this.addChild(child);

    return this;
  }

  /** Remove a child; the stack re-flows on its own. No-op if `child` is not one of its items. */
  public removeItem(child: RenderNode): this {
    this.removeChild(child);

    return this;
  }

  /**
   * Give the stack an explicit box instead of sizing it to its content. This is
   * what makes {@link Stack.setGrow} effective, since growing needs leftover
   * space to hand out.
   */
  public override setSize(width: number, height: number): this {
    this._explicitSize = true;
    super.setSize(width, height);

    this._invalidateLayout();

    return this;
  }

  /** Re-flow children along the stack direction. */
  public layout(): this {
    this._invalidateLayout();
    synchronizeNode(this);

    return this;
  }

  private _layoutNow(): void {
    if (this._flowing) {
      return;
    }

    this._flowing = true;

    try {
      let rounds = 0;

      do {
        if (++rounds > 100) {
          throw new Error('[ExoJS] Stack layout did not stabilize after 100 rounds.');
        }

        this._childResized = false;
        this._naturalChanged = false;
        this._flow();
      } while (this._childResized as boolean);
    } finally {
      this._flowing = false;
    }
  }

  protected override _onChildListChanged(): void {
    this._invalidateLayout();
  }

  protected override _onChildResized(): void {
    if (this._flowing) {
      // Releasing a constraint can resize a nested stack after this pass measured it.
      this._childResized = true;
    } else {
      this._invalidateLayout();
    }
  }

  protected override _onChildSizeRequested(child: Widget, width: number, height: number, changed: boolean): void {
    if (this._imposedChild === child && !this._imposedConsumed && this._imposedWidth === width && this._imposedHeight === height) {
      this._imposedConsumed = true;

      return;
    }

    if (child.parent !== this) {
      return;
    }

    const previous = this._natural.get(child);
    const naturalChanged = previous !== undefined && (previous.width !== width || previous.height !== height);

    if (naturalChanged) {
      this._natural.set(child, { width, height });
      this._onChildResized();
    }

    if (this._flowing && (changed || naturalChanged)) {
      // Another child can request a new intrinsic size while this pass is
      // arranging an earlier one. Do not overwrite that request with a stale measurement.
      this._naturalChanged = true;
    }
  }

  protected override _onChildDetached(child: Widget): void {
    const natural = this._natural.get(child);
    this._natural.delete(child);

    if (natural === undefined || child.destroyed) {
      return;
    }

    if (child instanceof Stack) {
      child._setParentSize(natural.width, natural.height);
    } else {
      child.setSize(natural.width, natural.height);
    }
  }

  protected override _relayout(): void {
    super._relayout();
    this._layoutNow();
  }

  private _flow(): void {
    const isRow = this._direction === 'row';
    const sized = this._explicitSize || (this.parent instanceof Stack && this.parent._natural.has(this));
    const children = this.children.filter(child => !isNodeRange(child));
    const stretching = this._align === 'stretch';
    const natural = new Map<RenderNode, { main: number; cross: number }>();

    let contentMain = 0;
    let contentCross = 0;
    let growTotal = 0;
    let first = true;

    for (const child of children) {
      const size = this._naturalSize(child);

      natural.set(child, size);
      contentMain += size.main + (first ? 0 : this._spacing);
      contentCross = Math.max(contentCross, size.cross);
      growTotal += this.growOf(child);
      first = false;
    }

    if (this._naturalChanged) {
      return;
    }

    const innerMain = sized ? Math.max(0, (isRow ? this._uiWidth : this._uiHeight) - this._padding * 2) : contentMain;
    const innerCross = sized ? Math.max(0, (isRow ? this._uiHeight : this._uiWidth) - this._padding * 2) : contentCross;
    const leftover = growTotal > 0 ? Math.max(0, innerMain - contentMain) : 0;

    let main = this._padding;
    let leading = true;

    for (const child of children) {
      const size = natural.get(child) ?? this._naturalSize(child);
      const grow = this.growOf(child);
      const mainSize = size.main + (growTotal > 0 ? (leftover * grow) / growTotal : 0);
      const crossSize = stretching ? innerCross : size.cross;

      if (!leading) {
        main += this._spacing;
      }

      leading = false;

      this._applySize(child, size, mainSize, crossSize);

      // The child's setter can change the flag reentrantly after the check above.
      if (this._naturalChanged as boolean) {
        return;
      }

      child.setPosition(
        isRow ? main : this._padding + this._crossOffset(innerCross, crossSize),
        isRow ? this._padding + this._crossOffset(innerCross, crossSize) : main,
      );
      main += mainSize;
    }

    this._commitNaturalSize(contentMain, contentCross, sized);
  }

  private _commitNaturalSize(main: number, cross: number, sized: boolean): void {
    const along = main + this._padding * 2;
    const across = cross + this._padding * 2;
    const width = this._direction === 'row' ? along : across;
    const height = this._direction === 'row' ? across : along;

    if (!sized) {
      this._commitLayoutSize(width, height);
    } else if (!this._explicitSize && this.parent instanceof Stack) {
      this.parent._onChildSizeRequested(this, width, height, false);
    }
  }

  /** The cross-axis offset a child of `size` gets inside `available`. */
  private _crossOffset(available: number, size: number): number {
    if (this._align === 'center') {
      return (available - size) / 2;
    }

    if (this._align === 'end') {
      return available - size;
    }

    return 0;
  }

  /**
   * The extents a child would have without this stack: its own size, or the one
   * it had before the stack grew or stretched it. Measuring the imposed size
   * instead would make growing cumulative and dropping a grow factor a one-way
   * door.
   */
  private _naturalSize(child: RenderNode): { main: number; cross: number } {
    const isRow = this._direction === 'row';
    const size = this._measure(child);
    const imposed = this._natural.get(child);
    const naturalWidth = imposed?.width ?? size.width;
    const naturalHeight = imposed?.height ?? size.height;

    return {
      main: isRow ? naturalWidth : naturalHeight,
      cross: isRow ? naturalHeight : naturalWidth,
    };
  }

  /** Size a widget child to its computed extents, recording what the stack replaced. */
  private _applySize(child: RenderNode, natural: { main: number; cross: number }, mainSize: number, crossSize: number): void {
    if (!(child instanceof Widget)) {
      return;
    }

    const isRow = this._direction === 'row';
    const grew = mainSize !== natural.main;
    const stretched = crossSize !== natural.cross;
    const naturalWidth = isRow ? natural.main : natural.cross;
    const naturalHeight = isRow ? natural.cross : natural.main;

    if (grew || stretched) {
      // Absolute extents, not direction-relative ones: a later direction change
      // must not read the old width as the new height.
      this._natural.set(child, { width: naturalWidth, height: naturalHeight });
    } else {
      this._natural.delete(child);
    }

    const width = isRow ? mainSize : crossSize;
    const height = isRow ? crossSize : mainSize;

    if (child.uiWidth !== width || child.uiHeight !== height) {
      this._imposeSize(child, width, height);
    }
  }

  private _imposeSize(child: Widget, width: number, height: number): void {
    const previousChild = this._imposedChild;
    const previousWidth = this._imposedWidth;
    const previousHeight = this._imposedHeight;
    const previousConsumed = this._imposedConsumed;
    this._imposedChild = child;
    this._imposedWidth = width;
    this._imposedHeight = height;
    this._imposedConsumed = false;

    try {
      if (child instanceof Stack) {
        child._setParentSize(width, height);
      } else {
        child.setSize(width, height);
      }
    } finally {
      this._imposedChild = previousChild;
      this._imposedWidth = previousWidth;
      this._imposedHeight = previousHeight;
      this._imposedConsumed = previousConsumed;
    }
  }

  private _setParentSize(width: number, height: number): void {
    // A parent constraint must not become the caller's permanent explicit box.
    super.setSize(width, height);
    this._invalidateLayout();
  }

  /** A child's layout extent: a widget's explicit size, or a drawn node's bounds. */
  private _measure(child: RenderNode): { width: number; height: number } {
    if (child instanceof Widget) {
      return { width: child.uiWidth, height: child.uiHeight };
    }

    const bounds = child.getLocalBounds();

    return { width: bounds.width, height: bounds.height };
  }
}
