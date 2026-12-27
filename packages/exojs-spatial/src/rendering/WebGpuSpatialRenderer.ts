import { Color, MultiRenderTarget, RenderTexture, Texture, TextureFormat } from '@codexo/exojs';
import { StencilAttachmentMode, type WebGpuBackend } from '@codexo/exojs/renderer-sdk';

import type { Geometry3D } from '#Geometry3D';
import type { InstancedMesh3D } from '#InstancedMesh3D';
import { spatialCaptureShader } from '#SpatialIllumination';
import type { SpatialShader } from '#SpatialShader';
import type { TextureArray3D } from '#TextureArray3D';

import { WebGpuLightAssignmentTexture } from './lightAssignment/lightAssignmentTextures';
import {
  accountDraw,
  type DrawMode,
  drawModeIndex,
  drawSpatialNodes,
  instanceBytes,
  instancesPerRow,
  type PreparedLayer,
  samplingMasks,
  sceneUniformBytes,
  type SpatialDrawRun,
  type SpatialFrame,
  type SpatialFrameMetrics,
} from './spatialRendering';
import { spatialGpuSamplerDescriptor, spatialSamplerKey } from './spatialSamplers';
import { spatialShaderSources } from './spatialShaderSources';
import type { SpatialVisibilityExecutor, SpatialVisibilityProvider } from './spatialVisibility';
import {
  allocateGpuBuffers,
  assertWebGpuSpatialLimits,
  buildWebGpuSpatialVertexAttributes,
  createWebGpuSpatialPipeline,
  createWebGpuSpatialSharedLayouts,
  createWebGpuSpatialTableBindGroup,
  createWebGpuSpatialTableLayout,
  drawControlBytes,
  type GpuArray,
  type GpuGeometry,
  type GpuLayer,
  type GpuShader,
  resolveWebGpuSpatialMaterialGroup,
  spatialMaterialGroupIndices,
  spatialSourceOver,
  type WebGpuSpatialSharedLayouts,
  writeDrawControls,
} from './webGpuSpatialBuffers';

const transparentBlack = new Color(0, 0);
const opaqueWhite = new Color(0xffffff);

/** Native WebGPU execution. Uniform controls have stable per-population slots, never a wrapping draw ring. */
export class WebGpuSpatialRenderer {
  private readonly _samplers = new Map<number, GPUSampler>();
  private readonly _geometries = new Map<Geometry3D, GpuGeometry>();
  private readonly _layers = new Map<InstancedMesh3D, GpuLayer>();
  private readonly _arrays = new Map<TextureArray3D, GpuArray>();
  private readonly _modules = new Map<SpatialShader | null, GpuShader>();
  private readonly _clearPipelines = new Map<string, GPURenderPipeline>();
  private readonly _compositePipelines = new Map<string, GPURenderPipeline>();
  private readonly _masks = new Uint32Array(4);
  private readonly _tableLayouts = new Map<number, { table: GPUBindGroupLayout; pipeline: GPUPipelineLayout }>();
  private readonly _dynamicOffset = new Uint32Array(1);
  private _device: GPUDevice | null = null;
  private _scene: GPUBuffer | null = null;
  private _clearColor: GPUBuffer | null = null;
  private _controlStride = 256;
  private _shared: WebGpuSpatialSharedLayouts | null = null;
  private _compositeGroup: GPUBindGroup | null = null;
  private _compositeAccum: GPUTextureView | null = null;
  private _compositeReveal: GPUTextureView | null = null;
  private _fallbackDepth: GPUTexture | null = null;
  private _fallbackDepthView: GPUTextureView | null = null;
  private _fallbackArray: GPUTexture | null = null;
  private _fallbackArrayView: GPUTextureView | null = null;
  private readonly _lights = new WebGpuLightAssignmentTexture({
    allocate: bytes => this._allocate(bytes),
    free: bytes => this._free(bytes),
    upload: bytes => this._backend.resourceAccounting.recordTextureUpload(bytes),
  });
  private _shadow: RenderTexture | null = null;
  private _weighted: MultiRenderTarget | null = null;
  private _visibility: SpatialVisibilityExecutor | null = null;
  private readonly _gpuVisibility: SpatialVisibilityProvider | null;
  private readonly _gpuVisibilityThreshold: number;
  private _ownedBytes = 0;

  public constructor(
    private readonly _backend: WebGpuBackend,
    private readonly _metrics: SpatialFrameMetrics,
    options: { gpuVisibilityThreshold?: number; gpuVisibility?: SpatialVisibilityProvider } = {},
  ) {
    this._gpuVisibilityThreshold = options.gpuVisibilityThreshold ?? 4096;
    this._gpuVisibility = options.gpuVisibility ?? null;

    if (!Number.isSafeInteger(this._gpuVisibilityThreshold) || this._gpuVisibilityThreshold < 1) {
      throw new RangeError('GPU visibility threshold must be a positive integer.');
    }
  }

  public canUseGpuVisibility(source: InstancedMesh3D, weighted: boolean, requested: 'auto' | 'cpu' | 'gpu' = source.visibility): boolean {
    if (
      requested === 'cpu' ||
      this._gpuVisibility === null ||
      (requested === 'auto' && source.activeCount < this._gpuVisibilityThreshold) ||
      source.activeCount === 0 ||
      !source.worldVisible ||
      source.destroyed ||
      source.geometry.destroyed ||
      source.material.destroyed ||
      source.material.shader !== null ||
      source._hasWorldBounds ||
      source.transparencyMode === 'sorted' ||
      (source.transparencyMode === 'wboit' && !weighted)
    ) {
      return false;
    }

    return this._gpuVisibility.supports(this._backend.device, source);
  }

