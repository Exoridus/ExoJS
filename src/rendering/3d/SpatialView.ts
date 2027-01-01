import { Color } from '#core/Color';
import type { Signal } from '#core/Signal';
import { SpatialEnvironment } from '#lighting/3d/SpatialEnvironment';
import { Ray3 } from '#math/Ray3';
import type { Vector3, Vector3Like } from '#math/Vector3';
import type { SpatialOcclusion } from '#rendering/3d/rendering/SpatialOcclusion';
import { writeSpatialPixelViewport } from '#rendering/3d/rendering/spatialViewport';
import type { SpatialVisibilityProvider } from '#rendering/3d/rendering/spatialVisibility';
import { SpatialPreparation, type SpatialPreparationMetrics } from '#rendering/3d/scene/SpatialPreparation';
import type { RenderBackend } from '#rendering/RenderBackend';
import type { RenderingContext } from '#rendering/RenderingContext';
import { RenderPass, type RenderPassOptions } from '#rendering/RenderPass';
import { Sprite } from '#rendering/sprite/Sprite';
import { RenderTexture } from '#rendering/texture/RenderTexture';
import { type ColorTextureFormat, TextureFormat } from '#rendering/types';
import { WebGl2Backend } from '#rendering/webgl2/WebGl2Backend';
import type { WebGpuBackend } from '#rendering/webgpu/WebGpuBackend';

import { Camera3D } from './Camera3D';
import { Node3D } from './Node3D';
import type { SpatialIllumination } from './SpatialIllumination';
import { type SpatialPickOptions, type SpatialPickResult, SpatialRaycaster } from './SpatialRaycaster';
import { type SpatialFrameMetrics, SpatialRenderer } from './SpatialRenderer';
import type { SpatialRenderView } from './spatialTypes';

/** Sets the spatial view's render target, viewport and presentation policy. Use `present: false` to composite its display in a separate pass. */
export interface SpatialViewOptions extends RenderPassOptions {
  /** Optional main-view occlusion from submitted opaque faces. */
  readonly occlusion?: SpatialOcclusion | null;
  readonly target?: RenderTexture;
  readonly width?: number;
  readonly height?: number;
  readonly format?: ColorTextureFormat;
  readonly samples?: 1 | 2 | 4 | 8;
  readonly environment?: SpatialEnvironment;
  readonly clear?: Color | null;
  /** Normalized region inside the texture. Projection and picking use this region. */
  readonly viewport?: { readonly x: number; readonly y: number; readonly width: number; readonly height: number };
  /** Draw the rendered texture through the ordinary native 2D compositor. Defaults true. */
  readonly present?: boolean;
  /** Redraw only on scene/camera changes or requestRender. Live textures/lights need explicit requests. */
  readonly onDemand?: boolean;
  readonly shadowMapSize?: number;
  /** Optional GPU visibility provider from @codexo/exojs/rendering/3d. WebGL2 keeps CPU execution. */
  readonly gpuVisibility?: SpatialVisibilityProvider;
  /** Minimum active population for automatic GPU visibility. Defaults to 4096. */
  readonly gpuVisibilityThreshold?: number;
  /** Borrowed optional lighting; destroy it after the last view using it. */
  readonly illumination?: SpatialIllumination | null;
}

const createViewTarget = (options: SpatialViewOptions): RenderTexture => {
  const samples = options.samples ?? 1;
  const target =
    options.target ??
    new RenderTexture(options.width ?? 1, options.height ?? 1, {
      depth: samples === 1 || 'attachment',
      format: options.format ?? TextureFormat.Rgba8Srgb,
    });

  if (options.target === undefined) {
    target.sampleCount = samples;
  }

  if (!target.hasDepth) {
    throw new Error('SpatialView target requires a depth attachment.');
  }

  return target;
};

interface SharedRenderer {
  readonly renderer: SpatialRenderer;
  readonly root: Node3D;
  readonly shadowMapSize: number;
  readonly gpuVisibility: SpatialVisibilityProvider | undefined;
  readonly gpuVisibilityThreshold: number | undefined;
  readonly views: Set<SpatialView>;
  readonly ref: WeakRef<SharedRenderer>;
  release: () => void;
  preparationCount: number;
}
const renderers = new WeakMap<RenderBackend, SharedRenderer[]>();

