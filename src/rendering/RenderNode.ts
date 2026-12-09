import type { LoaderScope } from '#assets/LoaderScope';
import { Color } from '#core/Color';
import { SRGB_BYTE_TO_LINEAR } from '#core/colorTransfer';
import { DirtyChannel } from '#core/nodeDirtyIndex';
import { SceneNode } from '#core/SceneNode';
import { Signal } from '#core/Signal';
import type { Stage } from '#core/Stage';
import type { InteractionEvent, InteractionEventType } from '#input/InteractionEvent';
import type { KeyEvent } from '#input/KeyEvent';
import type { Circle } from '#math/Circle';
import { intersectionRectRect } from '#math/collisionPrimitives';
import type { Ellipse } from '#math/Ellipse';
import type { Polygon } from '#math/Polygon';
import type { ReadonlyRectangle } from '#math/Rectangle';
import { Rectangle } from '#math/Rectangle';
import type { RectangleLike } from '#math/RectangleLike';
import type { Filter } from '#rendering/filters/Filter';
import type { Geometry } from '#rendering/geometry/Geometry';
import { drawDrawableDirect } from '#rendering/plan/drawDrawableDirect';
import { playRenderTree } from '#rendering/plan/playRenderTree';
import { type RenderPlanBuilder } from '#rendering/plan/RenderPlanBuilder';
import { RetainedRootRepresentation } from '#rendering/plan/RetainedRootRepresentation';
import { RenderTexture } from '#rendering/texture/RenderTexture';
import type { Texture } from '#rendering/texture/Texture';

import { BackendTargetPass } from './BackendTargetPass';
import type { Container } from './Container';
import type { Drawable } from './Drawable';
import type { RenderBackend } from './RenderBackend';
import type { ColorTextureFormat, TargetResolution } from './types';
import { blendModeNeedsBackdrop, BlendModes, isAdvancedBlendMode, TextureFormat } from './types';
import { View } from './View';
import { nextModulationRevision, validateOpacity, type VisualModulation } from './visualModulation';

/** One synchronous, already-preflighted asset scope propagation. @internal */
export interface AssetScopeValidation {
  readonly scope: LoaderScope;
  readonly ownershipRevision: number;
  readonly revisions: Map<RenderNode, number>;
}

/** @internal */
export const enum RenderBarrierFlags {
  None = 0,
  Effect = 1 << 0,
  OpaqueBackdrop = 1 << 1,
  TransparentBackdrop = 1 << 2,
  CustomClip = 1 << 3,
}

const customClipPrototypes = new WeakMap<object, boolean>();

const authoredClipFlags = (node: RenderNode): RenderBarrierFlags => {
  const prototype = Object.getPrototypeOf(node) as object;
  let custom = customClipPrototypes.get(prototype);

  if (custom === undefined) {
    let owner = prototype;

    while (!Object.hasOwn(owner, 'clip')) {
      owner = Object.getPrototypeOf(owner) as object;
    }

    custom = owner !== RenderNode.prototype;
    customClipPrototypes.set(prototype, custom);
  }

  return custom ? RenderBarrierFlags.CustomClip : RenderBarrierFlags.None;
};

/**
 * The cache sprite, described structurally so this module never imports the
 * `Sprite` class (that edge would close a runtime cycle). `Drawable` is folded
 * in as a TYPE-only extension because the composite path now hands the sprite
 * straight to `backend.draw` - the factory returns a real `Sprite`, so this
 * only writes down what was already true.
 */
interface RenderNodeSpriteLike extends Drawable {
  width: number;
  height: number;
  setTexture(texture: RenderTexture | null): this;
  /** Extent of the region the sprite samples, for detecting a texture resized in place. */
  readonly textureFrame: { readonly width: number; readonly height: number };
  resetTextureFrame(): this;
  setBlendMode(blendMode: BlendModes): this;
  setTint(color: Color): this;
  setPosition(x: number, y: number): this;
  setRotation(rotation: number): this;
  setScale(x: number, y?: number): this;
  render(backend: RenderBackend): this;
  destroy(): void;
}

/** Shared empty result for every node that has no filter list of its own. */
const NO_FILTERS: readonly Filter[] = [];

/**
 * Acceptable mask sources for {@link RenderNode.mask}.
 *
 * - `Rectangle` - solid axis-aligned mask. The fastest path: implemented
 *   internally via GPU scissor / clip rect; no intermediate render
 *   targets are required.
 * - `Texture` - uses the texture's alpha channel as the mask. Stretched
 *   to fit the masked node's local bounds. The texture is sampled with
 *   no transform of its own; if you need transform/anchor/scale, use a
 *   `Sprite(texture)` as the mask source instead.
 * - `RenderTexture` - same alpha-mask semantics as `Texture` for a
 *   dynamic/offscreen source.
 * - `RenderNode` - the mask node's full visual output (after its own
 *   transform, filters, cacheAsTexture, etc.) is rendered into an
 *   intermediate render texture and used as the alpha mask. Acceptable
 *   sources include `Sprite`, `Graphics`, `Container`, and any other
 *   class that extends `RenderNode`. Bare `SceneNode` instances are
 *   structural-only and rejected at compile time.
 * - `null` - no mask.
 *
 * Cost summary: `Rectangle` is O(1) GPU state. The other sources require
 * one or two intermediate render textures plus an alpha-composite pass.
 */
export type MaskSource = Rectangle | Texture | RenderTexture | RenderNode | null;

/**
 * Acceptable shapes for {@link RenderNode.hitArea}, expressed in the node's own
 * local space: a {@link Rectangle}, {@link Circle}, {@link Ellipse} or
 * {@link Polygon}, or `null` for no override.
 *
 * A `Polygon` may be concave - containment is an even-odd ray cast, not a
 * convex test - so an L-shaped or ring-like pick region behaves as drawn.
 */
export type HitArea = Rectangle | Circle | Ellipse | Polygon | null;

/**
 * {@link SceneNode} that can produce visual output. Adds the rendering
 * pipeline features on top of the structural transform/bounds carried by
 * SceneNode: post-process `filters`, an optional `mask` (via
 * {@link MaskSource}), a hard `clip`, texture caching (`cacheAsTexture`), and
 * the interaction surface (`interactive`, `draggable`, all the pointer
 * Signals).
 *
 * {@link modulate} and {@link alpha} multiply each compatible descendant's
 * visual output. {@link groupOpacity} instead applies once to the composited
 * subtree. A drawable's `tint` and `blendMode` describe its own geometry.
 *
 * `RenderNode.render(backend)` is the per-frame visual entry point. The
 * base implementation collects a render plan, optimizes local ordering,
 * and plays it through the active backend.
 *
 * Subclasses of note: {@link Container} (children), {@link Sprite} (textured
 * quad), {@link Mesh} (custom geometry), {@link Graphics} (immediate-mode
 * shapes), {@link Text} (glyph-atlas text), {@link Video} (video texture),
 * {@link ParticleSystem} (particles).
 */