  public render(frame: SpatialFrame): void {
    this._initialize();
    this._uploadBuffer(this._scene!, frame.uniforms, 'uniformUploadedBytes', 0, sceneUniformBytes);
    this._lights.sync(this._device!, frame.lights, this._metrics, () => this._flush());
    const visibilityPrepared = this._prepareFrameLayers(frame);

    if (visibilityPrepared) {
      this._visibility!.dispatch();
    } else if (this._visibility !== null && this._visibility.activeLayerCount === 0) {
      this._visibility.destroy();
      this._visibility = null;
    }

    this._renderShadowPass(frame);
    this._renderMainPass(frame);

    if (frame.illumination !== null) {
      this._renderMainPass(frame, 'capture');
      frame.illumination.compose(this._backend, frame.view, frame.target);

      if (frame.transparent.length > 0 || frame.procedural.length > 0) {
        this._renderMainPass(frame, 'transparent');
      }
    }

    if (frame.wboit.length > 0 || frame.proceduralWeighted) {
      this._drawWeighted(frame);
    }
  }

  private _prepareFrameLayers(frame: SpatialFrame): boolean {
    let visibilityPrepared = false;

    for (const layer of frame.layers) {
      if (!layer.gpuMain && !layer.gpuShadow) {
        this._releaseLayerVisibility(layer.source);
      }

      if (layer.mainCount === 0 && layer.shadowCount === 0) {
        continue;
      }

      this._geometry(layer.source.geometry);
      const resource = this._syncLayer(layer);

      if (layer.gpuMain || layer.gpuShadow) {
        if (!visibilityPrepared) {
          this._visibility ??= this._gpuVisibility!.create(this._backend, this._metrics);
          this._visibility.beginFrame(frame.mainFrustum, frame.shadowFrustum, frame.occlusion);
          visibilityPrepared = true;
        }

        const visibility = this._visibility!.prepare(layer, resource.instance, frame.renderShadow);

        if (resource.visibility !== visibility) {
          resource.visibility = visibility;
          resource.visibilityGroups.fill(null);
        }
      }

      this._tableGroup(layer, resource);

      if (layer.textures.textureArray != null) {
        this._array(layer.textures.textureArray);
      }

      this._module(layer.source.material.shader);
    }

    return visibilityPrepared;
  }

  private _releaseLayerVisibility(source: InstancedMesh3D): void {
    const existing = this._layers.get(source);

    if (existing !== undefined && existing.visibility !== null) {
      this._visibility?.disposeLayer(source);
      existing.visibility = null;
      existing.visibilityGroups.fill(null);
    }
  }

  private _renderShadowPass(frame: SpatialFrame): void {
    if (frame.uniforms[35]! <= 0) {
      return;
    }

    let shadowRecreated = false;

    if (this._shadow?.width !== frame.shadowMapSize) {
      this._shadow?.destroy();
      this._shadow = new RenderTexture(frame.shadowMapSize, frame.shadowMapSize, { depth: true });
      shadowRecreated = true;
    }

    if (!frame.renderShadow && !shadowRecreated) {
      return;
    }

    this._backend.passCoordinator.withChildPass(
      { target: this._shadow, view: null, load: 'clear', clearColor: transparentBlack, stencil: StencilAttachmentMode.None },
      () => {
        this._backend.passCoordinator.withDepthWrites(() => {
          const pass = this._backend.passCoordinator.acquirePass().pass;
          pass.setViewport(0, 0, frame.shadowMapSize, frame.shadowMapSize, 0, 1);
          pass.setScissorRect(0, 0, frame.shadowMapSize, frame.shadowMapSize);

          for (const run of frame.shadow) {
            this._draw(pass, run, 'shadow', frame);
          }
        });
      },
    );
  }

  private _renderMainPass(frame: SpatialFrame, phase: 'opaque' | 'capture' | 'transparent' = 'opaque'): void {
    const capture = phase === 'capture' ? frame.illumination!.target : null;
    const formats = capture?.attachments.map(attachment => this._backend.getTextureFormat(attachment));
    this._backend.passCoordinator.withChildPass(
      {
        target: capture ?? frame.target,
        view: null,
        load: capture ? 'clear' : 'load',
        clearColor: capture ? transparentBlack : null,
        stencil: StencilAttachmentMode.None,
      },
      () => {
        this._backend.passCoordinator.withDepthWrites(() => {
          const pass = this._backend.passCoordinator.acquirePass().pass;
          this._viewport(pass, frame);

          if (phase !== 'transparent') {
            if (!capture && frame.clear !== null) {
              this._drawClear(pass, frame);
            }

            for (const run of frame.opaque) {
              this._draw(pass, run, capture ? 'capture' : 'opaque', frame, formats);
            }
          }

          if (!capture && (phase === 'transparent' || frame.illumination === null)) {
            for (const run of frame.transparent) {
              this._draw(pass, run, 'transparent', frame);
            }

            drawSpatialNodes(frame, this._backend, frame.target, false, this._metrics);
          }
        });
      },
    );
  }

  public disposeLayer(source: InstancedMesh3D): void {
    const resource = this._layers.get(source);

    if (resource === undefined) {
      return;
    }

    this._flush();
    this._visibility?.disposeLayer(source);
    resource.instance.destroy();
    resource.mainOrder.destroy();
    resource.shadowOrder.destroy();
    resource.control.destroy();
    this._free(resource.bytes);
    this._layers.delete(source);
  }

