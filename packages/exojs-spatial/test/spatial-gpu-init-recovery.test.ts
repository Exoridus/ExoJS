import { Signal } from '@codexo/exojs';
import { WebGpuBackend } from '@codexo/exojs/renderer-sdk';
import { RenderTexture } from '@codexo/exojs/rendering';
import { afterAll, beforeAll, describe, expect, test, vi } from 'vitest';

const gpuFlagGlobals = {
  GPUBufferUsage: {
    MAP_READ: 0x0001,
    MAP_WRITE: 0x0002,
    COPY_SRC: 0x0004,
    COPY_DST: 0x0008,
    INDEX: 0x0010,
    VERTEX: 0x0020,
    UNIFORM: 0x0040,
    STORAGE: 0x0080,
    INDIRECT: 0x0100,
    QUERY_RESOLVE: 0x0200,
  },
  GPUShaderStage: { VERTEX: 0x1, FRAGMENT: 0x2, COMPUTE: 0x4 },
  GPUTextureUsage: { COPY_SRC: 0x01, COPY_DST: 0x02, TEXTURE_BINDING: 0x04, STORAGE_BINDING: 0x08, RENDER_ATTACHMENT: 0x10 },
  GPUColorWrite: { RED: 0x1, GREEN: 0x2, BLUE: 0x4, ALPHA: 0x8, ALL: 0xf },
} as const;

const savedGlobals = new Map<string, unknown>();

beforeAll(() => {
  for (const [name, value] of Object.entries(gpuFlagGlobals)) {
    if (!(name in globalThis)) {
      savedGlobals.set(name, undefined);
      (globalThis as Record<string, unknown>)[name] = value;
    }
  }
});

afterAll(() => {
  for (const [name, value] of savedGlobals) {
    if (value === undefined) {
      delete (globalThis as Record<string, unknown>)[name];
    } else {
      (globalThis as Record<string, unknown>)[name] = value;
    }
  }

  savedGlobals.clear();
});

import { Frustum } from '@codexo/exojs/math';
import { Matrix4 } from '@codexo/exojs/math';

import { Camera3D } from '#Camera3D';
import { Geometry3D } from '#Geometry3D';
import { createQuad3D } from '#geometryPrimitives';
import { gpuSpatialVisibility } from '#gpuSpatialVisibility';
import { InstancedMesh3D } from '#InstancedMesh3D';
import { SpatialLightAssignment } from '#rendering/lightAssignment/SpatialLightAssignment';
import { PreparedLayer, sceneUniformFloats, type SpatialFrame, type SpatialFrameMetrics } from '#rendering/spatialRendering';
import { createSpatialShaderSources } from '#rendering/spatialShaderSources';
import { SpatialShadowCache } from '#rendering/SpatialShadowCache';
import { WebGpuSpatialRenderer } from '#rendering/WebGpuSpatialRenderer';
import { WebGpuSpatialVisibility } from '#rendering/WebGpuSpatialVisibility';
import { SpatialEnvironment } from '#SpatialEnvironment';
import { SpatialRenderer } from '#SpatialRenderer';
import { SpatialShader } from '#SpatialShader';

const createMetrics = (): SpatialFrameMetrics => ({
  drawCalls: 0,
  clearDrawCalls: 0,
  sceneColorPasses: 0,
  sceneColorWithoutDepth: 0,
  geometryUploadedBytes: 0,
  weightedExecution: 'disabled',
  shadowDrawCalls: 0,
  illuminationCaptureDrawCalls: 0,
  proceduralUploadedBytes: 0,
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
  totalUploadedBytes: 0,
  dirtyUploadRanges: 0,
  visibilityCacheHits: 0,
  shadowCacheHits: 0,
  gpuVisibilityDispatches: 0,
  gpuVisibilityInstances: 0,
  gpuIndirectDrawCalls: 0,
  gpuVisibilityUploadedBytes: 0,
  visibilityCounts: 'cpu',
  gpuMemoryBytes: 0,
  cachedShaders: 0,
  cachedPipelines: 0,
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
});

