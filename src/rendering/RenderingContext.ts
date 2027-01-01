import { Color } from '#core/Color';
import { synchronizeNode } from '#core/nodeDemand';
import type { Signal } from '#core/Signal';
import type { Seconds } from '#core/units';
import type { Matrix } from '#math/Matrix';
import type { ReadonlyRectangle } from '#math/Rectangle';
import type { Geometry } from '#rendering/geometry/Geometry';
import type { AnyMeshMaterial } from '#rendering/material/MeshMaterial';
import { ImmediateMesh } from '#rendering/mesh/ImmediateMesh';
import { type OutputToneMapping, OutputTransform, resolveOutputTransformOptions } from '#rendering/OutputTransform';
import type { RenderPassCoordinatorHost } from '#rendering/pass/RenderPassCoordinator';
import { StencilAttachmentMode } from '#rendering/pass/RenderPassDescriptor';
import { playRenderTree } from '#rendering/plan/playRenderTree';
import { PixelReader, type PixelReaderOptions, resolvePixelRegion, resolvePixelRegionBounds } from '#rendering/texture/PixelReader';
import { RenderTexture } from '#rendering/texture/RenderTexture';
import { type ColorTextureFormat, TextureFormat } from '#rendering/types';

import type { Camera2D } from './Camera2D';
import type { DrawContext, RenderToOptions } from './DrawContext';
import type { PixelArray, PixelDataType } from './pixelPayload';
import { type RenderBackend } from './RenderBackend';
import { type RenderBatch } from './RenderBatch';
import { RenderNode } from './RenderNode';
import { type RenderStats } from './RenderStats';
import { View } from './View';

interface ViewSnapshot {
  root: RenderNode;
  target: RenderTexture;
  viewRevision: number;
  requestRevision: number;
  content: number;
  structure: number;
  transform: number;
  ancestry: number;
  targetWidth: number;
  targetHeight: number;
  textureVersion: number;
  samples: number;
  clear: number | null;
  clearAlpha: number;
}

interface RestoreSignals {
  readonly onContextRestored?: Partial<Pick<Signal, 'add' | 'remove'>>;
  readonly onDeviceRestored?: Partial<Pick<Signal, 'add' | 'remove'>>;
}

/** Options for {@link RenderingContext.capture} - allocates a new RenderTexture. */
export interface CaptureOptions {
  width: number;
  height: number;
  clearColor?: Color;
  /**
   * Color attachment format for the allocated target. Defaults to `'rgba8'`.
   * Float formats require `EXT_color_buffer_float` - check
   * {@link RenderingContext.supportsColorFormat} first.
   */
  format?: ColorTextureFormat;
}

/** Options for {@link RenderingContext.readPixels}. */
export interface ReadPixelsOptions<T extends PixelDataType = 'uint8'> {
  /**
   * Defaults to `uint8` for `rgba8`/`rgba8srgb` - the attachment's own stored
   * bytes, sRGB-encoded or not, never unassociated or tone-mapped. Use
   * `float32` for `rgba16f`/`rgba32f`; values are never normalized or clamped.
   */
  dataType?: T;
  /** Sub-rectangle to read, in pixels from the texture's top-left corner. Defaults to the whole texture. */
  region?: ReadonlyRectangle;
}

/** RGBA pixels returned by a read, with the top row first. */
export interface PixelData<T extends PixelArray = Uint8ClampedArray> {
  readonly width: number;
  readonly height: number;
  /** Four RGBA components per pixel, row-major with the top row first. */
  readonly data: T;
}

/** Options for {@link RenderingContext.readImageData}. */
export interface ReadImageDataOptions {
  /** Sub-rectangle to read, in pixels from the texture's top-left corner. Defaults to the whole texture. */
  region?: ReadonlyRectangle;
  /** Exposure in stops, applied before the tone-map and sRGB encode. Must be finite and within `[-32, 32]`. Default `0`. */
  exposure?: number;
  /** HDR-to-SDR mapping applied after exposure. Default `'none'`. */
  toneMapping?: OutputToneMapping;
  /**
   * Composite over this opaque color instead of preserving coverage. The
   * result then carries alpha `1` everywhere and never throws on a zero-alpha
   * pixel, since compositing gives every pixel a well-defined color.
   */
  background?: Color;
}

/** Overrides the view for a single render call. Omit it to use the rendering context's active camera. */
export interface RenderOptions {
  /** Override the view used for this render call. Defaults to the context's active camera. */
  view?: View;
}

/** Options for {@link RenderingContext.drawGeometry}. */
export interface DrawGeometryOptions {
  /**
   * Custom look (shader / uniforms / textures / blend mode) for this draw. Must
   * target `'mesh'`. Defaults to the standard mesh material (vertex colors,
   * optional texture), so an untextured colored geometry needs no material.
   */
  material?: AnyMeshMaterial;

