import { jsxConstruct } from '#jsx/jsxConstruct';
import type { JsxAdapterProps } from '#jsx/types';
import type { ReadonlyRectangle } from '#math/Rectangle';
import { Drawable } from '#rendering/Drawable';
import { observeTextureChanges } from '#rendering/texture/deferredTexture';
import type { RepeatFit, RepeatMode } from '#rendering/texture/repeat';
import type { Texture } from '#rendering/texture/Texture';
import { TextureRegion } from '#rendering/texture/TextureRegion';

import type { RepeatingSpriteOptions, RepeatingSpriteQuad } from './repeatingPlan';
import { buildRepeatingSpriteQuads, validateFit, validateMode, validateOffset, validateSizeInput } from './repeatingPlan';

/**
 * A sprite that fills its destination by repeating, mirroring, or stretching
 * a source texture or atlas region.
 *
 * Supports independent per-axis modes (`modeX`, `modeY`) and fit strategies
 * (`fitX`, `fitY`).
 *
 * ## Internal rendering strategy (selected automatically)
 *
 * | Source type       | Internal path                                         |
 * |-------------------|-------------------------------------------------------|
 * | Bare `Texture`    | **WebGl2Shader path** - one quad, GPU sampler repeat wrap.  |
 * | `TextureRegion`   | **Geometry path** - Cartesian-product quads, clamped. |
 *
 * The public class identity and API do not change based on which path the
 * renderer uses.
 *
 * @stable
 */
export class RepeatingSprite extends Drawable {
  private readonly _source: Texture | TextureRegion;
  private readonly _region: TextureRegion;
  private _width: number;
  private _height: number;
  private _modeX: RepeatMode;
  private _modeY: RepeatMode;
  private _fitX: RepeatFit;
  private _fitY: RepeatFit;
  private _offsetX: number;
  private _offsetY: number;
  private readonly _stopTextureChanges: () => void;

  private _quads: RepeatingSpriteQuad[] = [];
  private _geometryDirty = true;
  /** Texture version the cached quads were built against; -1 before the first build. */
  private _builtTextureVersion = -1;

  /** Constructs a repeating sprite from JSX: `<RepeatingSprite texture={tile} />`. */
  public static [jsxConstruct](
    this: new (source: Texture | TextureRegion, options?: RepeatingSpriteOptions) => RepeatingSprite,
    props: JsxAdapterProps<RepeatingSpriteOptions & { readonly texture: Texture | TextureRegion }>,
  ): RepeatingSprite {
    const { texture, ...options } = props;

    return new this(texture, options);
  }

  public constructor(source: Texture | TextureRegion, options?: RepeatingSpriteOptions) {
    super();

    this._source = source;
    // Whole-texture region rather than an explicit full-size rectangle: a bare
    // texture may still be a loader handle reporting 0x0, which an explicit
    // rectangle cannot describe and would reject.
    this._region = source instanceof TextureRegion ? source : new TextureRegion(source);

    const region = this._region;
    const opts = options ?? {};

    const modeX = opts.modeX ?? 'repeat';
    const modeY = opts.modeY ?? 'repeat';
    validateMode(modeX, 'modeX');
    validateMode(modeY, 'modeY');
    this._modeX = modeX;
    this._modeY = modeY;

    const fitX = opts.fitX ?? 'round';
    const fitY = opts.fitY ?? 'round';
    validateFit(fitX, 'fitX');
    validateFit(fitY, 'fitY');
    this._fitX = fitX;
    this._fitY = fitY;

    const offsetX = opts.offsetX ?? 0;
    const offsetY = opts.offsetY ?? 0;
    validateOffset(offsetX, 'offsetX');
    validateOffset(offsetY, 'offsetY');
    this._offsetX = offsetX;
    this._offsetY = offsetY;

    const width = opts.width ?? region.width;
    const height = opts.height ?? region.height;
    validateSizeInput(width, height);
    this._width = width;
    this._height = height;

    this._stopTextureChanges = observeTextureChanges(this, this._region.texture);
  }

  // -----------------------------------------------------------------------
  // Accessors
  // -----------------------------------------------------------------------

  /** The original source passed to the constructor. */
  public get source(): Texture | TextureRegion {
    return this._source;
  }

  /** TextureRegion wrapping the source (bare Texture sources auto-wrapped). */
  public get region(): TextureRegion {
    return this._region;
  }

  /** Convenience accessor: the underlying Texture. */
  public get texture(): Texture {
    return this._region.texture;
  }

  /** Destination width in local units. */
  public override get width(): number {
    return this._width;
  }

  public override set width(value: number) {
    this.setSize(value, this._height);
  }

  /** Destination height in local units. */
  public override get height(): number {
    return this._height;
  }

  public override set height(value: number) {
    this.setSize(this._width, value);
  }

  /** Horizontal repeat mode. */
  public get modeX(): RepeatMode {
    return this._modeX;
  }

  public set modeX(value: RepeatMode) {
    validateMode(value, 'modeX');

    if (this._modeX !== value) {
      this._modeX = value;
      this._geometryDirty = true;
      this.invalidateCache();
    }
  }

