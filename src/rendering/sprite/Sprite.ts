import type { LoaderScope } from '#assets/LoaderScope';
import { invariant } from '#core/dev';
import { jsxConstruct } from '#jsx/jsxConstruct';
import type { JsxAdapterProps } from '#jsx/types';
import { Interval } from '#math/Interval';
import { Rectangle } from '#math/Rectangle';
import { Vector } from '#math/Vector';
import { Drawable } from '#rendering/Drawable';
import type { AnyMaterial } from '#rendering/material/Material';
import type { AnySpriteMaterial } from '#rendering/material/SpriteMaterial';
import { type AssetScopeValidation, RenderNode } from '#rendering/RenderNode';
import { invalidateOnTextureLoad } from '#rendering/texture/deferredTexture';
import type { RenderTexture } from '#rendering/texture/RenderTexture';
import { Texture } from '#rendering/texture/Texture';

/**
 * Internal dirty-flag bitmask used by {@link Sprite} to lazily recompute
 * derived data (vertices, normals, texture coordinates, bounding boxes).
 * @internal
 */
export enum SpriteFlags {
  None = 0x00,
  Translation = 0x01,
  Rotation = 0x02,
  Scaling = 0x04,
  Origin = 0x08,
  Transform = 0x0f,
  TransformInverse = 0x10,
  BoundingBox = 0x20,
  TextureCoords = 0x40,
  VertexTint = 0x80,
  Vertices = 0x400,
  Normals = 0x800,
}

/**
 * The primary 2D drawable for textured quads and the foundation of the
 * rendering hierarchy.
 *
 * A Sprite wraps a {@link Texture} (or {@link RenderTexture}) and exposes
 * full transform control (position, rotation, scale, origin) inherited from
 * {@link Drawable}. The rendered quad is derived from `textureFrame`, which
 * defaults to the full texture dimensions but can be narrowed to a sub-region
 * (e.g. a frame from a {@link Spritesheet}).
 *
 * Vertex and normal data are computed lazily and cached until the transform
 * or frame changes, making repeated read access free after the first evaluation.
 * Collision helpers - `contains`, `getNormals`, `project` - are overridden to
 * operate on the exact rotated quad rather than the AABB.
 * @stable
 */
export class Sprite extends Drawable {
  private _texture: Texture | RenderTexture | null = null;
  declare private _textureClaim: LoaderScope | undefined;
  declare private _claimedScope: LoaderScope | null | undefined;
  declare private _claimedAsset: object | null | undefined;
  private _textureClaimRevision = 0;
  private readonly _onTextureUpdate = (texture: Texture, pixelsOnly: boolean): void => {
    // Pending static fills are announced through readiness; failure and
    // retirement payloads must invalidate consumers immediately.
    if (
      texture === this._texture &&
      !this.destroyed &&
      (texture.ready || texture.loadState === 'failed' || texture._getFrameSource() !== null)
    ) {
      // Keep the selected pixel-space frame, but refresh its normalized UVs.
      this.flags.addMask(SpriteFlags.TextureCoords);

      if (pixelsOnly) {
        this._invalidateTexturePixels();
      } else {
        // A retained subtree can skip collection, so changed source geometry
        // or interpretation must invalidate its recorded data proactively.
        this.invalidateContent();
      }
    }
  };
  private _textureFrame: Rectangle = new Rectangle();
  private _frameResolution = 1;
  /**
   * Scratch rectangle for {@link resetTextureFrame}. `setTextureFrame` reads
   * its `frame` argument again after re-entering node code (bounds/origin
   * invalidation), so passing the shared `Rectangle.temp` here would risk a
   * concurrent caller clobbering it mid-call; this one is private to the
   * instance.
   */
  private readonly _resetFrameScratch: Rectangle = new Rectangle();
  private _material: AnySpriteMaterial | null = null;
  /**
   * Quad corner cache, built on the first {@link vertices} read. Nothing on the
   * render path reads it - the renderers pack their own quad through
   * {@link _packSourceQuad} - so only collision queries and direct API readers
   * pay for it. An eight-element Float32Array costs ~248 retained bytes: the
   * view, its buffer, and the backing store.
   */
  private _vertices: Float32Array | null = null;
  /** Packed UV cache, built on the first {@link texCoords} read. Same reasoning as {@link _vertices}. */
  private _texCoords: Uint32Array | null = null;
  /**
   * Built on the first {@link getNormals} call. Five heap objects (the tuple and
   * its four vectors) that only the SAT collision path ever reads, so a sprite
   * that is merely drawn never pays for them.
   */
  private _normals: [Vector, Vector, Vector, Vector] | null = null;
  // World-transform version the cached vertices/normals were last built at.
  // The Vertices/Normals flags cover local changes (texture frame, own
  // transform); this version compare additionally catches an ancestor moving
  // without eagerly flagging this sprite (lazy cascade). Mirrors
  // SceneNode.getBounds()'s _boundsBuiltAtVersion.
  private _verticesBuiltAtVersion = -1;
  private _normalsBuiltAtVersion = -1;

