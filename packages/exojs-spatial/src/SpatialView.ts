import {
  Color,
  type ColorTextureFormat,
  type RenderingContext,
  RenderPass,
  type RenderPassOptions,
  RenderTexture,
  type Signal,
  Sprite,
  TextureFormat,
} from '@codexo/exojs';
import { type RenderBackend, WebGl2Backend, WebGpuBackend } from '@codexo/exojs/renderer-sdk';

import { Ray3 } from '#math/Ray3';
import { type Vector3, type Vector3Like } from '#math/Vector3';
import { writeSpatialPixelViewport } from '#rendering/spatialViewport';
import type { SpatialVisibilityProvider } from '#rendering/spatialVisibility';
import { SpatialPreparation, type SpatialPreparationMetrics } from '#scene/SpatialPreparation';

import { Camera3D } from './Camera3D';
import { Node3D } from './Node3D';
import { SpatialEnvironment } from './SpatialEnvironment';
import { type SpatialPickOptions, type SpatialPickResult, SpatialRaycaster } from './SpatialRaycaster';
import { type SpatialFrameMetrics, SpatialRenderer } from './SpatialRenderer';
import type { SpatialRenderView } from './spatialTypes';

export interface SpatialViewOptions extends RenderPassOptions {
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
  /** Optional GPU visibility provider from @codexo/exojs/spatial/gpu. WebGL2 keeps CPU execution. */
  readonly gpuVisibility?: SpatialVisibilityProvider;
  /** Minimum active population for automatic GPU visibility. Defaults to 4096. */
  readonly gpuVisibilityThreshold?: number;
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
  releaseDestroy: () => void;
  references: number;
  preparationCount: number;
  destroyed: boolean;
}
interface ViewRenderer {
  readonly shared: SharedRenderer;
  readonly releaseRestore: () => void;
  readonly backendRef: WeakRef<RenderBackend>;
}
const renderers = new WeakMap<RenderBackend, SharedRenderer[]>();

