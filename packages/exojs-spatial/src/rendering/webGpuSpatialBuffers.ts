import type { WebGpuBackend } from '@codexo/exojs/renderer-sdk';

import type { Geometry3D } from '#Geometry3D';
import type { InstancedMesh3D } from '#InstancedMesh3D';
import type { SpatialShader } from '#SpatialShader';

import viewportClear from './shaders/viewportClear.wgsl';
import composite from './shaders/wboitComposite.wgsl';
import { type DrawMode, instanceBytes, sceneUniformBytes, type SpatialFrameMetrics } from './spatialRendering';
import type { SpatialVisibilitySelection } from './spatialVisibility';

export interface GpuSpatialPipeline {
  readonly key: string;
  readonly pipeline: GPURenderPipeline;
  users: number;
}

export interface GpuGeometry {
  vertex: GPUBuffer;
  index: GPUBuffer;
  paddedIndices: Uint8Array | null;
  version: number;
  bytes: number;
  layout: GPUVertexBufferLayout;
  pipelines: Map<string, GpuSpatialPipeline>;
  release: () => void;
}
export interface GpuMaterialGroup {
  group: GPUBindGroup;
  array: GPUTextureView;
  shadow: GPUTextureView;
  depth: GPUTextureView;
  lights: GPUTextureView;
  sampler: GPUSampler;
}
export interface GpuLayer {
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
  populationVersion: number;
  materialGroups: Array<GpuMaterialGroup | null>;
  tableViews: Array<GPUTextureView | null>;
  tableSamplers: Array<GPUSampler | null>;
  tableGroup: GPUBindGroup | null;
  tableMask: number;
  visibility: SpatialVisibilitySelection | null;
  visibilityGroups: Array<GPUBindGroup | null>;
}
export interface GpuArray {
  texture: GPUTexture;
  view: GPUTextureView;
  sampler: GPUSampler;
  version: number;
  bytes: number;
  release: () => void;
}
export interface GpuShader {
  module: GPUShaderModule;
  release: (() => void) | null;
  defaults: GPUBuffer | null;
}

export const visibilityViewsBytes = 384;
const maximumFloat = 3.402823466e38;
/** DrawControl: eight words followed by the population matrix. */
export const drawControlBytes = 80;

/** Fill one DrawControl per draw mode, each `stride` words apart. */
export const writeDrawControls = (
  words: Uint32Array,
  stride: number,
  useArray: number,
  masks: Uint32Array,
  population: Float32Array | null,
): void => {
  const floats = new Float32Array(words.buffer, words.byteOffset, words.length);
  words.fill(0);

  for (let mode = 0; mode < 4; mode++) {
    const offset = mode * stride;
    words[offset + 1] = mode === 3 ? 1 : 0;
    words[offset + 2] = mode;
    words[offset + 3] = useArray;
    words.set(masks, offset + 4);

    if (population !== null) {
      words[offset] = 1;
      floats.set(population, offset + 8);
    }
  }
};

export const spatialSourceOver: GPUBlendState = {
  color: { srcFactor: 'one', dstFactor: 'one-minus-src-alpha', operation: 'add' },
  alpha: { srcFactor: 'one', dstFactor: 'one-minus-src-alpha', operation: 'add' },
};
export const spatialAccumulate: GPUBlendState = {
  color: { srcFactor: 'one', dstFactor: 'one', operation: 'add' },
  alpha: { srcFactor: 'one', dstFactor: 'one', operation: 'add' },
};
export const spatialReveal: GPUBlendState = {
  color: { srcFactor: 'zero', dstFactor: 'one-minus-src', operation: 'add' },
  alpha: { srcFactor: 'zero', dstFactor: 'one-minus-src-alpha', operation: 'add' },
};
export const spatialFragmentEntries: Readonly<Record<DrawMode, string>> = {
  opaque: 'fragmentMain',
  transparent: 'fragmentMain',
  shadow: 'shadowFragmentMain',
  wboit: 'weightedFragmentMain',
  capture: 'surfaceFragmentMain',
};
export const spatialMaterialGroupIndices: Readonly<Record<DrawMode, number>> = {
  opaque: 1,
  transparent: 1,
  shadow: 0,
  wboit: 2,
  capture: 1,
};