  /** Constructs a sprite from JSX: `<Sprite texture={texture} />`. */
  public static [jsxConstruct](
    this: new (texture?: Texture | RenderTexture | string | null) => Sprite,
    props: JsxAdapterProps<{ readonly texture?: Texture | RenderTexture | string | null }>,
  ): Sprite {
    return new this(props.texture ?? null);
  }

  /**
   * Create a sprite for `texture` or an asset path, or an empty one when the argument is omitted
   * or `null` - a textureless sprite draws nothing until {@link setTexture} is
   * called, which is the intended way to build a sprite whose texture is still
   * loading.
   */
  public constructor(texture: Texture | RenderTexture | string | null = null) {
    super();

    // Mark vertices and normals dirty from the start.
    this.flags.addMask(SpriteFlags.Vertices | SpriteFlags.Normals);

    if (texture !== null) {
      this.setTexture(typeof texture === 'string' ? new Texture(texture) : texture);
    }
  }

  public get texture(): Texture | RenderTexture | null {
    return this._texture;
  }

  public set texture(texture: Texture | RenderTexture | null) {
    this.setTexture(texture);
  }

  /**
   * @internal - the canonical quad record: local bounds, then the frame's UV
   * normalised against the texture with `flipY` already resolved, exactly as
   * both shipped sprite renderers pack it.
   *
   * Refuses when there is no texture (nothing to sample) or when the sprite
   * carries its own material - a material switch is a hard batch boundary, so
   * such a sprite is never served from a persistent slot store anyway.
   */
  public override _packSourceQuad(target: Float32Array, offset: number): boolean {
    const texture = this._texture;

    if (texture === null || this.material !== null) {
      return false;
    }

    const bounds = this.getLocalBounds();
    const frame = this._textureFrame;
    const top = frame.top / texture.height;
    const bottom = frame.bottom / texture.height;

    target[offset + 0] = bounds.left;
    target[offset + 1] = bounds.top;
    target[offset + 2] = bounds.right;
    target[offset + 3] = bounds.bottom;
    target[offset + 4] = frame.left / texture.width;
    target[offset + 5] = texture.flipY ? bottom : top;
    target[offset + 6] = frame.right / texture.width;
    target[offset + 7] = texture.flipY ? top : bottom;

    return true;
  }

  public get textureFrame(): Rectangle {
    return this._textureFrame;
  }

  public set textureFrame(frame: Rectangle) {
    this.setTextureFrame(frame);
  }

  /**
   * Custom material giving this sprite its own fragment program, uniforms, and
   * extra texture bindings, or `null` for the default multi-texture sprite path.
   *
   * Sprites that share the same material instance and base texture still batch
   * into a single instanced draw call; the base texture stays on the sprite and
   * is bound per batch. Assigning a non-sprite material throws.
   */
  public get material(): AnySpriteMaterial | null {
    return this._material;
  }