  /** Tint multiplied into the geometry's vertex colors. Defaults to white (no tint). */
  tint?: Color;

  /** Override the view used for this draw. Defaults to the context's active camera. */
  view?: View;
}

/** Options for {@link RenderingContext.drawBatch}. */
export interface DrawBatchOptions {
  /** Override the view used for this draw. Defaults to the context's active camera. */
  view?: View;
}

/**
 * Owns rendering orchestration: builds, optimizes and plays the internal
 * RenderPlan for a RenderNode subtree, manages render-target/view state for
 * off-screen capture, and exposes the low-level backend as an escape hatch.
 *
 * The conceptual model is "the context renders the node":
 *   context.render(node)            // into the active target (canvas by default)
 *   context.render(node, { view })  // override view (the world view, screenView, etc.)
 *   context.renderTo(node, { target })       // into a caller-owned off-screen target (per-frame)
 *   context.capture(node, { width, height }) // into a freshly allocated RenderTexture
 * @stable
 */
export class RenderingContext implements DrawContext {
  private readonly _backend: RenderBackend;
  /** The camera this context creates for itself, and the only view it may release. */
  private readonly _defaultView: View;
  private _view: View;
  private readonly _screenView: View;
  /** Lazily-created pooled drawable reused by every {@link drawGeometry} call. */
  private _immediateMesh: ImmediateMesh | null = null;
  /** Lazily-created pooled geometry/look source reused by every {@link drawBatch} call. */
  private _batchMesh: ImmediateMesh | null = null;
  /** Views explicitly pinned for per-frame update via {@link trackView} (escape hatch for views ticked but never rendered). */
  private readonly _trackedViews = new Set<View>();
  /** Views rendered since the last {@link update} - auto-advanced then cleared each frame, so a custom view's follow/shake ticks with no manual bookkeeping. */
  private readonly _renderedViews = new Set<View>();
  private readonly _updatedCameras = new Set<Camera2D>();
  private _viewSnapshots: WeakMap<View, ViewSnapshot> | null = null;
  private _restoreSignal: Pick<Signal, 'add' | 'remove'> | undefined;
  private readonly _invalidateViewSnapshots = (): void => {
    this._viewSnapshots = null;
  };
  /** Lazily-created, reused by every {@link readImageData} call - see its own doc for why one instance is shared. */
  private _displayTransform: OutputTransform | null = null;

  public constructor(backend: RenderBackend) {
    this._backend = backend;

    const viewWidth = backend.view?.width ?? 0;
    const viewHeight = backend.view?.height ?? 0;
    const viewCenterX = backend.view?.center?.x ?? viewWidth / 2;
    const viewCenterY = backend.view?.center?.y ?? viewHeight / 2;

    this._defaultView = View.from({
      center: { x: viewCenterX, y: viewCenterY },
      size: { width: viewWidth, height: viewHeight },
    });
    this._view = this._defaultView;
    this._screenView = new View(viewCenterX, viewCenterY, viewWidth, viewHeight);
  }

  /**
   * The active world {@link View} - the default for {@link render}. Defaults to
   * a view matching the initial backend view. Replace with a custom `View` for
   * follow, zoom, bounds, or split-screen viewport behavior.
   *
   * An assigned view is caller-owned, the same contract as {@link trackView}:
   * assigning a replacement never destroys the outgoing one, so a view can be
   * swapped out and back (per scene, per split-screen mode) and stays valid in
   * between. Destroy the views you create once you are done with them; the
   * context only releases the default camera it created for itself and
   * {@link screenView}.
   */
  public get view(): View {
    return this._view;
  }

  public set view(view: View) {
    this._view = view;
  }

  /**
   * A RenderingContext-managed screen-space {@link View} suitable for UI
   * overlays. Center and size are reset to match canvas logical dimensions
   * on each {@link resize} call. The returned reference is stable (the same
   * View object across frames), but its properties may change.
   *
   * Never follows, shakes, or rotates by default.
   */
  public get screenView(): View {
    return this._screenView;
  }

  /**
   * Register a custom {@link View} (e.g. a picture-in-picture or minimap view)
   * so {@link update} advances its `follow`/`shake`/bounds each frame, alongside
   * the active {@link view}. The active view and {@link screenView} are managed
   * automatically and need not be tracked.
   *
   * The view is caller-owned: call {@link untrackView} before discarding it,
   * otherwise a `follow` target keeps it (and its target node) referenced.
   */
  public trackView(view: View): void {
    this._trackedViews.add(view);
  }

  /** Stop advancing a previously {@link trackView}-ed view. No-op if absent. */
  public untrackView(view: View): void {
    this._trackedViews.delete(view);
  }