export abstract class RenderNode extends SceneNode {
  private static _spriteFactory: (() => RenderNodeSpriteLike) | null = null;

  declare private _modulate: Color | undefined;
  declare private _alpha: number | undefined;
  declare private _groupOpacity: number | undefined;
  declare private _inheritedModulation: VisualModulation | undefined;
  declare private _ownedModulation: VisualModulation | undefined;
  /** Shared resolved state; absent on the ordinary unmodulated path. @internal */
  declare protected _effectiveModulation: VisualModulation | undefined;

  /**
   * Colour modulation inherited by compatible descendant drawables, including
   * this node's own geometry. RGB multiplication happens in linear light;
   * alpha multiplies coverage independently. Defaults to opaque white.
   * Assign a colour or use {@link setModulate}; after mutating the returned
   * colour in place, call {@link invalidateContent}.
   */
  public get modulate(): Color {
    return (this._modulate ??= Color.white.clone());
  }

  public set modulate(color: Color) {
    this.setModulate(color);
  }

  public setModulate(color: Color): this {
    (this._modulate ??= Color.white.clone()).copy(color);
    this._refreshVisualModulation(this.parent?._effectiveModulation, true);

    return this;
  }

  /** Read authored modulation without materializing the default colour. @internal */
  public _getOwnModulate(): Color | undefined {
    return this._modulate;
  }

  /**
   * Inherited opacity in 0..1. Each descendant blends independently; overlapping
   * children can accumulate greater coverage. Use {@link groupOpacity} to fade
   * the completed subtree once. Defaults to 1 and allocates no state until set.
   */
  public get alpha(): number {
    return this._alpha ?? 1;
  }

  public set alpha(value: number) {
    validateOpacity(value, 'RenderNode.alpha');

    if (value !== this.alpha) {
      this._alpha = value;
      this._refreshVisualModulation(this.parent?._effectiveModulation, true);
    }
  }

  /**
   * Opacity applied once after the subtree's internal blending and filters.
   * Values below 1 establish an isolated offscreen composition boundary.
   * Defaults to 1; inherited tint and alpha never require this capture.
   */
  public get groupOpacity(): number {
    return this._groupOpacity ?? 1;
  }

  public set groupOpacity(value: number) {
    validateOpacity(value, 'RenderNode.groupOpacity');

    if (value !== this.groupOpacity) {
      this._groupOpacity = value;
      this._updateRenderBarrierFlags();
      this._invalidateEffect();
    }
  }

  /** Resolve on mutation or admission, never by walking ancestors at draw time. @internal */
  public _refreshVisualModulation(parent: VisualModulation | undefined, force = false): boolean {
    if (!force && this._inheritedModulation === parent) {
      return false;
    }

    this._inheritedModulation = parent;
    const color = this._modulate;
    const alpha = this.alpha;

    if (alpha !== 1 || (color !== undefined && (color.r !== 255 || color.g !== 255 || color.b !== 255 || color.a !== 1))) {
      const state = (this._ownedModulation ??= { red: 1, green: 1, blue: 1, alpha: 1, revision: 0 });
      state.red = (parent?.red ?? 1) * (color === undefined ? 1 : SRGB_BYTE_TO_LINEAR[color.r]!);
      state.green = (parent?.green ?? 1) * (color === undefined ? 1 : SRGB_BYTE_TO_LINEAR[color.g]!);
      state.blue = (parent?.blue ?? 1) * (color === undefined ? 1 : SRGB_BYTE_TO_LINEAR[color.b]!);
      state.alpha = (parent?.alpha ?? 1) * (color?.a ?? 1) * alpha;
      state.revision = nextModulationRevision();
      this._effectiveModulation = state;
    } else {
      this._effectiveModulation = parent;
    }

    this._invalidateTint();

    return true;
  }

  /** Number of native producers needing projection before culling/capture. @internal */
  public _viewGeometryNodes = 0;
  private _viewGeometryEnabled = false;

  /** Classification of applied effects, safe to read during native preparation. @internal */
  public _renderBarrierFlags = authoredClipFlags(this);

  /** @internal */
  public _readRenderBarrierFlags(): RenderBarrierFlags {
    const flags = this._renderBarrierFlags;

    if ((flags & RenderBarrierFlags.CustomClip) === 0) {
      return flags;
    }

    return this._renderPlanHasBarrierEffects() ? flags | RenderBarrierFlags.Effect : flags & ~RenderBarrierFlags.Effect;
  }

  /** @internal */
  public _hasPotentialRenderBarriers(): boolean {
    return this._renderBarrierFlags !== RenderBarrierFlags.None;
  }

  /** @internal */
  public override _setParent(parent: Container | null): void {
    const previous = this.parent;

    if (parent === previous) {
      return;
    }

    previous?._adjustViewGeometryNodes(-this._viewGeometryNodes);
    super._setParent(parent);
    parent?._adjustViewGeometryNodes(this._viewGeometryNodes);
    this._refreshVisualModulation(parent?._effectiveModulation);

    if (this._hasPotentialRenderBarriers()) {
      previous?._updateChildRenderBarriers(this, false);
      parent?._updateChildRenderBarriers(this, true);
    }
  }

  /** @internal */
  public _adjustViewGeometryNodes(delta: number): void {
    if (delta === 0) {
      return;
    }

    this._viewGeometryNodes += delta;
    this.parent?._adjustViewGeometryNodes(delta);
  }

  /** @internal */
  protected _setViewGeometryEnabled(enabled: boolean): void {
    if (enabled !== this._viewGeometryEnabled) {
      this._viewGeometryEnabled = enabled;
      this._adjustViewGeometryNodes(enabled ? 1 : -1);
    }
  }

  /** Prepare view-dependent rendering envelopes before any ancestor is culled. @internal */
  public _prepareViewGeometry(_builder: RenderPlanBuilder): void {
    // Ordinary authored nodes have no projection-dependent rendering geometry.
  }

  /** Whether collection needs a local child-ordering scope. @internal */
  public _hasRenderChildren(): boolean {
    return false;
  }

