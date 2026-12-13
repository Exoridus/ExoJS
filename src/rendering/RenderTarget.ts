import { Rectangle } from '#math/Rectangle';
import { Size } from '#math/Size';
import { Vector } from '#math/Vector';
import { DepthTexture } from '#rendering/texture/DepthTexture';

import { View } from './View';

/**
 * Renderable destination - either the on-screen canvas (the `root`
 * target owned by the backend) or an offscreen texture (a
 * {@link RenderTexture}). Owns a default {@link View} that controls the
 * camera transform and viewport, and emits a destroy event so backends
 * can release backing GPU resources.
 *
 * Set `view` to swap cameras for this target; call `resize(w, h)` when
 * the underlying canvas / texture dimensions change. An assigned view is
 * caller-owned: swapping it out or destroying the target leaves it alive,
 * so destroy the views you create yourself.
 */
export class RenderTarget {
  /**
   * Whether this target needs a stencil attachment for geometric stencil
   * clipping ({@link RenderNode.clip} with a `Geometry` `clipShape`). Set by the
   * WebGL2 backend when such a clip is rendered into an offscreen
   * {@link RenderTexture}, so its framebuffer gets a depth/stencil renderbuffer;
   * the WebGL2 on-screen root uses the default framebuffer's stencil (requested
   * at context creation), so the flag only affects offscreen WebGL2 targets.
   *
   * The flag is never cleared and the stencil storage lives until the target is
   * destroyed, so a pooled target that was clipped once keeps that memory while
   * it is reused for non-clip rendering.
   *
   * The WebGPU backend does not consult this flag: it allocates a separate
   * `depth24plus-stencil8` attachment per clipped target (root included) on
   * demand, sized to the colour attachment's physical pixels.
   */
  public needsStencil = false;

  /**
   * Whether every pixel of this target is guaranteed to carry full coverage
   * (alpha 1), so a blend whose shortcut is exact only over an opaque
   * destination - {@link BlendModes.Multiply} - can be evaluated by the
   * fixed-function pipeline without capturing the backdrop.
   *
   * Set by the backend for the root target when the canvas composites without
   * an alpha channel, and left `false` everywhere else: every offscreen colour
   * format carries an alpha channel, and a target the application renders into
   * can hold partial coverage at any pixel. Set it to `true` yourself only for
   * a target whose whole surface you keep fully covered - a value that is
   * wrong here silently blends against coverage that is not there.
   */
  public opaqueDestination = false;

  /**
   * Set by the backend while this frame's last full-target clear of this
   * target was opaque, and dropped at the next frame or storage change - see
   * `markClearCoverage` for the targets that qualify. Every
   * fixed-function blend mode composites alpha source-over or preserves it,
   * and the backdrop compositor writes source-over coverage too, so nothing
   * drawn after such a clear can lower a pixel's alpha below 1.
   * @internal
   */
  public _opaqueContent = false;

  /**
   * Samples per pixel this target's colour attachment is rendered at.
   * Defaults to `1`. The application selects a supported count for its working
   * target when antialiasing is requested; callers may also select a supported
   * count on their own RenderTexture. See
   * `RenderingApplicationOptions.webglAttributes` and
   * `RenderBackend.getColorFormatCapabilities`.
   *
   * A value above `1` makes the backend allocate multisample render storage
   * and keep the colour texture as the single-sample resolve
   * destination, so everything that samples the target reads the resolved
   * frame and needs no resolve of its own. Call
   * `RenderBackend.resolveRenderTarget` before sampling when setting this
   * yourself. WebGPU also resolves at every completed render pass; WebGL2
   * publishes the color texture when explicitly resolved or read back.
   *
   * Ignored on a target that opted into a sampleable depth attachment
   * ({@link depthTexture}): a multisample attachment cannot be sampled, so such
   * a target stays single-sample. MultiRenderTarget stays single-sample too.
   * This field is ignored on the root target: the browser owns its storage.
   * WebGL2 context attributes control canvas multisampling; a WebGPU canvas
   * stays single-sample.
   */
  public sampleCount = 1;

  private readonly _root: boolean;
  private _hasDepth = false;
  private _depthTexture: DepthTexture | null = null;
  private readonly _destroyListeners: Set<() => void> = new Set<() => void>();
  private _isDestroyed = false;
  private _isDestroying = false;
  private _version = 0;
  protected _size: Size;
  protected _viewport: Rectangle = new Rectangle();
  protected _defaultView: View;
  protected _view: View;

  public constructor(width: number, height: number, root = false) {
    this._size = new Size(width, height);
    this._root = root;
    this._defaultView = new View(width / 2, height / 2, width, height);
    this._view = this._defaultView;
  }

  public get view(): View {
    return this._view;
  }

  public set view(view: View) {
    this.setView(view);
  }

  public get size(): Size {
    return this._size;
  }

  public set size(size: Size) {
    this.resize(size.width, size.height);
  }

  public get width(): number {
    return this._size.width;
  }

  public set width(width: number) {
    this.resize(width, this.height);
  }

  public get height(): number {
    return this._size.height;
  }

  public set height(height: number) {
    this.resize(this.width, height);
  }

  public get root(): boolean {
    return this._root;
  }

  /**
   * Sampleable depth attachment, or `null` on a target that did not opt in -
   * the on-screen root target always answers `null`.
   *
   * Opting in (`{ depth: true }` on a {@link RenderTexture} or a
   * {@link MultiRenderTarget}) buys a depth buffer that survives the pass and
   * can be read back as a texture; a {@link MeshMaterial} with `writesDepth`
   * fills it. Without the opt-in a depth-writing material still draws, it just
   * writes depth nowhere.
   */
  public get depthTexture(): DepthTexture | null {
    return this._depthTexture;
  }

