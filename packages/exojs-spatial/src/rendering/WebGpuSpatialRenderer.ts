import { Color, MultiRenderTarget, RenderTexture, Texture, TextureFormat } from '@codexo/exojs';
import { StencilAttachmentMode, type WebGpuBackend } from '@codexo/exojs/renderer-sdk';

import type { Geometry3D } from '#Geometry3D';
import type { InstancedMesh3D } from '#InstancedMesh3D';
import type { SpatialShader } from '#SpatialShader';
import type { TextureArray3D } from '#TextureArray3D';

import viewportClear from './shaders/viewportClear.wgsl';
import composite from './shaders/wboitComposite.wgsl';
import {
  accountDraw,
  type DrawMode,
  drawModeIndex,
  instanceBytes,
  instancesPerRow,
  type PreparedLayer,
  samplingMasks,
  sceneUniformBytes,
  type SpatialDrawRun,
  type SpatialFrame,
  type SpatialFrameMetrics,
} from './spatialRendering';
import { spatialShaderSources } from './spatialShaderSources';
import type { SpatialVisibilityExecutor, SpatialVisibilityProvider, SpatialVisibilitySelection } from './spatialVisibility';

interface GpuGeometry {
  vertex: GPUBuffer;
  index: GPUBuffer;
  indexBytes: Uint8Array;
  version: number;
  bytes: number;
  layout: GPUVertexBufferLayout;
  pipelines: Map<string, GPURenderPipeline>;
  release: () => void;
}
interface GpuMaterialGroup {
  group: GPUBindGroup;
  array: GPUTextureView;
  shadow: GPUTextureView;
  depth: GPUTextureView;
  sampler: GPUSampler;
}
interface GpuLayer {
  instance: GPUBuffer;
  mainOrder: GPUBuffer;
  shadowOrder: GPUBuffer;
  control: GPUBuffer;
  capacity: number;
  orderCapacity: number;
  mainVersion: number;
  shadowVersion: number;
  dataVersion: number;
  appearanceVersion: number;
  consumptionVersion: number;
  bytes: number;
  mainGroup: GPUBindGroup | null;
  shadowGroup: GPUBindGroup | null;
  controlWords: Uint32Array;
  materialGroups: Array<GpuMaterialGroup | null>;
  tableViews: Array<GPUTextureView | null>;
  tableSamplers: Array<GPUSampler | null>;
  tableGroup: GPUBindGroup | null;
  tableMask: number;
  visibility: SpatialVisibilitySelection | null;
  visibilityGroups: Array<GPUBindGroup | null>;
}
interface GpuArray {
  texture: GPUTexture;
  view: GPUTextureView;
  sampler: GPUSampler;
  version: number;
  bytes: number;
  release: () => void;
}
interface GpuShader {
  module: GPUShaderModule;
  release: (() => void) | null;
}

const sourceOver: GPUBlendState = {
  color: { srcFactor: 'one', dstFactor: 'one-minus-src-alpha', operation: 'add' },
  alpha: { srcFactor: 'one', dstFactor: 'one-minus-src-alpha', operation: 'add' },
};
const accumulate: GPUBlendState = {
  color: { srcFactor: 'one', dstFactor: 'one', operation: 'add' },
  alpha: { srcFactor: 'one', dstFactor: 'one', operation: 'add' },
};
const reveal: GPUBlendState = {
  color: { srcFactor: 'zero', dstFactor: 'one-minus-src', operation: 'add' },
  alpha: { srcFactor: 'zero', dstFactor: 'one-minus-src-alpha', operation: 'add' },
};
const fragmentEntries: Readonly<Record<DrawMode, string>> = {
  opaque: 'fragmentMain',
  transparent: 'fragmentMain',
  shadow: 'shadowFragmentMain',
  wboit: 'weightedFragmentMain',
};
const materialGroupIndices: Readonly<Record<DrawMode, number>> = { opaque: 1, transparent: 1, shadow: 0, wboit: 2 };
const transparentBlack = new Color(0, 0);
const opaqueWhite = new Color(0xffffff);