interface MockGpuHarness {
  readonly backend: WebGpuBackend;
  readonly device: GPUDevice;
  readonly submitCalls: Array<{ readonly writesTarget: boolean | undefined }>;
  readonly buffers: Array<{ readonly label: string; readonly size: number; destroyed: boolean }>;
  readonly textures: Array<{ destroyed: boolean }>;
  liveBytes: number;
  failBufferAt: number | null;
  failTextureAt: number | null;
  failPipelineAt: number | null;
  failSubmitAt: number | null;
  bufferAllocCount: number;
  textureAllocCount: number;
  pipelineAllocCount: number;
  submitCount: number;
}

const createMockWebGpuHarness = (limitOverrides: Partial<GPUSupportedLimits> = {}): MockGpuHarness => {
  const submitCalls: Array<{ readonly writesTarget: boolean | undefined }> = [];
  const buffers: Array<{ readonly label: string; readonly size: number; destroyed: boolean }> = [];
  const textures: Array<{ destroyed: boolean }> = [];
  const passEncoder = {
    setViewport: vi.fn(),
    setScissorRect: vi.fn(),
    setPipeline: vi.fn(),
    setBindGroup: vi.fn(),
    setVertexBuffer: vi.fn(),
    setIndexBuffer: vi.fn(),
    draw: vi.fn(),
    drawIndexed: vi.fn(),
    drawIndexedIndirect: vi.fn(),
    dispatchWorkgroups: vi.fn(),
    end: vi.fn(),
  };

  const harness: MockGpuHarness = {
    backend: null as unknown as WebGpuBackend,
    device: null as unknown as GPUDevice,
    submitCalls,
    buffers,
    textures,
    liveBytes: 0,
    failBufferAt: null,
    failTextureAt: null,
    failPipelineAt: null,
    failSubmitAt: null,
    bufferAllocCount: 0,
    textureAllocCount: 0,
    pipelineAllocCount: 0,
    submitCount: 0,
  };

  const device = {
    limits: {
      maxSampledTexturesPerShaderStage: 16,
      maxSamplersPerShaderStage: 16,
      maxStorageBuffersPerShaderStage: 8,
      maxStorageBuffersInVertexStage: 8,
      maxBindGroups: 4,
      maxUniformBuffersPerShaderStage: 12,
      minUniformBufferOffsetAlignment: 256,
      minStorageBufferOffsetAlignment: 256,
      maxVertexBufferArrayStride: 2048,
      maxVertexAttributes: 16,
      maxStorageBufferBindingSize: 128 * 1024 * 1024,
      maxBufferSize: 256 * 1024 * 1024,
      maxTextureDimension2D: 8192,
      maxTextureArrayLayers: 256,
      maxComputeInvocationsPerWorkgroup: 256,
      maxComputeWorkgroupSizeX: 256,
      maxComputeWorkgroupsPerDimension: 65535,
      ...limitOverrides,
    },
    queue: {
      writeBuffer: vi.fn(),
      writeTexture: vi.fn(),
    },
    createBuffer: (desc: GPUBufferDescriptor): GPUBuffer => {
      harness.bufferAllocCount++;

      if (harness.failBufferAt === harness.bufferAllocCount) {
        throw new Error(`injected buffer allocation failure #${harness.bufferAllocCount}`);
      }

      const record = { label: desc.label ?? '', size: desc.size, destroyed: false };
      buffers.push(record);

      return {
        size: desc.size,
        destroy: (): void => {
          record.destroyed = true;
        },
      } as unknown as GPUBuffer;
    },
    createTexture: (): GPUTexture => {
      harness.textureAllocCount++;

      if (harness.failTextureAt === harness.textureAllocCount) {
        throw new Error(`injected texture allocation failure #${harness.textureAllocCount}`);
      }

      const record = { destroyed: false };
      textures.push(record);

      return {
        createView: () => ({}) as GPUTextureView,
        destroy: (): void => {
          record.destroyed = true;
        },
      } as unknown as GPUTexture;
    },
    createSampler: () => ({}) as GPUSampler,
    createBindGroupLayout: () => ({}) as GPUBindGroupLayout,
    createPipelineLayout: () => ({}) as GPUPipelineLayout,
    createBindGroup: () => ({}) as GPUBindGroup,
    createShaderModule: () => ({}) as GPUShaderModule,
    createRenderPipeline: () => ({}) as GPURenderPipeline,
    createComputePipeline: (): GPUComputePipeline => {
      harness.pipelineAllocCount++;

      if (harness.failPipelineAt === harness.pipelineAllocCount) {
        throw new Error(`injected compute pipeline failure #${harness.pipelineAllocCount}`);
      }

      return {} as GPUComputePipeline;
    },
    createCommandEncoder: () =>
      ({
        beginRenderPass: () => passEncoder,
        beginComputePass: () => passEncoder,
        finish: () => ({}) as GPUCommandBuffer,
      }) as unknown as GPUCommandEncoder,
  } as unknown as GPUDevice;

  const whiteView = {} as GPUTextureView;
  const whiteSampler = {} as GPUSampler;
  const backend = Object.create(WebGpuBackend.prototype) as Record<string, unknown>;

  Object.defineProperties(backend, {
    _isDestroyed: { value: false, configurable: true },
    _onDestroy: { value: new Signal(), configurable: true },
    device: { value: device, configurable: true },
    deviceLost: { value: false, configurable: true },
    maxTextureSize: { value: 8192, configurable: true },
    maxColorAttachments: { value: 4, configurable: true },
    stats: { value: { drawCalls: 0 }, configurable: true },
    onDeviceLost: { value: new Signal(), configurable: true },
    onDeviceRestored: { value: new Signal(), configurable: true },
    flushPending: { value: vi.fn(), configurable: true },
    isNonFilterableTexture: { value: () => false, configurable: true },
    getTextureBinding: { value: () => ({ view: whiteView, sampler: whiteSampler }), configurable: true },
    getTextureFormat: { value: () => 'rgba8unorm', configurable: true },
    getRenderTargetSampleCount: { value: () => 1, configurable: true },
    getColorFormatCapabilities: {
      value: () => ({ renderable: true, blendable: true, filterable: true, sampleCounts: [1] }),
      configurable: true,
    },
    submit: {
      value: (_commandBuffer: GPUCommandBuffer, writesTarget?: boolean): void => {
        harness.submitCount++;
        submitCalls.push({ writesTarget });

        if (harness.failSubmitAt === harness.submitCount) {
          throw new Error(`injected submit failure #${harness.submitCount}`);
        }
      },
      configurable: true,
    },
    resourceAccounting: {
      value: {
        allocate: (bytes: number): void => {
          harness.liveBytes += bytes;
        },
        free: (bytes: number): void => {
          harness.liveBytes -= bytes;
        },
        recordBufferUpload: vi.fn(),
        recordTextureUpload: vi.fn(),
      },
      configurable: true,
    },
    passCoordinator: {
      value: {
        withChildPass: (_descriptor: unknown, body: () => void): void => body(),
        withDepthWrites: (body: () => void): void => body(),
        acquirePass: () => ({ pass: passEncoder }),
        markPassDraws: vi.fn(),
      },
      configurable: true,
    },
  });

  (harness as { backend: WebGpuBackend }).backend = backend as unknown as WebGpuBackend;
  (harness as { device: GPUDevice }).device = device;

  return harness;
};