  private _interactive = false;
  public cursor: string | null = null;

  public get interactive(): boolean {
    return this._interactive;
  }

  public set interactive(value: boolean) {
    if (this._interactive === value) {
      return;
    }

    this._interactive = value;
    this._stage?.interaction._notifyInteractiveChanged(this, value);
  }

  /**
   * When `true` and `interactive` is also `true`, this node will be
   * automatically repositioned to follow the pointer during a drag gesture.
   * The framework captures the pointer offset at drag-start so the node
   * doesn't snap to the cursor position. Both `interactive` and `draggable`
   * must be set for dragging to work - a `draggable` but non-interactive
   * node will never receive `pointerdown` and therefore cannot start a drag.
   */
  public draggable = false;

  /**
   * Optional pick shape in this node's LOCAL space, replacing the bounds test
   * {@link contains} would otherwise perform. Defaults to `null`.
   *
   * The world-space point is mapped through the inverse of the node's global
   * transform before the shape is tested, so the region follows the node's
   * position, rotation, scale and shear like the rendered output does - the
   * shape itself is never re-transformed and never needs updating when the node
   * moves.
   *
   * Affects picking only. Bounds, culling and rendering ignore it entirely, and
   * because the interaction system finds candidates by their bounds, a hit area
   * reaching outside the node's bounds is only reliably picked where the two
   * overlap. Use it to shrink or reshape a pick region, not to grow one.
   *
   * The shape is the caller's: it is read live on every hit test, so mutating
   * it in place takes effect immediately, and the node never destroys it.
   *
   * @default null
   */
  public hitArea: HitArea = null;

  private _preserveDrawOrder = false;

  /**
   * When `true`, material-aware overlap reordering is disabled for this
   * node's draw-order scope. Draw commands are submitted in exact document
   * order (after scope-local z-sorting), preserving the painter's guarantee
   * irrespective of material compatibility or AABB safety analysis.
   *
   * Adjacency coalescing of consecutive same-material draws still applies;
   * it does not change visual output order.
   *
   * @default false
   */
  public get preserveDrawOrder(): boolean {
    return this._preserveDrawOrder;
  }

  public set preserveDrawOrder(preserveDrawOrder: boolean) {
    if (this._preserveDrawOrder !== preserveDrawOrder) {
      this._preserveDrawOrder = preserveDrawOrder;
      this.invalidateCache();
      this._markStructureDirty();
    }
  }

  private _clip = false;

  /**
   * When `true`, descendants are geometrically clipped to {@link clipShape}.
   * Unlike {@link mask} (which is alpha/visibility masking), `clip` is a hard
   * geometric boundary:
   *
   * - `clipShape === null` - clip to this node's world-space bounds
   *   ({@link getBounds}), using the GPU scissor fast path.
   * - `clipShape` is a `Rectangle` - clip to that world-space rectangle via
   *   scissor.
   * - `clipShape` is a `Geometry` - clip to the geometry's silhouette via the
   *   stencil buffer on both backends. Only fragments inside the shape survive.
   *
   * Clipping wraps the node's final (filtered/masked) output and acts as a
   * render barrier: draw commands are never reordered or batched across the
   * clip boundary.
   *
   * @default false
   */
  public get clip(): boolean {
    return this._clip;
  }

  public set clip(clip: boolean) {
    if (this._clip !== clip) {
      this._clip = clip;
      this._updateRenderBarrierFlags();
      this.invalidateCache();
      this._markStructureDirty();
    }
  }

  private _clipShape: Rectangle | Geometry | null = null;

  /**
   * Clip region used when {@link clip} is `true`. A `Rectangle` (or `null` for
   * the node's bounds) maps to the scissor fast path; a `Geometry` maps to the
   * stencil path. Has no effect while `clip` is `false`.
   *
   * @default null
   */
  public get clipShape(): Rectangle | Geometry | null {
    return this._clipShape;
  }

  public set clipShape(clipShape: Rectangle | Geometry | null) {
    if (this._clipShape !== clipShape) {
      this._clipShape = clipShape;
      this.invalidateCache();
      this._markStructureDirty();
    }
  }

  private _cullable = true;

  /**
   * When `false`, this node is never culled by the viewport check and is
   * always considered in-view. Defaults to `true`.
   */
  public get cullable(): boolean {
    return this._cullable;
  }

  public set cullable(cullable: boolean) {
    if (this._cullable !== cullable) {
      this._cullable = cullable;
      this._markStructureDirty();
    }
  }

  private _cullArea: Rectangle | null = null;

  /**
   * Custom rectangle used for viewport cull intersection test.
   * When set, replaces the default node bounds in cull checks.
   * Set to `null` to restore default bounds-based culling.
   */
  public get cullArea(): Rectangle | null {
    return this._cullArea;
  }

  public set cullArea(rect: Rectangle | null) {
    if (this._cullArea !== rect) {
      this._cullArea = rect;
      this._markStructureDirty();
    }
  }

  // Interaction signals are lazily materialized: a non-interactive node (the
  // common case) allocates none. The dispatch path uses _peekInteractionSignal,
  // so firing never materializes a signal that has no listener.
  private _signals: Map<InteractionEventType, Signal<[InteractionEvent]>> | null = null;

  public get onPointerDown(): Signal<[InteractionEvent]> {
    return this._interactionSignal('pointerdown');
  }

  public get onPointerUp(): Signal<[InteractionEvent]> {
    return this._interactionSignal('pointerup');
  }

  public get onPointerMove(): Signal<[InteractionEvent]> {
    return this._interactionSignal('pointermove');
  }

  public get onPointerOver(): Signal<[InteractionEvent]> {
    return this._interactionSignal('pointerover');
  }

  public get onPointerOut(): Signal<[InteractionEvent]> {
    return this._interactionSignal('pointerout');
  }

  public get onPointerTap(): Signal<[InteractionEvent]> {
    return this._interactionSignal('pointertap');
  }

  /**
   * Fired when a pointer requests a context menu over this node - right-click,
   * or a long-press/touch gesture that has an attributable pointer. Bubbles
   * like the other pointer events, so a scene-wide fallback can listen on an
   * ancestor. Carries no native event - whether the browser's own menu
   * appears is decided by `ApplicationOptions.input.allowNativeContextMenu`,
   * independently of this.
   *
   * Requires an attributable pointer: a pointerless keyboard-only request
   * (the context-menu key, or Shift+F10, with no pointer ever having touched
   * the surface - see {@link ContextMenuRequest}'s doc comment) has nothing to
   * hit-test or bubble with, so it never reaches this per-node event. It only
   * ever reaches the engine-wide, scene-graph-independent `app.input.onContextMenu`.
   */
  public get onContextMenu(): Signal<[InteractionEvent]> {
    return this._interactionSignal('contextmenu');
  }

