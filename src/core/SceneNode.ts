import { releaseNodeReadAssets } from '#core/serialization/deserializeOwnership';
import type { SerializerBinding } from '#extensions/Extension';
import type { AbstractVector } from '#math/AbstractVector';
import { Bounds } from '#math/Bounds';
import type { Circle } from '#math/Circle';
import {
  getCollisionSat,
  intersectionLineRect,
  intersectionPointRect,
  intersectionRectCircle,
  intersectionRectEllipse,
  intersectionSat,
} from '#math/Collision';
import type { Collidable, CollisionResponse } from '#math/collisionTypes';
import { CollisionType } from '#math/collisionTypes';
import type { Ellipse } from '#math/Ellipse';
import { Flags } from '#math/Flags';
import { Interval } from '#math/Interval';
import type { Line } from '#math/Line';
import { Matrix } from '#math/Matrix';
import { ObservableVector } from '#math/ObservableVector';
import { Polygon } from '#math/Polygon';
import type { ReadonlyRectangle } from '#math/Rectangle';
import { Rectangle } from '#math/Rectangle';
import { degreesToRadians, trimRotation } from '#math/utils';
import { Vector } from '#math/Vector';
import type { Container } from '#rendering/Container';
import type { RenderNode } from '#rendering/RenderNode';

import type { Component, ComponentClass, ComponentHostCheck, ComponentToken } from './Component';
import type { ComponentNode } from './ComponentNode';
import type { ComponentAnchor, ComponentRuntime } from './ComponentRuntime';
import {
  maxPreparationRounds,
  nativePreparationRevision,
  releaseNodeDemand,
  reparentNodeDemand,
  synchronizeNode,
  synchronizeNodeStructure,
} from './nodeDemand';
import { detachedNodeDirtyIndex, DirtyChannel, type NodeDirtyIndex } from './nodeDirtyIndex';
import { nextNodeRevision, NodeRevision } from './NodeRevision';
import { runNodeTeardowns } from './nodeTeardown';
import type { Stage } from './Stage';
import { Transform2D } from './Transform2D';

// Internal: dirty-flag bits used by SceneNode's transform cache.
// Was previously exposed publicly as `TransformableFlags`. Inlined here
// during the 0.5.0 hierarchy slice to remove a single-purpose public
// abstraction. Not exported from any barrel.
enum SceneNodeTransformFlags {
  None = 0,
  Translation = 1 << 0,
  Rotation = 1 << 1,
  Scaling = 1 << 2,
  Origin = 1 << 3,
  Shear = 1 << 5,
  Transform = SceneNodeTransformFlags.Translation |
    SceneNodeTransformFlags.Rotation |
    SceneNodeTransformFlags.Scaling |
    SceneNodeTransformFlags.Origin |
    SceneNodeTransformFlags.Shear,
  TransformInverse = 1 << 4,
  GlobalTransform = 1 << 8, // own _globalTransform is stale
  BoundsRect = 1 << 9, // own _bounds is stale
}

/**
 * Which reactive vector fired a change, so a single `_onObservableChange`
 * handler can route to the right dirty path without each vector carrying a
 * bound closure (4 fewer allocations per node). Shared with {@link Drawable},
 * which owns the `Anchor` channel; the values are a single namespace so a
 * node's vectors can never collide.
 * @internal
 */
export enum SceneNodeVectorChannel {
  Position,
  Scale,
  Origin,
  Anchor,
}

/** Shared scratch for the four oriented corners - written then copied into a node's polygon (single-threaded). */
const orientedCorners = [new Vector(), new Vector(), new Vector(), new Vector()];

/** Shared scratch for the world-to-local point map; read immediately, never retained. */
const localPoint = new Vector();

/**
 * Process-wide dirty-walk epoch. Advanced by EVERY consumer read of a
 * node revision ({@link SceneNode._contentRevision}/`_structureRevision` -
 * plan builds read them, so each build starts a fresh epoch implicitly and
 * any extra read only bumps more often, which is the conservative direction:
 * more bumps mean more full walks, never a missed one). Within one epoch,
 * repeated up-walks over an already-stamped ancestor chain early-out - see
 * {@link SceneNode._markContentDirty}. Starts at 1 so the initial per-node
 * epoch stamps (0) are never spuriously "current".
 */
let dirtyWalkEpoch = 1;

/**
 * Sentinel `parentVersion` used by {@link SceneNode.getGlobalTransform} when
 * NOTHING above this node contributes to its world matrix - the node is a
 * root, or its parent is an engaged transform-group boundary the node does not
 * escape. It is deliberately outside the range
 * of every real `_globalTransformVersion` (which starts at 1 and only
 * increments), so a boundary flip that later reads a real, still-unresolved
 * parent version can never false-match a child that previously cached this
 * sentinel - independent of the order in which the parent transform and the
 * parent version are read. Do NOT change this to a value a real version can
 * take (e.g. 0 once versions also started at 0), or the collision returns.
 */
const NO_PARENT_VERSION = 0;

const noComponents: readonly Component[] = Object.freeze([]);

const describeNode = (node: ComponentNode): string => {
  const type = node.constructor.name || 'SceneNode';

  return node.name === null ? type : `${type} "${node.name}"`;
};

const describeComponent = (component: Component<ComponentNode>): string => component.constructor.name || 'a component';

/**
 * Transform-bearing leaf in the scene-graph hierarchy. Carries position,
 * rotation, scale, shear and origin. Implements {@link Collidable} so any node
 * can participate directly in the SAT collision pipeline via its AABB or
 * rotated/sheared quad.
 *
 * The normalized `anchor` convenience that derives `origin` from a layout box
 * lives on {@link Drawable}: it needs a box to measure, which a node that
 * carries no geometry of its own does not have.
 *
 * Transform state is dirty-flag-cached: position/rotation/scale/shear/origin
 * mutations invalidate the local transform; either kind of mutation also
 * invalidates the global transform (own + descendants) and the bounds rect
 * for this node and every {@link Container} ancestor up the parent chain.
 * The caches rebuild lazily on the next read.
 *
 * Collision and hit-testing take the cheaper AABB path when the node's *world*
 * box is axis-aligned (its own and any inherited rotation compose to a multiple
 * of 90° with no shear) and the oriented-quad SAT path otherwise. The public
 * `isAlignedBox` getter reports that predicate for this node's own rotation only.
 *
 * `_invalidate*` methods are exported as `public` for friend-class access
 * from {@link Container} and {@link InteractionSystem}; treat them as
 * implementation detail, not public API.
 *
 * Subclasses: {@link Container} (carries children), {@link RenderNode}
 * (carries draw payloads).
 */
export class SceneNode implements Collidable {
  /**
   * The scene serializer this class brings with it. A serialization registry
   * adopts it the first time it writes an instance, so the type round-trips
   * without an extension. Reading a document before any instance was written
   * needs `app.serializers.register(NodeClass)` first. Declare it as an own
   * static whose `target` is the class itself; inherited values are ignored.
   * @advanced
   */
  declare public static readonly serializerBinding?: SerializerBinding;

  public readonly collisionType: CollisionType = CollisionType.SceneNode;

  public readonly flags: Flags<SceneNodeTransformFlags> = new Flags<SceneNodeTransformFlags>(
    SceneNodeTransformFlags.Transform | SceneNodeTransformFlags.GlobalTransform | SceneNodeTransformFlags.BoundsRect,
  );

  private readonly _nodeRevision: NodeRevision = new NodeRevision();