  /** Whether this target owns depth storage, sampleable or attachment-only. */
  public get hasDepth(): boolean {
    return this._hasDepth;
  }

  public get version(): number {
    return this._version;
  }

  /**
   * `true` once {@link destroy} has run. A destroyed target must not be
   * rendered into - the backend throws rather than drawing into released
   * GPU state.
   */
  public get destroyed(): boolean {
    return this._isDestroyed;
  }

  /**
   * Subscribe to the moment this target (or any subclass - including
   * {@link RenderTexture}) is destroyed. Backends use this to release
   * GPU-side resources (framebuffer + attached texture) tied to the
   * target. Listeners fire exactly once.
   */
  public addDestroyListener(listener: () => void): this {
    this._destroyListeners.add(listener);

    return this;
  }

  /** Remove a previously registered destroy listener. No-op if absent. */
  public removeDestroyListener(listener: () => void): this {
    this._destroyListeners.delete(listener);

    return this;
  }

  /**
   * Point this target at `view`, or back at its own default view when passed
   * `null`. The view is caller-owned - neither this call nor {@link destroy}
   * releases it.
   */
  public setView(view: View | null): this {
    const nextView = view || this._defaultView;

    if (this._view !== nextView) {
      this._view = nextView;
      this._touch();
    }

    return this;
  }

  public resize(width: number, height: number): this {
    if (!this._size.equals({ width, height })) {
      this._size.set(width, height);
      this._syncDepthSize();
      this._touch();
    }

    return this;
  }

  /**
   * The viewport `view` maps to, in whole pixels of this target's coordinate
   * space (logical units for a root target). The returned
   * {@link Rectangle} is this target's own reusable storage: the next call
   * rewrites it, so copy the values out when they must outlive it.
   */
  public getViewport(view: View = this._view): Rectangle {
    const { x, y, width, height } = view.viewport;

    return this._viewport.set(
      Math.round(x * this.width),
      Math.round(y * this.height),
      Math.round(width * this.width),
      Math.round(height * this.height),
    );
  }

  public updateViewport(): this {
    this._touch();

    return this;
  }

  public mapPixelToCoords(point: Vector, view: View = this._view): Vector {
    const viewport = this.getViewport(view);
    const normalized = new Vector(
      -1 + (2 * (point.x - viewport.left)) / viewport.width,
      1 - (2 * (point.y - viewport.top)) / viewport.height,
    );

    return normalized.transform(view.getInverseTransform());
  }

  public mapCoordsToPixel(point: Vector, view: View = this._view): Vector {
    const pixel = this._mapCoordsToPixelInPlace(point.clone(), view);

    return pixel.set(pixel.x | 0, pixel.y | 0);
  }

  /**
   * Projects into fractional target pixels. Scissors round their edges outward;
   * truncating the projected maximum first can drop the last pixel of a clip.
   * @internal
   */
  public _mapCoordsToPixelInPlace(point: Vector, view: View = this._view): Vector {
    const viewport = this.getViewport(view);

    point.transform(view.getTransform());

    return point.set(((point.x + 1) / 2) * viewport.width + viewport.left, ((-point.y + 1) / 2) * viewport.height + viewport.top);
  }

  public destroy(): void {
    // Idempotent by contract. Without this guard a second call would run the
    // whole teardown again - `_defaultView`, `_viewport` and `_size` would each
    // take a second `destroy()`, and a listener re-registered after the first
    // call would fire against already-released GPU state.
    if (this._isDestroyed || this._isDestroying) {
      return;
    }

    this._isDestroying = true;

    const errors: unknown[] = [];

    // Backends must finish queued draws before the resource becomes unbindable.
    try {
      // Before the listeners fire: they are how the backends drop the framebuffer
      // this attachment is bound into.
      try {
        this._depthTexture?.destroy();
      } catch (error) {
        errors.push(error);
      }

      for (const listener of [...this._destroyListeners]) {
        try {
          listener();
        } catch (error) {
          errors.push(error);
        }
      }
    } finally {
      this._isDestroyed = true;
      this._isDestroying = false;
    }

    this._destroyListeners.clear();

    // Only the default view is ours. A view handed to `setView` stays
    // caller-owned - the backend assigns the application's active camera to its
    // root target on every `setView`, so releasing it here would take that
    // camera down with the target.
    this._defaultView.destroy();
    this._viewport.destroy();
    this._size.destroy();

    if (errors.length > 0) {
      throw errors[0];
    }
  }

  /**
   * Give this target a sampleable depth attachment. Called once, from the
   * constructor of a subclass whose options asked for one.
   */
  protected _enableDepthTexture(): void {
    this._hasDepth = true;
    this._depthTexture ??= new DepthTexture(this);
  }

  /** Enable non-sampleable depth storage matching the target's sample count. */
  protected _enableDepthAttachment(): void {
    this._hasDepth = true;
  }

  /**
   * Keep the depth attachment at the target's size. A subclass that resizes
   * through a path other than {@link resize} calls this itself - a depth
   * attachment left at the old size makes the whole framebuffer incomplete.
   */
  protected _syncDepthSize(): void {
    this._depthTexture?.setSize(this._size.width, this._size.height);
  }

  protected _touch(): void {
    this._version++;
    this._opaqueContent = false;
  }
}
