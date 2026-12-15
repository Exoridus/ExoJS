import type { MeshGeometryData } from '#math/geometry';
import { Rectangle } from '#math/Rectangle';
import { Geometry } from '#rendering/geometry/Geometry';
import type { AnyMeshMaterial } from '#rendering/material/MeshMaterial';
import type { MeshIndexArray, MeshIndexFormat } from '#rendering/mesh/indices';
import { Mesh } from '#rendering/mesh/Mesh';
import { PixelSnapMode } from '#rendering/pixelSnap';
import type { RenderPlanBuilder } from '#rendering/plan/RenderPlanBuilder';
import { inheritedScreenProjection } from '#rendering/plan/screenProjection';
import { RenderBackendType } from '#rendering/RenderBackendType';
import type { RenderTexture } from '#rendering/texture/RenderTexture';
import type { Texture } from '#rendering/texture/Texture';
import type { WebGl2Backend } from '#rendering/webgl2/WebGl2Backend';
import type { WebGpuBackend } from '#rendering/webgpu/WebGpuBackend';

import {
  graphicsBoundsUvs,
  graphicsDetailScale,
  type GraphicsGeometryBounds,
  graphicsGeometryBounds,
  type GraphicsGeometryFactory,
  graphicsPixelScale,
} from './adaptiveGraphicsGeometry';
import { type AnalyticGraphicsFill, type AnalyticGraphicsShape, createAnalyticGraphicsFill } from './analyticGraphicsFill';
import { type AnalyticGraphicsStroke, createAnalyticGraphicsStroke } from './analyticGraphicsStroke';
import { createGpuGraphicsStroke, type GpuGraphicsStroke } from './gpuGraphicsStroke';
import { type GraphicsStrokeSource, ProjectedGraphicsStroke, type StrokeProjection } from './ProjectedGraphicsStroke';

interface GraphicsMeshOptions {
  readonly texture?: Texture | RenderTexture | null | undefined;
  readonly uvs?: Float32Array | undefined;
  readonly factory?: GraphicsGeometryFactory | undefined;
  readonly bounds?: GraphicsGeometryBounds | undefined;
  readonly analytic?: AnalyticGraphicsShape | undefined;
  readonly stroke?: GraphicsStrokeSource | undefined;
}

interface GeometryVariant {
  readonly scale: number;
  readonly data: MeshGeometryData;
  readonly uvs: Float32Array | null;
  readonly geometry: Geometry;
}

const pixelTolerance = 0.25;
const maxVariants = 3;

/**
 * Graphics-owned rendering data. Public Mesh arrays retain their authored
 * topology; exposing any mutable array permanently selects that legacy data.
 * @internal
 */
export class GraphicsMesh extends Mesh {
  private _ready = false;
  private _internalEdit = false;
  private _exposed = false;
  private _factory: GraphicsGeometryFactory | undefined;
  private _uvBounds: GraphicsGeometryBounds;
  private _detailScale = 0;
  private readonly _variants: GeometryVariant[] = [];
  private _selected: GeometryVariant | null = null;
  private _analytic: AnalyticGraphicsFill | null = null;
  private _analyticActive = false;
  private _renderLocalEnvelope: Rectangle | null = null;
  private _renderEnvelope: Rectangle | null = null;
  private _renderEnvelopeTransformVersion = -1;
  private _pendingRenderFlush: (() => void) | null = null;
  private _activeRenderFlush: (() => void) | null = null;
  private _dataRevision = 0;
  private _selectionContentRevision = -1;
  private _preSelectionContentRevision = -1;
  private _strokeSource: GraphicsStrokeSource | undefined;
  private _projectedStroke: ProjectedGraphicsStroke | null = null;
  private _analyticStroke: AnalyticGraphicsStroke | null = null;
  private _analyticStrokeActive = false;
  private _gpuStroke: GpuGraphicsStroke | null | undefined;
  private _gpuStrokeActive = false;
  private _strokeActive = false;
  private _strokePrepared = false;
  private readonly _strokePhysical: StrokeProjection | undefined;
  private readonly _strokeLogical: StrokeProjection | undefined;