  protected _bounds = new Bounds();
  /** Separate from public bounds: a logical query must not consume render-envelope invalidation. */
  protected _renderBoundsDirty = true;
  protected _transform: Matrix = new Matrix();
  private _transform2D: Transform2D | null = null;
  protected _position: ObservableVector = new ObservableVector(this, SceneNodeVectorChannel.Position, 0, 0);
  protected _scale: ObservableVector = new ObservableVector(this, SceneNodeVectorChannel.Scale, 1, 1);
  protected _origin: ObservableVector = new ObservableVector(this, SceneNodeVectorChannel.Origin, 0, 0);
  protected _rotation = 0;
  protected _shearX = 0;
  protected _shearY = 0;

  /** @deprecated Use `_shearX`; retained for subclasses of the previous transform contract. */
  protected get _skewX(): number {
    return this._shearX;
  }

  protected set _skewX(value: number) {
    this._shearX = value;
  }

  /** @deprecated Use `_shearY`; retained for subclasses of the previous transform contract. */
  protected get _skewY(): number {
    return this._shearY;
  }

  protected set _skewY(value: number) {
    this._shearY = value;
  }

  protected _sin = 0;
  protected _cos = 1;

  /** Per-Application service bundle, propagated on attach. @internal */
  protected _stage: Stage | null = null;

  private _visible = true;
  private _globalTransform = new Matrix();
  /**
   * World-transform cache for nodes below a transform-group boundary - see
   * {@link getWorldTransform}. Lazily allocated: nodes that never sit inside a
   * {@link RetainedContainer} pay only the null field.
   */
  private _worldTransform: Matrix | null = null;
  /** World-space query bounds, allocated only when queried below a transform-group boundary. */
  protected _worldBounds: Rectangle | null = null;
  /**
   * Stamp identifying the current content AND identity of the matrix returned
   * by {@link getWorldTransform}. Consumers caching a composition against this
   * node's world matrix compare the stamp instead of the matrix contents.
   *
   * Stamps are drawn from {@link nextNodeRevision} (a
   * process-wide monotonic counter starting at 1), never from the small
   * per-node `_globalTransformVersion` sequence, so a source flip between the
   * delegated path (world === global) and the composed path can never produce
   * a false-clean version collision. `0` uniquely means "never computed".
   */
  private _worldStamp = 0;
  /** Whether the last {@link getWorldTransform} call took the delegated (world === global) path. */
  private _worldDelegatesToGlobal = false;
  /** `_globalTransformVersion` last observed by the delegated path (stamp bookkeeping only). */
  private _worldSyncedGlobalVersion = -1;
  /** `_globalTransformVersion` the composed `_worldTransform` was built from. */
  private _worldOwnVersion = -1;
  /** Boundary ancestor the composed `_worldTransform` was built against. */
  private _worldAnchor: SceneNode | null = null;
  /** That anchor's `_worldStamp` at build time. */
  private _worldAnchorStamp = -1;
  /**
   * Monotonic counter bumped every time {@link getGlobalTransform} actually
   * recomputes this node's world matrix. Children compare the parent's version
   * against their cached {@link _combinedParentVersion} to detect - lazily, on
   * read - that an ancestor moved without an eager subtree walk. `protected` so
   * derived caches that also depend on the world transform (e.g. Sprite's quad
   * vertices/normals) can invalidate against it the same way {@link getBounds}
   * does via {@link _boundsBuiltAtVersion}.
   *
   * Starts at 1, never 0: {@link NO_PARENT_VERSION} reserves 0 as the
   * no-parent-contribution sentinel, so a real version can never collide with
   * it. The initial value is otherwise irrelevant - the first
   * {@link getGlobalTransform} recompute increments it, and every consumer
   * compares against a `-1` "unset" of its own.
   */
  protected _globalTransformVersion = 1;
  private _combinedParentVersion = -1;
  private _boundsBuiltAtVersion = -1;
  /**
   * The node's local extent. `protected`, not `private`, for the ONE subclass
   * pattern the invalidating writers below cannot serve: a subclass that
   * recomputes its extent lazily from inside its own {@link getLocalBounds}
   * override. Such an override must write this rectangle directly - routing it
   * through {@link setLocalBounds} would cascade an invalidation on every
   * read, which re-dirties the node once per frame and defeats the retained
   * static-subtree skip. Every other writer belongs in {@link setLocalBounds}.
   */
  protected readonly _localBounds = new Rectangle();
  private _parentNode: Container | null = null;
  private _zIndex = 0;
  /**
   * Alive, hierarchy teardown, or base teardown entered. Reuses one lifetime
   * slot so leaf nodes need no separate reentry guard. Subclasses must allow
   * the hierarchy's phase 1 super call to finish the base teardown.
   * @internal
   */
  protected _lifetimePhase: 0 | 1 | 2 = 0;
  // Allocated with the first component; a node without components keeps only
  // this null and the counter below.
  private _components: Map<ComponentToken, Component> | null = null;
  /**
   * How many nodes in this subtree, this one included, carry at least one
   * component. Lets structural changes skip component work entirely for a
   * subtree without any.
   * @internal
   */
  public _componentNodes = 0;
  /** Lazily-built oriented bounding box (the local bounds under the global transform) for rotated-node SAT. */
  private _orientedBounds: Polygon | null = null;

  /**
   * Optional human-readable identity for this node. Defaults to `null`.
   *
   * Purely a label the engine never interprets: useful for debugging,
   * find-by-name lookups, prefab references, and as a stable key when merging
   * serialized state back onto an existing tree. Not required to be unique.
   */
  public name: string | null = null;

  /** Dimensional identity of this transform hierarchy; ordinary 2D nodes never promote to 3D. */
  public get transformDimension(): '2d' {
    return '2d';
  }

  /**
   * Stable, node-owned 2D transform access. Allocated only on first access;
   * direct properties and this object share the same vectors and scalar state.
   * The transform cannot be replaced or transferred to another node.
   */
  public get transform(): Transform2D {
    return (this._transform2D ??= Transform2D._createForNode(this));
  }

  public get position(): ObservableVector {
    synchronizeNode(this);

    return this._position;
  }

  public set position(position: AbstractVector) {
    this._position.copy(position);
  }

  public get x(): number {
    synchronizeNode(this);

    return this._position.x;
  }

  public set x(x: number) {
    this._position.x = x;
  }

  public get y(): number {
    synchronizeNode(this);

    return this._position.y;
  }

  public set y(y: number) {
    this._position.y = y;
  }

  /** Rotation angle in degrees. Wraps via `trimRotation` on assignment. */
  public get rotation(): number {
    synchronizeNode(this);

    return this._rotation;
  }

  public set rotation(rotation: number) {
    this.setRotation(rotation);
  }

  public get scale(): ObservableVector {
    synchronizeNode(this);

    return this._scale;
  }

  public set scale(scale: AbstractVector) {
    this._scale.copy(scale);
  }

  public get origin(): ObservableVector {
    synchronizeNode(this);

    return this._origin;
  }

  public set origin(origin: AbstractVector) {
    this._origin.copy(origin);
  }

  public get parent(): Container | null {
    return this._parentNode;
  }

  /**
   * Set this node's parent without going through {@link Container.addChild}.
   * @internal
   */
  public _setParent(parent: Container | null): void {
    const previous = this._parentNode;
    this._parentNode = parent;
    reparentNodeDemand(this, previous);
  }

  /**
   * `true` once {@link destroy} starts on this node, including during child
   * and component teardown callbacks. It must not be reused or re-attached.
   * On completion its pooled resources (transform/bounds) are released and
   * it is unlinked from its parent. The
   * render plan skips a destroyed node, so even one handed straight to a
   * renderer as a detached root contributes nothing.
   */
  public get destroyed(): boolean {
    return this._lifetimePhase !== 0;
  }

