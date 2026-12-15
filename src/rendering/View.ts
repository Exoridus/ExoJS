import type { Color } from '#core/Color';
import type { Seconds } from '#core/units';
import type { AbstractVector } from '#math/AbstractVector';
import type { Matrix } from '#math/Matrix';
import type { ObservableSize } from '#math/ObservableSize';
import type { ObservableVector } from '#math/ObservableVector';
import type { PointLike } from '#math/PointLike';
import { Rectangle } from '#math/Rectangle';
import type { Size } from '#math/Size';
import type { RenderTexture } from '#rendering/texture/RenderTexture';

import { Camera2D, type CameraFollowOptions, type CameraFollowTarget, type CameraOptions2D, type CameraShakeOptions } from './Camera2D';
import type { RenderNode } from './RenderNode';

/** Compatibility name for camera tracking targets. */
export type ViewFollowTarget = CameraFollowTarget;
/** Compatibility name for camera tracking options. */
export type ViewFollowOptions = CameraFollowOptions;
/** Compatibility name for camera shake options. */
export type ViewShakeOptions = CameraShakeOptions;

/** Options for a two-dimensional scene presentation. */
export interface ViewOptions extends CameraOptions2D {
  /**
   * Borrow this camera in an ordinary View. Pose options cannot be combined with
   * an explicit camera. View subclasses own their camera to preserve legacy
   * projection hooks; put shared projection overrides in a Camera2D subclass.
   */
  camera?: Camera2D;
  /** Scene subtree presented by {@link RenderingContext.renderView}. Caller-owned. */
  root?: RenderNode;
  /** Offscreen destination; omit to use the active target. Caller-owned. */
  target?: RenderTexture;
  /** Normalized viewport within the output surface, in top-left coordinates. */
  viewport?: Rectangle | readonly [x: number, y: number, width: number, height: number];
  /** Optional full-target clear before rendering. Omit to preserve the destination. */
  clear?: Color;
  /** Offscreen views can reuse unchanged content. Explicit invalidation also uses {@link requestRender}. */
  updateMode?: 'always' | 'on-demand';
}

/**
 * A two-dimensional presentation: camera, optional render root and destination,
 * and a normalized viewport. It owns the camera it creates and borrows an
 * explicitly supplied camera, root and target. Destroying a view never destroys
 * borrowed resources. Existing pose accessors forward to the same camera state.
 * @stable
 */
export class View {
  public readonly camera: Camera2D;
  public root: RenderNode | null;
  public target: RenderTexture | null;
  public clear: Color | null;
  public updateMode: 'always' | 'on-demand';
  private readonly _ownsCamera: boolean;
  private readonly _viewport: Rectangle;
  private _viewportRevision = 0;
  private _requestRevision = 0;
  private _isDestroyed = false;
  private _cameraDestruction: Set<() => void> | null = null;