  /** Fired once when a drag gesture begins on this node. Does not bubble. */
  public get onDragStart(): Signal<[InteractionEvent]> {
    return this._interactionSignal('dragstart');
  }

  /** Fired on every pointer-move while this node is being dragged. Does not bubble. */
  public get onDrag(): Signal<[InteractionEvent]> {
    return this._interactionSignal('drag');
  }

  /** Fired when the drag gesture ends (pointer-up or cancel). Does not bubble. */
  public get onDragEnd(): Signal<[InteractionEvent]> {
    return this._interactionSignal('dragend');
  }

  private _interactionSignal(type: InteractionEventType): Signal<[InteractionEvent]> {
    const signals = (this._signals ??= new Map<InteractionEventType, Signal<[InteractionEvent]>>());
    let signal = signals.get(type);

    if (signal === undefined) {
      signal = new Signal<[InteractionEvent]>();
      signals.set(type, signal);
    }

    return signal;
  }

  /** @internal - the signal for `type`, or `null` if never materialized (used by the dispatch peek). */
  public _peekInteractionSignal(type: InteractionEventType): Signal<[InteractionEvent]> | null {
    return this._signals?.get(type) ?? null;
  }

  // Focus & keyboard. Like the interaction signals these are lazily
  // materialized - a node that never participates in focus allocates none.
  // Routed by app.interaction's focus controller to the focused node.

  /**
   * When `true`, this node can receive keyboard focus - via {@link focus},
   * Tab traversal, or `app.interaction.focus(node)` - and is delivered key
   * events through {@link onKeyDown} / {@link onKeyUp} while focused, or
   * while any of its descendants holds focus (key events bubble up the
   * parent chain like pointer {@link InteractionEvent}s do).
   *
   * A {@link Widget} additionally has to be enabled: disabling one takes it
   * out of the Tab order and rejects programmatic focus, without touching
   * this flag.
   *
   * @default false
   */
  public focusable = false;

  /**
   * Tab-traversal order among focusable nodes in the same focus scope. Lower
   * values are visited first; equal values keep document (tree) order.
   *
   * @default 0
   */
  public tabIndex = 0;

  private _onFocus: Signal<[RenderNode]> | null = null;
  private _onBlur: Signal<[RenderNode]> | null = null;
  private _onKeyDown: Signal<[KeyEvent]> | null = null;
  private _onKeyUp: Signal<[KeyEvent]> | null = null;

  /** Fired when this node gains keyboard focus. */
  public get onFocus(): Signal<[RenderNode]> {
    return (this._onFocus ??= new Signal<[RenderNode]>());
  }

  /** Fired when this node loses keyboard focus. */
  public get onBlur(): Signal<[RenderNode]> {
    return (this._onBlur ??= new Signal<[RenderNode]>());
  }

  /** Fired for each key pressed while this node - or a descendant of it - holds focus. Bubbles; see {@link KeyEvent}. */
  public get onKeyDown(): Signal<[KeyEvent]> {
    return (this._onKeyDown ??= new Signal<[KeyEvent]>());
  }

  /** Fired for each key released while this node - or a descendant of it - holds focus. Bubbles; see {@link KeyEvent}. */
  public get onKeyUp(): Signal<[KeyEvent]> {
    return (this._onKeyUp ??= new Signal<[KeyEvent]>());
  }

  /** @internal - the focus/blur signal if materialized, else `null` (dispatch peek). */
  public _peekFocusSignal(type: 'focus' | 'blur'): Signal<[RenderNode]> | null {
    return type === 'focus' ? this._onFocus : this._onBlur;
  }

  /** @internal - the keydown/keyup signal if materialized, else `null` (dispatch peek). */
  public _peekKeySignal(type: 'keydown' | 'keyup'): Signal<[KeyEvent]> | null {
    return type === 'keydown' ? this._onKeyDown : this._onKeyUp;
  }

  /** Request keyboard focus for this node through its owning focus service. */
  public focus(): this {
    this._stage?.focus.focus(this);

    return this;
  }

  /** Release keyboard focus from this node if it currently holds it. */
  public blur(): this {
    this._stage?.focus.blur(this);

    return this;
  }

  /**
   * Built on the first filter this node is given. Nodes without filters are the
   * overwhelming majority in any real scene, and an always-allocated empty array
   * costs every one of them a heap object for a feature it never uses; reads go
   * through {@link NO_FILTERS} instead.
   */
  private _filters: Filter[] | null = null;
  /**
   * The bounds the texture cache was captured at - built on the first capture.
   * A `Rectangle` is four heap objects (itself, its observable position and
   * size, and the bound change callback), and only `cacheAsTexture` nodes ever
   * need one.
   */
  private _cacheBounds: Rectangle | null = null;
  private _cacheSprite: RenderNodeSpriteLike | null = null;
  private _captureView: View | null = null;
  /** Lazily built, then reused for every capture this node performs - see {@link _renderContentToTexture}. */
  private _capturePass: BackendTargetPass | null = null;
  private _captureContent: (() => void) | null = null;
  private _mask: MaskSource = null;
  private _cacheAsTexture = false;
  private _cacheResolution: TargetResolution = 'inherit';
  /**
   * Effective resolution the current cache texture was baked at. Compared on
   * reuse alongside the bounds: a cache baked for a DPR-1 surface is the wrong
   * texture for a DPR-2 one even though its logical bounds are unchanged, and
   * without this a `resize()` that only changes the pixel ratio would replay a
   * stale, half-resolution bake forever.
   */
  private _cacheBakedResolution = 0;
  private _cacheDirty = true;
  private _cacheContentRevision = -1;
  private _cacheTransformRevision = -1;
  private _cacheTexture: RenderTexture | null = null;
  private _retainedRoot: RetainedRootRepresentation | null = null;

  /** Filters are borrowed; destroying this node detaches them without destroying them. */
  public get filters(): readonly Filter[] {
    return this._filters ?? NO_FILTERS;
  }