  public get visible(): boolean {
    return this._visible;
  }

  public set visible(visible: boolean) {
    if (this._visible !== visible) {
      this._visible = visible;
      this._markStructureDirty();
      // A container folds in only its VISIBLE children, so flipping this bit
      // changes every ancestor's aggregate extent. Without the bounds cascade
      // the cached ancestor rect survives the change: a re-shown subtree keeps
      // the shrunken rect, the container fails the viewport intersection, and
      // the whole subtree stops rendering even though it is visible again.
      this._invalidateBoundsFlags();
    }
  }

  public get zIndex(): number {
    return this._zIndex;
  }

  public set zIndex(zIndex: number) {
    if (this._zIndex !== zIndex) {
      this._zIndex = zIndex;
      this._parentNode?._invalidatePaintOrder();
      this._markContentDirty();
    }
  }

  /**
   * Shear of the local X basis toward +Y, in degrees. Its coefficient is
   * `tan(degrees)`: at zero rotation, `(x, y)` gains `tan(shearX) * x` in Y.
   * The linear map is `R(-rotation) * [[scaleX, tan(shearY)], [tan(shearX), scaleY]]`.
   * Origin is subtracted before this map; position is added afterwards.
   * Angles approaching odd multiples of 90 degrees are ill-conditioned.
   */
  public get shearX(): number {
    synchronizeNode(this);

    return this._shearX;
  }

  public set shearX(degrees: number) {
    if (this._shearX !== degrees) {
      this._shearX = degrees;
      this._setShearDirty();
    }
  }

  /**
   * Shear of the local Y basis toward +X, in degrees. At zero rotation,
   * `(x, y)` gains `tan(shearY) * y` in X. See {@link shearX} for composition.
   */
  public get shearY(): number {
    synchronizeNode(this);

    return this._shearY;
  }

  public set shearY(degrees: number) {
    if (this._shearY !== degrees) {
      this._shearY = degrees;
      this._setShearDirty();
    }
  }

  /** @deprecated Use {@link shearX}. The angle and axis semantics are unchanged. */
  public get skewX(): number {
    return this.shearX;
  }

  public set skewX(degrees: number) {
    this.shearX = degrees;
  }

  /** @deprecated Use {@link shearY}. The angle and axis semantics are unchanged. */
  public get skewY(): number {
    return this.shearY;
  }

  public set skewY(degrees: number) {
    this.shearY = degrees;
  }

  public get isAlignedBox(): boolean {
    return this.rotation % 90 === 0 && this._shearX === 0 && this._shearY === 0;
  }

  public setPosition(x: number, y: number = x): this {
    this._position.set(x, y);

    return this;
  }

  public setRotation(degrees: number): this {
    const rotation = trimRotation(degrees);

    if (this._rotation !== rotation) {
      this._rotation = rotation;
      this._setRotationDirty();
    }

    return this;
  }

  public setScale(x: number, y: number = x): this {
    this._scale.set(x, y);

    return this;
  }

  /** Set both shear angles, in degrees, with one invalidation. */
  public setShear(x: number, y: number = x): this {
    if (this._shearX !== x || this._shearY !== y) {
      this._shearX = x;
      this._shearY = y;
      this._setShearDirty();
    }

    return this;
  }

  /** @deprecated Use {@link setShear}. The angle and axis semantics are unchanged. */
  public setSkew(x: number, y: number = x): this {
    return this.setShear(x, y);
  }

  public setOrigin(x: number, y: number = x): this {
    this._origin.set(x, y);

    return this;
  }

  public move(x: number, y: number): this {
    return this.setPosition(this.x + x, this.y + y);
  }

  public rotate(degrees: number): this {
    return this.setRotation(this._rotation + degrees);
  }

  public getTransform(): Matrix {
    if (this.flags.hasMask(SceneNodeTransformFlags.Transform)) {
      this.updateTransform();
      this.flags.removeMask(SceneNodeTransformFlags.Transform);
    }

    return this._transform;
  }

  public updateTransform(): this {
    if (this.flags.hasMask(SceneNodeTransformFlags.Rotation)) {
      const radians = degreesToRadians(this._rotation);

      this._cos = Math.cos(radians);
      this._sin = Math.sin(radians);
    }

    if (this.flags.hasMask(SceneNodeTransformFlags.Rotation | SceneNodeTransformFlags.Scaling | SceneNodeTransformFlags.Shear)) {
      const { x, y } = this._scale;

      if (this._shearX !== 0 || this._shearY !== 0) {
        const shearX = Math.tan(degreesToRadians(this._shearX));
        const shearY = Math.tan(degreesToRadians(this._shearY));

        this._transform.a = x * this._cos + shearX * this._sin;
        this._transform.b = y * this._sin + shearY * this._cos;
        this._transform.c = -x * this._sin + shearX * this._cos;
        this._transform.d = -shearY * this._sin + y * this._cos;
      } else {
        this._transform.a = x * this._cos;
        this._transform.b = y * this._sin;
        this._transform.c = -x * this._sin;
        this._transform.d = y * this._cos;
      }
    }

    if (this._rotation || this._shearX !== 0 || this._shearY !== 0) {
      const { x, y } = this._origin;

      this._transform.x = x * -this._transform.a - y * this._transform.b + this._position.x;
      this._transform.y = x * -this._transform.c - y * this._transform.d + this._position.y;
    } else {
      this._transform.x = this._origin.x * -this._scale.x + this._position.x;
      this._transform.y = this._origin.y * -this._scale.y + this._position.y;
    }

    return this;
  }

  /**
   * This node's untransformed extent in its own local coordinate space.
   *
   * Returns the LIVE internal rectangle, not a copy: it is read on hot paths
   * ({@link updateBounds} re-reads it on every transform-dirty recompute, i.e.
   * potentially every frame for a moving node), so copying it here would add a
   * per-frame allocation. It is therefore typed as a {@link ReadonlyRectangle}
   * - reads are unchanged, writes are rejected at compile time.
   *
   * Writing to it directly would skip the bounds/content invalidation the
   * engine needs, leaving culling, hit-testing and retained render fragments on
   * a stale extent. A custom {@link Drawable} that owns its own size sets it
   * through {@link setLocalBounds}, which writes and invalidates in one step.
   */
  public getLocalBounds(): ReadonlyRectangle {
    synchronizeNode(this);

    return this._localBounds;
  }

  /**
   * Write this node's local extent and run the bounds invalidation the change
   * implies - the node's own bounds flag, the ancestor bounds cascade, and the
   * content-dirty stamp that keeps retained fragments from replaying the old
   * extent.
   *
   * This is the only supported way to resize a node from outside
   * {@link getLocalBounds}; the rectangle itself is handed out read-only so the
   * invalidation cannot be forgotten. Built-in drawables (Sprite, Text,
   * BitmapText, Mesh, ...) and custom ones alike go through here.
   *
   * Part of the renderer SDK contract for extension renderers.
   */
  public setLocalBounds(x: number, y: number, width: number, height: number): this {
    this._localBounds.set(x, y, width, height);
    this._invalidateBoundsCascade();

    return this;
  }