  public set material(material: AnySpriteMaterial | null) {
    if (material !== null && (material as AnyMaterial).target !== 'sprite') {
      throw new Error(`Sprite requires a SpriteMaterial (got a ${String((material as AnyMaterial).target)} material).`);
    }

    this._material = material;
    this.invalidateCache();
  }

  /**
   * Sizes assigned while the texture frame was still empty, replayed once it
   * has real dimensions. `null` when the caller never set one.
   */
  private _pendingWidth: number | null = null;
  private _pendingHeight: number | null = null;

  public override get width(): number {
    return (Math.abs(this.scale.x) * this._textureFrame.width) / this._frameResolution;
  }

  public override set width(value: number) {
    // A not-yet-loaded texture has a 0-wide frame, and the scale this size
    // implies cannot be computed against it without poisoning scale with NaN.
    // The value is held instead of dropped: a caller who sizes a sprite built
    // from a loader handle would otherwise have the assignment silently do
    // nothing, and the sprite would surface at the texture's own size.
    if (this._textureFrame.width === 0) {
      this._pendingWidth = value;

      return;
    }

    this._pendingWidth = null;
    this.scale.x = (value * this._frameResolution) / this._textureFrame.width;
  }

  public override get height(): number {
    return (Math.abs(this.scale.y) * this._textureFrame.height) / this._frameResolution;
  }

  public override set height(value: number) {
    if (this._textureFrame.height === 0) {
      this._pendingHeight = value;

      return;
    }

    this._pendingHeight = null;
    this.scale.y = (value * this._frameResolution) / this._textureFrame.height;
  }

  /**
   * Rendering-space corner positions of the sprite quad: world space normally,
   * group-local space below a retained transform boundary. Computed lazily from
   * the current transform and texture frame. Layout: [x0,y0, x1,y1, x2,y2, x3,y3]
   * (TL, TR, BR, BL). Cached until the transform is invalidated.
   */
  public get vertices(): Float32Array {
    // Settle the world transform first: its version reflects any ancestor move,
    // which the lazy cascade no longer eagerly flags on this sprite.
    const transform = this.getGlobalTransform();
    const vertices = (this._vertices ??= new Float32Array(8));

    if (this.flags.hasMask(SpriteFlags.Vertices) || this._verticesBuiltAtVersion !== this._globalTransformVersion) {
      const { left, top, right, bottom } = this.getLocalBounds();
      const { a, b, x, c, d, y } = transform;

      vertices[0] = left * a + top * b + x;
      vertices[1] = left * c + top * d + y;

      vertices[2] = right * a + top * b + x;
      vertices[3] = right * c + top * d + y;

      vertices[4] = right * a + bottom * b + x;
      vertices[5] = right * c + bottom * d + y;

      vertices[6] = left * a + bottom * b + x;
      vertices[7] = left * c + bottom * d + y;

      this.flags.removeMask(SpriteFlags.Vertices);
      this._verticesBuiltAtVersion = this._globalTransformVersion;
    }

    return vertices;
  }

  /**
   * Packed UV coordinates for the four quad corners, encoded as two
   * 16-bit fixed-point values per element (low 16 bits = U, high 16 bits = V,
   * each in the range 0-65535). Accounts for `Texture.flipY`. Throws if no
   * texture is assigned.
   */
  public get texCoords(): Uint32Array {
    if (this._texture === null) {
      throw new Error('texCoords can only be calculated when the sprite has a texture');
    }

    const coords = (this._texCoords ??= new Uint32Array(4));

    if (this.flags.popMask(SpriteFlags.TextureCoords)) {
      const { width, height } = this._texture;
      const { left, top, right, bottom } = this._textureFrame;
      const minX = ((left / width) * 65535) & 65535;
      const minY = (((top / height) * 65535) & 65535) << 16;
      const maxX = ((right / width) * 65535) & 65535;
      const maxY = (((bottom / height) * 65535) & 65535) << 16;

      if (this._texture.flipY) {
        coords[0] = maxY | minX;
        coords[1] = maxY | maxX;
        coords[2] = minY | maxX;
        coords[3] = minY | minX;
      } else {
        coords[0] = minY | minX;
        coords[1] = minY | maxX;
        coords[2] = maxY | maxX;
        coords[3] = maxY | minX;
      }
    }

    return coords;
  }