  public constructor(options?: ViewOptions);
  public constructor(centerX: number, centerY: number, width: number, height: number);
  public constructor(optionsOrX: ViewOptions | number = {}, centerY = 0, width = 0, height = 0) {
    const options = typeof optionsOrX === 'number' ? null : optionsOrX;
    const camera = options?.camera;
    const subclass = new.target !== View;

    if (camera !== undefined && !(camera instanceof Camera2D)) {
      throw new TypeError('View camera must be a Camera2D instance.');
    }

    if (
      camera !== undefined &&
      (options?.center !== undefined || options?.size !== undefined || options?.rotation !== undefined || options?.zoom !== undefined)
    ) {
      throw new TypeError('View camera and camera pose options cannot be supplied together.');
    }

    if (camera?.destroyed) {
      throw new Error('View cannot borrow a destroyed camera.');
    }

    if (camera !== undefined && subclass) {
      throw new TypeError('View subclasses cannot borrow a camera. Move shared projection overrides to a Camera2D subclass.');
    }

    // Field overrides are initialized after super(), so every owned-camera
    // subclass needs the bridge. Ordinary Views retain the direct camera path.
    const Camera = subclass ? ViewCamera2D : Camera2D;

    this._ownsCamera = camera === undefined;
    this.camera =
      camera ??
      (typeof optionsOrX === 'number'
        ? new Camera(optionsOrX, centerY, width, height)
        : new Camera({
            ...optionsOrX,
            center: optionsOrX.center ?? { x: (optionsOrX.target?.width ?? 0) / 2, y: (optionsOrX.target?.height ?? 0) / 2 },
            size: optionsOrX.size ?? { width: optionsOrX.target?.width ?? 0, height: optionsOrX.target?.height ?? 0 },
          }));

    if (subclass) {
      (this.camera as ViewCamera2D).bindViewHooks(
        () => this.updateTransform(),
        () => this.updateBounds(),
      );
    }

    this.root = options?.root ?? null;
    this.target = options?.target ?? null;
    this.clear = options?.clear ?? null;
    this.updateMode = options?.updateMode ?? 'always';
    this._viewport = new Rectangle(0, 0, 1, 1, () => {
      ++this._viewportRevision;
    });

    if (options?.viewport !== undefined) {
      const viewport = options.viewport;

      if (viewport instanceof Rectangle) {
        this._viewport.copy(viewport);
      } else {
        this._viewport.set(viewport[0], viewport[1], viewport[2], viewport[3]);
      }
    }
  }

  /** Create a presentation from options. The positional constructor remains supported. */
  public static from(options: ViewOptions = {}): View {
    return new View(options);
  }

  public get center(): ObservableVector {
    return this.camera.center;
  }

  public set center(value: AbstractVector) {
    this.camera.center = value;
  }

  public get size(): ObservableSize {
    return this.camera.size;
  }

  public set size(value: Size) {
    this.camera.size = value;
  }

  public get width(): number {
    return this.camera.width;
  }

  public set width(value: number) {
    this.camera.width = value;
  }

  public get height(): number {
    return this.camera.height;
  }

  public set height(value: number) {
    this.camera.height = value;
  }

  public get rotation(): number {
    return this.camera.rotation;
  }

  public set rotation(value: number) {
    this.camera.rotation = value;
  }

  public get zoomLevel(): number {
    return this.camera.zoomLevel;
  }

  /** Live normalized viewport. Mutations invalidate this presentation, never the shared camera. */
  public get viewport(): Rectangle {
    return this._viewport;
  }

  public set viewport(value: Rectangle) {
    this._viewport.copy(value);
  }

  /** Changes whenever the shared camera or this presentation's viewport changes. */
  public get updateId(): number {
    return this.camera.updateId + this._viewportRevision;
  }

  public get destroyed(): boolean {
    return this._isDestroyed || this.camera.destroyed;
  }

  /** Request a fresh offscreen frame, for example after external GPU or time-uniform changes. */
  public requestRender(): this {
    ++this._requestRevision;

    return this;
  }

  /** Explicit demand revision read by RenderingContext. @internal */
  public get _renderRequestRevision(): number {
    return this._requestRevision;
  }

  public setCenter(x: number, y: number): this {
    this.camera.setCenter(x, y);

    return this;
  }

  public resize(width: number, height: number): this {
    this.camera.resize(width, height);

    return this;
  }

  public setRotation(degrees: number): this {
    this.camera.setRotation(degrees);

    return this;
  }

  public move(x: number, y: number): this {
    this.camera.move(x, y);

    return this;
  }

  public zoom(factor: number): this {
    this.camera.zoom(factor);

    return this;
  }

  public setZoom(zoom: number): this {
    this.camera.setZoom(zoom);

    return this;
  }

  public zoomIn(amount = 0.1): this {
    this.camera.zoomIn(amount);

    return this;
  }

  public zoomOut(amount = 0.1): this {
    this.camera.zoomOut(amount);

    return this;
  }

  public follow(target: ViewFollowTarget, options?: ViewFollowOptions): this {
    this.camera.follow(target, options);

    return this;
  }

  public clearFollow(): this {
    this.camera.clearFollow();

    return this;
  }