  /**
   * Axis-aligned bounding box of this node in its GLOBAL-transform space.
   * That is world space for ordinary nodes, but GROUP-LOCAL space for nodes
   * inside an engaged {@link RetainedContainer} transform group (the group
   * matrix is applied on the GPU, not here) - this is deliberate and matches
   * the rendering convention. For a true world-space extent of such a node,
   * lift this rect by the group's {@link getWorldTransform} matrix.
   *
   * Pass `out` to receive a copy you own. Without it the return value is this
   * node's **cached** rectangle, rebuilt in place whenever the transform or
   * the local extent changes - retaining it across frames hands you a value
   * that silently moves. The cache is why the no-arg form does not allocate:
   * this runs per node per frame for culling and hit-testing.
   */
  public getBounds(out?: Rectangle): Rectangle {
    synchronizeNode(this);
    this.getGlobalTransform(); // ensures this node's own _globalTransformVersion is current

    if (this.flags.hasMask(SceneNodeTransformFlags.BoundsRect) || this._boundsBuiltAtVersion !== this._globalTransformVersion) {
      this.updateBounds();
      this.flags.removeMask(SceneNodeTransformFlags.BoundsRect);
      this._boundsBuiltAtVersion = this._globalTransformVersion;
    }

    const bounds = this._bounds.getRect();

    return out === undefined ? bounds : out.copy(bounds);
  }

  /**
   * Transform the local extent into world space for collision consumers.
   * Transforming a group-local AABB again would inflate rotated bounds. The
   * no-arg result is owned by this node: collision responses may retain it, so a shared
   * scratch rectangle would let an unrelated query overwrite their shapes.
   * @internal
   */
  public _getWorldBounds(out?: Rectangle): Rectangle {
    const anchor = this._resolveTransformGroupAnchor();

    if (anchor === null) {
      return this.getBounds(out);
    }

    return this.getLocalBounds().transform(this.getWorldTransform(), out ?? (this._worldBounds ??= new Rectangle()));
  }

  public updateBounds(): this {
    this._bounds.reset().addRect(this.getLocalBounds(), this.getGlobalTransform());

    return this;
  }

  public updateParentTransform(): this {
    if (this._parentNode) {
      this._parentNode.updateParentTransform();
    }

    this.updateTransform();

    return this;
  }

  /**
   * `true` on transform-group boundary nodes ({@link RetainedContainer}):
   * descendants combine against identity instead of this node's world matrix,
   * so their global transforms are group-relative.
   * A getter, not a field, read live on every seam evaluation below:
   * subclasses may flip it at runtime, and descendants pick a flip up lazily
   * through the parent-version compare.
   *
   * Part of the scene-graph SDK contract for extension packages that walk
   * node ancestry.
   */
  public get _isTransformGroupBoundary(): boolean {
    return false;
  }

  /**
   * Whether this node opts back OUT of a parent transform-group boundary and
   * resolves world-space transforms. Overridden by RenderNode for
   * barrier-effect nodes (filters/mask/clip/cacheAsTexture), whose effect
   * machinery composites in world space, and for direct
   * children a RetainedContainer pushed out because their subtree contains a
   * DEEP barrier - the sub-branch escape. Escapes are LIVE state,
   * picked up lazily through the same parent-version seam as boundary flips.
   * @internal
   */
  protected _escapesTransformGroup(): boolean {
    return false;
  }

  /**
   * @internal - monotonic stamp of this node's composed global matrix, bumped
   * whenever {@link getGlobalTransform} recomposes it. Read (after calling
   * `getGlobalTransform()`, which resolves the parent chain first) by consumers
   * that must observe ancestry-derived transform changes their own revisions do
   * not see - the render-root case: `_markTransformDirty` stamps UPWARD, so an
   * ancestor above a render root moves every descendant's world transform
   * without touching the root's `_transformRevision`.
   */
  public get _globalTransformStamp(): number {
    return this._globalTransformVersion;
  }

  public getGlobalTransform(): Matrix {
    return this._resolveGlobalTransform(synchronizeNode(this));
  }

  /**
   * Compose the global transform. `settled` means the caller proved the whole
   * tree has no pending native geometry work, so ancestors skip their own sync;
   * without it every level would walk to the root again.
   * @internal
   */
  public _resolveGlobalTransform(settled: boolean): Matrix {
    const preparation = nativePreparationRevision;
    const parent = this._parentNode;
    const boundary = parent !== null && parent._isTransformGroupBoundary && !this._escapesTransformGroup();
    let parentTransform: Matrix | null = null;

    if (parent !== null && !boundary) {
      parentTransform =
        settled && parent.getGlobalTransform === SceneNode.prototype.getGlobalTransform
          ? parent._resolveGlobalTransform(true)
          : parent.getGlobalTransform();
    }

    if (parent !== this._parentNode || preparation !== nativePreparationRevision) {
      return this.getGlobalTransform();
    }

    const parentVersion = parent !== null && !boundary ? parent._globalTransformVersion : NO_PARENT_VERSION;
    const stale = this.flags.hasMask(SceneNodeTransformFlags.GlobalTransform) || this._combinedParentVersion !== parentVersion;

    if (stale) {
      this._globalTransform.copy(this.getTransform());

      if (parentTransform !== null) {
        this._globalTransform.combine(parentTransform);
      }

      this._combinedParentVersion = parentVersion;
      this.flags.removeMask(SceneNodeTransformFlags.GlobalTransform);
      this._globalTransformVersion++;
    }

    return this._globalTransform;
  }

  /**
   * True-world composition stamp, including retained ancestor dependencies.
   * Read after {@link getWorldTransform} synchronizes those dependencies.
   * @internal
   */
  public get _worldTransformStamp(): number {
    return this._worldStamp;
  }

  /**
   * The node's TRUE world-space transform, composed through every
   * transform-group boundary ({@link RetainedContainer}) in the ancestor
   * chain.
   *
   * {@link getGlobalTransform} deliberately stops at the nearest engaged
   * boundary (descendants resolve group-RELATIVE transforms; the renderer
   * multiplies the group matrix back in on the GPU), so it is the right space
   * for rendering but the wrong one for spatial queries. Use THIS accessor
   * whenever a real world position/orientation is needed - picking, spatial
   * audio, physics, world-space math against nodes outside the group.
   *
   * Without any engaged boundary ancestor it returns the exact
   * {@link getGlobalTransform} matrix (same instance, no extra work). With
   * one, it lazily caches `groupLocal × groupWorld` and revalidates on read
   * via version/stamp compares - including runtime space flips such as
   * RetainedContainer's deep-barrier sub-branch escape.
   */
  public getWorldTransform(): Matrix {
    let anchor: SceneNode | null;
    let groupLocal: Matrix;
    let anchorWorld: Matrix | undefined;
    let preparation: number;
    let rounds = 0;

    // Either matrix read can run native work that moves the node or changes the anchor.
    do {
      if (++rounds > maxPreparationRounds) {
        throw new Error('[ExoJS] Native world transform preparation did not stabilize after 100 rounds.');
      }

      preparation = nativePreparationRevision;
      anchor = this._resolveTransformGroupAnchor();
      groupLocal = this.getGlobalTransform();
      anchorWorld = preparation === nativePreparationRevision ? anchor?.getWorldTransform() : undefined;
    } while (preparation !== nativePreparationRevision);

    if (anchor === null) {
      // No engaged boundary above: world space IS global space. Delegate, but
      // keep the world stamp in sync so consumers keyed on `_worldStamp`
      // (descendants anchored to this node, or external caches) observe the
      // change when the underlying global matrix recomputes or when a former
      // composed cache is replaced by this delegated source.
      if (!this._worldDelegatesToGlobal || this._worldSyncedGlobalVersion !== this._globalTransformVersion) {
        this._worldDelegatesToGlobal = true;
        this._worldSyncedGlobalVersion = this._globalTransformVersion;
        this._worldStamp = nextNodeRevision();
      }

      return groupLocal;
    }

    if (
      this._worldTransform === null ||
      this._worldDelegatesToGlobal ||
      this._worldOwnVersion !== this._globalTransformVersion ||
      this._worldAnchor !== anchor ||
      this._worldAnchorStamp !== anchor._worldStamp
    ) {
      (this._worldTransform ??= new Matrix()).copy(groupLocal).combine(anchorWorld!);
      this._worldDelegatesToGlobal = false;
      this._worldOwnVersion = this._globalTransformVersion;
      this._worldAnchor = anchor;
      this._worldAnchorStamp = anchor._worldStamp;
      this._worldStamp = nextNodeRevision();
    }

    return this._worldTransform;
  }