  public reset(): void {
    this._flush();

    for (const source of this._layers.keys()) {
      this.disposeLayer(source);
    }

    for (const source of this._geometries.keys()) {
      this._disposeGeometry(source);
    }

    for (const source of this._arrays.keys()) {
      this._disposeArray(source);
    }

    for (const shader of this._modules.keys()) {
      this._disposeShader(shader);
    }

    this._scene?.destroy();
    this._clearColor?.destroy();
    this._fallbackDepth?.destroy();
    this._fallbackArray?.destroy();
    this._lights.reset();
    this._scene = this._clearColor = this._fallbackDepth = this._fallbackArray = null;
    this._fallbackArrayView = this._fallbackDepthView = null;
    this._shared = this._compositeGroup = null;
    this._compositeAccum = this._compositeReveal = null;
    this._clearPipelines.clear();
    this._compositePipelines.clear();
    this._tableLayouts.clear();
    this._samplers.clear();
    this._shadow?.destroy();
    this._weighted?.destroy();
    this._shadow = this._weighted = null;
    this._visibility?.destroy();
    this._visibility = null;

    if (this._ownedBytes > 0) {
      this._free(this._ownedBytes);
    }

    this._device = null;
  }

  private _initialize(): void {
    const device = this._backend.device;

    if (this._device === device) {
      return;
    }

    if (this._device !== null) {
      this.reset();
    }

    assertWebGpuSpatialLimits(device.limits);

    try {
      this._controlStride =
        Math.ceil(drawControlBytes / device.limits.minUniformBufferOffsetAlignment) * device.limits.minUniformBufferOffsetAlignment;
      this._scene = this._createBuffer(device, sceneUniformBytes, GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST, 'spatial-scene');
      this._clearColor = this._createBuffer(device, 16, GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST, 'spatial-clear');
      this._shared = createWebGpuSpatialSharedLayouts(device, this._clearColor);
      this._fallbackArray = device.createTexture({
        size: [1, 1, 1],
        format: 'rgba8unorm',
        usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST,
      });
      this._allocate(4);
      this._fallbackArrayView = this._fallbackArray.createView({ dimension: '2d-array' });
      device.queue.writeTexture({ texture: this._fallbackArray }, new Uint8Array([255, 255, 255, 255]), {}, [1, 1, 1]);
      this._backend.resourceAccounting.recordTextureUpload(4);
      this._metrics.textureUploadedBytes += 4;
      this._fallbackDepth = device.createTexture({
        size: [1, 1],
        format: 'depth24plus',
        usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.RENDER_ATTACHMENT,
      });
      this._allocate(4);
      this._fallbackDepthView = this._fallbackDepth.createView();
      const encoder = device.createCommandEncoder();
      encoder
        .beginRenderPass({
          colorAttachments: [],
          depthStencilAttachment: { view: this._fallbackDepthView, depthLoadOp: 'clear', depthStoreOp: 'store', depthClearValue: 1 },
        })
        .end();
      // Clearing the internal 1x1 fallback depth target must not mark an unrelated active target as written.
      this._backend.submit(encoder.finish(), false);
      // Publish device identity only after every required resource and submission succeeds.
      this._device = device;
    } catch (error) {
      this.reset();

      throw error;
    }
  }

  private _geometry(source: Geometry3D): GpuGeometry {
    const device = this._device!;
    let resource = this._geometries.get(source);
    const vertices = source._rawVertices;
    const indices = source._rawIndices;
    const vertexBytes = Math.max(4, vertices.byteLength);
    const indexBytes = Math.max(4, Math.ceil(indices.byteLength / 4) * 4);

    if (source.stride > device.limits.maxVertexBufferArrayStride) {
      throw new RangeError('Geometry3D stride exceeds the native adapter limit.');
    }

    if (resource === undefined) {
      const attributes = buildWebGpuSpatialVertexAttributes(source, device.limits.maxVertexAttributes);
      const { buffers, bytes } = this._allocateGeometryBuffers(source.label, vertexBytes, indexBytes);

      resource = {
        vertex: buffers[0]!,
        index: buffers[1]!,
        indexBytes: new Uint8Array(indexBytes),
        version: -1,
        bytes,
        layout: { arrayStride: source.stride, attributes },
        pipelines: new Map(),
        release: source._isImmutable ? () => undefined : source.onDestroy.subscribe(() => this._disposeGeometry(source)),
      };
      this._geometries.set(source, resource);
    } else if (resource.vertex.size !== vertexBytes || resource.index.size !== indexBytes) {
      this._flush();
      const { buffers, bytes } = this._allocateGeometryBuffers(source.label, vertexBytes, indexBytes);
      resource.vertex.destroy();
      resource.index.destroy();
      this._free(resource.bytes);
      resource.vertex = buffers[0]!;
      resource.index = buffers[1]!;
      resource.indexBytes = new Uint8Array(indexBytes);
      resource.bytes = bytes;
      resource.version = -1;
    }

    if (resource.version !== source.version) {
      if (vertices.byteLength > 0) {
        device.queue.writeBuffer(resource.vertex, 0, vertices.buffer, vertices.byteOffset, vertices.byteLength);
      }

      resource.indexBytes.fill(0);
      resource.indexBytes.set(new Uint8Array(indices.buffer, indices.byteOffset, indices.byteLength));
      device.queue.writeBuffer(resource.index, 0, resource.indexBytes.buffer, resource.indexBytes.byteOffset, indexBytes);
      this._backend.resourceAccounting.recordBufferUpload(vertices.byteLength + indexBytes);
      this._metrics.geometryUploadedBytes += vertices.byteLength + indexBytes;
      resource.version = source.version;
    }

    return resource;
  }