  public set filters(filters: readonly Filter[]) {
    if (filters === this.filters) {
      return;
    }

    this._detachFilterOwnership();

    if (filters.length === 0) {
      if (this._filters !== null) {
        this._filters.length = 0;
      }
    } else {
      const own = (this._filters ??= []);

      own.length = 0;
      own.push(...filters);

      for (let index = 0; index < own.length; index++) {
        // In-bounds: index < length.
        own[index]!._attachOwner(this);
      }
    }

    this._updateRenderBarrierFlags();
    this._invalidateEffect();
  }

  /**
   * The mask source that controls visibility of this node's render
   * output. See {@link MaskSource} for accepted source types and their
   * semantics. Setting to `null` removes any active mask.
   *
   * Setting a `RenderNode` that is `this` is rejected (a node cannot
   * mask itself). Indirect cycles (`a.mask = b; b.mask = a`) are rejected
   * as well: the candidate's mask chain is walked and any cycle - whether
   * it closes on `this` or was already present in the chain - fails the
   * assignment.
   */
  public get mask(): MaskSource {
    return this._mask;
  }

  public set mask(mask: MaskSource) {
    if (mask === this) {
      throw new Error('A RenderNode cannot use itself as its own mask source.');
    }

    if (mask instanceof RenderNode) {
      // Rendering a mask re-renders its whole subtree, so a mask that contains
      // this node would render this node's mask again, without end.
      for (let ancestor = this.parent; ancestor !== null; ancestor = ancestor.parent) {
        if (ancestor === mask) {
          throw new Error('A RenderNode cannot use one of its ancestors as its mask source.');
        }
      }

      const seen = new Set<RenderNode>([this]);

      for (let node: MaskSource = mask; node instanceof RenderNode; node = node._mask) {
        if (seen.has(node)) {
          throw new Error('A RenderNode mask assignment must not create a mask cycle.');
        }

        seen.add(node);
      }
    }

    if (this._mask !== mask) {
      this._mask = mask;
      this._updateRenderBarrierFlags();
      this._invalidateEffect();
    }
  }

  /**
   * Raw rendering entry point. Direct backend access - bypasses the
   * RenderPlan pipeline machinery. Prefer the high-level
   * {@link RenderingContext.render} path via the owning
   * `RenderingContext` wherever possible.
   *
   * @advanced
   */
  public render(backend: RenderBackend): this {
    playRenderTree(this, backend);

    return this;
  }

  /**
   * Hit-test the world-space point `(x, y)` against this node, honouring
   * {@link hitArea}: with one set, the point is mapped into local space and
   * tested against the shape; without one, the inherited bounds/oriented-box
   * test applies.
   *
   * A subclass that overrides this with its own geometry test must forward to
   * `super.contains` while `hitArea` is set, or the override silently defeats
   * the caller's pick shape.
   */
  public override contains(x: number, y: number): boolean {
    const hitArea = this.hitArea;

    if (hitArea === null) {
      return super.contains(x, y);
    }

    const local = this._toLocalPoint(x, y);

    return local !== null && hitArea.contains(local.x, local.y);
  }

  public inView(view: View): boolean {
    return this._inCullRect(view.getBounds());
  }

  /** Rendering envelope in global-transform space, without changing collision or layout bounds. @internal */
  public _getRenderBounds(): Rectangle {
    return this.getBounds();
  }

  /**
   * The view test against an explicit rect rather than a view's own bounds.
   *
   * A capturing collect culls against a rect slightly LARGER than the view so
   * the resulting retained product survives a camera that moves (see
   * `RenderPlanBuilder.cullRect`); everything else passes the view's own rect
   * and gets exactly {@link inView}.
   * @internal
   */
  public _inCullRect(rect: ReadonlyRectangle): boolean {
    return this._inCullRectUsingBounds(rect, null);
  }

  /**
   * {@link _inCullRect} against bounds the caller already holds.
   *
   * Exists because {@link getBounds} resolves the whole parent chain on every
   * call, and the persistent-source scan asks this question once per item in a
   * subtree that can hold a million of them - at which point that resolve is the
   * single most expensive thing a camera step pays for.
   *
   * The rule is split along the line of what a caller may safely have cached:
   *
   * - `cullable` and `cullArea` are read LIVE, always. `cullArea` is a mutable
   *   `Rectangle` and only REPLACING the reference stamps a revision, so a
   *   caller that had copied it could go stale in place, unnoticed.
   * - `bounds` is the caller's, and it is the caller's obligation to pass one
   *   that is current. The persistent source does that by keying its items on
   *   the subtree's transform revision: they are only selected from while
   *   nothing in it has moved, so no stored extent can be wrong.
   *
   * `null` means "resolve them from this node", which is exactly
   * {@link _inCullRect}. It is a null rather than an eagerly-passed
   * `getBounds()` because the two early exits above must come FIRST: a node that
   * opted out of culling, or one carrying a `cullArea`, never needs its bounds,
   * and resolving them anyway walks its whole parent chain. Passing them in as
   * an argument made every node in a culling-free scene pay that walk - measured
   * on `deep-hierarchy` at 100,000 nodes as 1.9ms -> 19.3ms median.
   *
   * One rule, one implementation. A second copy would be free to drift, and this
   * one decides which nodes reach the screen.
   * @internal
   */
  public _inCullRectUsingBounds(rect: ReadonlyRectangle, bounds: RectangleLike | null): boolean {
    if (!this._cullable) {
      return true;
    }

    const area = this._cullArea;

    if (area !== null) {
      return rect.intersectsWith(area);
    }

    return intersectionRectRect(rect, bounds ?? this._getRenderBounds());
  }

  /**
   * Contribute this node to the render plan under construction: skip it when it
   * is destroyed, invisible, or outside the builder's cull rect, otherwise emit
   * it as one plan entry.
   *
   * Custom node types override this to add their own admission rules and must
   * call `super.collect(builder, seq)` to keep the skip semantics. `seq` orders
   * the entry within its parent; omit it to append.
   *
   * Part of the renderer SDK contract for extension renderers.
   */
  public collect(builder: RenderPlanBuilder, seq?: number): void {
    if (this.destroyed) {
      // A destroyed node has released its pooled transform/bounds; collecting
      // it would read freed state and re-pin it. `destroy()` unlinks the node,
      // so this normally cannot be reached through a parent's child list - but
      // a destroyed node handed straight to the renderer as a detached root
      // still lands here. Skip it: "renders nothing" is the correct result.
      //
      // Unconditional, NOT __DEV__-gated: the skip is the behaviour, not a
      // diagnostic. Gating it would let production keep replaying a destroyed
      // node's last visual state while dev renders nothing - a dev/prod
      // divergence in what ends up on screen.
      return;
    }

    if (!this.visible) {
      return;
    }

    if (!builder._isViewCullSuppressed) {
      if (!this._inCullRect(builder.cullRect)) {
        builder.backend.stats.culledNodes++;
        builder._noteViewCulled();

        return;
      }

      builder._noteViewKept(this);
    }

    builder.emitNode(this, seq);
  }