  /**
   * The nearest ancestor whose ENGAGED transform-group boundary this node's
   * global transform is relative to, or `null` when {@link getGlobalTransform}
   * is already world-space. Mirrors the exact seam getGlobalTransform uses:
   * the boundary getter and {@link _escapesTransformGroup} are both LIVE
   * (flips are picked up on every call), and an escaping direct child - its
   * own barrier effects, or the deep-barrier sub-branch escape -
   * takes its whole subtree back to world space with it.
   * @internal
   */
  public _resolveTransformGroupAnchor(): SceneNode | null {
    let node: SceneNode | null = null;
    let parent = this._parentNode;

    while (parent !== null) {
      if (parent._isTransformGroupBoundary) {
        // A binding elsewhere in the branch can change its render space or move this node.
        if (synchronizeNodeStructure(node ?? this)) {
          node = null;
          parent = this._parentNode;
          continue;
        }

        if (!(node ?? this)._escapesTransformGroup()) {
          return parent;
        }
      }

      node = parent;
      parent = node._parentNode;
    }

    return null;
  }

  public getNormals(): Vector[] {
    return this._isWorldAligned() ? this._getWorldBounds().getNormals() : this._orientedBoundsPolygon().getNormals();
  }

  public project(axis: Vector, result: Interval = new Interval()): Interval {
    return this._isWorldAligned() ? this._getWorldBounds().project(axis, result) : this._orientedBoundsPolygon().project(axis, result);
  }

  /**
   * The node's oriented bounding box: the four local-bounds corners under the
   * world transform, as a {@link Polygon}. Used by the SAT collision path so a
   * rotated node tests its true oriented axes instead of the loose AABB. Built
   * lazily and refreshed in place; only ever reached for non-axis-aligned nodes.
   */
  private _orientedBoundsPolygon(): Polygon {
    const bounds = this.getLocalBounds();
    const matrix = this.getWorldTransform();

    orientedCorners[0]!.set(bounds.left, bounds.top).transform(matrix);
    orientedCorners[1]!.set(bounds.right, bounds.top).transform(matrix);
    orientedCorners[2]!.set(bounds.right, bounds.bottom).transform(matrix);
    orientedCorners[3]!.set(bounds.left, bounds.bottom).transform(matrix);

    return (this._orientedBounds ??= new Polygon()).setPoints(orientedCorners);
  }

  /**
   * Whether the world box is axis-aligned, so its AABB equals its oriented box.
   * Unlike {@link isAlignedBox}, this includes inherited rotation and shear,
   * including transforms across retained boundaries.
   * @internal
   */
  public _isWorldAligned(): boolean {
    const world = this.getWorldTransform();
    const epsilon = 1e-9;

    return (Math.abs(world.b) < epsilon && Math.abs(world.c) < epsilon) || (Math.abs(world.a) < epsilon && Math.abs(world.d) < epsilon);
  }

  public intersectsWith(target: Collidable): boolean {
    if (this._isWorldAligned()) {
      return this._getWorldBounds().intersectsWith(target);
    }

    switch (target.collisionType) {
      case CollisionType.SceneNode:
        return intersectionSat(this, target);
      case CollisionType.Rectangle:
        return intersectionSat(this, target);
      case CollisionType.Polygon:
        return intersectionSat(this, target);
      case CollisionType.Circle:
        return intersectionRectCircle(this._getWorldBounds(), target as Circle);
      case CollisionType.Ellipse:
        return intersectionRectEllipse(this._getWorldBounds(), target as Ellipse);
      case CollisionType.Line:
        return intersectionLineRect(target as Line, this._getWorldBounds());
      case CollisionType.Point:
        return intersectionPointRect(target as Vector, this._getWorldBounds());
      default:
        return false;
    }
  }

  public collidesWith(target: Collidable): CollisionResponse | null {
    if (this._isWorldAligned()) {
      return this._getWorldBounds().collidesWith(target);
    }

    switch (target.collisionType) {
      case CollisionType.SceneNode:
        return getCollisionSat(this, target);
      case CollisionType.Rectangle:
        return getCollisionSat(this, target);
      case CollisionType.Polygon:
        return getCollisionSat(this, target);
      case CollisionType.Circle:
        return getCollisionSat(this, target);
      default:
        return null;
    }
  }

  /**
   * Hit-test the world-space point `(x, y)` against this node.
   *
   * For world-axis-aligned nodes (own and inherited rotation a multiple of 90°
   * and no shear) the AABB equals the oriented box, so the cheap
   * world-bounds test is exact. For rotated or sheared nodes the point is
   * mapped back into local space with the inverse of the world transform and
   * tested against the untransformed {@link getLocalBounds} - i.e. a true
   * oriented-box test. This is the exact inverse of the forward map that
   * the renderer uses, including any retained group transform, so
   * picking matches the rendered quad instead of over-reporting hits in the
   * empty AABB corners of a rotated node.
   */
  public contains(x: number, y: number): boolean {
    if (this._isWorldAligned()) {
      return this._getWorldBounds().contains(x, y);
    }

    const local = this._toLocalPoint(x, y);

    return local !== null && this.getLocalBounds().contains(local.x, local.y);
  }

  /**
   * Map the world-space point `(x, y)` back into this node's own local space -
   * the space {@link getLocalBounds} and every local-space shape are expressed
   * in - or `null` when the node's world transform is singular (a zero scale
   * collapses it, so no world point maps back).
   *
   * The result is a shared scratch vector overwritten by the next call on any
   * node: read the two components immediately and never retain the instance.
   * Returning scratch is what keeps hit-testing allocation-free on a path that
   * runs once per interactive node per pointer event.
   * @internal
   */
  protected _toLocalPoint(x: number, y: number): Vector | null {
    const matrix = this.getWorldTransform();
    const determinant = matrix.a * matrix.d - matrix.b * matrix.c;

    if (determinant === 0) {
      return null;
    }

    // Inverse of the forward map `world = [[a, b], [c, d]] * local + (x, y)`
    // (AbstractVector.transform - the same map getBounds()/Sprite vertices use).
    const deltaX = x - matrix.x;
    const deltaY = y - matrix.y;

    return localPoint.set((matrix.d * deltaX - matrix.b * deltaY) / determinant, (matrix.a * deltaY - matrix.c * deltaX) / determinant);
  }