  private _allocateGeometryBuffers(label: string, vertexBytes: number, indexBytes: number): ReturnType<typeof allocateGpuBuffers> {
    const allocation = allocateGpuBuffers(this._device!, [
      { size: vertexBytes, usage: GPUBufferUsage.VERTEX | GPUBufferUsage.COPY_DST, label },
      { size: indexBytes, usage: GPUBufferUsage.INDEX | GPUBufferUsage.COPY_DST, label: `${label}-indices` },
    ]);
    this._allocate(allocation.bytes);

    return allocation;
  }

  private _syncLayer(prepared: PreparedLayer): GpuLayer {
    const source = prepared.source;
    const device = this._device!;
    const data = source._records;
    const version = source.recordVersion;
    const capacity = Math.max(instancesPerRow, Math.ceil(source.capacity / instancesPerRow) * instancesPerRow);
    const bytes = capacity * instanceBytes;

    if (bytes > device.limits.maxStorageBufferBindingSize || bytes > device.limits.maxBufferSize) {
      throw new RangeError('Instance population exceeds native WebGPU storage limits.');
    }

    let resource = this._layers.get(source);

    if (resource === undefined) {
      resource = this._createLayerResource(source, capacity, bytes);
      this._layers.set(source, resource);
    } else if (resource.capacity < capacity) {
      const nextInstance = this._buffer(bytes, GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST, source.label);

      this._flush();
      resource.instance.destroy();
      this._free(resource.capacity * instanceBytes);
      resource.instance = nextInstance;
      resource.bytes += bytes - resource.capacity * instanceBytes;
      resource.capacity = capacity;
      resource.dataVersion = -1;
      resource.mainGroup = resource.shadowGroup = null;
      resource.visibilityGroups.fill(null);
    }

    if (resource.dataVersion !== version) {
      this._uploadLayerInstances(source, resource, data, version);
    }

    this._syncOrders(prepared, resource);
    this._syncControl(prepared, resource);

    if (resource.mainGroup === null) {
      resource.mainGroup = this._sceneGroup(resource, resource.mainOrder);
    }

    if (resource.shadowGroup === null) {
      resource.shadowGroup = this._sceneGroup(resource, resource.shadowOrder);
    }

    return resource;
  }

  private _createLayerResource(source: InstancedMesh3D, capacity: number, bytes: number): GpuLayer {
    const controlBytes = this._controlStride * 4;
    const controlWords = new Uint32Array(controlBytes / 4);
    controlWords.fill(0xffffffff);
    const { buffers, bytes: allocated } = allocateGpuBuffers(this._device!, [
      { size: bytes, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST, label: source.label },
      { size: 256, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST, label: 'spatial-visible' },
      { size: 256, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST, label: 'spatial-casters' },
      { size: controlBytes, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST, label: 'spatial-draw-controls' },
    ]);
    this._allocate(allocated);

    return {
      instance: buffers[0]!,
      mainOrder: buffers[1]!,
      shadowOrder: buffers[2]!,
      control: buffers[3]!,
      capacity,
      orderCapacity: 64,
      mainVersion: -1,
      shadowVersion: -1,
      dataVersion: -1,
      appearanceVersion: -1,
      consumptionVersion: -1,
      bytes: allocated,
      mainGroup: null,
      shadowGroup: null,
      controlWords,
      populationVersion: -1,
      materialGroups: [null, null, null],
      tableViews: new Array<GPUTextureView | null>(12).fill(null),
      tableSamplers: new Array<GPUSampler | null>(12).fill(null),
      tableGroup: null,
      tableMask: 0,
      visibility: null,
      visibilityGroups: [null, null, null, null],
    };
  }

  private _uploadLayerInstances(source: InstancedMesh3D, resource: GpuLayer, data: Float32Array, version: number): void {
    const full =
      resource.dataVersion < 0 || resource.consumptionVersion !== source.dirtyTracker.consumptionVersion || !source.dirtyTracker.hasDirty;
    const transformsOnly = !full && resource.appearanceVersion === source.appearanceVersion;

    if (full) {
      source.dirtyTracker.clear();
      this._uploadInstanceRange(resource.instance, data, 0, source.count);
    } else {
      for (;;) {
        const dirty = source.dirtyTracker.consumeNext(source.count, 32);

        if (dirty.count === 0) {
          break;
        }

        for (let index = 0; index < dirty.count; index++) {
          const range = dirty.ranges[index]!;
          this._uploadInstanceRange(resource.instance, data, range.start, range.count, transformsOnly && range.count === 1);
        }
      }
    }

    resource.dataVersion = version;
    resource.appearanceVersion = source.appearanceVersion;
    resource.consumptionVersion = source.dirtyTracker.consumptionVersion;
  }