  public constructor(data: MeshGeometryData, options: GraphicsMeshOptions = {}) {
    super({
      vertices: data.vertices,
      indices: data.indices,
      ...(options.uvs === undefined ? {} : { uvs: options.uvs }),
      texture: options.texture ?? null,
    });
    this._factory = options.factory;
    this._uvBounds = graphicsGeometryBounds(data.vertices);
    this._analytic = options.analytic === undefined ? null : createAnalyticGraphicsFill(options.analytic);

    if (options.bounds !== undefined || this._analytic !== null) {
      this._setRenderBounds(options.bounds);
    }

    this._strokeSource = options.stroke;

    if (options.stroke !== undefined) {
      this._strokePhysical = { a: 1, b: 0, c: 0, d: 1 };
      this._strokeLogical = { a: 1, b: 0, c: 0, d: 1 };
      this._projectedStroke = new ProjectedGraphicsStroke(options.stroke, this._uvs === null ? null : this._uvBounds);
      this._setViewGeometryEnabled(true);
    }

    this._ready = true;
  }

  public override get vertices(): Float32Array {
    this._expose();

    return this._vertices;
  }

  public override get indices(): MeshIndexArray | null {
    this._expose();

    return this._indices;
  }

  public override get uvs(): Float32Array | null {
    this._expose();

    return this._uvs;
  }

  public override get colors(): Uint32Array | null {
    this._expose();

    return this._colors;
  }

  public override get vertexCount(): number {
    return this._vertices.length / 2;
  }

  public override get indexCount(): number {
    return this._indices?.length ?? this.vertexCount;
  }

  public override get _renderVertices(): Float32Array {
    if (this._gpuStrokeActive) {
      return this._gpuStroke!.vertices;
    }

    if (this._strokeActive) {
      return this._analyticStrokeActive ? this._analyticStroke!.vertices : this._projectedStroke!.selected!.data.vertices;
    }

    return this._analyticActive ? this._analytic!.vertices : (this._selected?.data.vertices ?? this._vertices);
  }

  public override get _renderIndices(): MeshIndexArray | null {
    if (this._gpuStrokeActive) {
      return this._gpuStroke!.indices;
    }

    if (this._strokeActive) {
      return this._analyticStrokeActive ? this._analyticStroke!.indices : this._projectedStroke!.selected!.data.indices;
    }

    return this._analyticActive ? this._analytic!.indices : (this._selected?.data.indices ?? this._indices);
  }

  public override get _renderUvs(): Float32Array | null {
    if (this._gpuStrokeActive) {
      return this._gpuStroke!.uvs;
    }

    if (this._strokeActive) {
      return this._analyticStrokeActive ? this._analyticStroke!.uvs : this._projectedStroke!.selected!.uvs;
    }

    return this._analyticActive ? this._analytic!.uvs : (this._selected?.uvs ?? this._uvs);
  }

  public override get _renderColors(): Uint32Array | null {
    return this._gpuStrokeActive ? this._gpuStroke!.colors : this._colors;
  }

  public override get _renderGeometry(): Geometry | null {
    if (this._exposed) {
      return null;
    }

    if (this._gpuStrokeActive) {
      return this._gpuStroke!.geometry;
    }

    if (this._strokeActive) {
      return this._analyticStrokeActive ? this._analyticStroke!.geometry : this._projectedStroke!.selected!.geometry;
    }

    if (this._analyticActive) {
      return this._analytic!.geometry;
    }

    this._selected ??= this._createVariant(0, { vertices: this._vertices, indices: this._indices as Uint16Array, points: [] });

    return this._selected.geometry;
  }

  public override get _renderMaterial(): AnyMeshMaterial | null {
    if (this._gpuStrokeActive) {
      return this._gpuStroke!.material;
    }

    if (this._strokeActive && this._analyticStrokeActive) {
      return this._analyticStroke!.material;
    }

    return this._analyticActive ? this._analytic!.material : this._material;
  }

  public override get _renderVertexCount(): number {
    return this._renderVertices.length / 2;
  }

  public override get _renderIndexCount(): number {
    return this._renderIndices?.length ?? this._renderVertexCount;
  }

  public override get _renderIndexFormat(): MeshIndexFormat {
    return this._indexFormat;
  }

  public override get _autoBatchGeometry(): boolean {
    return !this._exposed && this._material === null;
  }