  public setBounds(bounds: Rectangle | null): this {
    this.camera.setBounds(bounds);

    return this;
  }

  public clearBounds(): this {
    this.camera.clearBounds();

    return this;
  }

  public shake(intensity: number, duration: Seconds, options?: ViewShakeOptions): this {
    this.camera.shake(intensity, duration, options);

    return this;
  }

  public clearShake(): this {
    this.camera.clearShake();

    return this;
  }

  public update(deltaMilliseconds: number): this {
    if (!this._isDestroyed) {
      this.camera.update(deltaMilliseconds);
    }

    return this;
  }

  public rotate(degrees: number): this {
    this.camera.rotate(degrees);

    return this;
  }

  public getTransform(): Matrix {
    return this.camera.getTransform();
  }

  /**
   * Recalculate the owned camera projection. Legacy subclasses may override
   * this lazy hook and continue through `super.updateTransform()`.
   * For a projection shared by ordinary Views, specialize Camera2D instead.
   */
  protected updateTransform(): this {
    if (this.camera instanceof ViewCamera2D) {
      this.camera.updateNativeTransform();
    } else {
      this.camera.getTransform();
    }

    return this;
  }

  public getInverseTransform(): Matrix {
    return this.camera.getInverseTransform();
  }

  public getBounds(out?: Rectangle): Rectangle {
    return this.camera.getBounds(out);
  }

  /** Recalculate visibility bounds through the legacy owned-camera subclass hook. */
  protected updateBounds(): this {
    if (this.camera instanceof ViewCamera2D) {
      this.camera.updateNativeBounds();
    } else {
      this.camera.getBounds();
    }

    return this;
  }

  /** Set the normalized viewport without allocating a rectangle. */
  public setViewport(x: number, y: number, width: number, height: number): this {
    this._viewport.set(x, y, width, height);

    return this;
  }

  public reset(centerX: number, centerY: number, width: number, height: number): this {
    this.camera.reset(centerX, centerY, width, height);
    this._viewport.set(0, 0, 1, 1);

    return this;
  }

  /** Convert design pixels to world coordinates, or supply output dimensions to include the viewport. */
  public screenToWorld(x: number, y: number): PointLike;
  public screenToWorld(x: number, y: number, surfaceWidth: number, surfaceHeight: number): PointLike;
  public screenToWorld(x: number, y: number, surfaceWidth?: number, surfaceHeight?: number): PointLike {
    if (surfaceWidth === undefined || surfaceHeight === undefined) {
      return this.camera.screenToWorld(x, y);
    }

    const width = this._viewport.width * surfaceWidth;
    const height = this._viewport.height * surfaceHeight;

    if (width === 0 || height === 0) {
      return { x: 0, y: 0 };
    }

    return this.camera.unproject(
      ((x - this._viewport.x * surfaceWidth) / width) * 2 - 1,
      1 - ((y - this._viewport.y * surfaceHeight) / height) * 2,
    );
  }

  /** Convert world coordinates to design pixels, or to an output surface including its viewport. */
  public worldToScreen(x: number, y: number): PointLike;
  public worldToScreen(x: number, y: number, surfaceWidth: number, surfaceHeight: number): PointLike;
  public worldToScreen(x: number, y: number, surfaceWidth?: number, surfaceHeight?: number): PointLike {
    if (surfaceWidth === undefined || surfaceHeight === undefined) {
      return this.camera.worldToScreen(x, y);
    }

    const point = this.camera.project(x, y);

    point.x = (this._viewport.x + ((point.x + 1) / 2) * this._viewport.width) * surfaceWidth;
    point.y = (this._viewport.y + ((1 - point.y) / 2) * this._viewport.height) * surfaceHeight;

    return point;
  }

  /** Map normalized content UVs, with top-left `(0, 0)`, to world coordinates. UVs span this view, not its containing target. */
  public uvToWorld(u: number, v: number, out?: PointLike): PointLike {
    return this.camera.unproject(u * 2 - 1, 1 - v * 2, out);
  }