  private _syncOrders(prepared: PreparedLayer, resource: GpuLayer): void {
    const orderCapacity = Math.max(64, prepared.gpuMain ? 0 : prepared.mainCount, prepared.gpuShadow ? 0 : prepared.shadowCount);

    if (resource.orderCapacity < orderCapacity) {
      const device = this._device!;
      const next = Math.max(orderCapacity, resource.orderCapacity * 2);
      const orderBytes = next * 4;

      if (orderBytes > device.limits.maxStorageBufferBindingSize || orderBytes > device.limits.maxBufferSize) {
        throw new RangeError('Spatial visibility order buffer exceeds native WebGPU storage limits.');
      }

      this._flush();
      const { buffers, bytes } = allocateGpuBuffers(device, [
        { size: orderBytes, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST, label: 'spatial-visible' },
        { size: orderBytes, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST, label: 'spatial-casters' },
      ]);
      this._allocate(bytes);
      resource.mainOrder.destroy();
      resource.shadowOrder.destroy();
      this._free(resource.orderCapacity * 8);
      resource.mainOrder = buffers[0]!;
      resource.shadowOrder = buffers[1]!;
      resource.bytes += (next - resource.orderCapacity) * 8;
      resource.orderCapacity = next;
      resource.mainVersion = resource.shadowVersion = -1;
      resource.mainGroup = resource.shadowGroup = null;
    }

    if (!prepared.gpuMain && resource.mainVersion !== prepared.mainVersion) {
      this._uploadOrder(resource.mainOrder, prepared.mainOrder, prepared.mainCount);
      resource.mainVersion = prepared.mainVersion;
    }

    if (!prepared.gpuShadow && resource.shadowVersion !== prepared.shadowVersion) {
      this._uploadOrder(resource.shadowOrder, prepared.shadowOrder, prepared.shadowCount);
      resource.shadowVersion = prepared.shadowVersion;
    }
  }

  private _syncControl(prepared: PreparedLayer, resource: GpuLayer): void {
    samplingMasks(this._backend, prepared.textures, this._masks);
    const useArray = prepared.textures.textureArray != null ? 1 : 0;
    const words = resource.controlWords;
    const population = prepared.source._population;
    const populationVersion = population === null ? 0 : prepared.source._populationRevision;

    if (
      resource.populationVersion !== populationVersion ||
      words[3] !== useArray ||
      words[4] !== this._masks[0] ||
      words[5] !== this._masks[1] ||
      words[6] !== this._masks[2] ||
      words[7] !== this._masks[3]
    ) {
      resource.populationVersion = populationVersion;
      writeDrawControls(words, this._controlStride / 4, useArray, this._masks, population);
      this._uploadBuffer(resource.control, words, 'uniformUploadedBytes');
    }
  }

  private _sceneGroup(resource: GpuLayer, order: GPUBuffer, offset = 0, size = order.size): GPUBindGroup {
    return this._device!.createBindGroup({
      layout: this._shared!.sceneLayout,
      entries: [
        { binding: 0, resource: { buffer: this._scene! } },
        { binding: 1, resource: { buffer: resource.control, size: drawControlBytes } },
        { binding: 2, resource: { buffer: resource.instance } },
        { binding: 3, resource: { buffer: order, offset, size } },
      ],
    });
  }

  private _uploadInstanceRange(buffer: GPUBuffer, data: Float32Array, start: number, count: number, transformOnly = false): void {
    if (count === 0) {
      return;
    }

    const offset = start * instanceBytes;
    const bytes = transformOnly ? 48 : count * instanceBytes;
    this._uploadBuffer(buffer, data, 'instanceUploadedBytes', offset, bytes);
    this._metrics.dirtyUploadRanges++;
  }

  private _uploadOrder(buffer: GPUBuffer, data: Uint32Array, count: number): void {
    this._uploadBuffer(buffer, data, 'orderUploadedBytes', 0, count * 4);
  }

  /** Upload the same byte range of a persistent CPU view and its GPU buffer, with one accounting path. */
  private _uploadBuffer(
    buffer: GPUBuffer,
    data: Float32Array | Uint32Array | Uint8Array,
    metric: 'geometryUploadedBytes' | 'instanceUploadedBytes' | 'orderUploadedBytes' | 'uniformUploadedBytes',
    offset = 0,
    bytes = data.byteLength,
  ): void {
    if (bytes > 0) {
      this._device!.queue.writeBuffer(buffer, offset, data.buffer, data.byteOffset + offset, bytes);
      this._backend.resourceAccounting.recordBufferUpload(bytes);
      this._metrics[metric] += bytes;
    }
  }

  private _array(source: TextureArray3D): GpuArray {
    const device = this._device!;
    let resource = this._arrays.get(source);

    if (resource === undefined) {
      if (
        source.width > device.limits.maxTextureDimension2D ||
        source.height > device.limits.maxTextureDimension2D ||
        source.layers.length > device.limits.maxTextureArrayLayers
      ) {
        throw new RangeError('TextureArray3D exceeds the native adapter limits.');
      }

      const texture = device.createTexture({
        size: [source.width, source.height, source.layers.length],
        format: 'rgba8unorm',
        usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST,
      });
      const filter = source.nearest ? 'nearest' : 'linear';

      try {
        resource = {
          texture,
          view: texture.createView({ dimension: '2d-array' }),
          sampler: device.createSampler({ minFilter: filter, magFilter: filter }),
          version: -1,
          bytes: source.width * source.height * source.layers.length * 4,
          release: source.onDestroy.subscribe(() => this._disposeArray(source)),
        };
      } catch (error) {
        texture.destroy();

        throw error;
      }

      this._allocate(resource.bytes);
      this._arrays.set(source, resource);
    }

    if (resource.version !== source.version) {
      for (let layer = 0; layer < source.layers.length; layer++) {
        device.queue.writeTexture(
          { texture: resource.texture, origin: [0, 0, layer] },
          source.layers[layer]!,
          { bytesPerRow: source.width * 4, rowsPerImage: source.height },
          [source.width, source.height, 1],
        );
      }

      resource.version = source.version;
      this._backend.resourceAccounting.recordTextureUpload(resource.bytes);
      this._metrics.textureUploadedBytes += resource.bytes;
    }

    return resource;
  }

