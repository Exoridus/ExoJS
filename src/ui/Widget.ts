import { DemandPhase, queueNodeDemand, registerLayoutRoot, synchronizeNode } from '#core/nodeDemand';
import { requireSynchronousHook } from '#core/syncHooks';
import type { Synchronous } from '#core/types';
import type { InteractionEvent } from '#input/InteractionEvent';
import { Container } from '#rendering/Container';
import type { RenderNode } from '#rendering/RenderNode';

import type { UISkin, UITheme, UIThemePatch, UIThemeRole, UIWidgetState } from './theme';
import { createUITheme, resolveUISkin, themeSkinSet } from './theme';
import { resolveThemeAt, ThemedContainer } from './ThemedContainer';
import type { UIRoot } from './UIRoot';

/** Anchor position of a widget within its container's box. */
export type WidgetAnchor = 'top-left' | 'top' | 'top-right' | 'left' | 'center' | 'right' | 'bottom-left' | 'bottom' | 'bottom-right';

/** Normalized (0..1) horizontal/vertical factors for an anchor. */
const anchorFactors = (anchor: WidgetAnchor): readonly [number, number] => {
  let x = 0.5;
  let y = 0.5;

  if (anchor.endsWith('left')) {
    x = 0;
  } else if (anchor.endsWith('right')) {
    x = 1;
  }

  if (anchor.startsWith('top')) {
    y = 0;
  } else if (anchor.startsWith('bottom')) {
    y = 1;
  }

  return [x, y];
};

/**
 * Base class for UI widgets - a {@link Container} with an explicit layout size
 * (independent of child bounds / scale), an `enabled` flag, and optional
 * screen-edge anchoring that re-applies on resize.
 *
 * Widgets read their look from the theme of the nearest themed ancestor - the
 * layer's {@link UIRoot}, or any widget above them that set overrides with
 * {@link Widget.setTheme}.
 *
 * Subclasses paint in {@link Widget._repaint}, place size-dependent content in
 * {@link Widget._relayout}, and react to enable/disable in
 * {@link Widget._onEnabledChanged}.
 */
export abstract class Widget extends ThemedContainer {
  private readonly _prepareLayout = (): void => {
    const result = this._relayout();
    requireSynchronousHook(result, 'Widget._relayout()', 'Complete asynchronous work before invalidating layout.');

    if (this._uiAnchorRoot !== null) {
      this._applyAnchor(this._anchorWidth, this._anchorHeight);
    }
  };
  private readonly _preparePaint = (): void => {
    const result = this._repaint();
    requireSynchronousHook(result, 'Widget._repaint()', 'Complete asynchronous work before invalidating paint.');
  };

  protected _uiWidth = 0;
  protected _uiHeight = 0;
  /** The state this widget's skins are resolved for; see {@link Widget._setSkinState}. */
  protected _skinState: UIWidgetState = 'normal';
  private _themePatch: UIThemePatch | null = null;
  private _inheritedTheme: UITheme = this._theme;
  private _enabled = true;
  private _effectiveEnabled = true;
  private _uiAnchor: WidgetAnchor | null = null;
  private _uiAnchorOffsetX = 0;
  private _uiAnchorOffsetY = 0;
  private _uiAnchorRoot: UIRoot | null = null;
  private _anchorWidth = 0;
  private _anchorHeight = 0;
  private _focusedNow = false;
  private readonly _onPointerFocus = (event: InteractionEvent): void => {
    if (event.target === this && this.effectiveEnabled) {
      this.focus();
    }
  };
  private readonly _onFocusGained = (): void => {
    this._focusedNow = true;
    this._onFocusChanged(true);
  };
  private readonly _onFocusLost = (): void => {
    this._focusedNow = false;
    this._onFocusChanged(false);
  };
  private readonly _onAnchorResize = (width: number, height: number): void => {
    this._applyAnchor(width, height);
  };

  public constructor() {
    super();
    registerLayoutRoot(this);
  }

  /** Explicit layout width in pixels (not derived from children or scale). */
  public get uiWidth(): number {
    synchronizeNode(this);

    return this._uiWidth;
  }

  /** Explicit layout height in pixels (not derived from children or scale). */
  public get uiHeight(): number {
    synchronizeNode(this);

    return this._uiHeight;
  }