export interface WebGpuSpatialSharedLayouts {
  readonly sceneLayout: GPUBindGroupLayout;
  readonly materialLayout: GPUBindGroupLayout;
  readonly clearLayout: GPUBindGroupLayout;
  readonly clearGroup: GPUBindGroup;
  readonly clearModule: GPUShaderModule;
  readonly compositeLayout: GPUBindGroupLayout;
  readonly compositeModule: GPUShaderModule;
  readonly linearSampler: GPUSampler;
}

/** Create the immutable per-device bind-group layouts, helper shaders and default linear sampler. */
export const createWebGpuSpatialSharedLayouts = (device: GPUDevice, clearColor: GPUBuffer): WebGpuSpatialSharedLayouts => {
  const stages = GPUShaderStage.VERTEX | GPUShaderStage.FRAGMENT;
  const sceneLayout = device.createBindGroupLayout({
    entries: [
      { binding: 0, visibility: stages, buffer: { type: 'uniform', minBindingSize: sceneUniformBytes } },
      { binding: 1, visibility: stages, buffer: { type: 'uniform', hasDynamicOffset: true, minBindingSize: drawControlBytes } },
      { binding: 2, visibility: GPUShaderStage.VERTEX, buffer: { type: 'read-only-storage' } },
      { binding: 3, visibility: GPUShaderStage.VERTEX, buffer: { type: 'read-only-storage' } },
    ],
  });
  const materialLayout = device.createBindGroupLayout({
    entries: [
      { binding: 0, visibility: GPUShaderStage.FRAGMENT, sampler: { type: 'filtering' } },
      { binding: 1, visibility: GPUShaderStage.FRAGMENT, texture: { sampleType: 'float', viewDimension: '2d-array' } },
      { binding: 2, visibility: GPUShaderStage.FRAGMENT, texture: { sampleType: 'depth' } },
      { binding: 3, visibility: GPUShaderStage.FRAGMENT, texture: { sampleType: 'depth' } },
      { binding: 4, visibility: GPUShaderStage.FRAGMENT, texture: { sampleType: 'uint' } },
    ],
  });
  const clearLayout = device.createBindGroupLayout({
    entries: [{ binding: 0, visibility: GPUShaderStage.FRAGMENT, buffer: { type: 'uniform' } }],
  });
  const clearGroup = device.createBindGroup({
    layout: clearLayout,
    entries: [{ binding: 0, resource: { buffer: clearColor } }],
  });
  const clearModule = device.createShaderModule({ code: viewportClear, label: 'spatial-viewport-clear' });
  const compositeLayout = device.createBindGroupLayout({
    entries: [
      { binding: 0, visibility: GPUShaderStage.FRAGMENT, sampler: { type: 'filtering' } },
      { binding: 1, visibility: GPUShaderStage.FRAGMENT, texture: { sampleType: 'float' } },
      { binding: 2, visibility: GPUShaderStage.FRAGMENT, texture: { sampleType: 'float' } },
    ],
  });
  const compositeModule = device.createShaderModule({ code: composite, label: 'spatial-weighted-composite' });
  const linearSampler = device.createSampler({ minFilter: 'linear', magFilter: 'linear' });

  return { sceneLayout, materialLayout, clearLayout, clearGroup, clearModule, compositeLayout, compositeModule, linearSampler };
};