  /**
   * Assign a new texture, refreshing the texture frame to the full texture dimensions.
   *
   * Does **not** bump the texture's version. That signal means "the source data
   * has been mutated"; replacing the sprite's texture reference is not that.
   * Bumping it here would force the backend to re-allocate the GPU texture on
   * the next bind - destroying any FBO content already rendered into a
   * {@link RenderTexture} (the cacheAsTexture and filter capture pipelines).
   * Call {@link updateTexture} explicitly when you mutate the source.
   */
  public setTexture(texture: Texture | RenderTexture | null): this {
    // A destroyed texture samples freed GPU state or renders nothing, and the
    // sprite would keep it. That is a caller bug rather than a runtime
    // condition, so it fails unconditionally - a dev-only warning would let
    // production take the texture anyway and fail silently there.
    invariant(
      texture === null || !('destroyed' in texture) || !texture.destroyed,
      'Sprite.setTexture(): the texture has already been destroy()ed — a destroyed texture samples freed state or renders nothing. Assign a live texture instead.',
    );

    if (this._texture !== texture) {
      const previous = this._texture;

      if (!this._syncTextureClaim(this.parent?._getAssetScope() ?? null, texture, true)) {
        return this;
      }

      if (previous instanceof Texture) {
        previous._removeUpdateListener(this._onTextureUpdate);
      }

      if (texture instanceof Texture) {
        texture._addUpdateListener(this._onTextureUpdate);
      }

      if (texture !== null) {
        this.resetTextureFrame();
        this._scheduleTextureLoadHeal(texture);
        // The heal rebuilds the frame, but a retained product replays from the
        // node's revisions alone and never visits a node it skipped, so the
        // rebuild is only reachable if the load is announced as a change.
        invalidateOnTextureLoad(this, texture as Texture);
      }

      this.invalidateCache();
    }

    return this;
  }

  // Keep the legacy declaration without exposing the internal validation type.
  public override _setAssetScope(scope: LoaderScope | null): void;
  /* eslint-disable @typescript-eslint/unified-signatures -- Merging exposes a stripped internal type in the public declaration. */
  /** @internal */
  public override _setAssetScope(scope: LoaderScope | null, validation?: AssetScopeValidation): void;
  /* eslint-enable @typescript-eslint/unified-signatures */
  /** @internal */
  public override _setAssetScope(scope: LoaderScope | null, validation?: AssetScopeValidation): void {
    super._setAssetScope(scope, validation);

    // Descendant acquisition may reparent or destroy this sprite. Only the
    // current owner may publish its own texture claim after those callbacks.
    if ((!this.destroyed || scope === null) && this._getAssetScope() === scope) {
      this._syncTextureClaim(scope);
    }
  }

  public override _validateAssetScope(scope: LoaderScope | null): void;
  /* eslint-disable @typescript-eslint/unified-signatures -- Merging exposes a stripped internal type in the public declaration. */
  /** @internal */
  public override _validateAssetScope(scope: LoaderScope | null, validation?: AssetScopeValidation): void;
  /* eslint-enable @typescript-eslint/unified-signatures */
  /** @internal */
  public override _validateAssetScope(scope: LoaderScope | null, validation?: AssetScopeValidation): void {
    super._validateAssetScope(scope, validation);
    const asset = this._texture instanceof Texture ? this._texture._pathAsset() : null;

    if (scope !== null && asset !== null) {
      scope._assertLeafOwner(asset);
    }
  }

