import { logger } from '@codexo/exojs';
import { Frustum } from '@codexo/exojs/math';
import { type ClipDepthMode, Matrix4 } from '@codexo/exojs/math';
import { Vector3 } from '@codexo/exojs/math';
import { type RenderBackend, WebGl2Backend, WebGpuBackend } from '@codexo/exojs/renderer-sdk';
import { DepthTexture, type RenderTexture, TextureFormat } from '@codexo/exojs/rendering';

import { SpatialLightAssignment } from '#rendering/lightAssignment/SpatialLightAssignment';
import { sortDepthIndices } from '#rendering/sortDepthIndices';
import {
  PreparedLayer,
  sceneUniformFloats,
  type SpatialDrawRun,
  type SpatialFrame,
  type SpatialFrameMetrics,
} from '#rendering/spatialRendering';
import { SpatialShadowCache } from '#rendering/SpatialShadowCache';
import { writeSpatialPixelViewport } from '#rendering/spatialViewport';
import type { SpatialVisibilityProvider } from '#rendering/spatialVisibility';
import { WebGl2SpatialRenderer } from '#rendering/WebGl2SpatialRenderer';
import { WebGpuSpatialRenderer } from '#rendering/WebGpuSpatialRenderer';

import type { Camera3D } from './Camera3D';
import type { InstancedMesh3D } from './InstancedMesh3D';
import type { SpatialOcclusion } from './rendering/SpatialOcclusion';
import type { SpatialEnvironment } from './SpatialEnvironment';
import { spatialCaptureShader, type SpatialIlluminationCapture } from './SpatialIllumination';
import type { SpatialRenderNode3D } from './SpatialRenderNode3D';
import type { SpatialRenderView, SpatialTextureBindingSet } from './spatialTypes';

export type { SpatialFrameMetrics } from '#rendering/spatialRendering';

const emptyProcedural: readonly SpatialRenderNode3D[] = [];

// Initialization and reset share every per-frame counter. Resource gauges survive frame boundaries.
const frameCounters: Omit<SpatialFrameMetrics, 'gpuMemoryBytes' | 'cachedShaders' | 'cachedPipelines'> = {
  drawCalls: 0,
  clearDrawCalls: 0,
  sceneColorPasses: 0,
  sceneColorWithoutDepth: 0,
  geometryUploadedBytes: 0,
  weightedExecution: 'disabled',
  shadowDrawCalls: 0,
  illuminationCaptureDrawCalls: 0,
  opaqueDrawCalls: 0,
  transparentDrawCalls: 0,
  wboitCompositeDraws: 0,
  visibleInstances: 0,
  culledInstances: 0,
  sortedInstances: 0,
  instanceUploadedBytes: 0,
  orderUploadedBytes: 0,
  uniformUploadedBytes: 0,
  textureUploadedBytes: 0,
  proceduralUploadedBytes: 0,
  totalUploadedBytes: 0,
  dirtyUploadRanges: 0,
  visibilityCacheHits: 0,
  shadowCacheHits: 0,
  gpuVisibilityDispatches: 0,
  gpuVisibilityInstances: 0,
  gpuIndirectDrawCalls: 0,
  gpuVisibilityUploadedBytes: 0,
  visibilityCounts: 'cpu',
  transparencyFallback: 'none',
  lightAssignmentOverflow: 0,
  lightAssignmentOverflowClusters: 0,
  assignedLights: 0,
  clusterLightPairs: 0,
  maxLightsPerCluster: 0,
  occupiedClusters: 0,
  lightAssignmentCpuMs: 0,
  lightAssignmentUploadedBytes: 0,
  lightAssignmentListViews: 0,
};

/** Native spatial execution on an existing ExoJS backend. Owns GPU copies, borrowing scenes and texture resources. */
export class SpatialRenderer {
  public readonly backend: WebGl2Backend | WebGpuBackend;
  public readonly depthMode: ClipDepthMode;
  public readonly metrics: SpatialFrameMetrics = { ...frameCounters, gpuMemoryBytes: 0, cachedShaders: 0, cachedPipelines: 0 };