const releaseSharedRenderer = (shared: SharedRenderer): void => {
  const backend = shared.renderer.backend;
  const variants = renderers.get(backend);

  if (variants === undefined) {
    return;
  }

  variants.splice(variants.indexOf(shared), 1);
  shared.release();

  if (variants.length === 0) {
    renderers.delete(backend);
  }
};

/** A native spatial render pass plus a reusable texture/display for explicit 2D composition. Borrows root and camera. */
export class SpatialView extends RenderPass implements SpatialRenderView {
  public readonly root: Node3D;
  public readonly camera: Camera3D;
  public readonly texture: RenderTexture;
  public readonly display: Sprite;
  public readonly environment: SpatialEnvironment;
  public readonly viewport: { x: number; y: number; width: number; height: number };
  public clear: Color | null;
  public present: boolean;
  public onDemand: boolean;
  public occlusion: SpatialOcclusion | null;
  public illumination: SpatialIllumination | null;

  private readonly _prepared: SpatialPreparation;
  private readonly _ownsTarget: boolean;
  private readonly _ownsCamera: boolean;
  private readonly _autoSize: boolean;
  private readonly _shadowMapSize: number;
  private readonly _gpuVisibility: SpatialVisibilityProvider | undefined;
  private readonly _gpuVisibilityThreshold: number | undefined;
  private readonly _renderers = new Set<WeakRef<SharedRenderer>>();
  private readonly _ray = new Ray3();
  private readonly _raycaster = new SpatialRaycaster();
  private readonly _pixelViewport = { x: 0, y: 0, width: 1, height: 1 };
  private _request = 1;
  private _snapshotRequest = -1;
  private _snapshotContent = -1;
  private _snapshotCamera = -1;
  private _snapshotOcclusion: SpatialOcclusion | null = null;
  private _snapshotIllumination: SpatialIllumination | null = null;
  private _snapshotIlluminationVersion = -1;
  private readonly _surface = new Float64Array(14);
  private readonly _snapshotSurface = new Float64Array(14);
  private _lastRenderer: WeakRef<SharedRenderer> | null = null;
  private _lastMetrics: SpatialFrameMetrics | null = null;
  private _destroyed = false;

  public constructor(root: Node3D, camera?: Camera3D, options: SpatialViewOptions = {}) {
    super(options);

    if (
      !(root instanceof Node3D) ||
      (camera !== undefined && !(camera instanceof Camera3D)) ||
      root.destroyed ||
      camera?.destroyed === true
    ) {
      throw new TypeError('SpatialView requires live spatial root and camera objects.');
    }

    this.root = root;
    this.camera = camera ?? new Camera3D();
    this._ownsCamera = camera === undefined;
    this._ownsTarget = options.target === undefined;
    this._autoSize = options.target === undefined && options.width === undefined && options.height === undefined;
    this.texture = createViewTarget(options);
    this.display = new Sprite(this.texture);
    this.environment = options.environment ?? new SpatialEnvironment();
    this.clear = options.clear === undefined ? new Color(0x101827) : options.clear;
    this.viewport = { x: 0, y: 0, width: 1, height: 1, ...options.viewport };
    this.present = options.present ?? true;
    this.onDemand = options.onDemand ?? false;
    this.illumination = options.illumination ?? null;
    this._shadowMapSize = options.shadowMapSize ?? 1024;
    this.occlusion = options.occlusion ?? null;
    this._gpuVisibility = options.gpuVisibility;
    this._gpuVisibilityThreshold = options.gpuVisibilityThreshold;
    this._prepared = SpatialPreparation.acquire(root);
  }

  public get destroyed(): boolean {
    return this._destroyed;
  }

  public get metrics(): SpatialFrameMetrics | null {
    return this._lastMetrics;
  }

  /** Shared camera-independent traversals performed for this root, useful for diagnostics. */
  public get preparationCount(): number {
    return this._prepared.prepareCount;
  }

  /** Work performed by the last shared preparation; subsequent unchanged views report zero. */
  public get preparationMetrics(): Readonly<SpatialPreparationMetrics> {
    return this._prepared.metrics;
  }

  public requestRender(): void {
    this._request++;
  }

  public override execute(context: RenderingContext): void {
    this.render(context);

    if (this.present) {
      context.render(this.display, { view: context.screenView });
    }
  }