  private _module(shader: SpatialShader | null): GPUShaderModule {
    let resource = this._modules.get(shader);

    if (resource === undefined) {
      const attributes = shader?.attributes ?? [];
      let defaults: GPUBuffer | null = null;

      if (attributes.length > 0) {
        const data = new Float32Array(64);

        for (const attribute of attributes) {
          data.set(attribute.defaultValue ?? [], attribute.location * 4);
        }

        defaults = this._buffer(data.byteLength, GPUBufferUsage.VERTEX | GPUBufferUsage.COPY_DST, 'spatial-attribute-defaults');
        this._uploadBuffer(defaults, data, 'geometryUploadedBytes');
      }

      resource = {
        module: this._device!.createShaderModule({
          code: shader?.gpuSource ?? spatialShaderSources.gpu,
          label: shader?.label ?? 'spatial-builtin',
        }),
        release: shader?.onDestroy.subscribe(() => this._disposeShader(shader)) ?? null,
        defaults,
      };
      this._modules.set(shader, resource);
      this._metrics.cachedShaders++;
    }

    return resource.module;
  }

  private _pipeline(
    run: SpatialDrawRun,
    mode: DrawMode,
    frame: SpatialFrame,
    shader: SpatialShader | null,
    formats?: GPUTextureFormat[],
  ): GPURenderPipeline {
    const target = mode === 'shadow' ? this._shadow! : frame.target;
    const source = run.layer.source;
    const geometry = this._geometries.get(source.geometry)!;
    const samples = mode === 'wboit' || mode === 'capture' ? 1 : this._backend.getRenderTargetSampleCount(target);
    const format = this._backend.getTextureFormat(target);
    const mask = this._layers.get(source)!.tableMask;
    const key = `${shader?.id ?? 0}/${mode}/${formats?.join(',') ?? format}/${samples}/${source.cullMode}/${run.reflected ? 1 : 0}/${mask}`;
    let pipeline = geometry.pipelines.get(key);

    if (pipeline !== undefined) {
      return pipeline;
    }

    const module = this._module(shader);
    const missing = (shader?.attributes ?? []).filter(
      attribute => !source.geometry.attributes.some(value => value.location === attribute.location),
    );
    const buffers: GPUVertexBufferLayout[] = [geometry.layout];

    if (missing.length > 0) {
      buffers.push({
        arrayStride: 0,
        attributes: missing.map(attribute => ({
          shaderLocation: attribute.location,
          offset: attribute.location * 16,
          format: attribute.components === 1 ? 'float32' : `float32x${attribute.components}`,
        })),
      });
    }

    pipeline = createWebGpuSpatialPipeline(
      this._device!,
      this._tableLayouts.get(mask)!.pipeline,
      module,
      buffers,
      mode,
      format,
      samples,
      source.cullMode,
      run.reflected,
      `${shader?.label ?? 'spatial'}-${mode}`,
      formats?.map(captureFormat => ({ format: captureFormat })),
    );
    geometry.pipelines.set(key, pipeline);
    this._metrics.cachedPipelines++;

    return pipeline;
  }

  private _tableGroup(prepared: PreparedLayer, resource: GpuLayer): GPUBindGroup {
    const vertex = prepared.textures.deformationTextures;
    let mask = vertex ? 0x1000 : 0;
    resource.tableViews.length = vertex ? 15 : 12;
    // Keep reuse local to this table; native views and sampling state can change between frames.
    let previousTexture: Texture | RenderTexture | null = null;
    let view: GPUTextureView | null = null;
    let defaultSampler: GPUSampler | null = null;
    let textureNonfilterable = false;

    for (let index = 0; index < resource.tableViews.length; index++) {
      const texture = index < 12 ? (prepared.textures.textures[index] ?? Texture.white) : vertex![index - 12]!;

      if (texture !== previousTexture) {
        previousTexture = texture;
        textureNonfilterable = this._backend.isNonFilterableTexture(texture);
        const binding = this._backend.getTextureBinding(texture);
        view = binding.view;
        defaultSampler = binding.sampler;
      }

      if (textureNonfilterable && index < 12) {
        mask |= 1 << index;
      }

      let sampler = defaultSampler;
      const options = prepared.textures.samplers?.[index];

      if (options != null) {
        const key = spatialSamplerKey(options, textureNonfilterable);
        sampler = this._samplers.get(key) ?? null;

        if (sampler === null) {
          sampler = this._device!.createSampler(spatialGpuSamplerDescriptor(options));
          this._samplers.set(key, sampler);
        }
      }

      if (resource.tableViews[index] !== view || resource.tableSamplers[index] !== sampler) {
        // A later resolution may reject; the retry must rebuild from these stored handles.
        resource.tableGroup = null;
        resource.tableViews[index] = view;
        resource.tableSamplers[index] = sampler;
      }
    }

    if (resource.tableMask !== mask) {
      resource.tableMask = mask;
      resource.tableGroup = null;
    }

    if (!this._tableLayouts.has(mask)) {
      const { sceneLayout, materialLayout } = this._shared!;
      this._tableLayouts.set(mask, createWebGpuSpatialTableLayout(this._device!, sceneLayout, materialLayout, mask));
    }

    if (resource.tableGroup === null) {
      resource.tableGroup = createWebGpuSpatialTableBindGroup(
        this._device!,
        this._tableLayouts.get(mask)!.table,
        resource.tableViews,
        resource.tableSamplers,
      );
    }

    return resource.tableGroup;
  }