  private readonly _layers = new Map<InstancedMesh3D, PreparedLayer>();
  private readonly _active: PreparedLayer[] = [];
  readonly #transmission: SpatialDrawRun[] = [];
  #sceneColor: SpatialFrame['sceneColor'] = null;
  private readonly _opaque: SpatialDrawRun[] = [];
  private readonly _transparent: SpatialDrawRun[] = [];
  private readonly _wboit: SpatialDrawRun[] = [];
  private readonly _shadow: SpatialDrawRun[] = [];
  readonly #runPool: SpatialDrawRun[] = [];
  #runCount = 0;
  #sortCount = 0;
  #sortLayers = new Uint32Array(0);
  #sortOffsets = new Uint32Array(0);
  #sortDepth = new Float64Array(0);
  #sortOrder = new Uint32Array(0);
  #sortScratch = new Uint32Array(0);
  private readonly _uniforms = new Float32Array(sceneUniformFloats);
  private readonly _clear = new Float32Array(4);
  private readonly _viewport = { x: 0, y: 0, width: 0, height: 0 };
  private readonly _lightView = new Matrix4();
  private readonly _lightProjection = new Matrix4();
  private readonly _lightViewProjection = new Matrix4();
  private readonly _lightFrustum = new Frustum();
  private readonly _sunDirection = new Vector3();
  private readonly _lightEye = new Vector3();
  private readonly _lightUp = new Vector3();
  private readonly _gl: WebGl2SpatialRenderer | null;
  private readonly _gpu: WebGpuSpatialRenderer | null;
  private readonly _releases: Array<() => void> = [];
  private readonly _shadowMapSize: number;
  private readonly _shadowCache = new SpatialShadowCache();
  #lights = new SpatialLightAssignment();
  readonly #assignments = new Map<new () => SpatialLightAssignment, SpatialLightAssignment>([[SpatialLightAssignment, this.#lights]]);
  #overflowPreviousFrame = false;
  #overflowReported = false;
  private _destroyed = false;
  private _lost = false;

  public constructor(
    backend: RenderBackend,
    options: {
      shadowMapSize?: number;
      webglWboit?: 'auto' | 'two-pass';
      gpuVisibility?: SpatialVisibilityProvider;
      gpuVisibilityThreshold?: number;
    } = {},
  ) {
    if (!(backend instanceof WebGl2Backend || backend instanceof WebGpuBackend)) {
      throw new TypeError('SpatialRenderer requires an ExoJS native backend.');
    }

    if (backend._isDestroyed) {
      throw new Error('SpatialRenderer requires a live backend.');
    }

    this.backend = backend;
    this._shadowMapSize = options.shadowMapSize ?? 1024;

    if (!Number.isInteger(this._shadowMapSize) || this._shadowMapSize < 1 || this._shadowMapSize > backend.maxTextureSize) {
      throw new RangeError('Spatial shadow map size exceeds the device limit.');
    }

    if (backend instanceof WebGl2Backend) {
      this.depthMode = 'webgl2';
      this._gpu = null;
      this._gl = new WebGl2SpatialRenderer(backend, this.metrics, options.webglWboit === 'two-pass');
    } else {
      this.depthMode = 'webgpu';
      this._gl = null;
      this._gpu = new WebGpuSpatialRenderer(backend, this.metrics, options);
    }

    const lost = backend instanceof WebGl2Backend ? backend.onContextLost : backend.onDeviceLost;
    const restored = backend instanceof WebGl2Backend ? backend.onContextRestored : backend.onDeviceRestored;
    this._releases.push(
      lost.subscribe(() => this._lose()),
      restored.subscribe(() => {
        this._lost = false;
      }),
    );

    this._releases.push(backend._onDestroy.subscribe(() => this.destroy()));
  }

  public get destroyed(): boolean {
    return this._destroyed;
  }

  /** Reset counters once before one or more views; retained memory and shader-cache gauges are unchanged. */
  public resetFrameMetrics(): void {
    const m = this.metrics;
    this.#overflowPreviousFrame = m.lightAssignmentOverflow > 0;
    this.#overflowReported = false;
    Object.assign(m, frameCounters);
  }