  /**
   * Advance follow, shake, and bounds-constraint animations on the active
   * {@link view}, every view rendered last frame (automatic), and any
   * {@link trackView}-ed view. The {@link SystemMethods.preFrame} phase, at
   * {@link SystemOrder.CoreRendering} - last of the engine's core systems.
   */
  public preFrame(delta: Seconds): void {
    const ms = delta * 1000;

    this._updatedCameras.clear();
    this._updateCamera(this._view, ms);

    for (const view of this._trackedViews) {
      this._updateCamera(view, ms);
    }

    for (const view of this._renderedViews) {
      this._updateCamera(view, ms);
    }

    this._updatedCameras.clear();

    // Render-usage is per-frame: clear so a view that stops being rendered stops ticking.
    this._renderedViews.clear();
  }

  private _updateCamera(view: View, milliseconds: number): void {
    if (!view.destroyed && !this._updatedCameras.has(view.camera)) {
      this._updatedCameras.add(view.camera);
      view.update(milliseconds);
    }
  }

  /**
   * Destroy the resources this context owns - its own default camera and the
   * screen-space {@link View}. A {@link View} assigned through {@link view} is
   * caller-owned and left alone. The {@link RenderBackend} is owned by the
   * Application and destroyed separately.
   * @internal - invoked directly by {@link Application.destroy}.
   */
  public destroy(): void {
    this._defaultView.destroy();
    this._screenView.destroy();
    this._trackedViews.clear();
    this._renderedViews.clear();
    this._updatedCameras.clear();
    this._viewSnapshots = null;
    this._restoreSignal?.remove(this._invalidateViewSnapshots);
    this._restoreSignal = undefined;
    this._immediateMesh?.destroy();
    this._immediateMesh = null;
    this._batchMesh?.destroy();
    this._batchMesh = null;
    this._displayTransform?.destroy();
    this._displayTransform = null;
  }

  /**
   * Resize the camera and screen view to match new canvas dimensions.
   * Preserves the camera's center and zoom; only the visible area size changes.
   */
  public resize(width: number, height: number): void {
    const zoom = this._view.zoomLevel;

    // `View.resize` resets zoom along with the design space; reapply it so a
    // zoomed camera keeps its apparent scale across canvas resizes.
    this._view.resize(width, height);

    if (zoom !== 1) {
      this._view.setZoom(zoom);
    }

    this._screenView.resize(width, height);
    this._screenView.setCenter(width / 2, height / 2);
  }

  /**
   * Render `node` into the active render target.
   *
   * Sets the backend's active view to `options.view` (or the default camera)
   * before building and playing the render plan. This is the recommended
   * high-level rendering entry point.
   */
  public render(node: RenderNode, options: RenderOptions = {}): void {
    const view = options.view ?? this._view;

    this._renderedViews.add(view);
    this._backend.setView(view);
    playRenderTree(node, this._backend);
  }

  /**
   * Present the root, camera and destination configured by a View. Returns
   * whether a draw was submitted. On-demand mode requires an exclusive
   * offscreen target: callers must requestRender after writing it elsewhere,
   * changing untracked uniforms, or advancing external GPU simulations.
   * Native reactive preparation and node/camera changes are observed automatically.
   * Calling this once for each visible presentation never advances simulation.
   */
  public renderView(view: View): boolean {
    if (view.destroyed) {
      throw new Error('RenderingContext.renderView cannot use a destroyed View or camera.');
    }

    const root = view.root;
    const target = view.target;

    if (!(root instanceof RenderNode) || root.transformDimension !== '2d') {
      throw new TypeError('RenderingContext.renderView requires a native 2D RenderNode root.');
    }

    if (root.destroyed) {
      throw new Error('RenderingContext.renderView requires a live render root.');
    }

    if (target !== null && !(target instanceof RenderTexture)) {
      throw new TypeError('RenderingContext.renderView requires a RenderTexture destination or null for the active target.');
    }

    if (target?.destroyed) {
      throw new Error('RenderingContext.renderView cannot use a destroyed render target.');
    }

    if (view.updateMode !== 'always' && view.updateMode !== 'on-demand') {
      throw new TypeError('View updateMode must be always or on-demand.');
    }

    if (view.updateMode === 'always') {
      this._renderedViews.add(view);
      this._viewSnapshots?.delete(view);
      this._drawView(view, root, target);

      return true;
    }

    if (target === null) {
      throw new Error('An on-demand View requires an offscreen render target.');
    }

    this._renderedViews.add(view);
    synchronizeNode(root, true);

    if (root.destroyed || view.destroyed || target.destroyed || view.root !== root || view.target !== target) {
      throw new Error('View resources changed or were destroyed during rendering preparation.');
    }

    root.getWorldTransform();
    const snapshots = this._getViewSnapshots();
    const previous = snapshots.get(view);
    const content = root._contentRevision;
    const structure = root._structureRevision;
    const transform = root._transformRevision;
    const ancestry = root._worldTransformStamp;
    const clear = view.clear?.toRgb() ?? null;
    const clearAlpha = view.clear?.a ?? 0;

    if (
      previous?.root === root &&
      previous.target === target &&
      previous.viewRevision === view.updateId &&
      previous.requestRevision === view._renderRequestRevision &&
      previous.content === content &&
      previous.structure === structure &&
      previous.transform === transform &&
      previous.ancestry === ancestry &&
      previous.targetWidth === target.width &&
      previous.targetHeight === target.height &&
      previous.textureVersion === target.textureVersion &&
      previous.samples === target.sampleCount &&
      previous.clear === clear &&
      previous.clearAlpha === clearAlpha
    ) {
      return false;
    }

    // Remember the observed pre-draw revision: preparation during the draw or
    // an explicit request from a custom renderer must cause another frame.
    const next: ViewSnapshot = previous ?? {
      root,
      target,
      viewRevision: 0,
      requestRevision: 0,
      content: 0,
      structure: 0,
      transform: 0,
      ancestry: 0,
      targetWidth: 0,
      targetHeight: 0,
      textureVersion: 0,
      samples: 1,
      clear: null,
      clearAlpha: 0,
    };
    next.root = root;
    next.target = target;
    next.viewRevision = view.updateId;
    next.requestRevision = view._renderRequestRevision;
    next.content = content;
    next.structure = structure;
    next.transform = transform;
    next.ancestry = ancestry;
    next.targetWidth = target.width;
    next.targetHeight = target.height;
    next.textureVersion = target.textureVersion;
    next.samples = target.sampleCount;
    next.clear = clear;
    next.clearAlpha = clearAlpha;
    snapshots.delete(view);
    this._drawView(view, root, target);
    snapshots.set(view, next);

    return true;
  }