  /**
   * Release this node's pooled state (transform, bounds, flags) and unlink it
   * from its parent.
   *
   * The unlink comes first and is what makes a bare `destroy()` safe. A node
   * left in its parent's child list bumps no revision, so every cache keyed on
   * that revision - a {@link Container}'s retained draw slots, a
   * `RetainedContainer`'s recorded GPU instruction set - would keep replaying
   * the dead node's last captured frame. Removing it stamps the parent
   * structure-dirty, which drops those captures, and runs the node's regular
   * detach cleanup (bounds cascade, interaction/focus deregistration, stage
   * clearing) while this node's own state is still intact.
   *
   * `Container.removeChild` is a no-op for a node it does not hold, so the
   * already-correct `removeChild()`-then-`destroy()` order costs nothing more
   * than the null check here.
   *
   * The destroyed flag is raised before the unlink so detach-time observers
   * (e.g. focus, which suppresses `onBlur` on a destroyed node) see a node that
   * is going away rather than one merely being reparented.
   *
   * Overrides should guard reentry, call `super.destroy()` before invoking
   * application callbacks, and release their own resources in `finally` so a
   * throwing component or detach listener cannot strand subclass state.
   *
   * Idempotent: a second call is a no-op.
   */
  public destroy(): void {
    // Matching Container.destroy() and Texture.destroy(): re-entry would take
    // already-released state through a second teardown.
    if (this._lifetimePhase === 2) {
      return;
    }

    this._lifetimePhase = 2;
    releaseNodeDemand(this);

    // Before the unlink, so a property binding cannot write to the node while it is torn down.
    const errors = runNodeTeardowns(this);

    try {
      this._parentNode?.removeChild(this as unknown as RenderNode);
    } catch (error) {
      errors.push(error);
    }

    // After the unlink, which disabled them, and before the node's own state
    // is released, so their teardown hooks can still read it.
    for (const error of this._destroyComponents()) {
      errors.push(error);
    }

    try {
      releaseNodeReadAssets(this);
    } catch (error) {
      errors.push(error);
    }

    this._transform2D?._release();
    this._transform.destroy();
    this._position.destroy();
    this._scale.destroy();
    this._origin.destroy();
    this.flags.destroy();

    this._globalTransform.destroy();
    this._worldTransform?.destroy();
    this._worldBounds?.destroy();
    this._worldAnchor = null;
    this._localBounds.destroy();
    this._bounds.destroy();
    this._orientedBounds?.destroy();

    // Last, after the unlink: detaching is itself a change and would re-enter
    // an entry this node no longer needs. An index only ages entries out as
    // frames advance, so a node destroyed with the frame loop already gone
    // would otherwise stay reachable through it forever.
    this._dirtyIndex().release(this);

    if (errors.length > 0) {
      throw errors[0];
    }
  }

  // -------------------------------------------------------------------------
  // Components
  // -------------------------------------------------------------------------

  /**
   * The components attached to this node, in attach order. A snapshot: it
   * does not change when components are added or removed later.
   */
  public get components(): readonly Component[] {
    return this._components === null ? noComponents : Object.freeze([...this._components.values()]);
  }

  /**
   * Attach `component` and return it - the same instance, typed as passed, so
   * it can be kept in a field.
   *
   * A node holds at most one component per exact class. Attaching the instance
   * that is already attached here is a no-op. Runs the component's
   * {@link Component.onAttach} at once; if the node belongs to an active
   * scene, {@link Component.onEnable} follows - during a frame, at the frame's
   * end.
   *
   * The component's host type is checked at compile time: a
   * `Component<Sprite>` cannot be attached to a plain container.
   *
   * @throws If this node or the component is destroyed, if the component is
   *   attached to another node (remove it there first), or if this node
   *   already holds a different instance of the same class. If `onAttach`
   *   throws, the attachment is rolled back and the error rethrown.
   */
  public addComponent<C extends Component<ComponentNode>>(component: C & ComponentHostCheck<this, C>): C {
    if (component.attached && component.node === this) {
      return component;
    }

    if (component.destroyed) {
      throw new Error(`SceneNode.addComponent(): ${describeComponent(component)} has been destroyed and cannot be attached again.`);
    }

    if (this.destroyed) {
      throw new Error(`SceneNode.addComponent(): ${describeNode(this)} has been destroyed; attach components to a live node.`);
    }

    if (component.attached) {
      throw new Error(
        `SceneNode.addComponent(): ${describeComponent(component)} is already attached to ${describeNode(component.node)}. ` +
          'Remove it there first; a component belongs to one node at a time.',
      );
    }

    const type = component.constructor as ComponentToken;

    if (this._components?.has(type) === true) {
      throw new Error(
        `SceneNode.addComponent(): ${describeNode(this)} already has a ${describeComponent(component)}. ` +
          'A node holds one instance per component class; remove the existing one first.',
      );
    }

    if (this._components === null) {
      this._components = new Map();
      this._adjustComponentNodes(1);
    }

    const slots = this._components;

    // Admission proves this node satisfies the component's host requirement.
    slots.set(type, component as unknown as Component);
    component._attachTo(this, () => this._releaseSlot(type));

    // onAttach may already have removed or destroyed it again.
    if (component.attached && component.node === this) {
      this._componentRuntime(true)?.join(component);
    }

    return component;
  }

  /**
   * The component attached under exactly `type`, or `null`. A subclass
   * instance is not found under its base class.
   */
  public getComponent<C extends Component<ComponentNode>>(type: ComponentClass<C>): C | null {
    return (this._components?.get(type) as unknown as C | undefined) ?? null;
  }

  /** Whether a component of exactly `type` is attached. */
  public hasComponent(type: ComponentToken): boolean {
    return this._components?.has(type) === true;
  }

  /**
   * Detach a component - by class or by instance - and return it, or `null`
   * when no such component is attached here. Detaching is not destroying: the
   * component runs {@link Component.onDisable} if it was active, then
   * {@link Component.onDetach}, and can be attached again afterwards.
   */
  public removeComponent<C extends Component<ComponentNode>>(target: ComponentClass<C> | C): C | null {
    const slots = this._components;

    if (slots === null) {
      return null;
    }

    const component = typeof target === 'function' ? (slots.get(target) as unknown as C | undefined) : target;

    if (
      component === undefined ||
      (slots.get(component.constructor as ComponentToken) as Component<ComponentNode> | undefined) !== component
    ) {
      return null;
    }

    const errors: unknown[] = [];

    try {
      component._runtime?.leave(component);
    } catch (error) {
      errors.push(error);
    }

    this._releaseSlot(component.constructor as ComponentToken);

    try {
      component._detachFromNode();
    } catch (error) {
      errors.push(error);
    }

    if (errors.length > 0) {
      throw errors[0];
    }

    return component;
  }

  /** The component attached under exactly `type`, without a typed cast. @internal */
  public _componentOf(type: ComponentToken): Component | undefined {
    return this._components?.get(type);
  }

  /** Visit every component in this subtree, skipping branches that carry none. @internal */
  public _forEachComponent(visit: (component: Component) => void): void {
    if (this._components !== null) {
      for (const component of [...this._components.values()]) {
        visit(component);
      }
    }
  }

  /** Add `delta` to the component-node count of this node and every ancestor. @internal */
  public _adjustComponentNodes(delta: number): void {
    this._componentNodes += delta;

    for (let node: SceneNode | null = this._parentNode; node !== null; node = node._parentNode) {
      node._componentNodes += delta;
    }
  }

  /**
   * The component runtime of the scene this node belongs to, through the anchor
   * at the top of its tree; created there when `create` is set.
   * @internal
   */
  public _componentRuntime(create: boolean): ComponentRuntime | null {
    if (this._parentNode !== null) {
      return this._parentNode._componentRuntime(create);
    }

    return this._componentAnchor()?.componentRuntime(create) ?? null;
  }

  /** The scene anchor this node is, if it is the root of one. {@link Container} overrides it. @internal */
  public _componentAnchor(): ComponentAnchor | null {
    return null;
  }

  private _releaseSlot(type: ComponentToken): void {
    const slots = this._components;

    if (slots === null || !slots.delete(type) || slots.size > 0) {
      return;
    }

    this._components = null;
    this._adjustComponentNodes(-1);
  }