  /** @internal */
  public _collectForRenderPlan(builder: RenderPlanBuilder): void {
    if (this._isTransformGroupBoundary) {
      builder._pushViewCullSuppression();

      try {
        this._collectContent(builder);
      } finally {
        builder._popViewCullSuppression();
      }

      return;
    }

    this._collectContent(builder);
  }

  /** @internal */
  public _isDrawableForRenderPlan(): boolean {
    return false;
  }

  /**
   * @internal - whether this node, when it IS the render root, gets the
   * automatic persistent render representation. Grouping nodes do
   * ({@link Container} overrides this); a drawable root is a single draw with
   * nothing to retain, and a `RetainedContainer` root already owns the
   * group-level retention tier and must not be wrapped in a second one.
   */
  public _supportsRootRetention(): boolean {
    return false;
  }

  /**
   * @internal - the automatic persistent render representation for this node as
   * a render root, created on first use. Overlapping roots (`render(world)`
   * plus `render(world.hud)`, mask sub-renders) each own their own; nothing
   * here is an exclusive owner slot on the subtree.
   */
  public _retainedRootRepresentation(): RetainedRootRepresentation {
    if (this._retainedRoot === null) {
      this._retainedRoot = new RetainedRootRepresentation(this);
      // Arm the transform-move seam on this tree's index: while at least one
      // representation is live, own-transform mutations below the root record
      // themselves for it. Balanced by destroy() and carried to another tree by
      // _setStage().
      this._dirtyIndex().retainConsumer();
    }

    return this._retainedRoot;
  }