  /** Demand-only resources and recovery observation stay absent from ordinary contexts. */
  private _getViewSnapshots(): WeakMap<View, ViewSnapshot> {
    if (this._viewSnapshots === null) {
      if (this._restoreSignal === undefined) {
        const signals = this._backend as RenderBackend & RestoreSignals;
        const restored = signals.onContextRestored ?? signals.onDeviceRestored;

        if (restored !== undefined) {
          if (typeof restored.add !== 'function' || typeof restored.remove !== 'function') {
            throw new TypeError('An on-demand View requires backend restoration signals with add and remove methods.');
          }

          restored.add(this._invalidateViewSnapshots);
          this._restoreSignal = restored as Pick<Signal, 'add' | 'remove'>;
        }
      }

      this._viewSnapshots = new WeakMap();
    }

    return this._viewSnapshots;
  }

  private _drawView(view: View, root: RenderNode, target: RenderTexture | null): void {
    if (target !== null) {
      this.renderTo(root, { target, view, ...(view.clear === null ? {} : { clear: view.clear }) });
    } else {
      if (view.clear !== null) {
        this.clear(view.clear);
      }

      this.render(root, { view });
    }
  }

  /**
   * Whether a {@link RenderTexture} of the given color format can be rendered
   * into on the active backend. `'rgba8'` is always supported; the float formats
   * (`'rgba16f'` / `'rgba32f'`) require hardware/extension support (WebGL2
   * `EXT_color_buffer_float`). Check this before allocating a float target and
   * fall back to `'rgba8'` yourself if unsupported - the engine throws rather
   * than silently producing a broken target.
   */
  public supportsColorFormat(format: ColorTextureFormat): boolean {
    return this._backend.supportsColorFormat(format);
  }

  /** Independent render-target capabilities for the requested color format. */
  public getColorFormatCapabilities(format: ColorTextureFormat): import('./RenderBackend').ColorFormatCapabilities {
    return this._backend.getColorFormatCapabilities(format);
  }

  /** Whether this backend can read the format without normalization or clamping. */
  public supportsReadbackFormat(format: ColorTextureFormat): boolean {
    return this._backend.supportsReadbackFormat(format);
  }