  private _destroyComponents(): unknown[] {
    const errors: unknown[] = [];

    if (this._components === null) {
      return errors;
    }

    for (const component of [...this._components.values()]) {
      try {
        component.destroy();
      } catch (error) {
        errors.push(error);
      }
    }

    return errors;
  }

  /**
   * Set this node's owning {@link Stage} (the per-Application service bundle).
   * Set when the node is attached to an active scene tree and cleared on
   * detach. {@link Container} overrides this to propagate to its children.
   * @internal
   */
  public _setStage(stage: Stage | null): void {
    if (this._stage !== stage) {
      // The entry this node holds names a bucket in the index it is leaving.
      // Dropping it there keeps the old index from pinning a node it can no
      // longer be asked about, and stops the stale generation and slot from
      // being read against the new index's buckets.
      this._dirtyIndex().release(this);
    }

    this._stage = stage;
  }

  /**
   * @internal - the changed-record index this node marks into, and the one
   * every consumer that answers for it reads. Resolved from the owning stage on
   * each use rather than cached, so a node that moves between applications - or
   * in and out of a tree - never writes into an index its consumers do not
   * read.
   */
  public _dirtyIndex(): NodeDirtyIndex {
    return this._stage?.dirtyIndex ?? detachedNodeDirtyIndex;
  }

  /** @internal - the owning {@link Stage}, or `null` when this node is detached. */
  public _getStage(): Stage | null {
    return this._stage;
  }

  /**
   * Routes a change from one of this node's reactive {@link ObservableVector}
   * components (position/scale/origin) to the matching dirty path. The vectors
   * carry only a numeric channel, so this single handler replaces the bound
   * closures they used to allocate per node. {@link Drawable} extends it with
   * the anchor channel the same way - one override, still no closures.
   * @internal
   */
  public _onObservableChange(channel: number): void {
    switch (channel) {
      case SceneNodeVectorChannel.Position:
        this._setPositionDirty();
        break;
      case SceneNodeVectorChannel.Scale:
        this._setScalingDirty();
        break;
      case SceneNodeVectorChannel.Origin:
        this._setOriginDirty();
        break;
    }
  }

  /**
   * Mark own GlobalTransform + Bounds dirty. Descendants detect staleness
   * lazily via the parent-version compare in getGlobalTransform()/getBounds()
   * - no eager subtree walk.
   * @internal
   */
  public _invalidateSubtreeTransform(): void {
    this.flags.addMask(SceneNodeTransformFlags.GlobalTransform | SceneNodeTransformFlags.BoundsRect);
    this._renderBoundsDirty = true;
  }

  /**
   * Mark own Bounds dirty AND propagate up to Container ancestors' Bounds.
   * @internal
   */
  public _invalidateBoundsCascade(): void {
    // A bounds change means this node's rendered extent changed, which makes any
    // retained draw slot captured for it (screen-space AABB + material key) stale.
    // Route it through the content-dirty contract so the Track-B static-subtree
    // skip cannot replay a stale extent/material for a drawable (Text/BitmapText/
    // Mesh, or any future one) that resizes via _invalidateBoundsCascade without
    // separately bumping the node revision. Over-invalidation is correctness-safe
    // (just less skipping); under-invalidation is the bug this closes.
    this._markContentDirty();
    this._invalidateBoundsFlags();
  }

  /**
   * Write the local extent and refresh the bounds flags WITHOUT a revision
   * stamp - the {@link setLocalBounds} counterpart for a node that already
   * stamped itself content-dirty when the change was requested.
   *
   * A node that lays its content out lazily has to stamp at mutation time,
   * because a retained subtree decides whether to replay from the revision
   * alone and never visits a node it skipped. Stamping a second time when the
   * deferred pass finally writes the extent would move the goalposts one frame
   * on and keep the subtree re-capturing instead of recording.
   * @internal
   */
  protected _setLocalBoundsUnstamped(x: number, y: number, width: number, height: number): void {
    this._localBounds.set(x, y, width, height);
    this._invalidateBoundsFlags();
  }

  /**
   * Flag-only bounds invalidation: own BoundsRect + ancestor walk, WITHOUT a
   * revision stamp. Used by transform-group boundaries whose own moves must
   * refresh ancestor world bounds but must NOT invalidate retained fragments.
   * @internal
   */
  protected _invalidateBoundsFlags(): void {
    // Mark own bounds + notify interaction for THIS node unconditionally -
    // the system filters to tracked interactive nodes so this call is O(1)
    // for the common case (non-interactive node - fast Set.has miss).
    this.flags.addMask(SceneNodeTransformFlags.BoundsRect);
    this._renderBoundsDirty = true;
    this._stage?.interaction._notifyBoundsInvalidated(this as unknown as RenderNode);

    // Walk up, but stop at the first ancestor already flagged dirty: if a parent
    // is already BoundsRect-dirty, its whole ancestor chain was already cascaded,
    // so re-walking it is redundant work.
    let ancestor = this._parentNode;

    while (ancestor !== null && (!ancestor.flags.hasMask(SceneNodeTransformFlags.BoundsRect) || !ancestor._renderBoundsDirty)) {
      ancestor.flags.addMask(SceneNodeTransformFlags.BoundsRect);
      ancestor._renderBoundsDirty = true;
      ancestor._stage?.interaction._notifyBoundsInvalidated(ancestor);
      ancestor = ancestor.parent;
    }
  }

  /**
   * @internal - aggregate content-dirty stamp for this node's subtree
   * (transform/tint/visual-source changes at or below). Read by
   * {@link RetainedPlanCache}. Reading it advances the dirty-walk epoch -
   * see {@link _markContentDirty}. CAUTION: side-effecting getter - an
   * incidental read (logging, devtools inspection, serialization) silently
   * bumps the epoch and degrades (never breaks) the dirty-walk early-out.
   */
  public get _contentRevision(): number {
    dirtyWalkEpoch++;

    return this._nodeRevision.content;
  }

  /**
   * @internal - aggregate structure-dirty stamp (child add/remove/reorder,
   * visibility) for this node's subtree. Reading it advances the dirty-walk
   * epoch - see {@link _markContentDirty}. Same side-effecting-getter caution
   * as {@link _contentRevision}.
   */
  public get _structureRevision(): number {
    dirtyWalkEpoch++;

    return this._nodeRevision.structure;
  }

  /**
   * @internal - aggregate transform-dirty stamp for this node's
   * subtree: own-transform mutations (position/rotation/scale/shear/origin) at
   * or below. Orthogonal to {@link _contentRevision} - a content change does
   * not bump it and it does not bump content. Read by {@link RetainedContainer}
   * to detect a transform-only descendant move (patch rows) vs. a content
   * change (re-collect). Reading it advances the dirty-walk epoch - same
   * side-effecting-getter caution as {@link _contentRevision}.
   */
  public get _transformRevision(): number {
    dirtyWalkEpoch++;

    return this._nodeRevision.transform;
  }

  /** Dirty-walk epoch stamps for the early-out below - see {@link _markContentDirty}. */
  private _contentWalkEpoch = 0;
  private _structureWalkEpoch = 0;
  private _transformWalkEpoch = 0;