  public override get _renderDataRevision(): number {
    return this._dataRevision;
  }

  /** @internal */
  public get _authoredContentRevision(): number {
    const revision = this._contentRevision;

    return revision === this._selectionContentRevision ? this._preSelectionContentRevision : revision;
  }

  public override _retainRenderData(flush: () => void): void {
    // A second backend may draw the same child. Consume the first backend's
    // queue before transferring the lease; no per-draw snapshot is needed.
    if (this._pendingRenderFlush !== null && this._pendingRenderFlush !== flush) {
      this._flushRenderData();
    }

    this._pendingRenderFlush = flush;
  }

  public override _releaseRenderData(flush: () => void): void {
    if (this._pendingRenderFlush === flush) {
      this._pendingRenderFlush = null;
    }
  }

  public override _flushRenderData(): void {
    const flush = this._pendingRenderFlush;

    if (flush === null || flush === this._activeRenderFlush) {
      return;
    }

    const previous = this._activeRenderFlush;
    this._activeRenderFlush = flush;

    try {
      // Keep the lease visible so an explicit release during a failed flush
      // remains authoritative. Otherwise a failed renderer retains its retry.
      flush();

      if (this._pendingRenderFlush === flush) {
        this._pendingRenderFlush = null;
      }
    } finally {
      this._activeRenderFlush = previous;
    }
  }

  public override _getRenderBounds(): Rectangle {
    if (this._exposed || this._renderLocalEnvelope === null) {
      return this.getBounds();
    }

    const transform = this.getGlobalTransform();

    if (this._renderEnvelope === null || this._renderBoundsDirty || this._renderEnvelopeTransformVersion !== this._globalTransformVersion) {
      this._renderEnvelope ??= new Rectangle();
      this._renderLocalEnvelope.transform(transform, this._renderEnvelope);
      this._renderEnvelopeTransformVersion = this._globalTransformVersion;
      this._renderBoundsDirty = false;
    }

    return this._renderEnvelope;
  }

  /** Replace the borrowed source's geometry, retaining its existing Mesh child. @internal */
  public setGeometry(data: MeshGeometryData, options: GraphicsMeshOptions = {}): void {
    this._vertices = data.vertices;
    this._indices = data.indices;
    this._factory = this._exposed ? undefined : options.factory;
    this._uvBounds = graphicsGeometryBounds(data.vertices);
    this._resetGeometry(options.analytic);
    this._internalEdit = true;

    try {
      this.recomputeLocalBounds();

      this._setRenderBounds(options.bounds);
    } finally {
      this._internalEdit = false;
    }

    this.invalidateContent();
  }

  /** Preserve the live rectangle's public vertex-array identity. @internal */
  public updateRectangle(x: number, y: number, width: number, height: number): void {
    const vertices = this._vertices;
    vertices[0] = x;
    vertices[1] = y;
    vertices[2] = x + width;
    vertices[3] = y;
    vertices[4] = x;
    vertices[5] = y + height;
    vertices[6] = x + width;
    vertices[7] = y + height;
    this._factory = undefined;
    this._resetGeometry();
    this._internalEdit = true;

    try {
      this.recomputeLocalBounds();
      this._setRenderBounds();
    } finally {
      this._internalEdit = false;
    }

    this.invalidateContent();
  }

  /** @internal */
  public override _prepareViewGeometry(builder: RenderPlanBuilder): void {
    if (!this.destroyed && this.visible && !this._exposed && this._strokeSource !== undefined) {
      this._updateStroke(builder);
    }
  }