  /**
   * Renders `node` into a freshly allocated {@link RenderTexture} and returns it.
   *
   * **The returned texture belongs to the caller**, `destroy()` included. This
   * is one of three ownership patterns for GPU-backed render resources, and the
   * only one that hands ownership across the API boundary:
   *
   * - **Caller-owned** - this method. Nothing releases the result for you; hold
   *   it as long as you need it and destroy it when you are done. Capturing per
   *   frame without destroying leaks VRAM steadily.
   * - **Backend-pooled, borrowed** - `acquireRenderTexture()` /
   *   `releaseRenderTexture()` on the backend, used for filter intermediates.
   *   Whoever acquires returns it; destroying a pooled texture instead of
   *   releasing it corrupts the pool.
   * - **Node-owned** - {@link RenderNode}'s `cacheAsTexture` texture. Entirely
   *   internal; the node allocates, resizes and frees it.
   *
   * Using any of them after `destroy()` throws - see `assertLiveResource`.
   */
  public capture(node: RenderNode, options: CaptureOptions): RenderTexture {
    const target = new RenderTexture(options.width, options.height, options.format !== undefined ? { format: options.format } : undefined);
    const view = target.view;
    const coordinator = (this._backend as RenderBackend & Partial<RenderPassCoordinatorHost>).passCoordinator;

    try {
      if (coordinator) {
        coordinator.withChildPass(
          {
            target,
            view,
            load: options.clearColor !== undefined ? 'clear' : 'load',
            clearColor: options.clearColor ?? null,
            stencil: StencilAttachmentMode.None,
          },
          () => {
            playRenderTree(node, this._backend);
          },
        );

        return target;
      }

      // Legacy fallback for backends without a pass coordinator (e.g. test stubs).
      const previousTarget = this._backend.renderTarget;
      const previousView = this._backend.view;

      try {
        this._backend.setRenderTarget(target);
        this._backend.setView(view);

        if (options.clearColor !== undefined) {
          this._backend.clear(options.clearColor);
        }

        playRenderTree(node, this._backend);
      } finally {
        this._backend.setRenderTarget(previousTarget);
        this._backend.setView(previousView);
      }

      return target;
    } catch (error) {
      try {
        target.destroy();
      } catch (cleanupError) {
        throw new AggregateError([error, cleanupError], 'Capture failed and its render texture could not be released cleanly.', {
          cause: cleanupError,
        });
      }

      throw error;
    }
  }

  /**
   * Read a render texture's pixels back to the CPU.
   *
   * ```ts
   * const frame = await app.rendering.readPixels(app.frameTexture);
   * const image = new ImageData(frame.data, frame.width, frame.height);
   * ```
   *
   * The default payload is laid out exactly as `ImageData` wants it - RGBA bytes, four
   * per pixel, top row first - so a screenshot, an export or a colour picked
   * off the frame is the two lines above and nothing more. Both backends agree
   * on that layout even though only one of them produces it natively.
   *
   * `region` reads part of the texture instead of all of it, in pixels from its
   * top-left corner; a picker wants a 1x1 rectangle rather than a frame.
   *
   * Everything drawn into `source` before this call is included: pending work
   * is submitted first. The result is the state at that moment and does not
   * track the texture afterwards.
   *
   * # Cost
   *
   * A readback waits for the GPU to reach this point and hands the pixels back
   * over the bus, which is why it is asynchronous and why it does not belong in
   * a per-frame path - a full 1080p frame is ~8 MB per call. Await it in the
   * `postFrame` phase, or from a coroutine, so the frame it reads is already
   * finished. {@link RenderStats.downloadBytes} counts what this moved.
   *
   * # Formats
   *
   * The default `uint8` payload accepts `rgba8` and `rgba8srgb` - the latter's
   * bytes are its own hardware-encoded sRGB storage, returned as-is; this
   * never unassociates alpha or applies a display transform. Use
   * {@link readImageData} for a display-referred, tone-mapped result. With
   * `dataType: 'float32'`, `rgba16f` and `rgba32f` return Float32Array values
   * without normalization or clamping. Half-float values are expanded to
   * float32. Mismatches throw.
   */
  public readPixels(
    source: RenderTexture,
    options: ReadPixelsOptions<'float32'> & { dataType: 'float32' },
  ): Promise<PixelData<Float32Array>>;
  public readPixels(source: RenderTexture, options?: ReadPixelsOptions): Promise<PixelData>;
  public readPixels(source: RenderTexture, options: ReadPixelsOptions<PixelDataType>): Promise<PixelData<PixelArray>>;
  public async readPixels(source: RenderTexture, options: ReadPixelsOptions<PixelDataType> = {}): Promise<PixelData<PixelArray>> {
    const dataType = options.dataType ?? 'uint8';
    const { x, y, width, height } = resolvePixelRegion('RenderingContext.readPixels', source, options.region, dataType);

    if (!this.supportsReadbackFormat(source.format)) {
      throw new Error(`RenderingContext.readPixels cannot read '${source.format}' on this backend.`);
    }

    return { width, height, data: await this._backend.readPixels(source, x, y, width, height, dataType) };
  }