/** Reuse the cached material bind group at `index` while its sampler and every bound view are unchanged. */
export const resolveWebGpuSpatialMaterialGroup = (
  device: GPUDevice,
  layout: GPUBindGroupLayout,
  groups: Array<GpuMaterialGroup | null>,
  index: number,
  sampler: GPUSampler,
  array: GPUTextureView,
  shadow: GPUTextureView,
  depth: GPUTextureView,
  lights: GPUTextureView,
): GPUBindGroup => {
  const current = groups[index];

  if (
    current?.array === array &&
    current.sampler === sampler &&
    current.shadow === shadow &&
    current.depth === depth &&
    current.lights === lights
  ) {
    return current.group;
  }

  const group = device.createBindGroup({
    layout,
    entries: [
      { binding: 0, resource: sampler },
      { binding: 1, resource: array },
      { binding: 2, resource: shadow },
      { binding: 3, resource: depth },
      { binding: 4, resource: lights },
    ],
  });

  groups[index] = { group, array, sampler, shadow, depth, lights };

  return group;
};

/** Create the 12-slot texture/sampler table bind-group layout and pipeline layout for a filterability mask. */
export const createWebGpuSpatialTableLayout = (
  device: GPUDevice,
  sceneLayout: GPUBindGroupLayout,
  materialLayout: GPUBindGroupLayout,
  mask: number,
): { readonly table: GPUBindGroupLayout; readonly pipeline: GPUPipelineLayout } => {
  const entries: GPUBindGroupLayoutEntry[] = [];

  // The high bit selects three additional vertex-only loads. No extra fragment samplers.
  const count = mask & 0x1000 ? 15 : 12;

  for (let index = 0; index < count; index++) {
    const vertex = index >= 12;
    const nonfilterable = vertex || (mask & (1 << index)) !== 0;
    entries.push({
      binding: vertex ? index + 12 : index,
      visibility: vertex ? GPUShaderStage.VERTEX : GPUShaderStage.VERTEX | GPUShaderStage.FRAGMENT,
      texture: { sampleType: nonfilterable ? 'unfilterable-float' : 'float' },
    });

    if (!vertex) {
      entries.push({
        binding: index + 12,
        visibility: GPUShaderStage.FRAGMENT,
        sampler: { type: nonfilterable ? 'non-filtering' : 'filtering' },
      });
    }
  }

  const table = device.createBindGroupLayout({ entries });
  const pipeline = device.createPipelineLayout({ bindGroupLayouts: [sceneLayout, materialLayout, table] });

  return { table, pipeline };
};

/** Build the 12-slot texture/sampler table bind group from cached views and samplers. */
export const createWebGpuSpatialTableBindGroup = (
  device: GPUDevice,
  layout: GPUBindGroupLayout,
  views: ReadonlyArray<GPUTextureView | null>,
  samplers: ReadonlyArray<GPUSampler | null>,
): GPUBindGroup => {
  const entries: GPUBindGroupEntry[] = [];

  for (let index = 0; index < views.length; index++) {
    entries.push({ binding: index < 12 ? index : index + 12, resource: views[index]! });

    if (index < 12) {
      entries.push({ binding: index + 12, resource: samplers[index]! });
    }
  }

  return device.createBindGroup({ layout, entries });
};

export const uploadSpatialGeometry = (queue: GPUQueue, resource: GpuGeometry, source: Geometry3D, indexBytes: number): void => {
  const vertices = source._rawVertices;
  const indices = source._rawIndices;

  if (vertices.byteLength > 0) {
    queue.writeBuffer(resource.vertex, 0, vertices.buffer, vertices.byteOffset, vertices.byteLength);
  }

  // Only a partial final word needs staging. Never read past a borrowed subarray.
  if (indices.byteLength === indexBytes) {
    resource.paddedIndices = null;
    queue.writeBuffer(resource.index, 0, indices.buffer, indices.byteOffset, indexBytes);
  } else {
    const padded = (resource.paddedIndices ??= new Uint8Array(indexBytes));
    padded.set(new Uint8Array(indices.buffer, indices.byteOffset, indices.byteLength));
    queue.writeBuffer(resource.index, 0, padded.buffer, padded.byteOffset, indexBytes);
  }
};