  /** Update the borrowed/owned offscreen target without presenting it. */
  public render(context: RenderingContext): boolean {
    this._assertAlive();

    if (this._autoSize) {
      const ratio = context.backend.rootResolution;
      this._resizeTexture(
        Math.max(1, Math.round(context.screenView.width * ratio)),
        Math.max(1, Math.round(context.screenView.height * ratio)),
      );
      this.display.width = context.screenView.width;
      this.display.height = context.screenView.height;
    }

    const shared = this._renderer(context.backend);
    const renderer = shared.renderer;
    this._syncCamera(renderer.depthMode);
    this._readSurfaceState();
    const content = this.root.contentVersion;
    const cameraVersion = this.camera.version;

    if (
      this.onDemand &&
      this._lastRenderer === shared.ref &&
      this._snapshotRequest === this._request &&
      this._snapshotContent === content &&
      this._snapshotCamera === cameraVersion &&
      this._snapshotOcclusion === this.occlusion &&
      this._snapshotIllumination === this.illumination &&
      this._snapshotIlluminationVersion === (this.illumination?.version ?? 0) &&
      this._surfaceUnchanged()
    ) {
      return false;
    }

    this._prepared.prepare();

    if (shared.preparationCount !== this._prepared.prepareCount) {
      renderer._retainLayers(this._prepared.layers);
      shared.preparationCount = this._prepared.prepareCount;
    }

    renderer.resetFrameMetrics();
    renderer.renderView(this, this.texture, this._prepared.layers, this.environment, undefined, { procedural: this._prepared.procedural });

    if (this._lastMetrics === null) {
      this._lastMetrics = { ...renderer.metrics };
    } else {
      Object.assign(this._lastMetrics, renderer.metrics);
    }

    this._lastRenderer = shared.ref;
    this._snapshotRequest = this._request;
    this._snapshotContent = content;
    this._snapshotCamera = cameraVersion;
    this._snapshotOcclusion = this.occlusion;
    this._snapshotIllumination = this.illumination;
    this._snapshotIlluminationVersion = this.illumination?.version ?? 0;
    this._snapshotSurface.set(this._surface);

    return true;
  }

  public override resize(width: number, height: number): void {
    this._assertAlive();

    if (!this._ownsTarget) {
      return;
    }

    this._resizeTexture(width, height);
    this.display.width = width;
    this.display.height = height;
  }

  /** Surface-local pixels, including this view's normalized subviewport. */
  public screenToRay(x: number, y: number, out = new Ray3()): Ray3 {
    this._syncCamera();

    return this.camera.screenToRay(x, y, this.texture.width, this.texture.height, out, this._pixelViewport);
  }

  public worldToScreen(point: Vector3Like, out: Vector3): boolean {
    this._syncCamera();

    return this.camera.worldToScreen(point, this.texture.width, this.texture.height, out, this._pixelViewport);
  }

  /** Exact triangles by default; ignores sampled alpha. Bounds mode is explicitly approximate. */
  public pick(x: number, y: number, options: SpatialPickOptions = {}): SpatialPickResult | null {
    this._assertAlive();
    this._syncCamera();
    const viewport = this._pixelViewport;

    if (x < viewport.x || y < viewport.y || x >= viewport.x + viewport.width || y >= viewport.y + viewport.height) {
      return null;
    }

    this.screenToRay(x, y, this._ray);

    return this._raycaster.cast(this.root, this._ray, { ...options, camera: this.camera });
  }

  /** Convert a displayed viewport's local UI coordinates to its texture, after native UI has declined the event. */
  public pickFromDisplay(x: number, y: number, uiHandled: boolean, options: SpatialPickOptions = {}): SpatialPickResult | null {
    if (uiHandled || this.display.width <= 0 || this.display.height <= 0) {
      return null;
    }

    return this.pick((x * this.texture.width) / this.display.width, (y * this.texture.height) / this.display.height, options);
  }

  public override destroy(): void {
    if (this._destroyed) {
      return;
    }

    this._destroyed = true;
    super.destroy();
    const errors: unknown[] = [];

    const destroy = (resource: { destroy(): void }): void => {
      try {
        resource.destroy();
      } catch (error) {
        errors.push(error);
      }
    };

    for (const ref of this._renderers) {
      const shared = ref.deref();

      if (shared !== undefined && shared.views.delete(this) && shared.views.size === 0) {
        releaseSharedRenderer(shared);
        destroy(shared.renderer);
      }
    }

    this._renderers.clear();
    this._lastRenderer = null;

    try {
      this._prepared.release();
    } catch (error) {
      errors.push(error);
    }

    if (this._ownsCamera) {
      destroy(this.camera);
    }

    destroy(this.display);

    if (this._ownsTarget) {
      destroy(this.texture);
    }

    if (errors.length > 0) {
      throw errors[0];
    }
  }