  /**
   * Read `source` back as a display-referred, sRGB-encoded image - the same
   * output transform every frame's canvas goes through, run once against an
   * off-screen target instead. Where {@link readPixels} hands back a working
   * format's own raw storage (linear HDR values included), this always
   * returns straight-alpha sRGB `uint8` bytes ready for `new ImageData(...)`,
   * whatever `source`'s own format is.
   *
   * ```ts
   * const shot = await app.rendering.readImageData(app.frameTexture);
   * const image = new ImageData(shot.data, shot.width, shot.height);
   * ```
   *
   * `exposure`/`toneMapping` default to `0`/`'none'` - a plain sRGB encode of
   * the linear input, not the application's own {@link RenderingApplicationOptions.color}
   * setting, since a caller reading one region for one purpose (a thumbnail, a
   * color picker) may want a different mapping than the live frame.
   *
   * Without `background`, coverage is preserved: the result is straight
   * (non-premultiplied) alpha, and a pixel with zero alpha but nonzero color
   * throws rather than silently erasing that emission - premultiplied data is
   * invalid in that configuration, not a transparent black pixel. Pass
   * `background` to composite over an opaque color instead, which always
   * succeeds and returns alpha `1` everywhere. The check reads the region back
   * once more in the source's own format, so the default doubles the download
   * cost; `background` skips it.
   *
   * On WebGPU a 32-bit float source (`Rgba32F`) is only accepted on a device
   * that can filter it (`float32-filterable`); elsewhere the call rejects with a
   * `RenderError` of code `'unsupported-format'`. Read such a target's raw values
   * with {@link readPixels}, or render into an `Rgba16F` target.
   *
   * Same cost caveat as {@link readPixels}: this waits for the GPU and is not
   * a per-frame call.
   */
  public async readImageData(source: RenderTexture, options: ReadImageDataOptions = {}): Promise<PixelData> {
    const { x, y, width, height } = resolvePixelRegionBounds('RenderingContext.readImageData', source, options.region);
    const resolved = resolveOutputTransformOptions({
      ...(options.exposure !== undefined && { exposure: options.exposure }),
      ...(options.toneMapping !== undefined && { toneMapping: options.toneMapping }),
    });
    const transparent = options.background === undefined;
    const matte = options.background ?? Color.black;

    if (transparent) {
      await this._rejectOrphanedEmission(source, x, y, width, height);
    }

    const displayTransform = (this._displayTransform ??= new OutputTransform());

    displayTransform.setOptions({ exposure: resolved.exposure, toneMapping: resolved.toneMapping });

    const scratch = this._backend.acquireRenderTexture(source.width, source.height, TextureFormat.Rgba8);

    try {
      displayTransform.present(this._backend, source, transparent, matte, scratch, true);

      return { width, height, data: await this._backend.readPixels(scratch, x, y, width, height, 'uint8') };
    } finally {
      this._backend.releaseRenderTexture(scratch);
    }
  }

  /**
   * A pixel with zero alpha but nonzero premultiplied color is invalid input
   * for the transparent output rule (`E(C/a)*a` collapses it to `0`, quietly
   * discarding whatever color it carried) - reject it instead of guessing
   * that the caller meant to erase it. Reads the same region raw, in
   * `source`'s own format, so this never triggers on HDR values the display
   * transform would otherwise compress but not erase.
   */
  private async _rejectOrphanedEmission(source: RenderTexture, x: number, y: number, width: number, height: number): Promise<void> {
    const dataType: PixelDataType =
      source.format === TextureFormat.Rgba16F || source.format === TextureFormat.Rgba32F ? 'float32' : 'uint8';
    const raw = await this._backend.readPixels(source, x, y, width, height, dataType);

    for (let i = 0; i < raw.length; i += 4) {
      if (raw[i + 3] === 0 && (raw[i] !== 0 || raw[i + 1] !== 0 || raw[i + 2] !== 0)) {
        throw new Error(
          'RenderingContext.readImageData: the region contains a pixel with zero alpha but nonzero color, which the transparent output rule would silently erase. Pass a background color to composite it, or fix the source.',
        );
      }
    }
  }

  /**
   * Open a standing readback over `source` for a caller that reads it
   * repeatedly. Where {@link readPixels} answers once and, on WebGL2, waits
   * for the GPU to do it, a {@link PixelReader} never blocks and never
   * allocates per read: each request copies into one of the reader's own
   * slots and is polled from the frame loop until the pixels land, a frame
   * or more later.
   *
   * ```ts
   * const probe = app.rendering.createPixelReader(app.frameTexture, { region: cursorRect });
   * ```
   *
   * The reader is yours: destroy it when the reads stop. Its slots cost
   * `slots * width * height * 4` components plus backend staging storage for
   * as long as it lives (one byte per uint8 component, four per float32), so
   * a reader is created for a purpose rather than kept around just in case.
   * Formats and regions are checked as for {@link readPixels}.
   */
  public createPixelReader(
    source: RenderTexture,
    options: PixelReaderOptions<'float32'> & { dataType: 'float32' },
  ): PixelReader<Float32Array>;
  public createPixelReader(source: RenderTexture, options?: PixelReaderOptions): PixelReader;
  public createPixelReader(source: RenderTexture, options: PixelReaderOptions<PixelDataType>): PixelReader<PixelArray>;
  public createPixelReader(source: RenderTexture, options: PixelReaderOptions<PixelDataType> = {}): PixelReader<PixelArray> {
    return new PixelReader<PixelArray>(this._backend, source, options);
  }

