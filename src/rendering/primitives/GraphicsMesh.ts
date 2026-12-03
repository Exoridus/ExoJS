import type { MeshGeometryData } from '#math/geometry';
import { Rectangle } from '#math/Rectangle';
import { Geometry } from '#rendering/geometry/Geometry';
import type { AnyMeshMaterial } from '#rendering/material/MeshMaterial';
import type { MeshIndexArray, MeshIndexFormat } from '#rendering/mesh/indices';
import { Mesh } from '#rendering/mesh/Mesh';
import { PixelSnapMode } from '#rendering/pixelSnap';
import type { RenderPlanBuilder } from '#rendering/plan/RenderPlanBuilder';
import type { RenderTexture } from '#rendering/texture/RenderTexture';
import type { Texture } from '#rendering/texture/Texture';

import {
  graphicsBoundsUvs,
  graphicsDetailScale,
  type GraphicsGeometryBounds,
  graphicsGeometryBounds,
  type GraphicsGeometryFactory,
  graphicsPixelScale,
} from './adaptiveGraphicsGeometry';
import { type AnalyticGraphicsFill, type AnalyticGraphicsShape, createAnalyticGraphicsFill } from './analyticGraphicsFill';

interface GraphicsMeshOptions {
  readonly texture?: Texture | RenderTexture | null | undefined;
  readonly uvs?: Float32Array | undefined;
  readonly factory?: GraphicsGeometryFactory | undefined;
  readonly bounds?: GraphicsGeometryBounds | undefined;
  readonly analytic?: AnalyticGraphicsShape | undefined;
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
    return this._analyticActive ? this._analytic!.vertices : (this._selected?.data.vertices ?? this._vertices);
  }

  public override get _renderIndices(): MeshIndexArray | null {
    return this._analyticActive ? this._analytic!.indices : (this._selected?.data.indices ?? this._indices);
  }

  public override get _renderUvs(): Float32Array | null {
    return this._analyticActive ? this._analytic!.uvs : (this._selected?.uvs ?? this._uvs);
  }

  public override get _renderColors(): Uint32Array | null {
    return this._colors;
  }

  public override get _renderGeometry(): Geometry | null {
    if (this._exposed) {
      return null;
    }

    if (this._analyticActive) {
      return this._analytic!.geometry;
    }

    this._selected ??= this._createVariant(0, { vertices: this._vertices, indices: this._indices as Uint16Array, points: [] });

    return this._selected.geometry;
  }

  public override get _renderMaterial(): AnyMeshMaterial | null {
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
    this._resetGeometry();
    this._internalEdit = true;

    try {
      this.recomputeLocalBounds();
    } finally {
      this._internalEdit = false;
    }

    this.invalidateContent();
  }

  protected override _collectContent(builder: RenderPlanBuilder): void {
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

      if (this._analyticActive) {
        if (!previousAnalytic || previousVersion !== this._analytic!.geometry.version) {
          this.invalidateContent();
        }
      } else if (this._factory !== undefined) {
        const scale = graphicsDetailScale(graphicsPixelScale(a, b, c, d), this._detailScale);

        if (scale !== this._detailScale || this._selected === null) {
          this._detailScale = scale;
          this._selected =
            this._variants.find(variant => variant.scale === scale) ?? this._createVariant(scale, this._factory(pixelTolerance / scale));
          this.invalidateContent();
        }
      }

      if (previousAnalytic !== this._analyticActive) {
        this.invalidateCache();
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