  /** Check input against this presentation's normalized viewport, excluding its right/bottom edges. */
  public containsScreenPoint(x: number, y: number, surfaceWidth: number, surfaceHeight: number): boolean {
    const left = this._viewport.x * surfaceWidth;
    const top = this._viewport.y * surfaceHeight;

    return x >= left && y >= top && x < left + this._viewport.width * surfaceWidth && y < top + this._viewport.height * surfaceHeight;
  }

  /** @internal */
  public _claimCamera(owner: () => void): void {
    if (this.destroyed) {
      throw new Error('A camera controller cannot acquire a destroyed View.');
    }

    this.camera._claimCamera(owner);
    this._watchCamera(owner);
  }

  /** @internal */
  public _watchCamera(owner: () => void): void {
    (this._cameraDestruction ??= new Set()).add(owner);
    this.camera._watchCamera(owner);
  }

  /** @internal */
  public _unwatchCamera(owner: () => void): void {
    this._cameraDestruction?.delete(owner);
    this.camera._unwatchCamera(owner);
  }

  /** @internal */
  public _releaseCamera(owner: () => void): void {
    this.camera._releaseCamera(owner);
  }

  /** Release this presentation and its internally created camera. Borrowed resources stay alive. */
  public destroy(): void {
    if (this._isDestroyed) {
      return;
    }

    this._isDestroyed = true;
    const listeners = this._cameraDestruction;
    let failures: unknown[] | undefined;

    this._cameraDestruction = null;

    if (listeners !== null) {
      for (const listener of listeners) {
        this.camera._unwatchCamera(listener);
        // A failed listener must not keep a shared camera claimed by a dead
        // presentation or prevent the remaining listeners from being released.
        this.camera._releaseCamera(listener);

        try {
          listener();
        } catch (error) {
          (failures ??= []).push(error);
        }
      }
    }

    this._viewport.destroy();
    this.root = null;
    this.target = null;
    this.clear = null;

    if (this._ownsCamera) {
      try {
        this.camera.destroy();
      } catch (error) {
        (failures ??= []).push(error);
      }
    }

    if (failures?.length === 1) {
      throw failures[0];
    }

    if (failures !== undefined) {
      throw new AggregateError(failures, 'View.destroy(): several destruction steps threw.');
    }
  }
}

/**
 * Owns the same camera state as Camera2D, dispatching only legacy View subclass
 * hooks. No bridge or per-query capability check is used by ordinary Views.
 */
class ViewCamera2D extends Camera2D {
  private _transformHook: (() => void) | null = null;
  private _boundsHook: (() => void) | null = null;
  private _updatingTransform = false;
  private _updatingBounds = false;

  public bindViewHooks(transform: () => void, bounds: () => void): void {
    this._transformHook = transform;
    this._boundsHook = bounds;
  }

  public updateNativeTransform(): void {
    super.updateTransform();
  }

  public updateNativeBounds(): void {
    super.updateBounds();
  }

  protected override updateTransform(): this {
    if (this._transformHook === null || this._updatingTransform) {
      return super.updateTransform();
    }

    this._updatingTransform = true;

    try {
      this._transformHook();

      return this;
    } catch (error) {
      // A nested getter may have cleared native dirty bits before the outer
      // hook failed. Restore every projection channel for a complete retry.
      if (!this.destroyed) {
        this._invalidateProjection();
      }

      throw error;
    } finally {
      this._updatingTransform = false;
    }
  }

  protected override updateBounds(): this {
    if (this._boundsHook === null || this._updatingBounds) {
      return super.updateBounds();
    }

    this._updatingBounds = true;

    try {
      this._boundsHook();

      return this;
    } catch (error) {
      if (!this.destroyed) {
        this._invalidateProjection();
      }

      throw error;
    } finally {
      this._updatingBounds = false;
    }
  }

  public override destroy(): void {
    // Release the closures' owner even if a camera destruction listener fails.
    this._transformHook = null;
    this._boundsHook = null;
    super.destroy();
  }
}