  private _syncTextureClaim(scope: LoaderScope | null, nextTexture = this._texture, publishTexture = false): boolean {
    const texture = scope !== null && nextTexture instanceof Texture ? nextTexture._pathAsset() : null;
    const revision = ++this._textureClaimRevision;

    if (scope === (this._claimedScope ?? null) && texture === (this._claimedAsset ?? null)) {
      if (publishTexture) {
        this._texture = nextTexture;
      }

      return true;
    }

    const previous = this._textureClaim;
    let claim: LoaderScope | undefined;

    // The new claim is taken before the old one is released: when both name the same asset, releasing first would evict and refetch it.
    if (scope !== null && texture !== null) {
      claim = scope.createScope();

      try {
        claim.get(texture);
      } catch (error) {
        claim.destroy();

        throw error;
      }
    }

    // Acquisition may run application callbacks. A newer swap, detach or destroy
    // owns the final state; abandon this claim instead of publishing stale work.
    if (revision !== this._textureClaimRevision || (this.destroyed && claim !== undefined)) {
      claim?.destroy();

      return false;
    }

    this._textureClaim = claim;
    this._claimedScope = claim === undefined ? null : scope;
    this._claimedAsset = claim === undefined ? null : texture;

    if (publishTexture) {
      this._texture = nextTexture;
    }

    previous?.destroy();

    return revision === this._textureClaimRevision;
  }

  /**
   * A deferred texture handle starts 0×0 until its payload loads, so the frame
   * reset above snapped to a 0×0 frame. Re-reset once it becomes ready so the
   * sprite picks up the real dimensions. Guarded against a texture swap
   * or destroy between now and the resolution, and against RenderTextures /
   * already-ready textures (no `loaded` promise to wait on).
   */
  private _scheduleTextureLoadHeal(texture: Texture | RenderTexture): void {
    if (!('ready' in texture) || texture.ready || !('loaded' in texture)) {
      return;
    }

    const spriteRef = new WeakRef(this);
    const loaded = texture._loadState?.whenReady(texture) ?? texture.loaded;

    void loaded.then(
      ready => spriteRef.deref()?._healOnTextureLoad(ready),
      () => undefined,
    );
  }

  private _healOnTextureLoad(texture: Texture): void {
    // Guard against a texture swap or destroy between scheduling and resolution.
    if (this._texture !== texture || this.destroyed || texture.destroyed) {
      return;
    }

    // UVs are the frame divided by the texture's dimensions, so every frame -
    // including one a caller chose deliberately against a still-loading atlas
    // (a Spritesheet slicing frames out of one) - was computed against 0x0 and
    // has to be recomputed now the real dimensions are known.
    this.flags.addMask(SpriteFlags.TextureCoords);

    // A frame the caller chose stands; only the schedule-time reset's own 0x0
    // frame is replaced by the real dimensions. The sprite's scale is left as
    // the caller set it: a scale applied while the texture was still loading
    // is the size they asked for, and only a size assigned in the meantime
    // overrides it. Resizing to the frame here would silently reset that
    // scale to 1 the moment the texture arrives.
    if (this._textureFrame.width === 0 && this._textureFrame.height === 0) {
      // Read before the frame is set: applying a size goes through the same
      // setter, which clears what is pending.
      const width = this._pendingWidth;
      const height = this._pendingHeight;

      this.setTextureFrame(this._resetFrameScratch.set(0, 0, texture.width, texture.height), false);

      if (width !== null) {
        this.width = width;
      }

      if (height !== null) {
        this.height = height;
      }
    } else if (this._frameResolution !== texture._assetResolution) {
      this.setTextureFrame(this._textureFrame, false);
    }
  }

  /** Signal the GPU backend that the underlying texture source has changed and reset the frame to full dimensions. */
  public updateTexture(): this {
    if (this._texture) {
      this._texture.updateSource();
      this.resetTextureFrame();
      this.invalidateCache();
    }

    return this;
  }