const emptyLights = new SpatialLightAssignment();
emptyLights.assign(new Camera3D().sync(), []);

const emptyFrame = (target: RenderTexture, layers: PreparedLayer[] = []): SpatialFrame => ({
  view: { camera: new Camera3D(), viewport: { x: 0, y: 0, width: 1, height: 1 }, clear: null },
  target,
  illumination: null,
  procedural: [],
  proceduralWeighted: false,
  environment: new SpatialEnvironment(),
  layers,
  opaque: [],
  sceneColor: null,
  transmission: [],
  transparent: [],
  wboit: [],
  shadow: [],
  uniforms: new Float32Array(sceneUniformFloats),
  clear: null,
  viewport: { x: 0, y: 0, width: target.width, height: target.height },
  shadowMapSize: 256,
  mainFrustum: new Frustum(),
  shadowFrustum: new Frustum(),
  renderShadow: false,
  lights: emptyLights,
});

describe('WebGpuSpatialRenderer initialization, admission and failure rollback', () => {
  test('pipelines share a vertex layout and retire after the last geometry or shader', () => {
    const harness = createMockWebGpuHarness();
    const create = vi.spyOn(harness.device, 'createRenderPipeline');
    const renderer = new SpatialRenderer(harness.backend);
    const target = new RenderTexture(32, 32, { depth: true });
    const camera = new Camera3D({ position: { x: 0, y: 0, z: 5 }, target: { x: 0, y: 0, z: 0 } });
    const view = { camera, viewport: { x: 0, y: 0, width: 1, height: 1 }, clear: null };
    const env = new SpatialEnvironment();
    env.shadowEnabled = false;
    const shader = new SpatialShader(createSpatialShaderSources());
    const first = createQuad3D();
    const second = createQuad3D(2, 1);
    const extended = (offset: number): Geometry3D =>
      new Geometry3D(new Float32Array(14 * 3), new Uint16Array([0, 1, 2]), 'extended', {
        stride: 56,
        attributes: [{ location: 5, components: 1, offset }],
      });
    const geometries = [first, second, extended(48), extended(52)];
    const layers = geometries.map(geometry => {
      const layer = new InstancedMesh3D(geometry);
      layer.add({ position: { x: 0, y: 0, z: 0 } });

      return layer;
    });

    try {
      renderer.renderView(view, target, layers, env);
      expect(renderer.metrics.cachedPipelines).toBe(3);
      expect(create).toHaveBeenCalledTimes(3);
      expect(renderer.metrics.opaqueDrawCalls).toBe(4);

      for (const layer of layers) {
        layer.material.shader = shader;
      }

      renderer.renderView(view, target, layers, env);
      expect(renderer.metrics.cachedPipelines).toBe(6);
      shader.destroy();
      expect(renderer.metrics.cachedPipelines).toBe(3);
      first.destroy();
      expect(renderer.metrics.cachedPipelines).toBe(3);
      layers[1]!.material.shader = null;
      renderer.renderView(view, target, [layers[1]!], env);
      expect(create).toHaveBeenCalledTimes(6);
      second.destroy();
      expect(renderer.metrics.cachedPipelines).toBe(2);
    } finally {
      renderer.destroy();
      expect(renderer.metrics.cachedPipelines).toBe(0);
      expect(harness.liveBytes).toBe(0);

      for (const resource of [...layers, ...geometries, shader, camera, target]) {
        resource.destroy();
      }
    }
  });

  test('aligned index views upload directly and odd triangle counts get zero padding', () => {
    const harness = createMockWebGpuHarness();
    const metrics = createMetrics();
    const renderer = new WebGpuSpatialRenderer(harness.backend, metrics);
    const target = new RenderTexture(32, 32, { depth: true });
    const geometry = createQuad3D();
    const mesh = new InstancedMesh3D(geometry);
    mesh.add({ position: { x: 0, y: 0, z: 0 } });
    const layer = new PreparedLayer(mesh, mesh.textureBindings);
    layer.mainCount = 1;
    const frame = emptyFrame(target, [layer]);
    const writes = vi.mocked(harness.device.queue.writeBuffer);

    const upload = (indices: Uint16Array | Uint32Array): void => {
      geometry.update(geometry.vertices, indices);
      writes.mockClear();
      renderer.render(frame);
    };

    try {
      const subarray = new Uint16Array([42, 0, 1, 2, 0, 2, 3, 42]).subarray(1, 7);
      upload(subarray);
      expect(writes.mock.calls.find(args => args[1] === 0 && args[3] === 2 && args[4] === 12)?.[2]).toBe(subarray.buffer);
      const odd = subarray.subarray(0, 3);
      upload(odd);
      const write = writes.mock.calls.find(args => args[4] === 8)!;
      expect(Array.from(new Uint16Array(write[2] as ArrayBuffer))).toEqual([0, 1, 2, 0]);
      const wide = new Uint32Array([1, 2, 3]);
      upload(wide);
      expect(writes.mock.calls.find(args => args[1] === 0 && args[3] === 0 && args[4] === 12)?.[2]).toBe(wide.buffer);
    } finally {
      renderer.reset();
      mesh.destroy();
      geometry.destroy();
      target.destroy();
    }
  });

  test('fallback depth initialization submits with writesTarget=false', () => {
    const harness = createMockWebGpuHarness();
    const metrics = createMetrics();
    const renderer = new WebGpuSpatialRenderer(harness.backend, metrics);
    const target = new RenderTexture(32, 32, { depth: true });

    try {
      renderer.render(emptyFrame(target));
      expect(harness.submitCalls).toHaveLength(1);
      expect(harness.submitCalls[0]?.writesTarget).toBe(false);
    } finally {
      renderer.reset();
      target.destroy();
    }
  });

  test('rejects devices that lack vertex-stage storage buffers, bind groups or uniform buffers without publishing _device', () => {
    const target = new RenderTexture(32, 32, { depth: true });

    try {
      for (const limits of [
        { maxStorageBuffersPerShaderStage: 1, maxStorageBuffersInVertexStage: 1 },
        { maxStorageBuffersPerShaderStage: 8, maxStorageBuffersInVertexStage: 0 },
        { maxBindGroups: 2 },
        { maxUniformBuffersPerShaderStage: 1 },
      ]) {
        const harness = createMockWebGpuHarness(limits);
        const metrics = createMetrics();
        const renderer = new WebGpuSpatialRenderer(harness.backend, metrics);

        expect(() => renderer.render(emptyFrame(target))).toThrow();
        expect(harness.liveBytes).toBe(0);
        expect(metrics.gpuMemoryBytes).toBe(0);
        // Retry must not bypass initialization by seeing a published _device.
        expect(() => renderer.render(emptyFrame(target))).toThrow();
        renderer.reset();
      }
    } finally {
      target.destroy();
    }
  });

  test('partial _initialize failure cleans up allocated resources, restores accounting and recovers cleanly on retry', () => {
    const harness = createMockWebGpuHarness();
    const metrics = createMetrics();
    const renderer = new WebGpuSpatialRenderer(harness.backend, metrics);
    const target = new RenderTexture(32, 32, { depth: true });

    try {
      // Fail on the 2nd texture allocation (_fallbackDepth) after buffers & _fallbackArray succeeded.
      harness.failTextureAt = 2;
      expect(() => renderer.render(emptyFrame(target))).toThrow('injected texture allocation failure #2');

      expect(harness.liveBytes).toBe(0);
      expect(metrics.gpuMemoryBytes).toBe(0);
      expect(harness.buffers.every(buffer => buffer.destroyed)).toBe(true);
      expect(harness.textures.every(texture => texture.destroyed)).toBe(true);

      // Clear fault and retry on the same device: must re-initialize cleanly instead of dereferencing nulls.
      harness.failTextureAt = null;
      renderer.render(emptyFrame(target));
      expect(harness.liveBytes).toBeGreaterThan(0);
      expect(metrics.gpuMemoryBytes).toBe(harness.liveBytes);

      renderer.reset();
      expect(harness.liveBytes).toBe(0);
      expect(metrics.gpuMemoryBytes).toBe(0);
    } finally {
      target.destroy();
    }
  });

  test('layer creation and growth allocation failures leave live state and GPU accounting exact', () => {
    const harness = createMockWebGpuHarness();
    const metrics = createMetrics();
    const renderer = new WebGpuSpatialRenderer(harness.backend, metrics);
    const target = new RenderTexture(32, 32, { depth: true });
    const geometry = createQuad3D();
    const mesh = new InstancedMesh3D(geometry);

    mesh.add({ position: { x: 0, y: 0, z: 0 } });
    const prepared = new PreparedLayer(mesh, mesh.textureBindings);
    prepared.mainCount = 1;

    try {
      // Initialize renderer cleanly first.
      renderer.render(emptyFrame(target));
      const baseBytes = harness.liveBytes;

      // Fail halfway through layer creation (geometry takes 2 buffers, layer takes 4 -> fail on 4th buffer after init).
      const allocsBefore = harness.bufferAllocCount;
      harness.failBufferAt = allocsBefore + 4;
      expect(() => renderer.render(emptyFrame(target, [prepared]))).toThrow('injected buffer allocation failure');

      // Geometry succeeded and is tracked; failed layer buffers were rolled back with zero leak.
      const afterFailedLayer = harness.liveBytes;
      expect(metrics.gpuMemoryBytes).toBe(afterFailedLayer);

      // Clear fault and retry: layer creates cleanly.
      harness.failBufferAt = null;
      renderer.render(emptyFrame(target, [prepared]));
      const steadyBytes = harness.liveBytes;
      expect(steadyBytes).toBeGreaterThan(baseBytes);
      expect(metrics.gpuMemoryBytes).toBe(steadyBytes);

      // Grow mesh capacity and fail the new instance buffer allocation: existing layer & bytes stay intact.
      for (let i = 0; i < 80; i++) {
        mesh.add({ position: { x: i, y: 0, z: 0 } });
      }

      prepared.mainCount = mesh.activeCount;
      harness.failBufferAt = harness.bufferAllocCount + 1;
      expect(() => renderer.render(emptyFrame(target, [prepared]))).toThrow('injected buffer allocation failure');
      expect(harness.liveBytes).toBe(steadyBytes);
      expect(metrics.gpuMemoryBytes).toBe(steadyBytes);

      // Clear fault and destroy: accounting returns to exact zero (no double-free, no leak).
      harness.failBufferAt = null;
      renderer.reset();
      expect(harness.liveBytes).toBe(0);
      expect(metrics.gpuMemoryBytes).toBe(0);
    } finally {
      mesh.destroy();
      geometry.destroy();
      target.destroy();
    }
  });
});