  private _updateStroke(builder: RenderPlanBuilder): void {
    const world = this.getWorldTransform();
    const physical = this._strokePhysical!;
    const logical = this._strokeLogical!;
    const capture = builder._isOffscreenCapture;
    const view = builder.view;
    const target = builder.backend.renderTarget;
    const resolution = capture || target.root ? builder._targetResolution : 1;
    const nativeBackend =
      builder.backend.backendType === RenderBackendType.WebGl2 || builder.backend.backendType === RenderBackendType.WebGpu;
    let matchingRaster = !target.root && Number.isInteger(target.width) && Number.isInteger(target.height);

    if (capture) {
      physical.a = world.a * resolution;
      physical.b = world.b * resolution;
      physical.c = world.c * resolution;
      physical.d = world.d * resolution;
    } else {
      const width = Math.round(Math.round(target.width * view.viewport.width) * resolution) / 2;
      const height = Math.round(Math.round(target.height * view.viewport.height) * resolution) / 2;
      const projection = view.getTransform();
      physical.a = (projection.a * world.a + projection.b * world.c) * width;
      physical.b = (projection.a * world.b + projection.b * world.d) * width;
      physical.c = (projection.c * world.a + projection.d * world.c) * height;
      physical.d = (projection.c * world.b + projection.d * world.d) * height;

      if (target.root && nativeBackend) {
        // Backing-store axes can round independently, including fractional DPR.
        // Read the native canvas without forcing a render-target binding/flush.
        const canvas = (builder.backend as WebGl2Backend | WebGpuBackend).context?.canvas;
        matchingRaster = canvas?.width === width * 2 && canvas.height === height * 2;
      }
    }

    const screenProjection = builder._screenProjection;

    if (screenProjection !== undefined) {
      logical.a = screenProjection.a * world.a + screenProjection.b * world.c;
      logical.b = screenProjection.a * world.b + screenProjection.b * world.d;
      logical.c = screenProjection.c * world.a + screenProjection.d * world.c;
      logical.d = screenProjection.c * world.b + screenProjection.d * world.d;
      this._strokePrepared = true;
    } else if (!capture || !this._strokePrepared) {
      logical.a = physical.a / resolution;
      logical.b = physical.b / resolution;
      logical.c = physical.c / resolution;
      logical.d = physical.d / resolution;
      this._strokePrepared = true;
    }

    // Queued commands lease these arrays. Flush before selecting another view's
    // geometry, even when both targets belong to the same backend.
    this._flushRenderData();
    const previous = this._strokeActive;
    const previousAnalytic = this._analyticStrokeActive;
    const previousGpu = this._gpuStrokeActive;
    const previousBoundsVersion = this._gpuStroke?.boundsVersion;
    const previousMaterial = this._renderMaterial;
    const previousGeometry = this._activeStrokeGeometry();
    const previousVersion = previousGeometry?.version;
    const source = this._strokeSource!;
    this._strokeActive = this._material === null;
    const canUseGpuStroke =
      this._strokeActive &&
      nativeBackend &&
      matchingRaster &&
      !capture &&
      inheritedScreenProjection(builder.backend) === undefined &&
      // Partial viewports round differently in the native backends. Preserve
      // the established CPU metric until both report one shared raster extent.
      view.viewport.width === 1 &&
      view.viewport.height === 1 &&
      this.texture === null &&
      this.pixelSnapMode === PixelSnapMode.None &&
      // WebGL2 batches its default CPU material at arbitrary alpha, while
      // native custom materials require lossless RGBA8 transform-slot tint.
      (builder.backend.backendType !== RenderBackendType.WebGl2 ||
        (!source.closed && source.points.length === 4) ||
        Math.round(this.getRenderTint().a * 255) / 255 === this.getRenderTint().a);

    // Keep an unattempted source distinct from a factory that declined it.
    // Captures or incompatible tint must not allocate unused GPU geometry.
    if (canUseGpuStroke && this._gpuStroke === undefined) {
      this._gpuStroke = createGpuGraphicsStroke(source);
    }

    this._gpuStrokeActive = canUseGpuStroke && (this._gpuStroke?.update(physical, logical, resolution) ?? false);

    if (
      !this._gpuStrokeActive &&
      this._analyticStroke === null &&
      !source.closed &&
      source.points.length === 4 &&
      source.flatten === undefined &&
      this.texture === null
    ) {
      this._analyticStroke = createAnalyticGraphicsStroke(source.points, source.width, source.options);
    }

    this._analyticStrokeActive =
      this._strokeActive &&
      !this._gpuStrokeActive &&
      this.texture === null &&
      this.pixelSnapMode === PixelSnapMode.None &&
      (this._analyticStroke?.update(physical, logical) ?? false);
    let changed = false;

    if (this._strokeActive && !this._gpuStrokeActive && !this._analyticStrokeActive) {
      // A capture preserves the enclosing logical width metric; only curve
      // detail follows its own physical raster density.
      changed = this._projectedStroke!.update(physical, logical);
    }

    const geometry = this._activeStrokeGeometry();
    const gpuBoundsChanged = this._gpuStrokeActive && this._gpuStroke!.boundsVersion !== previousBoundsVersion;

    if (
      changed ||
      previous !== this._strokeActive ||
      previousAnalytic !== this._analyticStrokeActive ||
      previousGpu !== this._gpuStrokeActive ||
      previousMaterial !== this._renderMaterial ||
      previousGeometry !== geometry ||
      previousVersion !== geometry?.version
    ) {
      let bounds = this._projectedStroke?.selected?.bounds;

      if (this._gpuStrokeActive) {
        bounds = this._gpuStroke!.bounds;
      } else if (this._analyticStrokeActive) {
        bounds = this._analyticStroke!.bounds;
      }

      this._setRenderBounds(bounds);
      this.invalidateContent();
      this.invalidateCache();
    } else if (gpuBoundsChanged) {
      // Shader extrusion changes visibility/capture bounds, not immutable buffers.
      this._setRenderBounds(this._gpuStroke!.bounds);
      this.invalidateCache();
    }
  }