  /**
   * @internal - {@link NodeDirtyIndex} bookkeeping: the generation this node was
   * last marked in and the slot it took in that generation's bucket (a second
   * mark in the same generation folds into that slot), plus one mark sequence
   * PER channel - this node's own change revision on that channel, and what a
   * consumer's cursor is compared against. The sequences are per-channel and
   * not one shared number because a node's entry can carry marks made at
   * different times on different channels, and a single number could not say
   * which of them a given cursor is looking at. Only the index reads or writes
   * these.
   */
  public _dirtyMarkGeneration = -1;
  /** @internal - see {@link _dirtyMarkGeneration}. */
  public _dirtyMarkSlot = -1;
  /** @internal - see {@link _dirtyMarkGeneration}. */
  public _transformMarkSequence = 0;
  /** @internal - see {@link _dirtyMarkGeneration}. */
  public _contentMarkSequence = 0;
  /** @internal - see {@link _dirtyMarkGeneration}. */
  public _tintMarkSequence = 0;
  /** @internal - see {@link _dirtyMarkGeneration}. */
  public _structureMarkSequence = 0;
  /** @internal - see {@link _dirtyMarkGeneration}. */
  public _effectMarkSequence = 0;

  /**
   * @internal - mark this node's content dirty and propagate the stamp up to
   * the root. The walk deliberately runs THROUGH transform-group boundaries
   * (nested retained snapshots key on ancestor revisions; do not add
   * boundary stops here).
   *
   * Early-out: a second revision bump of an ancestor is redundant exactly
   * when no consumer has read revisions since the first bump - the consumer
   * only needs to observe SOME new value relative to its last read, not the
   * newest one. Every consumer read (the revision getters above) advances the
   * process-wide `dirtyWalkEpoch`; the walk stamps each visited ancestor with
   * the current epoch and stops at the first ancestor that is already
   * epoch-current. Induction invariant: an epoch-current node implies ALL its
   * ancestors are epoch-current, because every stamping walk is contiguous
   * from a node up to either the root or an epoch-current ancestor (whose own
   * ancestors are epoch-current by the same invariant), and a global epoch
   * bump un-currents every node at once. So stopping early never skips a
   * stale ancestor. N same-path mutations between two reads cost
   * O(depth + N) stamps instead of O(N * depth).
   */
  protected _markContentDirty(channels: number = DirtyChannel.Content): void {
    const revision = nextNodeRevision();
    const epoch = dirtyWalkEpoch;

    const index = this._dirtyIndex();

    if (index.armed) {
      index.mark(this, channels);
    }

    this._nodeRevision.touchContent(revision);
    this._contentWalkEpoch = epoch;

    let ancestor = this._parentNode;

    while (ancestor !== null && ancestor._contentWalkEpoch !== epoch) {
      ancestor._nodeRevision.touchContent(revision);
      ancestor._contentWalkEpoch = epoch;
      ancestor = ancestor.parent;
    }
  }

  /**
   * @internal - mark this node's structure dirty (implies content-dirty) and
   * propagate up to the root. Same through-boundary walk and epoch early-out
   * as {@link _markContentDirty}; because `touchStructure` stamps BOTH
   * revisions, the walk stamps both epochs, and it keys the early-out on the
   * STRUCTURE epoch (structure-current implies content-current, since only
   * this walk stamps the structure epoch - the converse does not hold, so a
   * content walk can never wrongly block a structure walk).
   */
  protected _markStructureDirty(): void {
    const revision = nextNodeRevision();
    const epoch = dirtyWalkEpoch;

    // Only the node whose child list changed is marked, not the ancestor chain:
    // a consumer resolves an entry by walking UP from it to the nearest scope it
    // owns, so stamping the chain would hand it the same answer several times.
    const index = this._dirtyIndex();

    if (index.armed) {
      index.mark(this, DirtyChannel.Structure);
    }

    this._nodeRevision.touchStructure(revision);
    this._structureWalkEpoch = epoch;
    this._contentWalkEpoch = epoch;

    let ancestor = this._parentNode;

    while (ancestor !== null && ancestor._structureWalkEpoch !== epoch) {
      ancestor._nodeRevision.touchStructure(revision);
      ancestor._structureWalkEpoch = epoch;
      ancestor._contentWalkEpoch = epoch;
      ancestor = ancestor.parent;
    }
  }

  /**
   * @internal - mark this node's transform dirty and propagate the
   * stamp up to the root, exactly like {@link _markContentDirty} but on the
   * orthogonal transform channel (its own walk epoch, keyed independently so a
   * transform walk and a content walk never block each other). Consumed by
   * {@link RetainedContainer} to spot a transform-only descendant move.
   */
  protected _markTransformDirty(): void {
    const revision = nextNodeRevision();
    const epoch = dirtyWalkEpoch;

    this._nodeRevision.touchTransform(revision);
    this._transformWalkEpoch = epoch;

    let ancestor = this._parentNode;

    while (ancestor !== null && ancestor._transformWalkEpoch !== epoch) {
      ancestor._nodeRevision.touchTransform(revision);
      ancestor._transformWalkEpoch = epoch;
      ancestor = ancestor.parent;
    }
  }

  /**
   * Tail of every own-transform mutation path (position/rotation/scale/origin/
   * shear). Cascades bounds (flag-based, revision-independent) and stamps ONLY
   * the transform channel - NOT content: an own-transform
   * move no longer invalidates a retained fragment, so an enclosing
   * {@link RetainedContainer} keeps its recorded instruction set and patches
   * just this node's transform row in place ({@link _notifyEnclosingRetainedGroup}).
   * Content-dirty is now reserved for genuine content changes (tint/blend/
   * geometry/texture). {@link RetainedContainer} overrides this to bump its
   * group-matrix version for its OWN move instead.
   * @internal
   */
  protected _markOwnTransformDirty(): void {
    // Flag-only bounds cascade (NOT _invalidateBoundsCascade): a transform move
    // must refresh ancestor world bounds for culling/getBounds WITHOUT
    // content-dirtying - the content stamp would invalidate the retained
    // fragment and defeat the row patch. Consumers that needed the old content
    // bump on a move now key on the transform channel instead.
    this._invalidateBoundsFlags();
    this._markTransformDirty();
    this._notifyEnclosingRetainedGroup();
  }

  /**
   * Record that this node's transform moved, for every consumer that owns a
   * baked copy of its row.
   *
   * One entry in the shared index, not a walk. A moved node cannot know which
   * retained products recorded it - render roots may overlap
   * (`render(world)` alongside `render(world.hud)`), a transform-group boundary
   * may sit between them, and there is no exclusive owner slot - so offering
   * the node to each consumer meant climbing the whole ancestor chain on every
   * single mutation. Each consumer now resolves the marks it cares about
   * against the row map it already keeps, and the ones it recorded cost it a
   * map hit rather than the mutator a walk.
   *
   * Runs on every own-transform mutation, so it must not allocate - and
   * short-circuits to one index resolve and one branch while this node's tree
   * holds no retained consumer.
   */
  private _notifyEnclosingRetainedGroup(): void {
    const index = this._dirtyIndex();

    if (!index.armed) {
      return;
    }

    index.mark(this, DirtyChannel.Transform);
  }

  private _setPositionDirty(): void {
    this.flags.addMask(SceneNodeTransformFlags.Translation);
    this._invalidateSubtreeTransform();
    this._markOwnTransformDirty();
  }

  private _setRotationDirty(): void {
    this.flags.addMask(SceneNodeTransformFlags.Rotation);
    this._invalidateSubtreeTransform();
    this._markOwnTransformDirty();
  }

  private _setScalingDirty(): void {
    this.flags.addMask(SceneNodeTransformFlags.Scaling);
    this._invalidateSubtreeTransform();
    this._markOwnTransformDirty();
  }

  private _setOriginDirty(): void {
    this.flags.addMask(SceneNodeTransformFlags.Origin);
    this._invalidateSubtreeTransform();
    this._markOwnTransformDirty();
  }

  private _setShearDirty(): void {
    this.flags.addMask(SceneNodeTransformFlags.Shear);
    this._invalidateSubtreeTransform();
    this._markOwnTransformDirty();
  }
}