  /** Object-sorted transparency spans all layers. Intersecting surfaces require approximate WBOIT or authored separation. */
  public renderView(
    view: SpatialRenderView,
    target: RenderTexture,
    layers: readonly InstancedMesh3D[],
    environment: SpatialEnvironment,
    textures?: SpatialTextureBindingSet,
    options: { clear?: SpatialRenderView['clear']; shadowPass?: boolean; procedural?: readonly SpatialRenderNode3D[] } = {},
  ): void {
    if (this._destroyed) {
      throw new Error('SpatialRenderer has been destroyed.');
    }

    if (
      this._lost ||
      (this.backend instanceof WebGpuBackend && this.backend.deviceLost) ||
      (this.backend instanceof WebGl2Backend && this.backend.context.isContextLost())
    ) {
      return;
    }

    this._configureViewport(view, target);
    environment.validate();
    view.camera.sync(this.depthMode, this._viewport.width / this._viewport.height);
    this.#sceneColor = null;
    this.#transmission.length =
      this._active.length =
      this._opaque.length =
      this._transparent.length =
      this._wboit.length =
      this._shadow.length =
        0;
    this.#runCount = this.#sortCount = 0;

    const procedural = options.procedural ?? emptyProcedural;
    const proceduralWeighted = procedural.some(node => node.transparency === 'weighted');
    const weighted = this.#resolveTransparency(layers, target, proceduralWeighted);
    this.#prepareProcedural(procedural, proceduralWeighted, weighted);

    const shadows = options.shadowPass ?? environment.shadowEnabled;

    this._updateLight(environment);

    if (shadows) {
      this._lightFrustum.setFromProjectionMatrix(this._lightViewProjection, this.depthMode);
    }

    const occlusion = this._prepareOcclusion(view, layers);
    this._prepareLayers(layers, textures, target, view.camera, shadows, weighted, occlusion);
    const hasShadow = this._shadow.length > 0;
    const renderShadow = hasShadow && this._shadowCache.prepare(this._active, this._lightViewProjection, view.camera, this._shadowMapSize);

    if (hasShadow && !renderShadow) {
      this.metrics.shadowCacheHits++;
    }

    this.#sortTransparent();
    this.metrics.sortedInstances += this.#sortCount;
    this._packUniforms(view.camera, environment, target, this._shadow.length > 0);
    this.#assignLights(view, environment);
    const clear = options.clear !== undefined ? options.clear : view.clear;

    if (clear !== null) {
      clear.writeLinear(this._clear);
      this._clear[0] = this._clear[0]! * this._clear[3]!;
      this._clear[1] = this._clear[1]! * this._clear[3]!;
      this._clear[2] = this._clear[2]! * this._clear[3]!;
    }

    const illumination = this.#prepareIllumination(view, target, environment, clear);

    // This is a submission boundary, never a readback or a wait for GPU completion.
    this.backend.flushPending();
    const frame: SpatialFrame = {
      view,
      target,
      illumination,
      layers: this._active,
      procedural,
      proceduralWeighted,
      environment,
      opaque: this._opaque,
      transmission: this.#transmission,
      sceneColor: this.#sceneColor,
      transparent: this._transparent,
      wboit: this._wboit,
      shadow: this._shadow,
      uniforms: this._uniforms,
      clear: clear === null ? null : this._clear,
      viewport: this._viewport,
      shadowMapSize: this._shadowMapSize,
      occlusion,
      mainFrustum: view.camera.frustum,
      shadowFrustum: this._lightFrustum,
      renderShadow,
      lights: this.#lights,
    };

    if (this._gl !== null) {
      this._gl.render(frame);
    } else {
      this._gpu!.render(frame);
    }

    if (hasShadow) {
      this._shadowCache.commit();
    }

    this.metrics.totalUploadedBytes =
      this.metrics.geometryUploadedBytes +
      this.metrics.instanceUploadedBytes +
      this.metrics.orderUploadedBytes +
      this.metrics.uniformUploadedBytes +
      this.metrics.textureUploadedBytes +
      this.metrics.gpuVisibilityUploadedBytes +
      this.metrics.proceduralUploadedBytes;
  }