  /** Set the widget's layout size; triggers a redraw and re-anchors if anchored. */
  public setSize(width: number, height: number): this {
    this._setSize(width, height, true);

    return this;
  }

  /** Commit an already-arranged layout output without scheduling its layout again. @internal */
  protected _commitLayoutSize(width: number, height: number): void {
    this._setSize(width, height, false);
  }

  private _setSize(width: number, height: number, relayout: boolean): void {
    const w = Math.max(0, width);
    const h = Math.max(0, height);
    const changed = this._uiWidth !== w || this._uiHeight !== h;

    if (changed) {
      this._uiWidth = w;
      this._uiHeight = h;
      this.setLocalBounds(0, 0, w, h);

      if (relayout) {
        this._invalidateLayout();
      } else {
        this._invalidatePaint();
      }
    }

    this._requestParentLayout(w, h, changed);
  }

  /** Hit-test the layout box without requiring background paint resources. */
  public override contains(x: number, y: number): boolean {
    synchronizeNode(this);

    if (this.hitArea !== null) {
      return super.contains(x, y);
    }

    const local = this._toLocalPoint(x, y);

    return local !== null && local.x >= 0 && local.y >= 0 && local.x <= this._uiWidth && local.y <= this._uiHeight;
  }

  /** This widget's own theme overrides, or `null` when it purely inherits. */
  public get themeOverrides(): UIThemePatch | null {
    return this._themePatch;
  }

  /**
   * Override parts of the inherited theme for this widget and its descendants.
   * `null` clears the override. Repaints and re-lays out every widget in the
   * subtree that the change reaches - skin insets are layout input, so a theme
   * change is never paint-only.
   */
  public setTheme(patch: UIThemePatch | null): this {
    const apply: Array<() => void> = [];
    this._prepareTheme(this._resolveInheritedTheme(), patch, apply);
    this._themePatch = patch;

    for (const commit of apply) {
      commit();
    }

    return this;
  }

  /**
   * The widget's own enabled flag, independent of any ancestor's. Disabling a
   * container widget does not change this on its children - see
   * {@link effectiveEnabled} for the value interaction and keyboard focus
   * actually consult, and for what disabling a container does to them.
   */
  public get enabled(): boolean {
    return this._enabled;
  }

  public set enabled(value: boolean) {
    if (this._enabled !== value) {
      this._enabled = value;
      this._refreshEffectiveEnabled();
    }
  }

  /**
   * Whether the widget responds to input right now: its own {@link enabled}
   * flag AND every Widget ancestor's - `ownEnabled && parent.effectiveEnabled`.
   * This is what interaction (e.g. {@link Button} activation) and keyboard
   * focus actually gate on. Disabled widgets typically dim and ignore clicks,
   * and are skipped by keyboard focus - they drop out of the Tab order and
   * reject programmatic focus while effectively disabled.
   *
   * Disabling a container widget does not touch its children's OWN
   * {@link enabled} flag - only their effective state. Re-enabling the
   * container makes a child whose own flag was never touched effectively
   * enabled again automatically.
   */
  public get effectiveEnabled(): boolean {
    return this._effectiveEnabled;
  }

  /**
   * Anchor this widget within `root`'s screen box at `anchor`, offset by
   * `(offsetX, offsetY)`. The position is recomputed whenever the screen
   * resizes. E.g. `widget.anchorIn(scene.ui, 'bottom-right', -20, -20)` pins it
   * to the bottom-right corner with a 20px margin.
   */
  public anchorIn(root: UIRoot, anchor: WidgetAnchor, offsetX = 0, offsetY = 0): this {
    this._uiAnchor = anchor;
    this._uiAnchorOffsetX = offsetX;
    this._uiAnchorOffsetY = offsetY;

    if (this._uiAnchorRoot !== root) {
      this._uiAnchorRoot?.onResize.remove(this._onAnchorResize);
      this._uiAnchorRoot = root;
      root.onResize.add(this._onAnchorResize);
    }

    this._applyAnchor(root.screenWidth, root.screenHeight);

    return this;
  }