  private _assertAlive(): void {
    if (this._destroyed || this.root.destroyed || this.camera.destroyed || this.texture.destroyed) {
      throw new Error('SpatialView or its borrowed scene/camera has been destroyed.');
    }
  }

  private _resizeTexture(width: number, height: number): void {
    if (!Number.isInteger(width) || !Number.isInteger(height) || width < 1 || height < 1) {
      throw new RangeError('Spatial view dimensions must be positive integers.');
    }

    if (this.texture.width === width && this.texture.height === height) {
      return;
    }

    this.texture.setSize(width, height);
    this.display.resetTextureFrame();
    this.requestRender();
  }

  private _syncCamera(depth?: 'webgl2' | 'webgpu'): void {
    const target = this.texture;
    writeSpatialPixelViewport(this._pixelViewport, this.viewport, target.width, target.height);
    this.camera.sync(depth, this._pixelViewport.width / this._pixelViewport.height);
  }

  private _readSurfaceState(): void {
    const state = this._surface;
    state[0] = this._pixelViewport.x;
    state[1] = this._pixelViewport.y;
    state[2] = this._pixelViewport.width;
    state[3] = this._pixelViewport.height;
    state[4] = this.texture.width;
    state[5] = this.texture.height;
    state[6] = this.texture.version;
    state[7] = this.texture.textureVersion;
    state[8] = this.texture.sampleCount;
    state[9] = this.clear === null ? 0 : 1;
    state[10] = this.clear?.r ?? 0;
    state[11] = this.clear?.g ?? 0;
    state[12] = this.clear?.b ?? 0;
    state[13] = this.clear?.a ?? 0;
  }

  private _surfaceUnchanged(): boolean {
    for (let index = 0; index < this._surface.length; index++) {
      if (this._surface[index] !== this._snapshotSurface[index]) {
        return false;
      }
    }

    return true;
  }

  private _renderer(backend: RenderBackend): SharedRenderer {
    const last = this._lastRenderer?.deref();

    if (last?.renderer.backend === backend) {
      return last;
    }

    for (const ref of this._renderers) {
      const shared = ref.deref();

      if (shared === undefined) {
        this._renderers.delete(ref);
      } else if (shared.renderer.backend === backend) {
        return shared;
      }
    }

    let variants = renderers.get(backend);

    if (variants === undefined) {
      variants = [];
      renderers.set(backend, variants);
    }

    let shared = variants.find(
      candidate =>
        candidate.root === this.root &&
        candidate.shadowMapSize === this._shadowMapSize &&
        candidate.gpuVisibility === this._gpuVisibility &&
        candidate.gpuVisibilityThreshold === this._gpuVisibilityThreshold,
    );

    if (shared === undefined) {
      const renderer = new SpatialRenderer(backend, {
        shadowMapSize: this._shadowMapSize,
        ...(this._gpuVisibility === undefined ? {} : { gpuVisibility: this._gpuVisibility }),
        ...(this._gpuVisibilityThreshold === undefined ? {} : { gpuVisibilityThreshold: this._gpuVisibilityThreshold }),
      });
      const views = new Set<SpatialView>();
      const restored = backend instanceof WebGl2Backend ? backend.onContextRestored : (backend as WebGpuBackend).onDeviceRestored;
      const unsubscribeRestore = restored.subscribe(() => {
        for (const view of views) {
          view.requestRender();
        }
      });
      const onDestroy = (backend as { readonly _onDestroy?: Signal })._onDestroy;
      const unsubscribeDestroy = onDestroy?.subscribe(() => {
        releaseSharedRenderer(created);

        for (const view of views) {
          view._renderers.delete(created.ref);

          if (view._lastRenderer === created.ref) {
            view._lastRenderer = null;
          }
        }

        views.clear();
      });
      const created: SharedRenderer = {
        renderer,
        root: this.root,
        shadowMapSize: this._shadowMapSize,
        gpuVisibility: this._gpuVisibility,
        gpuVisibilityThreshold: this._gpuVisibilityThreshold,
        views,
        get ref() {
          return ref;
        },
        release: () => {
          unsubscribeRestore();
          unsubscribeDestroy?.();
        },
        preparationCount: -1,
      };
      const ref = new WeakRef(created);
      shared = created;
      variants.push(shared);
    }

    shared.views.add(this);
    this._renderers.add(shared.ref);

    return shared;
  }
}