  /**
   * @internal - hand this node's retained-root registration to the index of the
   * tree it is joining. A representation outlives any single attachment, so the
   * arming has to travel with the node; leaving it on the old index would arm
   * an application whose consumers are gone and leave the new one unarmed,
   * which is the one direction that renders stale.
   */
  public override _setStage(stage: Stage | null): void {
    if (this._stage === stage || this._retainedRoot === null) {
      super._setStage(stage);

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

  /** Propagates scene asset ownership independently of active rendering. @internal */
  public _setAssetScope(_scope: LoaderScope | null, _validation?: AssetScopeValidation): void {
    // Overridden by nodes that own asset claims.
  }

  /** Check a prospective owner before a scene-tree mutation publishes any changes. @internal */
  public _validateAssetScope(_scope: LoaderScope | null, _validation?: AssetScopeValidation): void {
    // Overridden by nodes that own asset claims.
  }

  /** Part of the renderer SDK contract for extension renderers. */
  protected _collectContent(_builder: RenderPlanBuilder): void {
    // Overridden by Drawable/Container.
  }

  /**
   * Bake this node's subtree into a {@link RenderTexture} once and replay that
   * texture until the subtree changes, instead of walking and drawing it every
   * frame.
   *
   * Worth it for a subtree that is expensive to draw and rarely changes. The
   * cache is invalidated by anything that moves the node's world bounds - the
   * node's own transform included - so a node that animates re-bakes every
   * frame and is strictly slower than not caching it at all.
   *
   * Setting it to `false` frees the texture immediately.
   * @stable
   */
  public get cacheAsTexture(): boolean {
    return this._cacheAsTexture;
  }

  public set cacheAsTexture(cacheAsTexture: boolean) {
    if (this._cacheAsTexture !== cacheAsTexture) {
      this._cacheAsTexture = cacheAsTexture;
      this._updateRenderBarrierFlags();
      this._invalidateEffect();

      if (!cacheAsTexture) {
        this._destroyCacheTexture();
      }
    }
  }

  /**
   * Resolution the {@link cacheAsTexture} texture is baked at, in device pixels
   * per logical unit.
   *
   * `'inherit'` (the default) matches the surface the cache is composited into,
   * so enabling the cache does not soften the picture on a HiDPI display. Pin it
   * to a number to trade sharpness for memory and bake cost - a cache is
   * `resolution²` texels, so `1` on a DPR-3 phone is a ninth of the VRAM and a
   * ninth of the fill per re-bake.
   *
   * Changing it invalidates the cache.
   * @stable
   */
  public get cacheResolution(): TargetResolution {
    return this._cacheResolution;
  }

  public set cacheResolution(cacheResolution: TargetResolution) {
    if (this._cacheResolution !== cacheResolution) {
      this._cacheResolution = cacheResolution;
      this._invalidateEffect();
    }
  }

  public addFilter(filter: Filter): this {
    (this._filters ??= []).push(filter);
    // Registers this node as a consumer, so a later mutation of the filter's own
    // state reaches back here without the application having to re-add it.
    filter._attachOwner(this);

    this._updateRenderBarrierFlags();

    return this._invalidateEffect();
  }

  public removeFilter(filter: Filter): this {
    const index = this._filters?.indexOf(filter) ?? -1;

    if (index !== -1) {
      this._filters!.splice(index, 1);
      filter._detachOwner(this);
      this._updateRenderBarrierFlags();
      this._invalidateEffect();
    }

    return this;
  }

  /** Drop this node from every filter it currently holds. */
  private _detachFilterOwnership(): void {
    const filters = this._filters;

    if (filters === null) {
      return;
    }

    for (let index = 0; index < filters.length; index++) {
      // In-bounds: index < length.
      filters[index]!._detachOwner(this);
    }
  }

  /**
   * Installs the factory `cacheAsTexture` uses to create its backing sprite.
   * @internal
   */
  public static setInternalSpriteFactory(factory: (() => RenderNodeSpriteLike) | null): void {
    RenderNode._spriteFactory = factory;
  }

  public clearFilters(): this {
    if (this._filters !== null && this._filters.length > 0) {
      this._detachFilterOwnership();
      this._filters.length = 0;
      this._updateRenderBarrierFlags();
      this._invalidateEffect();
    }

    return this;
  }

  public invalidateCache(): this {
    this._cacheDirty = true;
    this._markContentDirty();

    return this;
  }

  /** Refresh rasterized ancestors without discarding unchanged drawable geometry. @internal */
  public _invalidateTexturePixels(): void {
    if (this._cacheAsTexture) {
      this._invalidateEffect();
    }

    for (let node = this.parent; node !== null; node = node.parent) {
      if (node._cacheAsTexture) {
        node._invalidateEffect();
      }
    }
  }

  /**
   * Cache invalidation for a change to this node's effect - mask, filters,
   * texture cache. Content-dirties exactly as {@link invalidateCache} does, so
   * every consumer that recorded this node as ordinary content still rebuilds;
   * the difference is the channel it marks, which is what lets a product that
   * holds this node as a live entry keep replaying: the effect is never part
   * of the product, it is read live on every dispatch.
   */
  private _invalidateEffect(): this {
    this._cacheDirty = true;
    this._markContentDirty(DirtyChannel.Effect);

    return this;
  }

  /**
   * Mark this node's visual content dirty without going through a standard
   * setter - e.g. a custom {@link Drawable} subclass backed by externally
   * mutable data (the pattern `TileChunkNode` in `@codexo/exojs-tilemap`
   * already uses via its own `_chunk.revision` compare). Call this after
   * mutating such state so the Track-B retained-plan skip does not serve a
   * stale frame for this node.
   */
  public invalidateContent(): this {
    if (this._modulate !== undefined) {
      this._refreshVisualModulation(this.parent?._effectiveModulation, true);
    }

    this._markContentDirty();

    return this;
  }

  /**
   * @internal - cache invalidation for a change whose ONLY visual effect is
   * this node's tint. Content-dirties exactly as {@link invalidateCache} does,
   * so every consumer that cannot patch a tint still rebuilds; the difference
   * is the channel it marks, which is what lets a retained product recognise a
   * tint-only delta and rewrite the row instead of the product.
   */
  public _invalidateTint(): this {
    this._cacheDirty = true;
    this._markContentDirty(DirtyChannel.Tint);

    return this;
  }

  /** @internal */
  protected _updateRenderBarrierFlags(): void {
    const mode = this._renderPlanGetBlendMode();
    const advanced = isAdvancedBlendMode(mode);
    let flags: RenderBarrierFlags = this._renderBarrierFlags & RenderBarrierFlags.CustomClip;

    if (
      this._clip ||
      this._mask !== null ||
      this._cacheAsTexture ||
      this.groupOpacity !== 1 ||
      (this._filters?.length ?? 0) > 0 ||
      advanced
    ) {
      flags |= RenderBarrierFlags.Effect;
    }

    if (advanced) {
      flags |= RenderBarrierFlags.OpaqueBackdrop;
    } else if (blendModeNeedsBackdrop(mode, false)) {
      flags |= RenderBarrierFlags.TransparentBackdrop;
    }

    if (flags !== this._renderBarrierFlags) {
      this._renderBarrierFlags = flags;
      this.parent?._updateChildRenderBarriers(this, this._hasPotentialRenderBarriers());
    }
  }

  /** @internal */
  public _renderPlanHasBarrierEffects(): boolean {
    return (
      (this._filters !== null && this._filters.length > 0) ||
      this._mask !== null ||
      this._cacheAsTexture ||
      this.groupOpacity !== 1 ||
      this.clip ||
      isAdvancedBlendMode(this._renderPlanGetBlendMode())
    );
  }

  protected override _escapesTransformGroup(): boolean {
    // Barrier-effect nodes escape on their own (their effect machinery
    // composites in world space); additionally the parent boundary
    // may push this node out when its SUBTREE contains a deep barrier - the
    // sub-branch escape. Callers only reach this when the parent is
    // a transform-group boundary, so the parent query stays off hot paths.
    return this._renderPlanHasBarrierEffects() || this.parent?._childEscapesTransformGroup(this) === true;
  }

  /** @internal */
  public _renderPlanGetMaskSource(): MaskSource {
    return this._mask;
  }

  /** @internal */
  public _renderPlanGetFilters(): readonly Filter[] {
    return this._filters ?? NO_FILTERS;
  }

  /** @internal */
  public _renderPlanGetBlendMode(): BlendModes {
    return BlendModes.Normal;
  }

  /** @internal */
  public _renderPlanCanReuseTextureCache(left: number, top: number, width: number, height: number, resolution: number): boolean {
    if (
      !this._cacheAsTexture ||
      this._cacheDirty ||
      this._cacheContentRevision !== this._contentRevision ||
      this._cacheTransformRevision !== this._transformRevision ||
      this._cacheTexture === null ||
      this._cacheBounds === null ||
      this._cacheBakedResolution !== resolution
    ) {
      return false;
    }

    // Compared field by field rather than through `equals`, which takes a rect
    // and so needed an object literal built here - once per cached barrier per
    // frame, purely to be read and thrown away.
    const bounds = this._cacheBounds;

    return bounds.x === left && bounds.y === top && bounds.width === width && bounds.height === height;
  }

  /** @internal */
  public _renderPlanGetCacheTexture(): RenderTexture | null {
    return this._cacheTexture;
  }

  /** @internal */
  public _renderPlanGetCacheDrawable(): Drawable | null {
    return this._cacheSprite;
  }

  /** @internal */
  public _renderPlanEnsureCacheTexture(width: number, height: number, format: ColorTextureFormat = TextureFormat.Rgba8): RenderTexture {
    return this._ensureCacheTexture(width, height, format);
  }

  /** @internal */
  public _renderPlanStoreCacheTexture(
    texture: RenderTexture,
    left: number,
    top: number,
    width: number,
    height: number,
    resolution: number,
  ): void {
    this._cacheTexture = texture;
    (this._cacheBounds ??= new Rectangle()).set(left, top, width, height);
    this._cacheBakedResolution = resolution;
    this._cacheDirty = false;
    this._cacheContentRevision = this._contentRevision;
    this._cacheTransformRevision = this._transformRevision;
  }

  /** @internal */
  public _renderPlanRenderToTexture(
    backend: RenderBackend,
    target: RenderTexture,
    left: number,
    top: number,
    width: number,
    height: number,
    renderContent: () => void,
  ): void {
    this._renderContentToTexture(backend, target, left, top, width, height, renderContent);
  }

  /** @internal */
  public _renderPlanDrawTexture(
    backend: RenderBackend,
    texture: RenderTexture,
    x: number,
    y: number,
    width: number,
    height: number,
    blendMode: BlendModes,
    opacity = 1,
  ): void {
    drawDrawableDirect(this._renderPlanTextureDrawable(texture, x, y, width, height, blendMode, opacity), backend);
  }

  /**
   * Releases everything this node owns, including GPU-side resources.
   *
   * Calling it is mandatory for a node that has acted as a render root: from
   * its first recorded frame such a node owns a group-scoped instance,
   * transform and tint buffer, and the backend holds that bundle until the
   * node is destroyed or the backend itself is. Dropping the last reference
   * is not enough - GPU lifetime is deterministic here on purpose and is not
   * tied to garbage collection.
   *
   * Idempotent: a second call is a no-op.
   */
  public override destroy(): void {
    // Container has already entered phase 1 before detaching its subtree.
    // Permit that one super continuation, but never repeat completed teardown.
    if (this._lifetimePhase === 2) {
      return;
    }

    let errors: unknown[] | undefined;

    try {
      super.destroy();
    } catch (error) {
      (errors ??= []).push(error);
    }

    this._modulate?.destroy();
    this._effectiveModulation = this._inheritedModulation = this._ownedModulation = undefined;

    // Drop ownership before callback-capable releases. A listener failure must
    // neither retain the resource nor skip the remaining independent cleanup.
    const cacheTexture = this._cacheTexture;
    this._cacheTexture = null;
    this._cacheBakedResolution = 0;
    this._cacheDirty = true;

    try {
      cacheTexture?.destroy();
    } catch (error) {
      (errors ??= []).push(error);
    }

    // Releases the captured entry records (and their drawable references) plus
    // the recorded GPU bundle this node owned as a render root, and balances the
    // representation's seam registration exactly once.
    if (this._retainedRoot !== null) {
      const retainedRoot = this._retainedRoot;
      this._retainedRoot = null;

      try {
        retainedRoot.dispose();
      } catch (error) {
        (errors ??= []).push(error);
      } finally {
        this._dirtyIndex().releaseConsumer();
      }
    }

    this._cacheBounds?.destroy();
    this._cacheBounds = null;
    const cacheSprite = this._cacheSprite;
    this._cacheSprite = null;
    const captureView = this._captureView;
    this._captureView = null;

    try {
      cacheSprite?.destroy();
    } catch (error) {
      (errors ??= []).push(error);
    }

    try {
      captureView?.destroy();
    } catch (error) {
      (errors ??= []).push(error);
    }

    if (this._filters !== null) {
      const filters = this._filters;
      this._filters = null;

      for (const filter of filters) {
        try {
          filter._detachOwner(this);
        } catch (error) {
          (errors ??= []).push(error);
        }
      }

      filters.length = 0;
    }

    this._mask = null;

    if (this._signals !== null) {
      for (const signal of this._signals.values()) {
        signal.destroy();
      }

      this._signals.clear();
      this._signals = null;
    }

    this._onFocus?.destroy();
    this._onBlur?.destroy();
    this._onKeyDown?.destroy();
    this._onKeyUp?.destroy();
    this._onFocus = this._onBlur = this._onKeyDown = this._onKeyUp = null;

    if (errors !== undefined) {
      throw errors[0];
    }
  }

  private _renderContentToTexture(
    backend: RenderBackend,
    target: RenderTexture,
    left: number,
    top: number,
    width: number,
    height: number,
    renderContent: () => void,
  ): void {
    if (this._captureView === null) {
      this._captureView = new View(left + width / 2, top + height / 2, width, height);
    } else {
      this._captureView.reset(left + width / 2, top + height / 2, width, height);
    }

    // The pass, its options object and the body closure were all built fresh
    // here, once per barrier per frame. The pass is now owned by the node and
    // re-pointed; the body is a bound method that reads the staged content
    // callback, so it is allocated once instead of per capture.
    //
    // Staging is safe against nesting because the stack is per NODE: a filtered
    // subtree inside another filtered node captures through the inner node's
    // own pass. A node cannot be capturing inside itself.
    // The indirection closure is built with the pass rather than held as a
    // per-node field: every node paid for it, only capturing nodes use it.
    this._capturePass ??= new BackendTargetPass(() => this._captureContent?.());
    this._captureContent = renderContent;

    try {
      backend.execute(this._capturePass.retarget(target, this._captureView, Color.transparentBlack));
    } finally {
      this._captureContent = null;
    }
  }

  /** @internal */
  public _renderPlanTextureDrawable(
    texture: RenderTexture,
    x: number,
    y: number,
    width: number,
    height: number,
    blendMode: BlendModes,
    opacity = 1,
  ): Drawable {
    const sprite = this._getCacheSprite();

    sprite.setTexture(texture).setBlendMode(blendMode).setTint(Color.white).setPosition(x, y).setRotation(0).setScale(1, 1);
    sprite.tint.a = opacity;

    // An effect texture is RESIZED IN PLACE when the barrier's bounds change -
    // a filter whose reach grew, a subtree that got bigger - and `setTexture`
    // is a no-op for a texture the sprite already holds, so the frame it
    // samples would keep the previous texture's size. The composite would then
    // read the new texture through the old UVs: the picture is stretched and
    // cut off at the old extent rather than merely stale.
    if (sprite.textureFrame.width !== texture.width || sprite.textureFrame.height !== texture.height) {
      sprite.resetTextureFrame();
    }

    sprite.width = width;
    sprite.height = height;

    return sprite;
  }

  private _ensureCacheTexture(width: number, height: number, format: ColorTextureFormat): RenderTexture {
    // Format is immutable on a RenderTexture (see RenderTexture.format), so a
    // format change - the scene's working colour format changed since this
    // node was last cached - has to replace the texture outright rather than
    // resize it in place; reusing the old one would keep stale storage the
    // new content is never actually written into as that format.
    if (this._cacheTexture?.format !== format) {
      this._cacheTexture?.destroy();
      this._cacheTexture = new RenderTexture(width, height, { format });
    } else if (this._cacheTexture.width !== width || this._cacheTexture.height !== height) {
      this._cacheTexture.setSize(width, height);
    }

    return this._cacheTexture;
  }

  private _destroyCacheTexture(): void {
    if (this._cacheTexture !== null) {
      this._cacheTexture.destroy();
      this._cacheTexture = null;
    }

    this._cacheBakedResolution = 0;
    this._cacheDirty = true;
  }

  private _getCacheSprite(): RenderNodeSpriteLike {
    if (this._cacheSprite === null) {
      if (RenderNode._spriteFactory === null) {
        throw new Error(
          'cacheAsTexture has no sprite factory: the module that registers it (Sprite.ts) was dropped by the bundler. ' +
            "Import Sprite (or anything else) from the package's root entry point so it is not tree-shaken away.",
        );
      }

      this._cacheSprite = RenderNode._spriteFactory();
    }

    return this._cacheSprite;
  }
}