  private _activeStrokeGeometry(): Geometry | undefined {
    if (this._gpuStrokeActive) {
      return this._gpuStroke!.geometry;
    }

    return this._analyticStrokeActive ? this._analyticStroke?.geometry : this._projectedStroke?.selected?.geometry;
  }

  protected override _collectContent(builder: RenderPlanBuilder): void {
    if (!this._exposed && this._strokeSource !== undefined) {
      this._updateStroke(builder);
      super._collectContent(builder);

      return;
    }

    if (!this._exposed && (this._factory !== undefined || this._analytic !== null)) {
      this._flushRenderData();
      // A render-plan capture must revisit this producer when the camera or
      // target changes, while the geometry itself is keyed only on scale.
      const view = builder.view;
      const world = this.getWorldTransform();
      let a: number;
      let b: number;
      let c: number;
      let d: number;

      if (builder._isOffscreenCapture) {
        const resolution = builder._targetResolution;
        a = world.a * resolution;
        b = world.b * resolution;
        c = world.c * resolution;
        d = world.d * resolution;
      } else {
        const target = builder.backend.renderTarget;
        const resolution = target.root ? builder._targetResolution : 1;
        const width = Math.round(Math.round(target.width * view.viewport.width) * resolution) / 2;
        const height = Math.round(Math.round(target.height * view.viewport.height) * resolution) / 2;
        const projection = view.getTransform();
        a = (projection.a * world.a + projection.b * world.c) * width;
        b = (projection.a * world.b + projection.b * world.d) * width;
        c = (projection.c * world.a + projection.d * world.c) * height;
        d = (projection.c * world.b + projection.d * world.d) * height;
      }

      const previousAnalytic = this._analyticActive;
      const previousVersion = this._analytic?.geometry.version;
      this._analyticActive =
        this.texture === null &&
        this._material === null &&
        this.pixelSnapMode === PixelSnapMode.None &&
        (this._analytic?.update(a, b, c, d) ?? false);

      let updated = false;

      if (this._analyticActive) {
        updated = !previousAnalytic || previousVersion !== this._analytic!.geometry.version;
      } else if (this._factory !== undefined) {
        const scale = graphicsDetailScale(graphicsPixelScale(a, b, c, d), this._detailScale);

        if (scale !== this._detailScale || this._selected === null) {
          this._detailScale = scale;
          this._selected =
            this._variants.find(variant => variant.scale === scale) ?? this._createVariant(scale, this._factory(pixelTolerance / scale));
          updated = true;
        }
      }

      const changedRepresentation = previousAnalytic !== this._analyticActive;

      if (updated || changedRepresentation) {
        // Capture revisions must not disqualify an authored fill from resizing.
        this._preSelectionContentRevision = this._authoredContentRevision;

        if (updated) {
          this.invalidateContent();
        }

        if (changedRepresentation) {
          this.invalidateCache();
        }

        this._selectionContentRevision = this._contentRevision;
      }
    }

    super._collectContent(builder);
  }