  private _materialGroup(prepared: PreparedLayer, resource: GpuLayer, mode: DrawMode, frame: SpatialFrame): GPUBindGroup {
    const textureArray = prepared.textures.textureArray;
    const arrayResource = textureArray != null ? this._arrays.get(textureArray)! : null;
    const array = arrayResource?.view ?? this._fallbackArrayView!;
    const sampler = arrayResource?.sampler ?? this._shared!.linearSampler;
    const shadow =
      mode !== 'shadow' && frame.uniforms[35]! > 0
        ? this._backend.getTextureBinding(this._shadow!.depthTexture!).view
        : this._fallbackDepthView!;
    const depth = mode === 'wboit' ? this._backend.getTextureBinding(frame.target.depthTexture!).view : this._fallbackDepthView!;

    return resolveWebGpuSpatialMaterialGroup(
      this._device!,
      this._shared!.materialLayout,
      resource.materialGroups,
      spatialMaterialGroupIndices[mode],
      sampler,
      array,
      shadow,
      depth,
      this._lights.view,
    );
  }

  private _draw(pass: GPURenderPassEncoder, run: SpatialDrawRun, mode: DrawMode, frame: SpatialFrame, formats?: GPUTextureFormat[]): void {
    const source = run.layer.source;
    const geometry = this._geometries.get(source.geometry)!;
    const resource = this._layers.get(source)!;
    const table = resource.tableGroup!;
    const material = this._materialGroup(run.layer, resource, mode, frame);
    const shader = mode === 'capture' ? spatialCaptureShader(frame.illumination!, source.material.shader) : source.material.shader;
    pass.setPipeline(this._pipeline(run, mode, frame, shader, formats));
    this._dynamicOffset[0] = drawModeIndex[mode] * this._controlStride;
    const gpuVisibility = mode === 'shadow' ? run.layer.gpuShadow : run.layer.gpuMain;
    const selection = (mode === 'shadow' ? 2 : 0) + (run.reflected ? 1 : 0);
    let group = mode === 'shadow' ? resource.shadowGroup : resource.mainGroup;

    if (gpuVisibility) {
      const visibility = resource.visibility!;
      group = resource.visibilityGroups[selection] ?? null;

      if (group === null) {
        group = this._sceneGroup(resource, visibility.order, selection * visibility.stride, visibility.stride);
        resource.visibilityGroups[selection] = group;
      }
    }

    pass.setBindGroup(0, group, this._dynamicOffset);
    pass.setBindGroup(1, material);
    pass.setBindGroup(2, table);
    pass.setVertexBuffer(0, geometry.vertex);
    const defaults = this._modules.get(shader)!.defaults;

    if (defaults !== null) {
      pass.setVertexBuffer(1, defaults);
    }

    pass.setIndexBuffer(geometry.index, source.geometry._rawIndices instanceof Uint32Array ? 'uint32' : 'uint16');

    if (gpuVisibility) {
      pass.drawIndexedIndirect(resource.visibility!.indirect, selection * 20);
      this._metrics.gpuIndirectDrawCalls++;
    } else {
      pass.drawIndexed(source.geometry.indexCount, run.count, 0, 0, run.first);
    }

    accountDraw(this._metrics, mode);
    this._backend.stats.drawCalls++;
    this._backend.passCoordinator.markPassDraws();
  }

  private _drawClear(pass: GPURenderPassEncoder, frame: SpatialFrame): void {
    const format = this._backend.getTextureFormat(frame.target);
    const samples = this._backend.getRenderTargetSampleCount(frame.target);
    const key = `${format}/${samples}`;
    let pipeline = this._clearPipelines.get(key);

    if (pipeline === undefined) {
      pipeline = this._device!.createRenderPipeline({
        layout: this._device!.createPipelineLayout({ bindGroupLayouts: [this._shared!.clearLayout] }),
        vertex: { module: this._shared!.clearModule, entryPoint: 'vs_main' },
        fragment: { module: this._shared!.clearModule, entryPoint: 'fs_main', targets: [{ format }] },
        primitive: { topology: 'triangle-list' },
        depthStencil: { format: 'depth24plus-stencil8', depthWriteEnabled: true, depthCompare: 'always' },
        multisample: { count: samples },
      });
      this._clearPipelines.set(key, pipeline);
    }

    this._uploadBuffer(this._clearColor!, frame.clear!, 'uniformUploadedBytes', 0, 16);
    pass.setPipeline(pipeline);
    pass.setBindGroup(0, this._shared!.clearGroup);
    pass.draw(3);
    this._metrics.drawCalls++;
    this._metrics.clearDrawCalls++;
    this._backend.stats.drawCalls++;
    this._backend.passCoordinator.markPassDraws();
  }