/** Supply absent shader attributes through the constant defaults buffer. */
export const buildWebGpuSpatialVertexLayouts = (
  geometry: GpuGeometry,
  source: Geometry3D,
  shader: SpatialShader | null,
): GPUVertexBufferLayout[] => {
  const missing = (shader?.attributes ?? []).filter(attribute => !source.attributes.some(value => value.location === attribute.location));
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

  return buffers;
};

/** Build the vertex attribute list for a Geometry3D layout after checking device attribute limits. */
export const buildWebGpuSpatialVertexAttributes = (
  source: { readonly attributes: ReadonlyArray<{ readonly location: number; readonly components: number; readonly offset: number }> },
  maxVertexAttributes: number,
): GPUVertexAttribute[] => {
  const attributes: GPUVertexAttribute[] = [
    { shaderLocation: 0, offset: 0, format: 'float32x3' },
    { shaderLocation: 1, offset: 12, format: 'float32x3' },
    { shaderLocation: 2, offset: 24, format: 'float32x2' },
    { shaderLocation: 3, offset: 32, format: 'float32x4' },
  ];

  for (const attribute of source.attributes) {
    if (attribute.location >= maxVertexAttributes) {
      throw new RangeError('Spatial vertex attribute exceeds the device limit.');
    }

    attributes.push({
      shaderLocation: attribute.location,
      offset: attribute.offset,
      format: attribute.components === 1 ? 'float32' : (`float32x${attribute.components}` as GPUVertexFormat),
    });
  }

  return attributes;
};