  /**
   * Set a sub-region of the texture to render.
   * When `resetSize` is `true` (default) the sprite's logical size snaps to
   * the new frame dimensions; pass `false` to keep the current pixel size
   * (useful for animation playback where the frame changes but the display
   * size should stay constant).
   */
  public setTextureFrame(frame: Rectangle, resetSize = true): this {
    const width = this.width;
    const height = this.height;

    this._textureFrame.copy(frame);
    this.flags.addMask(SpriteFlags.TextureCoords);
    this._frameResolution = this._texture instanceof Texture ? this._texture._assetResolution : 1;
    const logicalWidth = frame.width / this._frameResolution;
    const logicalHeight = frame.height / this._frameResolution;
    this.setLocalBounds(0, 0, logicalWidth, logicalHeight);

    // Sizing against an empty frame is skipped rather than assigned: the size
    // setters hold what they cannot express yet, and a zero from this internal
    // path is the absence of a size, not a caller asking for one.
    if (resetSize) {
      if (frame.width !== 0) {
        this.width = logicalWidth;
      }

      if (frame.height !== 0) {
        this.height = logicalHeight;
      }
    } else {
      if (width !== 0) {
        this.width = width;
      }

      if (height !== 0) {
        this.height = height;
      }
    }

    // The local bounds changed size - re-derive the origin from the
    // fractional anchor, or an anchored sprite keeps the OLD bounds' pixel
    // origin and renders offset by the size difference (an anchored sprite
    // switching from the full atlas to its first animation frame used to
    // land hundreds of pixels off-canvas).
    //
    // The zero-anchor skip is not an optimisation: a zero anchor means the
    // anchor does not drive the origin at all, so an origin set explicitly by
    // the caller has to survive a frame change. It cannot swallow a needed
    // update either - the anchor-derived origin is a pure function of the
    // anchor and the box SIZE, so a zero anchor always derives `(0, 0)`, which
    // is what an anchor-free sprite already has.
    if (this.anchor.x !== 0 || this.anchor.y !== 0) {
      this._updateOrigin();
    }

    this.invalidateCache();

    return this;
  }

  /** Reset the texture frame to the full dimensions of the current texture. Throws if no texture is set. */
  public resetTextureFrame(): this {
    if (!this._texture) {
      throw new Error('Cannot reset texture frame when no texture was set');
    }

    return this.setTextureFrame(this._resetFrameScratch.set(0, 0, this._texture.width, this._texture.height));
  }

  /**
   * Return the four outward-facing edge normals of the rotated quad, lazily
   * computed from `vertices`. Used by the SAT collision system.
   */
  public override getNormals(): Vector[] {
    if (this._resolveTransformGroupAnchor() !== null) {
      return super.getNormals();
    }

    // Read vertices first: the getter settles the world-transform version and
    // rebuilds the quad if an ancestor moved, so the version compare below
    // sees the up-to-date value.
    // vertices is a fixed 8-element Float32Array (4 corners).
    const v = this.vertices;
    const normals = (this._normals ??= [new Vector(), new Vector(), new Vector(), new Vector()]);

    if (this.flags.hasMask(SpriteFlags.Normals) || this._normalsBuiltAtVersion !== this._globalTransformVersion) {
      const x1 = v[0]!;
      const y1 = v[1]!;
      const x2 = v[2]!;
      const y2 = v[3]!;
      const x3 = v[4]!;
      const y3 = v[5]!;
      const x4 = v[6]!;
      const y4 = v[7]!;

      normals[0]
        .set(x2 - x1, y2 - y1)
        .rperp()
        .normalize();
      normals[1]
        .set(x3 - x2, y3 - y2)
        .rperp()
        .normalize();
      normals[2]
        .set(x4 - x3, y4 - y3)
        .rperp()
        .normalize();
      normals[3]
        .set(x1 - x4, y1 - y4)
        .rperp()
        .normalize();

      this.flags.removeMask(SpriteFlags.Normals);
      this._normalsBuiltAtVersion = this._globalTransformVersion;
    }

    return normals;
  }