  protected _applyAnchor(containerWidth: number, containerHeight: number): void {
    this._anchorWidth = containerWidth;
    this._anchorHeight = containerHeight;

    if (this._uiAnchor === null) {
      return;
    }

    const [ax, ay] = anchorFactors(this._uiAnchor);

    this.setPosition(
      ax * (containerWidth - this._uiWidth) + this._uiAnchorOffsetX,
      ay * (containerHeight - this._uiHeight) + this._uiAnchorOffsetY,
    );
  }

  /**
   * Redraw this widget's own painted surfaces for the current size and skin.
   * Override in subclasses that draw a background.
   */
  protected _repaint(): Synchronous {
    // Overridden by subclasses that paint a sized surface.
  }

  /**
   * Re-place size-dependent content and repaint. Override in subclasses that
   * position children; call `super._relayout()` to keep the repaint.
   */
  protected _relayout(): Synchronous {
    this._invalidatePaint();
  }

  /**
   * Repaint without re-laying out - for a change that cannot move anything,
   * such as a colour change. Repeated invalidations coalesce until paint demand.
   */
  protected _invalidatePaint(): void {
    queueNodeDemand(this, DemandPhase.Paint, this._preparePaint);
  }

  /**
   * Re-lay out and repaint, then re-apply screen anchoring. This is the right
   * invalidation for anything a skin's insets or a font size can move, and for
   * every size change.
   */
  protected _invalidateLayout(): void {
    queueNodeDemand(this, DemandPhase.Layout, this._prepareLayout);
  }

  /**
   * Whether this widget holds keyboard focus. Only tracked for widgets that
   * opted in with {@link Widget._trackFocus}; a widget that never takes focus
   * always reports `false`.
   */
  public get focused(): boolean {
    return this._focusedNow;
  }

  /**
   * Follow keyboard focus on this widget, so it can paint the `focused` state
   * and react in {@link Widget._onFocusChanged}. Pointer presses request focus.
   * Interactive subclasses call
   * this in their constructor; it is opt-in because subscribing allocates the
   * focus signals, which a decorative widget would never fire.
   */
  protected _trackFocus(): void {
    this.onFocus.add(this._onFocusGained);
    this.onBlur.add(this._onFocusLost);
    this.onPointerDown.add(this._onPointerFocus);
  }

  /**
   * React to a focus change on this widget. Override in subclasses that repaint
   * for it; the default does nothing, so opting into tracking alone does not
   * change how a widget looks.
   */
  protected _onFocusChanged(_focused: boolean): void {
    // Overridden by subclasses that paint a focus ring.
  }

  /** The skin `role` paints with in this widget's current state. */
  protected _skin(role: UIThemeRole): UISkin {
    return resolveUISkin(themeSkinSet(this._theme, role), this._skinState);
  }

  /** Switch the state skins resolve for, repainting when it actually changes. */
  protected _setSkinState(state: UIWidgetState): void {
    if (this._skinState !== state) {
      this._skinState = state;
      // A state-specific skin can change insets and typography as well as color.
      this._invalidateLayout();
    }
  }

  /**
   * React to a child widget's size change. Layout containers override it to
   * re-flow; the default does nothing, so a widget that does not place its
   * children pays nothing for a descendant resize.
   */
  protected _onChildResized(): void {
    // Overridden by layout containers.
  }

  /** A child's requested size, including a request equal to its current imposed box. @internal */
  protected _onChildSizeRequested(_child: Widget, _width: number, _height: number, _changed: boolean): void {
    // Constraint owners distinguish an intrinsic request from their own arrangement.
  }

  /** Release parent-owned layout constraints after an actual parent change. @internal */
  protected _onChildDetached(_child: Widget): void {
    // Same-parent reordering never reaches this hook.
  }

  /** Tell the nearest Widget ancestor that this widget's layout size changed. */
  private _requestParentLayout(width: number, height: number, changed: boolean): void {
    for (let current = this.parent; current !== null; current = current.parent) {
      if (current instanceof Widget) {
        current._onChildSizeRequested(this, width, height, changed);

        if (changed) {
          current._onChildResized();
        }

        return;
      }
    }
  }