  private _drawWeighted(frame: SpatialFrame): void {
    if (this._weighted === null) {
      this._weighted = new MultiRenderTarget(frame.target.width, frame.target.height, {
        formats: [TextureFormat.Rgba16F, TextureFormat.Rgba8],
      });
    } else if (this._weighted.width !== frame.target.width || this._weighted.height !== frame.target.height) {
      this._weighted.resize(frame.target.width, frame.target.height);
    }

    const weighted = this._weighted;
    this._metrics.weightedExecution = 'mrt';
    // Native targets own the two attachments. Clear each through its own supported single-target pass,
    // then load both for MRT; no attachment mutation or private framebuffer/device state is involved.
    this._backend.passCoordinator.withChildPass(
      { target: weighted.attachment(0), view: null, load: 'clear', clearColor: transparentBlack, stencil: StencilAttachmentMode.None },
      () => {
        this._backend.passCoordinator.acquirePass();
      },
    );
    this._backend.passCoordinator.withChildPass(
      { target: weighted.attachment(1), view: null, load: 'clear', clearColor: opaqueWhite, stencil: StencilAttachmentMode.None },
      () => {
        this._backend.passCoordinator.acquirePass();
      },
    );
    this._backend.passCoordinator.withChildPass(
      { target: weighted, view: null, load: 'load', clearColor: null, stencil: StencilAttachmentMode.None },
      () => {
        const pass = this._backend.passCoordinator.acquirePass().pass;
        this._viewport(pass, frame);

        for (const run of frame.wboit) {
          this._draw(pass, run, 'wboit', frame);
        }

        drawSpatialNodes(frame, this._backend, weighted, true, this._metrics);
      },
    );
    const accumulation = this._backend.getTextureBinding(weighted.attachment(0)).view;
    const revealage = this._backend.getTextureBinding(weighted.attachment(1)).view;

    if (this._compositeGroup === null || this._compositeAccum !== accumulation || this._compositeReveal !== revealage) {
      this._compositeAccum = accumulation;
      this._compositeReveal = revealage;
      this._compositeGroup = this._device!.createBindGroup({
        layout: this._shared!.compositeLayout,
        entries: [
          { binding: 0, resource: this._shared!.linearSampler },
          { binding: 1, resource: accumulation },
          { binding: 2, resource: revealage },
        ],
      });
    }

    this._backend.passCoordinator.withChildPass(
      { target: frame.target, view: null, load: 'load', clearColor: null, stencil: StencilAttachmentMode.None },
      () => {
        const pass = this._backend.passCoordinator.acquirePass().pass;
        this._viewport(pass, frame);
        const format = this._backend.getTextureFormat(frame.target);
        const samples = this._backend.getRenderTargetSampleCount(frame.target);
        const key = `${format}/${samples}`;
        let pipeline = this._compositePipelines.get(key);

        if (pipeline === undefined) {
          pipeline = this._device!.createRenderPipeline({
            layout: this._device!.createPipelineLayout({ bindGroupLayouts: [this._shared!.compositeLayout] }),
            vertex: { module: this._shared!.compositeModule, entryPoint: 'vs_main' },
            fragment: { module: this._shared!.compositeModule, entryPoint: 'fs_main', targets: [{ format, blend: spatialSourceOver }] },
            primitive: { topology: 'triangle-list' },
            multisample: { count: samples },
          });
          this._compositePipelines.set(key, pipeline);
        }

        pass.setPipeline(pipeline);
        pass.setBindGroup(0, this._compositeGroup);
        pass.draw(3);
        this._metrics.drawCalls++;
        this._metrics.wboitCompositeDraws++;
        this._backend.stats.drawCalls++;
        this._backend.passCoordinator.markPassDraws();
      },
    );
  }

  private _viewport(pass: GPURenderPassEncoder, frame: SpatialFrame): void {
    const viewport = frame.viewport;
    pass.setViewport(viewport.x, viewport.y, viewport.width, viewport.height, 0, 1);
    pass.setScissorRect(viewport.x, viewport.y, viewport.width, viewport.height);
  }

  private _disposeShader(shader: SpatialShader | null): void {
    const resource = this._modules.get(shader);

    if (resource === undefined) {
      return;
    }

    this._flush();
    resource.release?.();
    resource.defaults?.destroy();
    this._free(resource.defaults?.size ?? 0);
    this._modules.delete(shader);
    this._metrics.cachedShaders--;
    const prefix = `${shader?.id ?? 0}/`;

    for (const geometry of this._geometries.values()) {
      for (const key of geometry.pipelines.keys()) {
        if (key.startsWith(prefix)) {
          geometry.pipelines.delete(key);
          this._metrics.cachedPipelines--;
        }
      }
    }
  }

  private _disposeGeometry(source: Geometry3D): void {
    const resource = this._geometries.get(source);

    if (resource === undefined) {
      return;
    }

    this._flush();
    resource.release();
    resource.vertex.destroy();
    resource.index.destroy();
    this._metrics.cachedPipelines -= resource.pipelines.size;
    resource.pipelines.clear();
    this._free(resource.bytes);
    this._geometries.delete(source);
  }

  private _disposeArray(source: TextureArray3D): void {
    const resource = this._arrays.get(source);

    if (resource === undefined) {
      return;
    }

    this._flush();
    resource.release();
    resource.texture.destroy();
    this._free(resource.bytes);
    this._arrays.delete(source);

    for (const layer of this._layers.values()) {
      layer.materialGroups.fill(null);
    }
  }

  private _buffer(bytes: number, usage: GPUBufferUsageFlags, label: string): GPUBuffer {
    return this._createBuffer(this._device!, bytes, usage, label);
  }

  private _createBuffer(device: GPUDevice, bytes: number, usage: GPUBufferUsageFlags, label: string): GPUBuffer {
    const buffer = device.createBuffer({ label, size: bytes, usage });
    this._allocate(bytes);

    return buffer;
  }

  private _allocate(bytes: number): void {
    this._backend.resourceAccounting.allocate(bytes);
    this._ownedBytes += bytes;
    this._metrics.gpuMemoryBytes += bytes;
  }

  private _free(bytes: number): void {
    if (bytes > 0) {
      this._backend.resourceAccounting.free(bytes);
      this._ownedBytes -= bytes;
      this._metrics.gpuMemoryBytes -= bytes;
    }
  }

  private _flush(): void {
    if (!this._backend.deviceLost) {
      this._backend.flushPending();
    }
  }
}