  /**
   * Project all four quad vertices onto `axis` and return the resulting
   * scalar interval. Used by the SAT collision system.
   */
  public override project(axis: Vector, result: Interval = new Interval()): Interval {
    if (this._resolveTransformGroupAnchor() !== null) {
      return super.project(axis, result);
    }

    // vertices is a fixed 8-element Float32Array (4 corners).
    const v = this.vertices;
    const x1 = v[0]!;
    const y1 = v[1]!;
    const x2 = v[2]!;
    const y2 = v[3]!;
    const x3 = v[4]!;
    const y3 = v[5]!;
    const x4 = v[6]!;
    const y4 = v[7]!;
    const proj1 = axis.dot(x1, y1);
    const proj2 = axis.dot(x2, y2);
    const proj3 = axis.dot(x3, y3);
    const proj4 = axis.dot(x4, y4);

    return result.set(Math.min(proj1, proj2, proj3, proj4), Math.max(proj1, proj2, proj3, proj4));
  }

  /**
   * Return `true` if the world-space point (`x`, `y`) lies inside the quad.
   * Uses a fast AABB check for axis-aligned quads, and a cross-product sign
   * test for rotated or sheared quads.
   *
   * A {@link RenderNode.hitArea} replaces the quad test entirely.
   */
  public override contains(x: number, y: number): boolean {
    if (this.hitArea !== null || this._resolveTransformGroupAnchor() !== null) {
      return super.contains(x, y);
    }

    if (this._isWorldAligned()) {
      return this._getWorldBounds().contains(x, y);
    }

    // vertices is a fixed 8-element Float32Array (4 corners).
    const v = this.vertices;
    const x1 = v[0]!;
    const y1 = v[1]!;
    const x2 = v[2]!;
    const y2 = v[3]!;
    const x3 = v[4]!;
    const y3 = v[5]!;
    const x4 = v[6]!;
    const y4 = v[7]!;

    // Cross-product sign consistency: all four edge × (P-vertex) cross
    // products must share the same sign for P to lie inside the convex quad.
    // This handles rotated rectangles and sheared parallelograms uniformly;
    // the dual `>=0 || <=0` form also handles mirrored (negative-scale) quads.
    const s1 = (x2 - x1) * (y - y1) - (y2 - y1) * (x - x1);
    const s2 = (x3 - x2) * (y - y2) - (y3 - y2) * (x - x2);
    const s3 = (x4 - x3) * (y - y3) - (y4 - y3) * (x - x3);
    const s4 = (x1 - x4) * (y - y4) - (y1 - y4) * (x - x4);

    return (s1 >= 0 && s2 >= 0 && s3 >= 0 && s4 >= 0) || (s1 <= 0 && s2 <= 0 && s3 <= 0 && s4 <= 0);
  }

  /** @internal */
  public override _invalidateSubtreeTransform(): void {
    super._invalidateSubtreeTransform();
    this.flags.addMask(SpriteFlags.Vertices | SpriteFlags.Normals);
  }

  /** @internal */
  public override _invalidateBoundsCascade(): void {
    super._invalidateBoundsCascade();
    this.flags.addMask(SpriteFlags.Vertices | SpriteFlags.Normals);
  }

  public override destroy(): void {
    if (this.destroyed) {
      return;
    }

    this._textureClaimRevision++;

    if (this._texture instanceof Texture) {
      this._texture._removeUpdateListener(this._onTextureUpdate);
    }

    try {
      super.destroy();
    } finally {
      if (this._normals !== null) {
        for (const normal of this._normals) {
          normal.destroy();
        }

        this._normals = null;
      }

      this._textureFrame.destroy();
      this._resetFrameScratch.destroy();
      this._texture = null;
      this._material = null;
    }
  }
}

RenderNode.setInternalSpriteFactory(() => new Sprite(null));