describe('WebGpuSpatialVisibility failure cleanup and strategy transitions', () => {
  test('supports() checks vertex storage buffer and uniform limits', () => {
    const geometry = createQuad3D();
    const mesh = new InstancedMesh3D(geometry);
    mesh.add({ position: { x: 0, y: 0, z: 0 } });

    try {
      const noVertexStorage = createMockWebGpuHarness({ maxStorageBuffersPerShaderStage: 8, maxStorageBuffersInVertexStage: 1 });
      const noUniforms = createMockWebGpuHarness({ maxUniformBuffersPerShaderStage: 1 });
      const capable = createMockWebGpuHarness();

      expect(WebGpuSpatialVisibility.supports(noVertexStorage.device, mesh)).toBe(false);
      expect(WebGpuSpatialVisibility.supports(noUniforms.device, mesh)).toBe(false);
      expect(WebGpuSpatialVisibility.supports(capable.device, mesh)).toBe(true);
    } finally {
      mesh.destroy();
      geometry.destroy();
    }
  });

  test('constructor and _createState allocation failures clean up buffers and restore accounting to zero', () => {
    const geometry = createQuad3D();
    const mesh = new InstancedMesh3D(geometry);
    mesh.add({ position: { x: 0, y: 0, z: 0 } });
    const prepared = new PreparedLayer(mesh, mesh.textureBindings);
    prepared.gpuMain = true;
    prepared.mainCount = 1;

    try {
      // Constructor failure after _viewBuffer allocated.
      const ctorHarness = createMockWebGpuHarness();
      const ctorMetrics = createMetrics();
      ctorHarness.failPipelineAt = 2;
      expect(() => new WebGpuSpatialVisibility(ctorHarness.backend, ctorMetrics)).toThrow('injected compute pipeline failure #2');
      expect(ctorHarness.liveBytes).toBe(0);
      expect(ctorMetrics.gpuMemoryBytes).toBe(0);
      expect(ctorHarness.buffers.every(buffer => buffer.destroyed)).toBe(true);

      // _createState partial allocation failure on 3rd buffer (indirect).
      const stateHarness = createMockWebGpuHarness();
      const stateMetrics = createMetrics();
      const visibility = new WebGpuSpatialVisibility(stateHarness.backend, stateMetrics);
      const baseBytes = stateHarness.liveBytes;

      stateHarness.failBufferAt = stateHarness.bufferAllocCount + 3;
      const dummyInstance = {} as GPUBuffer;
      expect(() => visibility.prepare(prepared, dummyInstance, false)).toThrow('injected buffer allocation failure');
      expect(stateHarness.liveBytes).toBe(baseBytes);
      expect(stateMetrics.gpuMemoryBytes).toBe(baseBytes);
      expect(visibility.activeLayerCount).toBe(0);

      visibility.destroy();
      expect(stateHarness.liveBytes).toBe(0);
      expect(stateMetrics.gpuMemoryBytes).toBe(0);
    } finally {
      mesh.destroy();
      geometry.destroy();
    }
  });

  test('unchanged views retry their upload after a queue write fails', () => {
    const harness = createMockWebGpuHarness();
    const visibility = new WebGpuSpatialVisibility(harness.backend, createMetrics());
    const write = vi.mocked(harness.device.queue.writeBuffer);
    const main = new Frustum();
    const shadow = new Frustum();
    write.mockImplementationOnce(() => {
      throw new Error('injected view upload failure');
    });

    try {
      expect(() => visibility.beginFrame(main, shadow)).toThrow('injected view upload failure');
      visibility.beginFrame(main, shadow);
      visibility.beginFrame(main, shadow);
      expect(write).toHaveBeenCalledTimes(2);
    } finally {
      visibility.destroy();
    }
  });

  test('switching a layer from GPU visibility back to CPU visibility releases its GPU visibility buffers', () => {
    const harness = createMockWebGpuHarness();
    const metrics = createMetrics();
    const renderer = new WebGpuSpatialRenderer(harness.backend, metrics, {
      gpuVisibility: gpuSpatialVisibility,
      gpuVisibilityThreshold: 1,
    });
    const target = new RenderTexture(32, 32, { depth: true });
    const geometry = createQuad3D();
    const mesh = new InstancedMesh3D(geometry, undefined, { visibility: 'gpu' });
    mesh.add({ position: { x: 0, y: 0, z: 0 } });
    const prepared = new PreparedLayer(mesh, mesh.textureBindings);

    try {
      // Frame 1: GPU visibility enabled.
      prepared.gpuMain = true;
      prepared.mainCount = 1;
      renderer.render(emptyFrame(target, [prepared]));
      const gpuVisibilityBytes = harness.liveBytes;

      // Frame 2: execution strategy switches back to CPU visibility.
      prepared.gpuMain = false;
      prepared.gpuShadow = false;
      prepared.mainCount = 1;
      renderer.render(emptyFrame(target, [prepared]));
      const cpuOnlyBytes = harness.liveBytes;

      expect(cpuOnlyBytes).toBeLessThan(gpuVisibilityBytes);
      expect(metrics.gpuMemoryBytes).toBe(cpuOnlyBytes);
      expect((renderer as unknown as { _visibility: unknown })._visibility).toBeNull();

      renderer.reset();
      expect(harness.liveBytes).toBe(0);
      expect(metrics.gpuMemoryBytes).toBe(0);
    } finally {
      mesh.destroy();
      geometry.destroy();
      target.destroy();
    }
  });
});