const detachSharedRendererFromRegistry = (backend: RenderBackend, shared: SharedRenderer): void => {
  const variants = renderers.get(backend);

  if (variants !== undefined) {
    const index = variants.indexOf(shared);

    if (index !== -1) {
      variants.splice(index, 1);
    }

    if (variants.length === 0) {
      renderers.delete(backend);
    }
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

  private readonly _prepared: SpatialPreparation;
  private readonly _ownsTarget: boolean;
  private readonly _ownsCamera: boolean;
  private readonly _autoSize: boolean;
  private readonly _shadowMapSize: number;
  private readonly _gpuVisibility: SpatialVisibilityProvider | undefined;
  private readonly _gpuVisibilityThreshold: number | undefined;
  private readonly _renderers = new WeakMap<RenderBackend, ViewRenderer>();
  private readonly _attachedBackends = new Set<WeakRef<RenderBackend>>();
  private readonly _ray = new Ray3();
  private readonly _raycaster = new SpatialRaycaster();
  private readonly _pixelViewport = { x: 0, y: 0, width: 1, height: 1 };
  private _request = 1;
  private _snapshotRequest = -1;
  private _snapshotContent = -1;
  private _snapshotCamera = -1;
  private readonly _surface = new Float64Array(14);
  private readonly _snapshotSurface = new Float64Array(14);
  private _lastBackend: WeakRef<RenderBackend> | null = null;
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
    this._shadowMapSize = options.shadowMapSize ?? 1024;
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

    const lastBackend = this._lastBackend?.deref() ?? null;

    if (
      this.onDemand &&
      lastBackend === context.backend &&
      this._snapshotRequest === this._request &&
      this._snapshotContent === content &&
      this._snapshotCamera === cameraVersion &&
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
    renderer.renderView(this, this.texture, this._prepared.layers, this.environment);

    if (this._lastMetrics === null) {
      this._lastMetrics = { ...renderer.metrics };
    } else {
      Object.assign(this._lastMetrics, renderer.metrics);
    }

    if (lastBackend !== context.backend) {
      this._lastBackend = new WeakRef(context.backend);
    }

    this._snapshotRequest = this._request;
    this._snapshotContent = content;
    this._snapshotCamera = cameraVersion;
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

    for (const ref of [...this._attachedBackends]) {
      const backend = ref.deref();

      if (backend === undefined) {
        continue;
      }

      const entry = this._renderers.get(backend);

      if (entry === undefined) {
        continue;
      }

      this._renderers.delete(backend);
      entry.releaseRestore();
      entry.shared.views.delete(this);

      if (!entry.shared.destroyed) {
        entry.shared.references--;

        if (entry.shared.references === 0) {
          entry.shared.destroyed = true;
          entry.shared.releaseDestroy();
          entry.shared.releaseDestroy = (): void => undefined;
          detachSharedRendererFromRegistry(backend, entry.shared);

          try {
            entry.shared.renderer.destroy();
          } catch (error) {
            errors.push(error);
          }
        }
      }
    }

    this._attachedBackends.clear();
    this._lastBackend = null;

    try {
      this._prepared.release();
    } catch (error) {
      errors.push(error);
    }

    if (this._ownsCamera) {
      try {
        this.camera.destroy();
      } catch (error) {
        errors.push(error);
      }
    }

    try {
      this.display.destroy();
    } catch (error) {
      errors.push(error);
    }

    if (this._ownsTarget) {
      try {
        this.texture.destroy();
      } catch (error) {
        errors.push(error);
      }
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

  /** @internal Detach this view from a backend that has been destroyed. */
  public _detachDestroyedBackend(backend: RenderBackend): void {
    const entry = this._renderers.get(backend);

    if (entry !== undefined) {
      this._renderers.delete(backend);
      this._attachedBackends.delete(entry.backendRef);
      entry.releaseRestore();
    }

    if (this._lastBackend?.deref() === backend) {
      this._lastBackend = null;
      this._snapshotRequest = -1;
    }
  }

  private _pruneDeadBackends(): void {
    for (const ref of this._attachedBackends) {
      if (ref.deref() === undefined) {
        this._attachedBackends.delete(ref);
      }
    }
  }

  private _renderer(backend: RenderBackend): SharedRenderer {
    let entry = this._renderers.get(backend);

    if (entry !== undefined) {
      return entry.shared;
    }

    this._pruneDeadBackends();

    let variants = renderers.get(backend);

    if (variants === undefined) {
      variants = [];
      renderers.set(backend, variants);
    }

    let shared = variants.find(
      candidate =>
        !candidate.destroyed &&
        candidate.root === this.root &&
        candidate.shadowMapSize === this._shadowMapSize &&
        candidate.gpuVisibility === this._gpuVisibility &&
        candidate.gpuVisibilityThreshold === this._gpuVisibilityThreshold,
    );

    if (shared === undefined) {
      const created: SharedRenderer = {
        root: this.root,
        renderer: new SpatialRenderer(backend, {
          shadowMapSize: this._shadowMapSize,
          ...(this._gpuVisibility === undefined ? {} : { gpuVisibility: this._gpuVisibility }),
          ...(this._gpuVisibilityThreshold === undefined ? {} : { gpuVisibilityThreshold: this._gpuVisibilityThreshold }),
        }),
        shadowMapSize: this._shadowMapSize,
        gpuVisibility: this._gpuVisibility,
        gpuVisibilityThreshold: this._gpuVisibilityThreshold,
        views: new Set(),
        releaseDestroy: (): void => undefined,
        references: 0,
        preparationCount: -1,
        destroyed: false,
      };

      const onBackendDestroy = (): void => {
        if (created.destroyed) {
          return;
        }

        created.destroyed = true;
        created.releaseDestroy();
        created.releaseDestroy = (): void => undefined;
        detachSharedRendererFromRegistry(backend, created);

        for (const view of [...created.views]) {
          view._detachDestroyedBackend(backend);
        }

        created.views.clear();
        created.references = 0;
        created.renderer.destroy();
      };

      const onDestroy = (backend as { readonly _onDestroy?: Signal })._onDestroy;

      if (onDestroy !== undefined) {
        created.releaseDestroy = onDestroy.subscribe(onBackendDestroy);
      }

      shared = created;
      variants.push(shared);
    }

    shared.references++;
    shared.views.add(this);
    const onRestore = (): void => this.requestRender();
    let releaseRestore = (): void => undefined;

    if (backend instanceof WebGl2Backend) {
      releaseRestore = backend.onContextRestored.subscribe(onRestore);
    } else if (backend instanceof WebGpuBackend) {
      releaseRestore = backend.onDeviceRestored.subscribe(onRestore);
    }

    const backendRef = new WeakRef(backend);
    entry = { shared, releaseRestore, backendRef };
    this._renderers.set(backend, entry);
    this._attachedBackends.add(backendRef);

    return shared;
  }
}