  public override destroy(): void {
    if (this.destroyed) {
      return;
    }

    this._flushRenderData();
    this._resetGeometry();
    this._factory = undefined;
    this._renderLocalEnvelope?.destroy();
    this._renderEnvelope?.destroy();
    this._renderLocalEnvelope = null;
    this._renderEnvelope = null;
    super.destroy();
  }

  private _expose(): void {
    if (!this._ready || this._internalEdit || this._exposed) {
      return;
    }

    this._exposed = true;
    // Keep edits made after enqueue visible until the caller's normal flush.
    // Pending draw records observe the revision before choosing buffers/shaders.
    this._resetGeometry();
    this._factory = undefined;
    this._invalidateBoundsCascade();
    this.invalidateContent();
  }

  private _createVariant(scale: number, data: MeshGeometryData | null): GeometryVariant {
    data ??= { vertices: new Float32Array(), indices: new Uint16Array(), points: [] };
    const uvs = this._uvs === null || scale === 0 ? this._uvs : graphicsBoundsUvs(data.vertices, this._uvBounds);
    const stride = uvs === null ? 8 : 16;
    const vertexData = uvs === null ? data.vertices : new Float32Array(data.vertices.length * 2);

    if (uvs !== null) {
      for (let index = 0; index < data.vertices.length; index += 2) {
        vertexData[index * 2] = data.vertices[index]!;
        vertexData[index * 2 + 1] = data.vertices[index + 1]!;
        vertexData[index * 2 + 2] = uvs[index]!;
        vertexData[index * 2 + 3] = uvs[index + 1]!;
      }
    }

    const geometry = new Geometry({
      vertexData,
      indices: data.indices,
      stride,
      attributes:
        uvs === null
          ? [{ name: 'a_position', size: 2, type: 'f32', offset: 0, normalized: false }]
          : [
              { name: 'a_position', size: 2, type: 'f32', offset: 0, normalized: false },
              { name: 'a_texcoord', size: 2, type: 'f32', offset: 8, normalized: false },
            ],
    });
    const variant = { scale, data, uvs, geometry };

    if (this._variants.length >= maxVariants) {
      this._variants.shift()!.geometry.destroy();
    }

    this._variants.push(variant);

    return variant;
  }

  private _resetGeometry(analytic?: AnalyticGraphicsShape): void {
    this._dataRevision++;
    this._setViewGeometryEnabled(false);
    this._strokeSource = undefined;
    this._projectedStroke?.destroy();
    this._projectedStroke = null;
    this._analyticStroke?.destroy();
    this._analyticStroke = null;
    this._gpuStroke?.destroy();
    this._gpuStroke = null;
    this._strokeActive = false;
    this._analyticStrokeActive = false;
    this._gpuStrokeActive = false;
    this._strokePrepared = false;

    for (const variant of this._variants) {
      variant.geometry.destroy();
    }

    this._variants.length = 0;
    this._selected = null;
    this._detailScale = 0;
    this._analytic?.destroy();
    this._analytic = !this._exposed && analytic !== undefined ? createAnalyticGraphicsFill(analytic) : null;
    this._analyticActive = false;
    this.invalidateCache();
  }

  private _setRenderBounds(bounds?: GraphicsGeometryBounds): void {
    const analytic = this._analytic?.bounds;

    if ((bounds === undefined && analytic === undefined) || this._exposed) {
      this._renderLocalEnvelope?.destroy();
      this._renderLocalEnvelope = null;
    } else {
      const authored = this.getLocalBounds();
      const left = Math.min(authored.left, bounds?.x ?? Infinity, analytic?.x ?? Infinity);
      const top = Math.min(authored.top, bounds?.y ?? Infinity, analytic?.y ?? Infinity);
      const right = Math.max(
        authored.right,
        bounds === undefined ? -Infinity : bounds.x + bounds.width,
        analytic === undefined ? -Infinity : analytic.x + analytic.width,
      );
      const bottom = Math.max(
        authored.bottom,
        bounds === undefined ? -Infinity : bounds.y + bounds.height,
        analytic === undefined ? -Infinity : analytic.y + analytic.height,
      );
      this._renderLocalEnvelope ??= new Rectangle();
      this._renderLocalEnvelope.set(left, top, right - left, bottom - top);
    }

    this._invalidateBoundsCascade();
  }
}