  /**
   * React to a resolved-theme change. The default re-lays out and repaints;
   * override to re-read skin values that are cached elsewhere first, then call
   * `super._onThemeChanged()`.
   */
  protected _onThemeChanged(): void {
    this._invalidateLayout();
  }

  /**
   * React to an {@link effectiveEnabled} change - fired whenever it flips,
   * whether the widget's own {@link enabled} flag changed or an ancestor
   * widget's did. Override in subclasses.
   */
  protected _onEnabledChanged(_effectiveEnabled: boolean): void {
    // Overridden by interactive subclasses (e.g. Button dimming).
  }

  /** @internal */
  public override _refreshTheme(force = false): void {
    const apply: Array<() => void> = [];
    const inherited = this._resolveInheritedTheme();

    if (force) {
      this._prepareTheme(inherited, this._themePatch, apply);
    } else {
      this._prepareInheritedTheme(inherited, apply);
    }

    for (const commit of apply) {
      commit();
    }
  }

  /** @internal */
  public override _prepareInheritedTheme(inherited: UITheme, apply: Array<() => void>): void {
    if (inherited !== this._inheritedTheme) {
      this._prepareTheme(inherited, this._themePatch, apply);
    }
  }

  /** Validate widget-specific text overrides against the prospective theme. @internal */
  protected _validateTheme(_theme: UITheme): void {
    // Widgets without text overrides only use the theme factory validation.
  }

  private _prepareTheme(inherited: UITheme, patch: UIThemePatch | null, apply: Array<() => void>): void {
    const next = patch === null ? inherited : createUITheme(patch, inherited);
    this._validateTheme(next);
    apply.push(() => {
      this._inheritedTheme = inherited;
      this._theme = next;
      this._onThemeChanged();
    });
    this._prepareChildThemes(next, apply);
  }

  /**
   * Recompute {@link effectiveEnabled} from the current own flag and parent
   * chain. No-ops if it did not actually change; otherwise fires
   * {@link _onEnabledChanged} and pushes the same recompute into every Widget
   * descendant - an ancestor's effective state changing is the only way a
   * descendant's effective state can change without its own {@link enabled}
   * flag ever being touched. Stops descending into a subtree the moment its
   * own effective value turns out unchanged: everything beneath it is
   * derived from that same value, so it cannot have changed either.
   */
  private _refreshEffectiveEnabled(): void {
    const next = this._enabled && this._parentEffectiveEnabled();

    if (next === this._effectiveEnabled) {
      return;
    }

    this._effectiveEnabled = next;
    this._onEnabledChanged(next);

    for (const child of this.children) {
      this._cascadeEffectiveEnabledInto(child);
    }
  }

  /** Push an effective-enabled recompute into `node`: directly if it is a Widget, or forwarded to Widget descendants through any plain (non-Widget) Container in between. */
  private _cascadeEffectiveEnabledInto(node: RenderNode): void {
    if (node instanceof Widget) {
      node._refreshEffectiveEnabled();

      return;
    }

    if (node instanceof Container) {
      for (const child of node.children) {
        this._cascadeEffectiveEnabledInto(child);
      }
    }
  }

  /** The nearest Widget ancestor's {@link effectiveEnabled}, or `true` when this widget has none (root effective state is always enabled). */
  private _parentEffectiveEnabled(): boolean {
    for (let current = this.parent; current !== null; current = current.parent) {
      if (current instanceof Widget) {
        return current.effectiveEnabled;
      }
    }

    return true;
  }

  /**
   * @internal - recompute {@link effectiveEnabled} on reparenting (attach or
   * detach), since the nearest Widget ancestor - and so the value inherited
   * from it - can change without this widget's own {@link enabled} ever
   * being touched.
   */
  public override _setParent(parent: Container | null): void {
    const previous = this.parent;
    const apply: Array<() => void> = [];
    this._prepareInheritedTheme(resolveThemeAt(parent), apply);
    super._setParent(parent);

    if (previous !== parent && previous instanceof Widget) {
      previous._onChildDetached(this);
    }

    for (const commit of apply) {
      commit();
    }

    this._refreshEffectiveEnabled();
  }

  public override destroy(): void {
    this._uiAnchorRoot?.onResize.remove(this._onAnchorResize);
    this._uiAnchorRoot = null;
    super.destroy();
  }
}