  /**
   * Clear the active render target to `color`. Routes through the pass
   * coordinator so it respects the clear-vs-load policy and never leaks the
   * clear onto another target. Falls back to a raw backend clear when no
   * coordinator is present (test stubs).
   *
   * `clear` here is the graphics-API verb (as in `gl.clear`) - it overwrites the
   * target's pixels. It is deliberately **not** the collection `clear()` used
   * elsewhere in the engine, which empties a container; nothing is released or
   * reset by this call.
   */
  public clear(color: Color): void {
    const coordinator = (this._backend as RenderBackend & Partial<RenderPassCoordinatorHost>).passCoordinator;

    if (coordinator) {
      coordinator.withChildPass(
        {
          target: coordinator.activeTarget,
          view: coordinator.activeView,
          load: 'clear',
          clearColor: color,
          stencil: StencilAttachmentMode.None,
        },
        () => {
          /* Clear is expressed entirely by the pass descriptor above; the pass body is intentionally empty. */
        },
      );

      return;
    }

    this._backend.clear(color);
  }

  /**
   * Render `node` into a caller-owned {@link RenderTexture} that is reused across
   * frames - the per-frame, allocation-free counterpart to {@link capture}. The
   * target and view are supplied by the caller; the view defaults to the
   * target's own view. Save/restore is handled by the pass coordinator.
   */
  public renderTo(node: RenderNode, options: RenderToOptions): void {
    const view = options.view ?? options.target.view;

    this._renderedViews.add(view);
    const coordinator = (this._backend as RenderBackend & Partial<RenderPassCoordinatorHost>).passCoordinator;

    if (coordinator) {
      coordinator.withChildPass(
        {
          target: options.target,
          view,
          load: options.clear !== undefined ? 'clear' : 'load',
          clearColor: options.clear ?? null,
          stencil: StencilAttachmentMode.None,
        },
        () => {
          playRenderTree(node, this._backend);
        },
      );

      return;
    }

    const previousTarget = this._backend.renderTarget;
    const previousView = this._backend.view;

    this._backend.setRenderTarget(options.target);
    this._backend.setView(view);

    if (options.clear !== undefined) {
      this._backend.clear(options.clear);
    }

    try {
      playRenderTree(node, this._backend);
    } finally {
      this._backend.setRenderTarget(previousTarget);
      this._backend.setView(previousView);
    }
  }

  /**
   * @internal Render arbitrary content - not limited to a single
   * {@link RenderNode} - into a caller-owned {@link RenderTexture}, using the
   * pass-coordinator's target/view save-restore semantics (the same
   * mechanism {@link RenderingContext.renderTo} uses internally, generalized
   * to an arbitrary draw callback). Used by `SceneDirector` to capture a
   * scene's full render surface (`Scene.draw()` + its systems + `Scene.ui`)
   * for `SceneTransition` resource provisioning - that sequence
   * of calls cannot be expressed as a single `RenderNode`.
   */
  public _renderSurfaceInto(target: RenderTexture, clear: Color | undefined, draw: () => void): void {
    const view = target.view;

    this._renderedViews.add(view);
    const coordinator = (this._backend as RenderBackend & Partial<RenderPassCoordinatorHost>).passCoordinator;

    if (coordinator) {
      coordinator.withChildPass(
        {
          target,
          view,
          load: clear !== undefined ? 'clear' : 'load',
          clearColor: clear ?? null,
          stencil: StencilAttachmentMode.None,
        },
        draw,
      );

      return;
    }

    const previousTarget = this._backend.renderTarget;
    const previousView = this._backend.view;

    this._backend.setRenderTarget(target);
    this._backend.setView(view);

    if (clear !== undefined) {
      this._backend.clear(clear);
    }

    try {
      draw();
    } finally {
      this._backend.setRenderTarget(previousTarget);
      this._backend.setView(previousView);
    }
  }