  /** Vertical repeat mode. */
  public get modeY(): RepeatMode {
    return this._modeY;
  }

  public set modeY(value: RepeatMode) {
    validateMode(value, 'modeY');

    if (this._modeY !== value) {
      this._modeY = value;
      this._geometryDirty = true;
      this.invalidateCache();
    }
  }

  /** Horizontal fit mode (how partial repeats are resolved). */
  public get fitX(): RepeatFit {
    return this._fitX;
  }

  public set fitX(value: RepeatFit) {
    validateFit(value, 'fitX');

    if (this._fitX !== value) {
      this._fitX = value;
      this._geometryDirty = true;
      this.invalidateCache();
    }
  }

  /** Vertical fit mode (how partial repeats are resolved). */
  public get fitY(): RepeatFit {
    return this._fitY;
  }

  public set fitY(value: RepeatFit) {
    validateFit(value, 'fitY');

    if (this._fitY !== value) {
      this._fitY = value;
      this._geometryDirty = true;
      this.invalidateCache();
    }
  }

  /**
   * Horizontal scroll offset in source-pixel units.
   *
   * On the shader path (bare `Texture` source), changing the offset does
   * **not** trigger a geometry rebuild - the value is forwarded as
   * per-instance data at render time.  On the geometry path
   * (`TextureRegion` source), offset changes mark quads dirty.
   * Axes in `stretch` mode ignore the offset on both paths.
   */
  public get offsetX(): number {
    return this._offsetX;
  }

  public set offsetX(value: number) {
    this.setOffset(value, this._offsetY);
  }

  /** Vertical scroll offset in source-pixel units.  See {@link offsetX}. */
  public get offsetY(): number {
    return this._offsetY;
  }

  public set offsetY(value: number) {
    this.setOffset(this._offsetX, value);
  }

  // -----------------------------------------------------------------------
  // Fluent mutators
  // -----------------------------------------------------------------------

  /** Set destination size atomically. Preserves prior state on invalid input. */
  public setSize(width: number, height: number): this {
    validateSizeInput(width, height);

    if (this._width !== width || this._height !== height) {
      this._width = width;
      this._height = height;
      this._geometryDirty = true;
      this.invalidateCache();
    }

    return this;
  }

  /**
   * Set scroll offset atomically in source-pixel units.
   * On the shader path this does not rebuild geometry.
   * On the geometry path this marks geometry dirty.
   */
  public setOffset(offsetX: number, offsetY: number): this {
    validateOffset(offsetX, 'offsetX');
    validateOffset(offsetY, 'offsetY');

    if (this._offsetX !== offsetX || this._offsetY !== offsetY) {
      this._offsetX = offsetX;
      this._offsetY = offsetY;

      if (this.resolvedStrategy === 'geometry') {
        this._geometryDirty = true;
      }

      this.invalidateCache();
    }

    return this;
  }

  // -----------------------------------------------------------------------
  // Bounds
  // -----------------------------------------------------------------------

  /**
   * Recomputed lazily on read from the current logical size, so it writes
   * `_localBounds` directly instead of going through `setLocalBounds`: an
   * invalidating write inside a getter would re-dirty the node on every read.
   * The size setters own the invalidation for this node.
   */
  public override getLocalBounds(): ReadonlyRectangle {
    return this._localBounds.set(0, 0, this._width, this._height);
  }

  // -----------------------------------------------------------------------
  // Internal renderer interface
  // -----------------------------------------------------------------------

  /**
   * Rendering strategy determined by the source type:
   * - `'shader'` - bare `Texture`; renderer uses GPU sampler wrap.
   * - `'geometry'` - `TextureRegion`; renderer builds repeat quads.
   * @internal
   */
  public get resolvedStrategy(): 'shader' | 'geometry' {
    return this._source instanceof TextureRegion ? 'geometry' : 'shader';
  }

  /**
   * Lazily-built geometry quads for the geometry path.
   * Returns an empty array on the shader path.
   * @internal
   */
  public get quads(): readonly RepeatingSpriteQuad[] {
    // The texture's version moves whenever its size does, which is how a region
    // built over a still-loading handle announces that the geometry cached here
    // was computed against dimensions that no longer hold.
    if (this.resolvedStrategy === 'geometry' && (this._geometryDirty || this._region.texture.version !== this._builtTextureVersion)) {
      this._rebuildGeometry();
    }

    return this._quads;
  }

  public override destroy(): void {
    if (this.destroyed) {
      return;
    }

    this._stopTextureChanges();
    super.destroy();
  }

  // -----------------------------------------------------------------------
  // Private helpers
  // -----------------------------------------------------------------------

  private _rebuildGeometry(): void {
    this._quads = buildRepeatingSpriteQuads(
      this._region,
      this._width,
      this._height,
      this._modeX,
      this._modeY,
      this._fitX,
      this._fitY,
      this._offsetX,
      this._offsetY,
    );
    this._geometryDirty = false;
    this._builtTextureVersion = this._region.texture.version;
  }
}