/** Native WebGPU execution. Uniform controls have stable per-population slots, never a wrapping draw ring. */
export class WebGpuSpatialRenderer {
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
  private _sceneLayout: GPUBindGroupLayout | null = null;
  private _materialLayout: GPUBindGroupLayout | null = null;
  private _clearLayout: GPUBindGroupLayout | null = null;
  private _clearGroup: GPUBindGroup | null = null;
  private _clearModule: GPUShaderModule | null = null;
  private _compositeLayout: GPUBindGroupLayout | null = null;
  private _compositeModule: GPUShaderModule | null = null;
  private _compositeGroup: GPUBindGroup | null = null;
  private _compositeAccum: GPUTextureView | null = null;
  private _compositeReveal: GPUTextureView | null = null;
  private _fallbackDepth: GPUTexture | null = null;
  private _fallbackDepthView: GPUTextureView | null = null;
  private _fallbackArray: GPUTexture | null = null;
  private _fallbackArrayView: GPUTextureView | null = null;
  private _linearSampler: GPUSampler | null = null;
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
      source.transparencyMode === 'sorted' ||
      (source.transparencyMode === 'wboit' && !weighted)
    ) {
      return false;
    }

    return this._gpuVisibility.supports(this._backend.device, source);
  }

  public render(frame: SpatialFrame): void {
    this._initialize();
    const device = this._device!;
    device.queue.writeBuffer(this._scene!, 0, frame.uniforms.buffer, frame.uniforms.byteOffset, sceneUniformBytes);
    this._backend.resourceAccounting.recordBufferUpload(sceneUniformBytes);
    this._metrics.uniformUploadedBytes += sceneUniformBytes;
    let visibilityPrepared = false;

    for (const layer of frame.layers) {
      if (layer.mainCount === 0 && layer.shadowCount === 0) {
        continue;
      }

      this._geometry(layer.source.geometry);
      const resource = this._syncLayer(layer);

      if (layer.gpuMain || layer.gpuShadow) {
        if (!visibilityPrepared) {
          this._visibility ??= this._gpuVisibility!.create(this._backend, this._metrics);
          this._visibility.beginFrame(frame.mainFrustum, frame.shadowFrustum);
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

    if (visibilityPrepared) {
      this._visibility!.dispatch();
    }

    if (frame.uniforms[35]! > 0 && this._shadow?.width !== frame.shadowMapSize) {
      this._shadow?.destroy();
      this._shadow = new RenderTexture(frame.shadowMapSize, frame.shadowMapSize, { depth: true });
    }

    if (frame.uniforms[35]! > 0 && frame.renderShadow) {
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

    this._backend.passCoordinator.withChildPass(
      { target: frame.target, view: null, load: 'load', clearColor: null, stencil: StencilAttachmentMode.None },
      () => {
        this._backend.passCoordinator.withDepthWrites(() => {
          const pass = this._backend.passCoordinator.acquirePass().pass;
          this._viewport(pass, frame);

          if (frame.clear !== null) {
            this._drawClear(pass, frame);
          }

          for (const run of frame.opaque) {
            this._draw(pass, run, 'opaque', frame);
          }

          for (const run of frame.transparent) {
            this._draw(pass, run, 'transparent', frame);
          }
        });
      },
    );

    if (frame.wboit.length > 0) {
      this._drawWeighted(frame);
    }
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
    this._scene = this._clearColor = this._fallbackDepth = this._fallbackArray = null;
    this._fallbackArrayView = this._fallbackDepthView = null;
    this._sceneLayout = this._materialLayout = this._clearLayout = this._compositeLayout = null;
    this._clearGroup = this._compositeGroup = null;
    this._clearModule = this._compositeModule = null;
    this._compositeAccum = this._compositeReveal = null;
    this._linearSampler = null;
    this._clearPipelines.clear();
    this._compositePipelines.clear();
    this._tableLayouts.clear();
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

  public destroy(): void {
    this.reset();
  }

  private _initialize(): void {
    if (this._device === this._backend.device) {
      return;
    }

    if (this._device !== null) {
      this.reset();
    }

    const device = this._backend.device;
    this._device = device;

    if (device.limits.maxSampledTexturesPerShaderStage < 15 || device.limits.maxSamplersPerShaderStage < 13) {
      throw new Error('Spatial rendering requires fifteen sampled textures and thirteen samplers per stage.');
    }

    this._controlStride = Math.max(32, device.limits.minUniformBufferOffsetAlignment);
    this._scene = this._buffer(sceneUniformBytes, GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST, 'spatial-scene');
    this._clearColor = this._buffer(16, GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST, 'spatial-clear');
    const stages = GPUShaderStage.VERTEX | GPUShaderStage.FRAGMENT;
    this._sceneLayout = device.createBindGroupLayout({
      entries: [
        { binding: 0, visibility: stages, buffer: { type: 'uniform', minBindingSize: sceneUniformBytes } },
        { binding: 1, visibility: stages, buffer: { type: 'uniform', hasDynamicOffset: true, minBindingSize: 32 } },
        { binding: 2, visibility: GPUShaderStage.VERTEX, buffer: { type: 'read-only-storage' } },
        { binding: 3, visibility: GPUShaderStage.VERTEX, buffer: { type: 'read-only-storage' } },
      ],
    });
    this._materialLayout = device.createBindGroupLayout({
      entries: [
        { binding: 0, visibility: GPUShaderStage.FRAGMENT, sampler: { type: 'filtering' } },
        { binding: 1, visibility: GPUShaderStage.FRAGMENT, texture: { sampleType: 'float', viewDimension: '2d-array' } },
        { binding: 2, visibility: GPUShaderStage.FRAGMENT, texture: { sampleType: 'depth' } },
        { binding: 3, visibility: GPUShaderStage.FRAGMENT, texture: { sampleType: 'depth' } },
      ],
    });
    this._clearLayout = device.createBindGroupLayout({
      entries: [{ binding: 0, visibility: GPUShaderStage.FRAGMENT, buffer: { type: 'uniform' } }],
    });
    this._clearGroup = device.createBindGroup({
      layout: this._clearLayout,
      entries: [{ binding: 0, resource: { buffer: this._clearColor } }],
    });
    this._clearModule = device.createShaderModule({ code: viewportClear, label: 'spatial-viewport-clear' });
    this._compositeLayout = device.createBindGroupLayout({
      entries: [
        { binding: 0, visibility: GPUShaderStage.FRAGMENT, sampler: { type: 'filtering' } },
        { binding: 1, visibility: GPUShaderStage.FRAGMENT, texture: { sampleType: 'float' } },
        { binding: 2, visibility: GPUShaderStage.FRAGMENT, texture: { sampleType: 'float' } },
      ],
    });
    this._compositeModule = device.createShaderModule({ code: composite, label: 'spatial-weighted-composite' });
    this._linearSampler = device.createSampler({ minFilter: 'linear', magFilter: 'linear' });
    this._fallbackArray = device.createTexture({
      size: [1, 1, 1],
      format: 'rgba8unorm',
      usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST,
    });
    this._fallbackArrayView = this._fallbackArray.createView({ dimension: '2d-array' });
    device.queue.writeTexture({ texture: this._fallbackArray }, new Uint8Array([255, 255, 255, 255]), {}, [1, 1, 1]);
    this._allocate(4);
    this._backend.resourceAccounting.recordTextureUpload(4);
    this._metrics.textureUploadedBytes += 4;
    this._fallbackDepth = device.createTexture({
      size: [1, 1],
      format: 'depth24plus',
      usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.RENDER_ATTACHMENT,
    });
    this._fallbackDepthView = this._fallbackDepth.createView();
    this._allocate(4);
    const encoder = device.createCommandEncoder();
    encoder
      .beginRenderPass({
        colorAttachments: [],
        depthStencilAttachment: { view: this._fallbackDepthView, depthLoadOp: 'clear', depthStoreOp: 'store', depthClearValue: 1 },
      })
      .end();
    this._backend.submit(encoder.finish());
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
      const attributes: GPUVertexAttribute[] = [
        { shaderLocation: 0, offset: 0, format: 'float32x3' },
        { shaderLocation: 1, offset: 12, format: 'float32x3' },
        { shaderLocation: 2, offset: 24, format: 'float32x2' },
        { shaderLocation: 3, offset: 32, format: 'float32x4' },
      ];

      for (const attribute of source.attributes) {
        if (attribute.location >= device.limits.maxVertexAttributes) {
          throw new RangeError('Spatial vertex attribute exceeds the device limit.');
        }

        attributes.push({
          shaderLocation: attribute.location,
          offset: attribute.offset,
          format: attribute.components === 1 ? 'float32' : `float32x${attribute.components}`,
        });
      }

      resource = {
        vertex: this._buffer(vertexBytes, GPUBufferUsage.VERTEX | GPUBufferUsage.COPY_DST, source.label),
        index: this._buffer(indexBytes, GPUBufferUsage.INDEX | GPUBufferUsage.COPY_DST, `${source.label}-indices`),
        indexBytes: new Uint8Array(indexBytes),
        version: -1,
        bytes: vertexBytes + indexBytes,
        layout: { arrayStride: source.stride, attributes },
        pipelines: new Map(),
        release: source._isImmutable ? () => undefined : source.onDestroy.subscribe(() => this._disposeGeometry(source)),
      };
      this._geometries.set(source, resource);
    } else if (resource.vertex.size !== vertexBytes || resource.index.size !== indexBytes) {
      this._flush();
      resource.vertex.destroy();
      resource.index.destroy();
      this._free(resource.bytes);
      resource.vertex = this._buffer(vertexBytes, GPUBufferUsage.VERTEX | GPUBufferUsage.COPY_DST, source.label);
      resource.index = this._buffer(indexBytes, GPUBufferUsage.INDEX | GPUBufferUsage.COPY_DST, `${source.label}-indices`);
      resource.indexBytes = new Uint8Array(indexBytes);
      resource.bytes = vertexBytes + indexBytes;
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

  private _syncLayer(prepared: PreparedLayer): GpuLayer {
    const source = prepared.source;
    const device = this._device!;
    const data = source.instanceData;
    const version = source.recordVersion;
    const capacity = Math.max(instancesPerRow, Math.ceil(source.capacity / instancesPerRow) * instancesPerRow);
    const bytes = capacity * instanceBytes;

    if (bytes > device.limits.maxStorageBufferBindingSize || bytes > device.limits.maxBufferSize) {
      throw new RangeError('Instance population exceeds native WebGPU storage limits.');
    }

    let resource = this._layers.get(source);

    if (resource === undefined) {
      const controlBytes = this._controlStride * 4;
      resource = {
        instance: this._buffer(bytes, GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST, source.label),
        mainOrder: this._buffer(256, GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST, 'spatial-visible'),
        shadowOrder: this._buffer(256, GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST, 'spatial-casters'),
        control: this._buffer(controlBytes, GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST, 'spatial-draw-controls'),
        capacity,
        orderCapacity: 64,
        mainVersion: -1,
        shadowVersion: -1,
        dataVersion: -1,
        appearanceVersion: -1,
        consumptionVersion: -1,
        bytes: bytes + 512 + controlBytes,
        mainGroup: null,
        shadowGroup: null,
        controlWords: new Uint32Array(controlBytes / 4),
        materialGroups: [null, null, null],
        tableViews: new Array<GPUTextureView | null>(12).fill(null),
        tableSamplers: new Array<GPUSampler | null>(12).fill(null),
        tableGroup: null,
        tableMask: 0,
        visibility: null,
        visibilityGroups: [null, null, null, null],
      };
      resource.controlWords.fill(0xffffffff);
      this._layers.set(source, resource);
    } else if (resource.capacity < capacity) {
      this._flush();
      resource.instance.destroy();
      this._free(resource.capacity * instanceBytes);
      resource.instance = this._buffer(bytes, GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST, source.label);
      resource.bytes += bytes - resource.capacity * instanceBytes;
      resource.capacity = capacity;
      resource.dataVersion = -1;
      resource.mainGroup = resource.shadowGroup = null;
      resource.visibilityGroups.fill(null);
    }

    if (resource.dataVersion !== version) {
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

  private _syncOrders(prepared: PreparedLayer, resource: GpuLayer): void {
    const orderCapacity = Math.max(64, prepared.gpuMain ? 0 : prepared.mainCount, prepared.gpuShadow ? 0 : prepared.shadowCount);

    if (resource.orderCapacity < orderCapacity) {
      this._flush();
      const next = Math.max(orderCapacity, resource.orderCapacity * 2);
      resource.mainOrder.destroy();
      resource.shadowOrder.destroy();
      this._free(resource.orderCapacity * 8);
      resource.mainOrder = this._buffer(next * 4, GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST, 'spatial-visible');
      resource.shadowOrder = this._buffer(next * 4, GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST, 'spatial-casters');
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

    if (
      words[3] !== useArray ||
      words[4] !== this._masks[0] ||
      words[5] !== this._masks[1] ||
      words[6] !== this._masks[2] ||
      words[7] !== this._masks[3]
    ) {
      words.fill(0);

      for (let mode = 0; mode < 4; mode++) {
        const offset = (mode * this._controlStride) / 4;
        words[offset] = 1;
        words[offset + 1] = mode === 3 ? 1 : 0;
        words[offset + 2] = mode;
        words[offset + 3] = useArray;
        words[offset + 4] = this._masks[0]!;
        words[offset + 5] = this._masks[1]!;
        words[offset + 6] = this._masks[2]!;
        words[offset + 7] = this._masks[3]!;
      }

      this._device!.queue.writeBuffer(resource.control, 0, words.buffer, words.byteOffset, words.byteLength);
      this._backend.resourceAccounting.recordBufferUpload(words.byteLength);
      this._metrics.uniformUploadedBytes += words.byteLength;
    }
  }

  private _sceneGroup(resource: GpuLayer, order: GPUBuffer, offset = 0, size = order.size): GPUBindGroup {
    return this._device!.createBindGroup({
      layout: this._sceneLayout!,
      entries: [
        { binding: 0, resource: { buffer: this._scene! } },
        { binding: 1, resource: { buffer: resource.control, size: 32 } },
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
    this._device!.queue.writeBuffer(buffer, offset, data.buffer, data.byteOffset + offset, bytes);
    this._backend.resourceAccounting.recordBufferUpload(bytes);
    this._metrics.instanceUploadedBytes += bytes;
    this._metrics.dirtyUploadRanges++;
  }

  private _uploadOrder(buffer: GPUBuffer, data: Uint32Array, count: number): void {
    if (count === 0) {
      return;
    }

    const bytes = count * 4;
    this._device!.queue.writeBuffer(buffer, 0, data.buffer, data.byteOffset, bytes);
    this._backend.resourceAccounting.recordBufferUpload(bytes);
    this._metrics.orderUploadedBytes += bytes;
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
      resource = {
        texture,
        view: texture.createView({ dimension: '2d-array' }),
        sampler: device.createSampler({ minFilter: filter, magFilter: filter }),
        version: -1,
        bytes: source.width * source.height * source.layers.length * 4,
        release: source.onDestroy.subscribe(() => this._disposeArray(source)),
      };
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
      resource = {
        module: this._device!.createShaderModule({
          code: shader?.gpuSource ?? spatialShaderSources.gpu,
          label: shader?.label ?? 'spatial-builtin',
        }),
        release: shader?.onDestroy.subscribe(() => this._disposeShader(shader)) ?? null,
      };
      this._modules.set(shader, resource);
      this._metrics.cachedShaders++;
    }

    return resource.module;
  }

  private _pipeline(run: SpatialDrawRun, mode: DrawMode, target: RenderTexture): GPURenderPipeline {
    const source = run.layer.source;
    const geometry = this._geometries.get(source.geometry)!;
    const shader = source.material.shader;
    const samples = mode === 'wboit' ? 1 : this._backend.getRenderTargetSampleCount(target);
    const format = this._backend.getTextureFormat(target);
    const mask = this._layers.get(source)!.tableMask;
    const key = `${shader?.id ?? 0}/${mode}/${format}/${samples}/${source.cullMode}/${run.reflected ? 1 : 0}/${mask}`;
    let pipeline = geometry.pipelines.get(key);

    if (pipeline !== undefined) {
      return pipeline;
    }

    const module = this._modules.get(shader)!.module;
    const vertexEntry = mode === 'shadow' ? 'shadowVertexMain' : 'vertexMain';
    const fragmentEntry = fragmentEntries[mode];
    const targets: GPUColorTargetState[] =
      mode === 'wboit'
        ? [
            { format: 'rgba16float', blend: accumulate },
            { format: 'rgba8unorm', blend: reveal },
          ]
        : [{ format, ...(mode === 'transparent' ? { blend: sourceOver } : {}), writeMask: mode === 'shadow' ? 0 : GPUColorWrite.ALL }];
    pipeline = this._device!.createRenderPipeline({
      label: `${shader?.label ?? 'spatial'}-${mode}`,
      layout: this._tableLayouts.get(mask)!.pipeline,
      vertex: { module, entryPoint: vertexEntry, buffers: [geometry.layout] },
      fragment: { module, entryPoint: fragmentEntry, targets },
      primitive: { topology: 'triangle-list', cullMode: source.cullMode, frontFace: run.reflected ? 'cw' : 'ccw' },
      ...(mode === 'wboit'
        ? {}
        : {
            depthStencil: {
              format: 'depth24plus-stencil8' as const,
              depthWriteEnabled: mode !== 'transparent',
              depthCompare: 'less-equal' as const,
            },
          }),
      multisample: { count: samples },
    });
    geometry.pipelines.set(key, pipeline);
    this._metrics.cachedPipelines++;

    return pipeline;
  }

  private _tableGroup(prepared: PreparedLayer, resource: GpuLayer): GPUBindGroup {
    let mask = 0;
    // Keep reuse local to this table; native views and sampling state can change between frames.
    let previousTexture: Texture | RenderTexture | null = null;
    let view: GPUTextureView | null = null;
    let sampler: GPUSampler | null = null;
    let textureNonfilterable = false;

    for (let index = 0; index < 12; index++) {
      const texture = prepared.textures.textures[index] ?? Texture.white;

      if (texture !== previousTexture) {
        previousTexture = texture;
        textureNonfilterable = this._backend.isNonFilterableTexture(texture);
        const binding = this._backend.getTextureBinding(texture);
        view = binding.view;
        sampler = binding.sampler;
      }

      if (textureNonfilterable) {
        mask |= 1 << index;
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
      const entries: GPUBindGroupLayoutEntry[] = [];

      for (let index = 0; index < 12; index++) {
        const nonfilterable = (mask & (1 << index)) !== 0;
        entries.push(
          { binding: index, visibility: GPUShaderStage.FRAGMENT, texture: { sampleType: nonfilterable ? 'unfilterable-float' : 'float' } },
          { binding: index + 12, visibility: GPUShaderStage.FRAGMENT, sampler: { type: nonfilterable ? 'non-filtering' : 'filtering' } },
        );
      }

      const table = this._device!.createBindGroupLayout({ entries });
      this._tableLayouts.set(mask, {
        table,
        pipeline: this._device!.createPipelineLayout({ bindGroupLayouts: [this._sceneLayout!, this._materialLayout!, table] }),
      });
    }

    if (resource.tableGroup === null) {
      const entries: GPUBindGroupEntry[] = [];

      for (let index = 0; index < 12; index++) {
        entries.push(
          { binding: index, resource: resource.tableViews[index]! },
          { binding: index + 12, resource: resource.tableSamplers[index]! },
        );
      }

      resource.tableGroup = this._device!.createBindGroup({ layout: this._tableLayouts.get(mask)!.table, entries });
    }

    return resource.tableGroup;
  }

  private _materialGroup(prepared: PreparedLayer, resource: GpuLayer, mode: DrawMode, frame: SpatialFrame): GPUBindGroup {
    const index = materialGroupIndices[mode];
    const textureArray = prepared.textures.textureArray;
    const arrayResource = textureArray != null ? this._arrays.get(textureArray)! : null;
    const array = arrayResource?.view ?? this._fallbackArrayView!;
    const sampler = arrayResource?.sampler ?? this._linearSampler!;
    const shadow =
      mode !== 'shadow' && frame.uniforms[35]! > 0
        ? this._backend.getTextureBinding(this._shadow!.depthTexture!).view
        : this._fallbackDepthView!;
    const depth = mode === 'wboit' ? this._backend.getTextureBinding(frame.target.depthTexture!).view : this._fallbackDepthView!;
    let material = resource.materialGroups[index];

    if (material?.array !== array || material.sampler !== sampler || material.shadow !== shadow || material.depth !== depth) {
      material = {
        array,
        sampler,
        shadow,
        depth,
        group: this._device!.createBindGroup({
          layout: this._materialLayout!,
          entries: [
            { binding: 0, resource: sampler },
            { binding: 1, resource: array },
            { binding: 2, resource: shadow },
            { binding: 3, resource: depth },
          ],
        }),
      };
      resource.materialGroups[index] = material;
    }

    return material.group;
  }

  private _draw(pass: GPURenderPassEncoder, run: SpatialDrawRun, mode: DrawMode, frame: SpatialFrame): void {
    const source = run.layer.source;
    const geometry = this._geometries.get(source.geometry)!;
    const resource = this._layers.get(source)!;
    const table = resource.tableGroup!;
    const material = this._materialGroup(run.layer, resource, mode, frame);
    pass.setPipeline(this._pipeline(run, mode, mode === 'shadow' ? this._shadow! : frame.target));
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
        layout: this._device!.createPipelineLayout({ bindGroupLayouts: [this._clearLayout!] }),
        vertex: { module: this._clearModule!, entryPoint: 'vs_main' },
        fragment: { module: this._clearModule!, entryPoint: 'fs_main', targets: [{ format }] },
        primitive: { topology: 'triangle-list' },
        depthStencil: { format: 'depth24plus-stencil8', depthWriteEnabled: true, depthCompare: 'always' },
        multisample: { count: samples },
      });
      this._clearPipelines.set(key, pipeline);
    }

    this._device!.queue.writeBuffer(this._clearColor!, 0, frame.clear!.buffer, frame.clear!.byteOffset, 16);
    this._backend.resourceAccounting.recordBufferUpload(16);
    this._metrics.uniformUploadedBytes += 16;
    pass.setPipeline(pipeline);
    pass.setBindGroup(0, this._clearGroup);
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
      },
    );
    const accumulation = this._backend.getTextureBinding(weighted.attachment(0)).view;
    const revealage = this._backend.getTextureBinding(weighted.attachment(1)).view;

    if (this._compositeGroup === null || this._compositeAccum !== accumulation || this._compositeReveal !== revealage) {
      this._compositeAccum = accumulation;
      this._compositeReveal = revealage;
      this._compositeGroup = this._device!.createBindGroup({
        layout: this._compositeLayout!,
        entries: [
          { binding: 0, resource: this._linearSampler! },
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
            layout: this._device!.createPipelineLayout({ bindGroupLayouts: [this._compositeLayout!] }),
            vertex: { module: this._compositeModule!, entryPoint: 'vs_main' },
            fragment: { module: this._compositeModule!, entryPoint: 'fs_main', targets: [{ format, blend: sourceOver }] },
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
    const buffer = this._device!.createBuffer({ label, size: bytes, usage });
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