  /** Shadow, capture, transparent and weighted passes of one view share its assignment. */
  #assignLights(view: SpatialRenderView, environment: SpatialEnvironment): void {
    const started = performance.now();
    const kind = environment._lightAssignment ?? SpatialLightAssignment;

    if (this.#lights.constructor !== kind) {
      let next = this.#assignments.get(kind);

      if (next === undefined) {
        next = new kind();
        this.#assignments.set(kind, next);
      }

      // The backend textures upload by version and hold the other assignment's image, so the count moves past both.
      next.recordsOnly = false;
      next.version = Math.max(next.version, this.#lights.version) + 1;
      this.#lights = next;
    }

    const lights = this.#lights;
    environment._assignLights(view.camera, lights);
    const m = this.metrics;
    m.lightAssignmentCpuMs += performance.now() - started;
    m.assignedLights += lights.assignedLights;
    m.clusterLightPairs += lights.pairs;
    m.maxLightsPerCluster = Math.max(m.maxLightsPerCluster, lights.maxPerCluster);
    m.occupiedClusters += lights.occupiedClusters;
    m.lightAssignmentOverflow += lights.overflow;
    m.lightAssignmentOverflowClusters += lights.overflowClusters;
    m.lightAssignmentListViews += lights.listMode ? 1 : 0;

    if (lights.overflow > 0 && !this.#overflowPreviousFrame && !this.#overflowReported) {
      this.#overflowReported = true;
      logger.warn(
        `Spatial light assignment dropped ${lights.overflow} cluster-light pairs in ${lights.overflowClusters} clusters that exceed 256 point lights. ` +
          'Each full cluster keeps its highest intensity * radius^2 lights; reduce overlapping light radii or counts.',
        { source: 'SpatialRenderer' },
      );
    }
  }

  #prepareProcedural(nodes: readonly SpatialRenderNode3D[], requestedWeighted: boolean, weighted: boolean): void {
    if (requestedWeighted && !weighted) {
      throw new Error(
        `Weighted procedural spatial drawing is unavailable: ${this.metrics.transparencyFallback}. Use additive drawing explicitly or a compatible sampleable-depth view.`,
      );
    }

    const stats = this.backend.stats;