  /**
   * Immediately draw a single {@link Geometry} with `transform` as its world
   * matrix - no retained {@link RenderNode} required. Useful for procedural or
   * data-driven shapes that would be wasteful to wrap in a node.
   *
   * The draw is submitted through the mesh renderer and flushed at once, so it
   * lands in call order relative to the surrounding {@link render} calls: a
   * `drawGeometry` issued after a layer's `render` draws on top of it. All
   * output is presented at the frame-end backend flush, as usual.
   *
   * `transform` is taken as the raw world matrix (`a, b, c, d, tx, ty`),
   * bypassing the position / rotation / scale / origin composition a node would
   * apply - build it with {@link Matrix} directly. The geometry must use the
   * `triangle-list` topology and the standard mesh attribute layout (position,
   * optional texcoord and color); custom per-vertex attributes are dropped.
   *
   * This is the single-draw convenience of the immediate API: each call is its
   * own flush and draw call, and the geometry is repacked every call, so it is
   * best for a handful of draws. An instanced batch path for drawing many like
   * items as one upload + one draw follows in a later release.
   *
   * @param geometry  Source geometry (interleaved vertex data + layout).
   * @param transform World matrix applied to the geometry's local vertices.
   * @param options   Optional {@link DrawGeometryOptions.material material},
   *                  {@link DrawGeometryOptions.tint tint}, and
   *                  {@link DrawGeometryOptions.view view}.
   */
  public drawGeometry(geometry: Geometry, transform: Matrix, options: DrawGeometryOptions = {}): void {
    const material = options.material ?? null;

    // Defensive guard for JS callers; the MeshMaterial type already enforces
    // this for TypeScript callers (its `target` is the literal 'mesh').
    if (material !== null && (material.target as string) !== 'mesh') {
      throw new Error(`drawGeometry material must target 'mesh' (got '${String(material.target)}').`);
    }

    const view = options.view ?? this._view;

    this._renderedViews.add(view);
    const mesh = (this._immediateMesh ??= new ImmediateMesh());

    // Set the view first: setView now only flushes when the view actually changes
    // (not unconditionally). Correctness here rests on (a) the trailing pass submission
    // below - so a later drawGeometry cannot observe this pooled mesh through a
    // still-deferred draw - and (b) any renderer switch flushing its pending batch.
    this._backend.setView(view);
    mesh.configure(geometry, transform, material, options.tint ?? null);
    this._backend.draw(mesh);

    const backend = this._backend as RenderBackend & { flushPending?: () => unknown };

    if (backend.flushPending) {
      backend.flushPending();
    } else {
      backend.flush();
    }
  }

  /**
   * Immediately draw an instanced {@link RenderBatch} - one geometry + material
   * drawn once with the batch's N per-instance `(transform, tint)` pairs as a
   * single instanced draw call. This is the high-throughput immediate path: use
   * it for many like items (tiles, bullets, procedural instances) where
   * {@link drawGeometry} would issue one draw call each.
   *
   * The batch is recorded at once and lands in call order relative to the
   * surrounding {@link render} calls. An empty batch is a no-op.
   *
   * `drawInstanced` records the draw immediately rather than queueing it, so
   * this path leaves the backend's pass open: consecutive `drawBatch` calls
   * merge into one GPU render pass and one submit instead of paying a pass plus
   * a submit each. Ordering is unaffected - a renderer switch, a target/view
   * change, or the end of the frame still closes the pass, and each batch takes
   * its own slice of every shared buffer it writes.
   *
   * With no {@link RenderBatch.material material} the batch renders through the
   * default mesh material (per-instance tint over the geometry's vertex colors).
   * A custom material is supported, but its shader must read the per-instance
   * transform from the shared transform buffer via `a_nodeIndex` - build it on
   * `INSTANCE_TRANSFORM_GLSL` / `INSTANCE_TRANSFORM_WGSL`, which supply that
   * contract. A shader that does not satisfy it throws on the first draw (the
   * check reads the linked program, so it cannot run any earlier).
   *
   * @param batch   The instanced submission (geometry + per-instance transforms/tints).
   * @param options Optional {@link DrawBatchOptions.view view} override.
   */
  public drawBatch(batch: RenderBatch, options: DrawBatchOptions = {}): void {
    if (batch.count === 0) {
      return;
    }

    const view = options.view ?? this._view;

    this._renderedViews.add(view);
    const mesh = (this._batchMesh ??= new ImmediateMesh());

    // Set the view first (setView only flushes when the view actually changes),
    // configure the pooled geometry/look source, then record a single instanced
    // draw over the batch's per-instance transforms/tints.
    //
    // No trailing flush: `drawInstanced` goes straight to the backend's mesh
    // renderer, which records the draw rather than queueing it, so there is
    // nothing pending to drain - the flush only ever ended the GPU pass, one
    // submit per `drawBatch`. Anything that must not merge into that pass
    // (renderer switch, target/view/scissor/stencil change, frame end) closes it
    // on its own.
    this._backend.setView(view);
    mesh.configureBatchSource(batch.geometry, batch.material);
    this._backend.drawInstanced(mesh, batch._instanceTransforms, batch._instanceTints, batch.count, batch._instanceView);
  }

  /** Per-frame render counters. Convenience over backend.stats. */
  public get stats(): RenderStats {
    return this._backend.stats;
  }

  /**
   * Low-level backend (draw primitives, flush, target/scissor/stencil state,
   * GPU specifics). Escape hatch for custom passes / custom renderers.
   * @advanced
   */
  public get backend(): RenderBackend {
    return this._backend;
  }
}