describe('SpatialShadowCache cross-view environment isolation', () => {
  test('a shadow-disabled view sharing a SpatialRenderer does not invalidate a shadow-enabled view cache', () => {
    const harness = createMockWebGpuHarness();
    const renderer = new SpatialRenderer(harness.backend, { shadowMapSize: 128 });
    const targetA = new RenderTexture(32, 32, { depth: true });
    const targetB = new RenderTexture(32, 32, { depth: true });
    const camera = new Camera3D();
    camera.position.set(0, 4, 8);
    camera.lookAt({ x: 0, y: 0, z: 0 });
    const viewA = { camera, viewport: { x: 0, y: 0, width: 1, height: 1 }, clear: null };
    const viewB = { camera, viewport: { x: 0, y: 0, width: 1, height: 1 }, clear: null };
    const envWithShadows = new SpatialEnvironment();
    envWithShadows.shadowEnabled = true;
    const envNoShadows = new SpatialEnvironment();
    envNoShadows.shadowEnabled = false;

    const geometry = createQuad3D();
    const mesh = new InstancedMesh3D(geometry);
    mesh.add({ position: { x: 0, y: 0, z: 0 } });

    try {
      // Frame 1, View A renders shadows (cache miss -> populates shadow map).
      renderer.resetFrameMetrics();
      renderer.renderView(viewA, targetA, [mesh], envWithShadows);
      expect(renderer.metrics.shadowCacheHits).toBe(0);

      // Frame 1, View B renders without shadows on the same shared SpatialRenderer.
      renderer.resetFrameMetrics();
      renderer.renderView(viewB, targetB, [mesh], envNoShadows);
      expect(renderer.metrics.shadowCacheHits).toBe(0);

      // Frame 2, View A renders again with identical light/scene -> must hit shadow cache!
      renderer.resetFrameMetrics();
      renderer.renderView(viewA, targetA, [mesh], envWithShadows);
      expect(renderer.metrics.shadowCacheHits).toBe(1);

      // Frame 3, View A renders with a different sun direction -> must miss shadow cache!
      const envOtherSun = new SpatialEnvironment();
      envOtherSun.shadowEnabled = true;
      envOtherSun.sunDirection.set(-1, -0.5, 0.2);
      renderer.resetFrameMetrics();
      renderer.renderView(viewA, targetA, [mesh], envOtherSun);
      expect(renderer.metrics.shadowCacheHits).toBe(0);
    } finally {
      renderer.destroy();
      mesh.destroy();
      geometry.destroy();
      targetA.destroy();
      targetB.destroy();
    }
  });

  test('membershipVersion change invalidates SpatialShadowCache', () => {
    const cache = new SpatialShadowCache();
    const geometry = createQuad3D();
    const mesh = new InstancedMesh3D(geometry);
    const slot = mesh.add({ position: { x: 0, y: 0, z: 0 } });
    const prepared = new PreparedLayer(mesh, mesh.textureBindings);
    const light = new Matrix4();
    const camera = new Camera3D();

    try {
      expect(cache.prepare([prepared], light, camera, 256)).toBe(true);
      cache.commit();
      expect(cache.prepare([prepared], light, camera, 256)).toBe(false);

      mesh.remove(slot);
      expect(cache.prepare([prepared], light, camera, 256)).toBe(true);
    } finally {
      mesh.destroy();
      geometry.destroy();
    }
  });
});