    for (const node of nodes) {
      const uploads = stats.bufferUploadBytes + stats.textureUploadBytes;
      node.prepareSpatial(this.backend);
      this.metrics.proceduralUploadedBytes += stats.bufferUploadBytes + stats.textureUploadBytes - uploads;
    }
  }

  #prepareIllumination(
    view: SpatialRenderView,
    target: RenderTexture,
    environment: SpatialEnvironment,
    clear: SpatialRenderView['clear'],
  ): SpatialIlluminationCapture | null {
    const illumination = view.illumination?.prepare(this.backend, view, target, environment, clear) ?? null;

    if (illumination !== null) {
      for (const run of this._opaque) {
        spatialCaptureShader(illumination, run.layer.source.material.shader);
      }
    }

    return illumination;
  }

  /** @internal Reconcile the populations borrowed by a SpatialView's shared root. */
  public _retainLayers(layers: readonly InstancedMesh3D[]): void {
    for (const prepared of this._layers.values()) {
      prepared.retained = false;
    }

    for (const layer of layers) {
      const prepared = this._layers.get(layer);

      if (prepared !== undefined) {
        prepared.retained = true;
      }
    }

    for (const [layer, prepared] of this._layers) {
      if (!prepared.retained) {
        this.disposeLayer(layer);
      }
    }
  }

  /** Release one population's GPU copies, preserving its CPU data and shared geometry. */
  public disposeLayer(layer: InstancedMesh3D): void {
    const prepared = this._layers.get(layer);

    if (prepared === undefined) {
      return;
    }

    prepared.release?.();
    prepared.release = null;
    this._layers.delete(layer);
    this.#clearPreparedReferences();
    this._gl?.disposeLayer(layer);
    this._gpu?.disposeLayer(layer);
  }

  public destroy(): void {
    if (this._destroyed) {
      return;
    }

    this._destroyed = true;

    for (const release of this._releases) {
      release();
    }

    this._releases.length = 0;

    for (const layer of this._layers.values()) {
      layer.release?.();
    }

    this._layers.clear();
    this.#clearPreparedReferences();
    this.#sortLayers = this.#sortOffsets = this.#sortOrder = this.#sortScratch = new Uint32Array(0);
    this.#sortDepth = new Float64Array(0);
    (this._gl ?? this._gpu)?.reset();
  }

  #clearPreparedReferences(): void {
    // Draws have already been submitted; pooled CPU runs must not keep destroyed source buffers reachable.
    this.#sceneColor = null;
    this.#transmission.length =
      this._active.length =
      this._opaque.length =
      this._transparent.length =
      this._wboit.length =
      this._shadow.length =
        0;
    this.#runPool.length = this.#runCount = this.#sortCount = 0;
    this._shadowCache.invalidate();
  }

  private _lose(): void {
    this._lost = true;
    this._shadowCache.invalidate();
    (this._gl ?? this._gpu)?.reset();
  }

  private _configureViewport(view: SpatialRenderView, target: RenderTexture): void {
    if (target.destroyed) {
      throw new Error('Cannot render into a destroyed target.');
    }

    if (!target.hasDepth) {
      throw new Error('Spatial rendering requires a target with depth: true or depth: "attachment".');
    }

    writeSpatialPixelViewport(this._viewport, view.viewport, target.width, target.height);
  }

  #resolveTransparency(layers: readonly InstancedMesh3D[], target: RenderTexture, proceduralWeighted = false): boolean {
    let wantsWeighted = proceduralWeighted;
    let wantsSorted = false;
    let totalInstances = 0;
    let customWeighted = true;

    for (const layer of layers) {
      if (layer.destroyed) {
        throw new Error('Cannot render a destroyed instance population.');
      }

      const transparency = layer.transparencyMode;
      wantsWeighted ||= transparency === 'wboit';
      wantsSorted ||= transparency === 'sorted';

      if (transparency === 'wboit' || transparency === 'sorted') {
        totalInstances += layer.activeCount;
      }

      if (layer.transparencyMode === 'wboit' && layer.material.shader !== null && !layer.material.shader.weighted) {
        customWeighted = false;
      }
    }

    const fallback = this._transparencyFallback(wantsWeighted, wantsSorted, customWeighted, target);
    const weighted = wantsWeighted && fallback === 'none';
    this.metrics.transparencyFallback = fallback;
    this.metrics.weightedExecution = wantsWeighted && !weighted ? 'sorted-fallback' : 'disabled';
    this.#reserveSort(weighted ? 0 : totalInstances);

    return weighted;
  }

  private _transparencyFallback(
    weighted: boolean,
    sorted: boolean,
    custom: boolean,
    target: RenderTexture,
  ): SpatialFrameMetrics['transparencyFallback'] {
    if (!weighted) {
      return 'none';
    }

    if (sorted) {
      return 'mixed-modes';
    }

    if (!custom) {
      return 'custom-shader';
    }

    if (target.depthTexture === null) {
      return 'no-sampled-depth';
    }

    const capability = this.backend.getColorFormatCapabilities(TextureFormat.Rgba16F);

    if (!capability.renderable || !capability.filterable || !capability.blendable || this.backend.maxColorAttachments < 2) {
      return 'unsupported-float-target';
    }

    return 'none';
  }

  #validateLayer(layer: InstancedMesh3D): void {
    if (layer.geometry.destroyed || layer.material.destroyed) {
      throw new Error('Cannot render destroyed spatial geometry or material.');
    }

    if (layer.material.shader?.destroyed === true) {
      throw new Error('Cannot render a destroyed SpatialShader; assign a live shader or null to its material.');
    }
  }

  private _prepareOcclusion(view: SpatialRenderView, layers: readonly InstancedMesh3D[]): SpatialOcclusion | null {
    return view.occlusion?._prepare(view.camera, this.depthMode, this._viewport.width, this._viewport.height, layers) ?? null;
  }

  private _coverageFor(prepared: PreparedLayer, occlusion: SpatialOcclusion | null): SpatialOcclusion | null {
    const coverage = occlusion?._applies(prepared.source) === true ? occlusion : null;
    prepared.occluderCount = coverage?._count ?? 0;

    return coverage;
  }

  private _prepareLayers(
    layers: readonly InstancedMesh3D[],
    textures: SpatialTextureBindingSet | undefined,
    target: RenderTexture,
    camera: Camera3D,
    shadows: boolean,
    weighted: boolean,
    occlusion: SpatialOcclusion | null,
  ): void {
    for (const layer of layers) {
      this.#validateLayer(layer);
      const bindings = layer.hasTextureBindingsOverride ? layer.textureBindings : (textures ?? layer.textureBindings);
      this._validateTextures(bindings, target);
      let prepared = this._layers.get(layer);

      if (prepared === undefined) {
        prepared = new PreparedLayer(layer, bindings);
        this._layers.set(layer, prepared);
        prepared.release = layer.onDestroy.subscribe(() => this.disposeLayer(layer));
      }

      prepared.textures = bindings;
      const layerIndex = this._active.length;
      this._active.push(prepared);
      const optical = layer.material._sceneColorPass;
      const solidRuns = optical ? this.#transmission : this._opaque;
      const gpu = this._gpu?.canUseGpuVisibility(layer, weighted) ?? false;
      const coverage = this._coverageFor(prepared, occlusion);
      prepared.gpuMain = gpu;
      this._prepareShadow(prepared, camera, shadows);

      if (gpu) {
        prepared.mainCount = layer.activeCount;
        this._validateTextureSlots(prepared);
        this.metrics.visibilityCounts = 'gpu-pending';
        this.#sceneColor ??= layer.activeCount > 0 ? optical : null;
        const runs = layer.transparencyMode === 'wboit' ? this._wboit : solidRuns;
        this.#pushRun(runs, prepared, 0, layer.count, false);
        this.#pushRun(runs, prepared, 0, layer.count, true);

        continue;
      }

      if (!prepared.prepare(camera, false, camera.frustum, coverage)) {
        this.metrics.visibilityCacheHits++;
      }

      this._validateTextureSlots(prepared);
      this.#sceneColor ??= prepared.mainCount > 0 ? optical : null;
      this.metrics.visibleInstances += prepared.mainCount;
      this.metrics.culledInstances += Math.max(0, layer.activeCount - prepared.mainCount);

      if (layer.transparencyMode === 'sorted' || layer.transparencyMode === 'wboit') {
        if (weighted) {
          this.#appendLayerRuns(this._wboit, prepared, false);
        } else {
          for (let offset = 0; offset < prepared.mainCount; offset++) {
            const index = this.#sortCount++;
            this.#sortLayers[index] = layerIndex;
            this.#sortOffsets[index] = offset;
            this.#sortDepth[index] = layer.getDepth(prepared.mainOrder[offset]!, camera);
            this.#sortOrder[index] = index;
          }
        }
      } else {
        this.#appendLayerRuns(solidRuns, prepared, false);
      }
    }
  }

  private _prepareShadow(prepared: PreparedLayer, camera: Camera3D, shadows: boolean): void {
    const layer = prepared.source;
    prepared.gpuShadow = prepared.gpuMain && shadows && layer.castShadow;

    if (shadows && layer.castShadow) {
      if (prepared.gpuShadow) {
        prepared.shadowCount = layer.activeCount;
        this.#pushRun(this._shadow, prepared, 0, layer.count, false);
        this.#pushRun(this._shadow, prepared, 0, layer.count, true);
      } else {
        if (!prepared.prepare(camera, true, this._lightFrustum)) {
          this.metrics.visibilityCacheHits++;
        }

        if (prepared.shadowCount > 0) {
          this.#appendLayerRuns(this._shadow, prepared, true);
        }
      }
    } else {
      prepared.shadowCount = 0;
    }
  }

  #reserveSort(count: number): void {
    if (this.#sortOrder.length >= count) {
      return;
    }

    const capacity = Math.max(count, this.#sortOrder.length * 2, 64);
    this.#sortOrder = new Uint32Array(capacity);
    this.#sortScratch = new Uint32Array(capacity);
    this.#sortLayers = new Uint32Array(capacity);
    this.#sortOffsets = new Uint32Array(capacity);
    this.#sortDepth = new Float64Array(capacity);
  }

  #pushRun(list: SpatialDrawRun[], layer: PreparedLayer, first: number, count: number, reflected: boolean): void {
    let run = this.#runPool[this.#runCount];

    if (run === undefined) {
      run = { layer, first, count, reflected };
      this.#runPool.push(run);
    } else {
      run.layer = layer;
      run.first = first;
      run.count = count;
      run.reflected = reflected;
    }

    this.#runCount++;
    list.push(run);
  }

  #appendLayerRuns(list: SpatialDrawRun[], layer: PreparedLayer, shadow: boolean): void {
    const runs = shadow ? layer.shadowRuns : layer.mainRuns;
    const versions = layer.runVersions;
    const slot = shadow ? 2 : 0;
    const orderVersion = shadow ? layer.shadowVersion : layer.mainVersion;
    const windingVersion = layer.source._windingRevision;

    if (versions[slot] !== orderVersion || versions[slot + 1] !== windingVersion) {
      const order = shadow ? layer.shadowOrder : layer.mainOrder;
      const count = shadow ? layer.shadowCount : layer.mainCount;
      const winding = layer.source._windingData;
      let first = 0;
      runs.length = 0;

      while (first < count) {
        const reflected = winding[order[first]!] === 1;
        let end = first + 1;

        while (end < count && (winding[order[end]!] === 1) === reflected) {
          end++;
        }

        runs.push(first, end - first, reflected ? 1 : 0);
        first = end;
      }

      versions[slot] = orderVersion;
      versions[slot + 1] = windingVersion;
    }

    for (let index = 0; index < runs.length; index += 3) {
      this.#pushRun(list, layer, runs[index]!, runs[index + 1]!, runs[index + 2] === 1);
    }
  }

  #sortTransparent(): void {
    const count = this.#sortCount;
    const source = sortDepthIndices(this.#sortOrder, this.#sortScratch, this.#sortDepth, count);

    let cursor = 0;

    while (cursor < count) {
      const item = source[cursor]!;
      const layer = this._active[this.#sortLayers[item]!]!;
      const first = this.#sortOffsets[item]!;
      const reflected = layer.source._windingData[layer.mainOrder[first]!] === 1;
      let end = cursor + 1;

      while (end < count) {
        const next = source[end]!;

        if (
          this.#sortLayers[next] !== this.#sortLayers[item] ||
          this.#sortOffsets[next] !== first + end - cursor ||
          (layer.source._windingData[layer.mainOrder[this.#sortOffsets[next]]!] === 1) !== reflected
        ) {
          break;
        }

        end++;
      }

      this.#pushRun(this._transparent, layer, first, end - cursor, reflected);
      cursor = end;
    }
  }

  private _validateTextures(bindings: SpatialTextureBindingSet, target: RenderTexture): void {
    if (bindings.textures.length > 12 || (bindings.samplers?.length ?? 0) > 12) {
      throw new RangeError('Spatial texture tables support at most twelve textures and samplers.');
    }

    if (bindings.textureArray?.destroyed === true) {
      throw new Error('Cannot render a destroyed texture array.');
    }

    for (const texture of bindings.textures) {
      if (texture.destroyed) {
        throw new Error('Cannot sample a destroyed spatial texture.');
      }

      if (texture === target) {
        throw new Error('A spatial pass cannot sample its own render target.');
      }

      if (texture instanceof DepthTexture) {
        throw new TypeError('Spatial color tables require color textures; depth uses the declared depth bindings.');
      }
    }
  }

  private _validateTextureSlots(prepared: PreparedLayer): void {
    const source = prepared.source;
    const available = prepared.textures.textureArray?.layers.length ?? Math.max(1, prepared.textures.textures.length);
    const version = source.appearanceVersion;

    if (prepared.validatedDataVersion === version && prepared.validatedTextureCount === available) {
      return;
    }

    const data = source._records;

    for (let slot = 0; slot < source.count; slot++) {
      if (source.isActive(slot) && data[slot * 24 + 20]! >= available) {
        throw new RangeError('Spatial texture slot exceeds its declared table or array.');
      }
    }

    prepared.validatedDataVersion = version;
    prepared.validatedTextureCount = available;
  }

  private _updateLight(env: SpatialEnvironment): void {
    this._sunDirection.copy(env.sunDirection).normalize();
    this._lightEye.copy(env.shadowTarget).addScaledVector(this._sunDirection, env.sun.shadowDistance);
    this._lightUp.set(0, Math.abs(this._sunDirection.y) > 0.96 ? 0 : 1, Math.abs(this._sunDirection.y) > 0.96 ? 1 : 0);
    this._lightView.makeLookAt(this._lightEye, env.shadowTarget, this._lightUp);
    this._lightProjection.makeOrthographic(
      -env.shadowExtent,
      env.shadowExtent,
      -env.shadowExtent,
      env.shadowExtent,
      env.sun.shadowNear,
      env.sun.shadowFar,
      this.depthMode,
    );
    this._lightViewProjection.multiplyMatrices(this._lightProjection, this._lightView);
  }

  private _packUniforms(camera: Camera3D, env: SpatialEnvironment, target: RenderTexture, shadow: boolean): void {
    const data = this._uniforms;
    data.set(camera.viewProjectionMatrix.elements, 0);
    data.set(this._lightViewProjection.elements, 16);
    const world = camera.getWorldMatrix().elements;
    data[32] = world[12]!;
    data[33] = world[13]!;
    data[34] = world[14]!;
    data[35] = shadow ? 1 : 0;
    data[36] = camera.right.x;
    data[37] = camera.right.y;
    data[38] = camera.right.z;
    data[39] = env.shadowBias;
    data[40] = camera.up.x;
    data[41] = camera.up.y;
    data[42] = camera.up.z;
    data[43] = this.depthMode === 'webgpu' ? 1 : 0;
    data[44] = this._sunDirection.x;
    data[45] = this._sunDirection.y;
    data[46] = this._sunDirection.z;
    data[47] = env.sunIntensity;
    data.set(env.sunColor, 48);
    data[51] = env.ambientIntensity;
    data.set(env.skyAmbient, 52);
    data[55] = env.fogStart;
    data.set(env.groundAmbient, 56);
    data[59] = env.fogEnd;
    data.set(env.fogColor, 60);
    data[63] = env.fogDensity;
    data[64] = 1 / target.width;
    data[65] = 1 / target.height;
    // Custom shaders keep the eight-light scene block; built-in shading reads the clustered assignment.
    data[66] = Math.min(env.pointLights.length, 8);
    data[67] = 0;

    this._packPointLights(env);

    for (const value of data) {
      if (!Number.isFinite(value)) {
        throw new RangeError('Spatial uniforms exceed the finite GPU numerical range.');
      }
    }
  }

  private _packPointLights(env: SpatialEnvironment): void {
    const data = this._uniforms;

    for (let index = 0; index < 8; index++) {
      const light = env.pointLights[index];
      const positionOffset = 68 + index * 4;
      const colorOffset = 100 + index * 4;

      if (light === undefined) {
        data.fill(0, positionOffset, positionOffset + 4);
        data.fill(0, colorOffset, colorOffset + 4);
        data[positionOffset + 3] = 1;
      } else {
        data[positionOffset] = light.position.x;
        data[positionOffset + 1] = light.position.y;
        data[positionOffset + 2] = light.position.z;
        data[positionOffset + 3] = light.radius;
        data.set(light.color, colorOffset);
        data[colorOffset + 3] = light.intensity;
      }
    }
  }
}