/** Build the WebGPU render pipeline descriptor for a spatial draw pass. */
export const createWebGpuSpatialPipeline = (
  device: GPUDevice,
  layout: GPUPipelineLayout,
  module: GPUShaderModule,
  vertexLayouts: GPUVertexBufferLayout[],
  mode: DrawMode,
  format: GPUTextureFormat,
  samples: number,
  cullMode: GPUCullMode,
  reflected: boolean,
  label: string,
  captureTargets?: GPUColorTargetState[],
): GPURenderPipeline => {
  const vertexEntry = mode === 'shadow' ? 'shadowVertexMain' : 'vertexMain';
  const fragmentEntry = spatialFragmentEntries[mode];
  const targets: GPUColorTargetState[] =
    captureTargets ??
    (mode === 'wboit'
      ? [
          { format: 'rgba16float', blend: spatialAccumulate },
          { format: 'rgba8unorm', blend: spatialReveal },
        ]
      : [
          { format, ...(mode === 'transparent' ? { blend: spatialSourceOver } : {}), writeMask: mode === 'shadow' ? 0 : GPUColorWrite.ALL },
        ]);

  return device.createRenderPipeline({
    label,
    layout,
    vertex: { module, entryPoint: vertexEntry, buffers: vertexLayouts },
    fragment: { module, entryPoint: fragmentEntry, targets },
    primitive: { topology: 'triangle-list', cullMode, frontFace: reflected ? 'cw' : 'ccw' },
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
};

/** Read a WebGPU limit defensively so minimal mock adapters without optional fields fall back safely. */
export const readGpuLimit = (limits: GPUSupportedLimits, key: string, fallback: number): number => {
  const value = (limits as unknown as Record<string, number | undefined>)[key];

  return value ?? fallback;
};

/** Validate the WebGPU device limits required by the native spatial renderer before allocating resources. */
export const assertWebGpuSpatialLimits = (limits: GPUSupportedLimits): void => {
  if (limits.maxSampledTexturesPerShaderStage < 16 || limits.maxSamplersPerShaderStage < 13) {
    throw new Error('Spatial rendering requires sixteen sampled textures and thirteen samplers per stage.');
  }

  const vertexStorage = readGpuLimit(limits, 'maxStorageBuffersInVertexStage', limits.maxStorageBuffersPerShaderStage);

  if (limits.maxStorageBuffersPerShaderStage < 2 || vertexStorage < 2) {
    throw new Error('Spatial rendering requires at least two vertex-stage storage buffers.');
  }

  if (readGpuLimit(limits, 'maxBindGroups', 3) < 3 || readGpuLimit(limits, 'maxUniformBuffersPerShaderStage', 2) < 2) {
    throw new Error('Spatial rendering requires at least three bind groups and two uniform buffers per stage.');
  }
};

/** Check whether a WebGPU device can execute optional GPU visibility compaction for `source`. */
export const supportsWebGpuSpatialVisibility = (device: GPUDevice, source: InstancedMesh3D): boolean => {
  const limits = device.limits;
  const alignment = Math.max(64, limits.minStorageBufferOffsetAlignment / 4);
  const capacity = Math.max(alignment, Math.ceil(source.capacity / alignment) * alignment);
  const instanceSize = Math.max(64, Math.ceil(source.capacity / 64) * 64) * instanceBytes;
  const orderSize = capacity * 16;
  const vertexStorage = readGpuLimit(limits, 'maxStorageBuffersInVertexStage', limits.maxStorageBuffersPerShaderStage);

  return (
    readGpuLimit(limits, 'maxUniformBufferBindingSize', visibilityViewsBytes) >= visibilityViewsBytes &&
    limits.maxStorageBuffersPerShaderStage >= 4 &&
    vertexStorage >= 2 &&
    readGpuLimit(limits, 'maxUniformBuffersPerShaderStage', 2) >= 2 &&
    limits.maxComputeInvocationsPerWorkgroup >= 64 &&
    limits.maxComputeWorkgroupSizeX >= 64 &&
    Math.ceil(source.count / 64) <= limits.maxComputeWorkgroupsPerDimension &&
    Math.max(instanceSize, orderSize) <= limits.maxStorageBufferBindingSize &&
    Math.max(instanceSize, orderSize) <= limits.maxBufferSize &&
    Number.isFinite(source.geometry.boundingRadius) &&
    source.geometry.boundingRadius <= maximumFloat
  );
};

/** Allocate a buffer group atomically so callers only account for completed groups. */
export const allocateGpuBuffers = (
  device: GPUDevice,
  specs: readonly GPUBufferDescriptor[],
): { readonly buffers: GPUBuffer[]; readonly bytes: number } => {
  const buffers: GPUBuffer[] = [];
  let bytes = 0;

  try {
    for (const spec of specs) {
      buffers.push(device.createBuffer(spec));
      bytes += spec.size;
    }
  } catch (error) {
    for (const buffer of buffers) {
      buffer.destroy();
    }

    throw error;
  }

  return { buffers, bytes };
};

// Ordinary material groups need legal neutral bindings before a snapshot exists.
export const createSpatialFallbacks = (
  backend: WebGpuBackend,
  metrics: SpatialFrameMetrics,
): { array: GPUTexture; depth: GPUTexture; arrayView: GPUTextureView; depthView: GPUTextureView } => {
  const device = backend.device;
  let array: GPUTexture | undefined;
  let depth: GPUTexture | undefined;

  try {
    array = device.createTexture({
      size: [1, 1, 1],
      format: 'rgba8unorm',
      usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST,
    });

    const arrayView = array.createView({ dimension: '2d-array' });
    device.queue.writeTexture({ texture: array }, new Uint8Array([255, 255, 255, 255]), {}, [1, 1, 1]);
    backend.resourceAccounting.recordTextureUpload(4);
    metrics.textureUploadedBytes += 4;
    depth = device.createTexture({
      size: [1, 1],
      format: 'depth24plus',
      usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.RENDER_ATTACHMENT,
    });

    const depthView = depth.createView();
    const encoder = device.createCommandEncoder();
    encoder
      .beginRenderPass({
        colorAttachments: [],
        depthStencilAttachment: { view: depthView, depthLoadOp: 'clear', depthStoreOp: 'store', depthClearValue: 1 },
      })
      .end();
    // Clearing the internal 1x1 fallback depth target must not mark an unrelated active target as written.
    backend.submit(encoder.finish(), false);

    return { array, depth, arrayView, depthView };
  } catch (error) {
    array?.destroy();
    depth?.destroy();

    throw error;
  }
};
