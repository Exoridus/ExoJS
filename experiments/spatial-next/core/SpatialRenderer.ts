/**
 * Native dual-backend (WebGL2 + WebGPU) spatial renderer built directly on
 * ExoJS's actual `WebGl2Backend` and `WebGpuBackend` owners.
 *
 * Spatial rendering capabilities:
 * 1. Persistent camera-independent instance storage + compact `u32` visibility/order
 *    index buffer + 64-slot block-coalesced dirty-range uploads.
 * 2. Multi-texture spatial batching (both 12-slot heterogeneous ExoJS Texture table
 *    AND native `Texture2DArray` scaling to 2048 textures in 1 draw call) for both
 *    opaque AND back-to-front sorted transparent passes.
 * 3. Optional Weighted Blended Order-Independent Transparency (WBOIT) via ExoJS's
 *    `MultiRenderTarget` (`Rgba16F` + `Rgba8`) + public `DepthTexture` depth rejection.
 * 4. Real directional shadow mapping via ExoJS's public `RenderTexture({ depth: true })`
 *    and `DepthTexture` sampled with 3x3 PCF on both backends.
 * 5. Multi-view rendering (`SpatialView` normalized viewports) + clean composition
 *    into ExoJS's linear working target alongside `Scene.ui`.
 */

import { Color, MultiRenderTarget, RenderTexture, ScaleModes, Texture, TextureFormat, View } from '@codexo/exojs';
import { type PipelineState, type RenderBackend, StencilAttachmentMode, WebGl2Backend, WebGpuBackend } from '@codexo/exojs/renderer-sdk';

import type { Camera3D, SpatialView } from './Camera3D';
import { type Geometry3D, VERTEX3D_STRIDE } from './Geometry3D';
import { INSTANCE_BYTES, INSTANCE_FLOATS, type InstancedLayer3D } from './InstancedLayer3D';
import { type ClipDepthMode, mat4Create, mat4LookAt, mat4Multiply, mat4Ortho, vec3, vec3Normalize } from './math3d';
import type { SpatialEnvironment, SpatialTextureBindingSet, TextureArrayAsset } from './SpatialMaterials';

import spatialFragSrc from './shaders/spatial.frag';
import spatialVertSrc from './shaders/spatial.vert';
import spatialWgslSrc from './shaders/spatial.wgsl';
import wboitCompFragSrc from './shaders/wboitComposite.frag';
import wboitCompVertSrc from './shaders/wboitComposite.vert';
import wboitCompWgslSrc from './shaders/wboitComposite.wgsl';

/**
 * The three `@internal` backend hooks not yet exposed on `@codexo/exojs/renderer-sdk`.
 * Isolated behind a narrow typed seam to track exact promotion requirements.
 */
interface SpatialBackendInternals {
  flushPending?: () => void;
  accountant?: {
    allocate(bytes: number): void;
    free(bytes: number): void;
    recordBufferUpload(bytes: number): void;
  };
  passCoordinator?: {
    beginDepthWrites?: () => void;
    endDepthWrites?: () => void;
  };
}

export interface SpatialFrameMetrics {
  drawCalls: number;
  shadowDrawCalls: number;
  opaqueDrawCalls: number;
  transparentDrawCalls: number;
  wboitCompositeDraws: number;
  visibleInstances: number;
  culledInstances: number;
  sortedInstances: number;
  instanceUploadedBytes: number;
  orderUploadedBytes: number;
  uniformUploadedBytes: number;
  totalUploadedBytes: number;
  dirtyUploadRanges: number;
  gpuMemoryBytes: number;
}

const UNIFORM_FLOATS = 132;
const UNIFORM_BYTES = UNIFORM_FLOATS * 4; // 528 bytes
const GL_INSTANCES_PER_ROW = 64;
const GL_INSTANCE_TEX_WIDTH = GL_INSTANCES_PER_ROW * 6; // 384 RGBA32F texels per row = 64 instances/row
const CTRL_SLOT_STRIDE = 256; // WebGPU minUniformBufferOffsetAlignment
const MAX_CTRL_SLOTS = 64;

const OPAQUE_STATE_BACK: PipelineState = Object.freeze({
  depthTest: true,
  depthWrite: true,
  depthCompare: 'less-equal',
  cullMode: 'back',
  frontFace: 'ccw',
});

const OPAQUE_STATE_NONE: PipelineState = Object.freeze({
  depthTest: true,
  depthWrite: true,
  depthCompare: 'less-equal',
  cullMode: 'none',
  frontFace: 'ccw',
});

const TRANSPARENT_STATE_NONE: PipelineState = Object.freeze({
  depthTest: true,
  depthWrite: false,
  depthCompare: 'less-equal',
  cullMode: 'none',
  frontFace: 'ccw',
});

const TRANSPARENT_STATE_BACK: PipelineState = Object.freeze({
  depthTest: true,
  depthWrite: false,
  depthCompare: 'less-equal',
  cullMode: 'back',
  frontFace: 'ccw',
});

const CLEAR_TRANSPARENT = new Color(0, 0, 0, 0);
const CLEAR_REVEAL = new Color(255, 255, 255, 1);

interface GlGeometryResource {
  vbo: WebGLBuffer;
  ibo: WebGLBuffer;
  indexType: number;
  indexCount: number;
  bytes: number;
}

interface GlLayerResource {
  instanceTex: WebGLTexture;
  texRows: number;
  orderVbo: WebGLBuffer;
  orderCapacity: number;
  vao: WebGLVertexArrayObject;
  geometryId: number;
  bytes: number;
}

interface GlTexArrayResource {
  tex: WebGLTexture;
  bytes: number;
}

interface GpuGeometryResource {
  vbo: GPUBuffer;
  ibo: GPUBuffer;
  indexFormat: GPUIndexFormat;
  indexCount: number;
  bytes: number;
}

interface GpuLayerResource {
  instanceBuf: GPUBuffer;
  instanceCapacity: number;
  orderBuf: GPUBuffer;
  orderCapacity: number;
  bytes: number;
}

interface GpuTexArrayResource {
  tex: GPUTexture;
  view: GPUTextureView;
  sampler: GPUSampler;
  bytes: number;
}

const compileGlShader = (gl: WebGL2RenderingContext, type: number, src: string, label: string): WebGLShader => {
  const shader = gl.createShader(type);

  if (shader === null) {
    throw new Error(`SpatialRenderer: failed to create GL shader (${label}).`);
  }

  gl.shaderSource(shader, src);
  gl.compileShader(shader);

  if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
    const log = gl.getShaderInfoLog(shader) ?? 'unknown error';
    gl.deleteShader(shader);
    throw new Error(`SpatialRenderer: GL shader compile error (${label}):\n${log}`);
  }

  return shader;
};

const linkGlProgram = (gl: WebGL2RenderingContext, vertSrc: string, fragSrc: string, label: string): WebGLProgram => {
  const vs = compileGlShader(gl, gl.VERTEX_SHADER, vertSrc, `${label}:vert`);
  const fs = compileGlShader(gl, gl.FRAGMENT_SHADER, fragSrc, `${label}:frag`);
  const prog = gl.createProgram();

  if (prog === null) {
    throw new Error(`SpatialRenderer: failed to create GL program (${label}).`);
  }

  gl.attachShader(prog, vs);
  gl.attachShader(prog, fs);
  gl.linkProgram(prog);
  gl.deleteShader(vs);
  gl.deleteShader(fs);

  if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) {
    const log = gl.getProgramInfoLog(prog) ?? 'unknown error';
    gl.deleteProgram(prog);
    throw new Error(`SpatialRenderer: GL program link error (${label}):\n${log}`);
  }

  return prog;
};

export class SpatialRenderer {
  public readonly backend: RenderBackend;
  public readonly depthMode: ClipDepthMode;

  public readonly metrics: SpatialFrameMetrics = {
    drawCalls: 0,
    shadowDrawCalls: 0,
    opaqueDrawCalls: 0,
    transparentDrawCalls: 0,
    wboitCompositeDraws: 0,
    visibleInstances: 0,
    culledInstances: 0,
    sortedInstances: 0,
    instanceUploadedBytes: 0,
    orderUploadedBytes: 0,
    uniformUploadedBytes: 0,
    totalUploadedBytes: 0,
    dirtyUploadRanges: 0,
    gpuMemoryBytes: 0,
  };

  private readonly _internals: SpatialBackendInternals;
  private readonly _uniformData = new Float32Array(UNIFORM_FLOATS);
  private readonly _lightView = mat4Create();
  private readonly _lightProj = mat4Create();
  private readonly _lightViewProj = mat4Create();
  private readonly _dummyView: View;
  private readonly _whiteTexture: Texture;

  // Owned offscreen targets
  private _shadowTarget: RenderTexture | null = null;
  private _shadowSize = 1024;
  private _wboitAccum: RenderTexture | null = null;
  private _wboitReveal: RenderTexture | null = null;
  private _wboitMrt: MultiRenderTarget | null = null;
  private _wboitW = 0;
  private _wboitH = 0;

  // WebGL2 state
  private _gl: WebGL2RenderingContext | null = null;
  private _glProgram: WebGLProgram | null = null;
  private _glCompProgram: WebGLProgram | null = null;
  private _glCompVao: WebGLVertexArrayObject | null = null;
  private _glSceneUbo: WebGLBuffer | null = null;
  private _glLocInstTexWidth: WebGLUniformLocation | null = null;
  private _glLocUseOrder: WebGLUniformLocation | null = null;
  private _glLocShadowPass: WebGLUniformLocation | null = null;
  private _glLocRenderMode: WebGLUniformLocation | null = null;
  private _glFallbackArrayTex: WebGLTexture | null = null;
  private _glDrawBuffersIndexed: OES_draw_buffers_indexed | null = null;
  private readonly _glGeoms = new Map<number, GlGeometryResource>();
  private readonly _glLayers = new Map<number, GlLayerResource>();
  private readonly _glTexArrays = new Map<number, GlTexArrayResource>();

  // WebGPU state
  private _gpu: WebGpuBackend | null = null;
  private _device: GPUDevice | null = null;
  private _gpuShader: GPUShaderModule | null = null;
  private _gpuCompShader: GPUShaderModule | null = null;
  private _gpuSceneUbo: GPUBuffer | null = null;
  private _gpuCtrlUbo: GPUBuffer | null = null;
  private _gpuBgl0: GPUBindGroupLayout | null = null;
  private _gpuBgl1: GPUBindGroupLayout | null = null;
  private _gpuBgl2: GPUBindGroupLayout | null = null;
  private _gpuPipelineLayout: GPUPipelineLayout | null = null;
  private _gpuCompBgl: GPUBindGroupLayout | null = null;
  private _gpuCompLayout: GPUPipelineLayout | null = null;
  private _gpuFallbackDepthTex: GPUTexture | null = null;
  private _gpuFallbackDepthView: GPUTextureView | null = null;
  private _gpuFallbackArrayTex: GPUTexture | null = null;
  private _gpuFallbackArrayView: GPUTextureView | null = null;
  private _gpuLinearSampler: GPUSampler | null = null;
  private _gpuNearestSampler: GPUSampler | null = null;
  private readonly _gpuPipelines = new Map<string, GPURenderPipeline>();
  private readonly _gpuCompPipelines = new Map<string, GPURenderPipeline>();
  private readonly _gpuGeoms = new Map<number, GpuGeometryResource>();
  private readonly _gpuLayers = new Map<number, GpuLayerResource>();
  private readonly _gpuTexArrays = new Map<number, GpuTexArrayResource>();
  private _gpuCtrlSlotCursor = 0;
  private readonly _gpuCtrlScratch = new Uint32Array(4);

  private _allocatedGpuBytes = 0;
  private _destroyed = false;

  public constructor(backend: RenderBackend, options: { shadowMapSize?: number; webglWboit?: 'auto' | 'two-pass' } = {}) {
    this.backend = backend;
    this.depthMode = backend instanceof WebGpuBackend ? 'webgpu' : 'webgl2';
    this._internals = backend as unknown as SpatialBackendInternals;
    this._shadowSize = options.shadowMapSize ?? 1024;
    this._dummyView = new View();

    // 1x1 white fallback texture (genuine ExoJS Texture)
    const whiteCanvas = document.createElement('canvas');
    whiteCanvas.width = 2;
    whiteCanvas.height = 2;
    const wctx = whiteCanvas.getContext('2d')!;
    wctx.fillStyle = '#ffffff';
    wctx.fillRect(0, 0, 2, 2);
    this._whiteTexture = new Texture(whiteCanvas);

    if (backend instanceof WebGl2Backend) {
      this._initWebGl2(backend);
      if (options.webglWboit === 'two-pass') {
        this._glDrawBuffersIndexed = null;
      }
    } else if (backend instanceof WebGpuBackend) {
      this._initWebGpu(backend);
    } else {
      throw new Error('SpatialRenderer: unsupported RenderBackend implementation.');
    }
  }

  private _bookAlloc(bytes: number): void {
    this._allocatedGpuBytes += bytes;
    this.metrics.gpuMemoryBytes = this._allocatedGpuBytes;
    this._internals.accountant?.allocate(bytes);
  }

  private _bookFree(bytes: number): void {
    this._allocatedGpuBytes = Math.max(0, this._allocatedGpuBytes - bytes);
    this.metrics.gpuMemoryBytes = this._allocatedGpuBytes;
    this._internals.accountant?.free(bytes);
  }

  private _bookUpload(bytes: number): void {
    this._internals.accountant?.recordBufferUpload(bytes);
  }

  private _initWebGl2(backend: WebGl2Backend): void {
    const gl = backend.context;
    this._gl = gl;
    this._glDrawBuffersIndexed = gl.getExtension('OES_draw_buffers_indexed');

    const prog = linkGlProgram(gl, spatialVertSrc, spatialFragSrc, 'spatial-main');
    this._glProgram = prog;

    const uboIdx = gl.getUniformBlockIndex(prog, 'SpatialSceneUniforms');

    if (uboIdx !== gl.INVALID_INDEX) {
      gl.uniformBlockBinding(prog, uboIdx, 0);
    }

    gl.useProgram(prog);
    const texUnits = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11];
    gl.uniform1iv(gl.getUniformLocation(prog, 'u_textures'), texUnits);
    gl.uniform1i(gl.getUniformLocation(prog, 'u_shadowMap'), 12);
    gl.uniform1i(gl.getUniformLocation(prog, 'u_opaqueDepth'), 13);
    gl.uniform1i(gl.getUniformLocation(prog, 'u_texArray'), 14);
    gl.uniform1i(gl.getUniformLocation(prog, 'u_instanceTex'), 15);
    this._glLocInstTexWidth = gl.getUniformLocation(prog, 'u_instanceTexWidth');
    this._glLocUseOrder = gl.getUniformLocation(prog, 'u_useOrderIndex');
    this._glLocShadowPass = gl.getUniformLocation(prog, 'u_shadowPass');
    this._glLocRenderMode = gl.getUniformLocation(prog, 'u_renderMode');

    const compProg = linkGlProgram(gl, wboitCompVertSrc, wboitCompFragSrc, 'wboit-composite');
    this._glCompProgram = compProg;
    gl.useProgram(compProg);
    gl.uniform1i(gl.getUniformLocation(compProg, 'u_accumTex'), 0);
    gl.uniform1i(gl.getUniformLocation(compProg, 'u_revealTex'), 1);
    gl.useProgram(null);

    this._glCompVao = gl.createVertexArray();

    const ubo = gl.createBuffer()!;
    gl.bindBuffer(gl.UNIFORM_BUFFER, ubo);
    gl.bufferData(gl.UNIFORM_BUFFER, UNIFORM_BYTES, gl.DYNAMIC_DRAW);
    gl.bindBuffer(gl.UNIFORM_BUFFER, null);
    this._glSceneUbo = ubo;
    this._bookAlloc(UNIFORM_BYTES);

    // 1x1x1 fallback 2D texture array
    const arrTex = gl.createTexture()!;
    gl.activeTexture(gl.TEXTURE14);
    gl.bindTexture(gl.TEXTURE_2D_ARRAY, arrTex);
    gl.texStorage3D(gl.TEXTURE_2D_ARRAY, 1, gl.RGBA8, 1, 1, 1);
    gl.texSubImage3D(gl.TEXTURE_2D_ARRAY, 0, 0, 0, 0, 1, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, new Uint8Array([255, 255, 255, 255]));
    gl.texParameteri(gl.TEXTURE_2D_ARRAY, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D_ARRAY, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.bindTexture(gl.TEXTURE_2D_ARRAY, null);
    this._glFallbackArrayTex = arrTex;
  }

  private _initWebGpu(backend: WebGpuBackend): void {
    this._gpu = backend;
    const device = backend.device;
    this._device = device;

    this._gpuShader = device.createShaderModule({ label: 'spatial-main', code: spatialWgslSrc });
    this._gpuCompShader = device.createShaderModule({ label: 'wboit-composite', code: wboitCompWgslSrc });

    this._gpuSceneUbo = device.createBuffer({
      label: 'spatial-scene-ubo',
      size: UNIFORM_BYTES,
      usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
    });
    this._bookAlloc(UNIFORM_BYTES);

    this._gpuCtrlUbo = device.createBuffer({
      label: 'spatial-ctrl-ubo',
      size: CTRL_SLOT_STRIDE * MAX_CTRL_SLOTS,
      usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
    });
    this._bookAlloc(CTRL_SLOT_STRIDE * MAX_CTRL_SLOTS);

    this._gpuBgl0 = device.createBindGroupLayout({
      label: 'spatial-bgl0',
      entries: [
        { binding: 0, visibility: GPUShaderStage.VERTEX | GPUShaderStage.FRAGMENT, buffer: { type: 'uniform' } },
        {
          binding: 1,
          visibility: GPUShaderStage.VERTEX | GPUShaderStage.FRAGMENT,
          buffer: { type: 'uniform', hasDynamicOffset: true, minBindingSize: 16 },
        },
        { binding: 2, visibility: GPUShaderStage.VERTEX, buffer: { type: 'read-only-storage' } },
        { binding: 3, visibility: GPUShaderStage.VERTEX, buffer: { type: 'read-only-storage' } },
      ],
    });

    this._gpuBgl1 = device.createBindGroupLayout({
      label: 'spatial-bgl1',
      entries: [
        { binding: 0, visibility: GPUShaderStage.FRAGMENT, sampler: { type: 'filtering' } },
        { binding: 1, visibility: GPUShaderStage.FRAGMENT, texture: { sampleType: 'float', viewDimension: '2d-array' } },
        { binding: 2, visibility: GPUShaderStage.FRAGMENT, texture: { sampleType: 'depth', viewDimension: '2d' } },
        { binding: 3, visibility: GPUShaderStage.FRAGMENT, texture: { sampleType: 'depth', viewDimension: '2d' } },
      ],
    });

    const texEntries: GPUBindGroupLayoutEntry[] = [];

    for (let i = 0; i < 12; i++) {
      texEntries.push({ binding: i, visibility: GPUShaderStage.FRAGMENT, texture: { sampleType: 'float', viewDimension: '2d' } });
    }

    this._gpuBgl2 = device.createBindGroupLayout({ label: 'spatial-bgl2', entries: texEntries });

    this._gpuPipelineLayout = device.createPipelineLayout({
      label: 'spatial-layout',
      bindGroupLayouts: [this._gpuBgl0, this._gpuBgl1, this._gpuBgl2],
    });

    this._gpuCompBgl = device.createBindGroupLayout({
      label: 'wboit-comp-bgl',
      entries: [
        { binding: 0, visibility: GPUShaderStage.FRAGMENT, sampler: { type: 'filtering' } },
        { binding: 1, visibility: GPUShaderStage.FRAGMENT, texture: { sampleType: 'float', viewDimension: '2d' } },
        { binding: 2, visibility: GPUShaderStage.FRAGMENT, texture: { sampleType: 'float', viewDimension: '2d' } },
      ],
    });
    this._gpuCompLayout = device.createPipelineLayout({ label: 'wboit-comp-layout', bindGroupLayouts: [this._gpuCompBgl] });

    // 1x1 fallback depth texture
    this._gpuFallbackDepthTex = device.createTexture({
      label: 'spatial-fallback-depth',
      size: [1, 1, 1],
      format: 'depth24plus',
      usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.RENDER_ATTACHMENT,
    });
    this._gpuFallbackDepthView = this._gpuFallbackDepthTex.createView();

    // 1x1x1 fallback texture_2d_array
    this._gpuFallbackArrayTex = device.createTexture({
      label: 'spatial-fallback-array',
      size: [1, 1, 1],
      format: 'rgba8unorm',
      usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST,
    });
    device.queue.writeTexture(
      { texture: this._gpuFallbackArrayTex },
      new Uint8Array([255, 255, 255, 255]),
      { bytesPerRow: 4, rowsPerImage: 1 },
      [1, 1, 1],
    );
    this._gpuFallbackArrayView = this._gpuFallbackArrayTex.createView({ dimension: '2d-array', arrayLayerCount: 1 });

    this._gpuLinearSampler = device.createSampler({
      magFilter: 'linear',
      minFilter: 'linear',
      addressModeU: 'repeat',
      addressModeV: 'repeat',
    });
    this._gpuNearestSampler = device.createSampler({
      magFilter: 'nearest',
      minFilter: 'nearest',
      addressModeU: 'repeat',
      addressModeV: 'repeat',
    });
  }

  private _ensureShadowTarget(): RenderTexture {
    if (this._shadowTarget === null) {
      this._shadowTarget = new RenderTexture(this._shadowSize, this._shadowSize, {
        format: TextureFormat.Rgba8,
        depth: true,
      });
    }

    return this._shadowTarget;
  }

  private _ensureWboitTargets(
    width: number,
    height: number,
  ): {
    accum: RenderTexture;
    reveal: RenderTexture;
    mrt: MultiRenderTarget;
  } {
    if (this._wboitMrt === null || this._wboitW !== width || this._wboitH !== height) {
      this._wboitMrt?.destroy();
      this._wboitMrt = new MultiRenderTarget(width, height, {
        formats: [TextureFormat.Rgba16F, TextureFormat.Rgba8],
      });
      this._wboitAccum = this._wboitMrt.attachment(0);
      this._wboitReveal = this._wboitMrt.attachment(1);
      this._wboitW = width;
      this._wboitH = height;
    }

    return { accum: this._wboitAccum!, reveal: this._wboitReveal!, mrt: this._wboitMrt };
  }

  public resetFrameMetrics(): void {
    const m = this.metrics;
    m.drawCalls = 0;
    m.shadowDrawCalls = 0;
    m.opaqueDrawCalls = 0;
    m.transparentDrawCalls = 0;
    m.wboitCompositeDraws = 0;
    m.visibleInstances = 0;
    m.culledInstances = 0;
    m.sortedInstances = 0;
    m.instanceUploadedBytes = 0;
    m.orderUploadedBytes = 0;
    m.uniformUploadedBytes = 0;
    m.totalUploadedBytes = 0;
    m.dirtyUploadRanges = 0;
    this._gpuCtrlSlotCursor = 0;
  }

  /**
   * Render a list of spatial layers into a `{ depth: true }` `RenderTexture` for one `SpatialView`.
   * Call `resetFrameMetrics()` once at the start of the frame before rendering one or more views.
   */
  public renderView(
    view: SpatialView,
    target: RenderTexture,
    layers: readonly InstancedLayer3D[],
    env: SpatialEnvironment,
    textures: SpatialTextureBindingSet,
    options: { clear?: Color | null; shadowPass?: boolean } = {},
  ): void {
    if (this._destroyed) {
      return;
    }

    if (target.depthTexture === null) {
      throw new Error('SpatialRenderer.renderView: target RenderTexture must be constructed with { depth: true }.');
    }

    const vpW = Math.max(1, Math.round(target.width * view.viewport.width));
    const vpH = Math.max(1, Math.round(target.height * view.viewport.height));
    view.camera.sync(this.depthMode, vpW / vpH);

    // 1. Visibility determination & optional sorting per layer
    const opaqueLayers: InstancedLayer3D[] = [];
    const sortedLayers: InstancedLayer3D[] = [];
    const wboitLayers: InstancedLayer3D[] = [];
    const shadowCasters: InstancedLayer3D[] = [];

    for (const layer of layers) {
      const vis = layer.prepareVisibility(view.camera);
      this.metrics.visibleInstances += vis;
      this.metrics.culledInstances += layer.lastCulledCount;
      this.metrics.sortedInstances += layer.lastSortedCount;

      if (vis === 0) {
        continue;
      }

      if (layer.castShadow) {
        shadowCasters.push(layer);
      }

      if (layer.transparencyMode === 'sorted') {
        sortedLayers.push(layer);
      } else if (layer.transparencyMode === 'wboit') {
        wboitLayers.push(layer);
      } else {
        opaqueLayers.push(layer);
      }
    }

    // 2. Pack scene uniforms (camera, shadow light matrix, lighting, fog)
    const runShadow = (options.shadowPass ?? env.shadowEnabled) && shadowCasters.length > 0;
    this._packSceneUniforms(
      view.camera,
      env,
      target.width,
      target.height,
      runShadow,
      textures.textureArray !== undefined && textures.textureArray !== null,
    );

    // Flush any pending 2D ExoJS draws before taking over target passes
    this._internals.flushPending?.();

    const clearColor = options.clear !== undefined ? options.clear : view.clear;

    if (this._gl !== null) {
      this._renderWebGl2(view, target, opaqueLayers, sortedLayers, wboitLayers, shadowCasters, textures, clearColor, runShadow);
    } else if (this._gpu !== null) {
      this._renderWebGpu(view, target, opaqueLayers, sortedLayers, wboitLayers, shadowCasters, textures, clearColor, runShadow);
    }

    this.metrics.totalUploadedBytes =
      this.metrics.instanceUploadedBytes + this.metrics.orderUploadedBytes + this.metrics.uniformUploadedBytes;
  }

  private _packSceneUniforms(
    camera: Camera3D,
    env: SpatialEnvironment,
    targetW: number,
    targetH: number,
    shadowEnabled: boolean,
    useTextureArray: boolean,
  ): void {
    const u = this._uniformData;
    u.set(camera.viewProjectionMatrix, 0);

    // Build directional shadow-map lightViewProj
    const sunDir = vec3Normalize(vec3(), env.sunDirection);
    const lightEye = vec3(env.shadowTarget.x + sunDir.x * 28, env.shadowTarget.y + sunDir.y * 28, env.shadowTarget.z + sunDir.z * 28);
    const upVec = Math.abs(sunDir.y) > 0.96 ? vec3(0, 0, 1) : vec3(0, 1, 0);
    mat4LookAt(this._lightView, lightEye, env.shadowTarget, upVec);
    const ext = env.shadowExtent;
    mat4Ortho(this._lightProj, -ext, ext, -ext, ext, 1, 68, this.depthMode);
    mat4Multiply(this._lightViewProj, this._lightProj, this._lightView);
    u.set(this._lightViewProj, 16);

    // cameraPos (32..35)
    u[32] = camera.position.x;
    u[33] = camera.position.y;
    u[34] = camera.position.z;
    u[35] = shadowEnabled ? 1 : 0;

    // cameraRight (36..39)
    u[36] = camera.right.x;
    u[37] = camera.right.y;
    u[38] = camera.right.z;
    u[39] = env.shadowBias;

    // cameraUp (40..43)
    u[40] = camera.camUp.x;
    u[41] = camera.camUp.y;
    u[42] = camera.camUp.z;
    u[43] = this.depthMode === 'webgpu' ? 1 : 0;

    // sunDir (44..47)
    u[44] = sunDir.x;
    u[45] = sunDir.y;
    u[46] = sunDir.z;
    u[47] = env.sunIntensity;

    // sunColor (48..51)
    u[48] = env.sunColor[0];
    u[49] = env.sunColor[1];
    u[50] = env.sunColor[2];
    u[51] = env.ambientIntensity;

    // skyAmbient + fogStart (52..55)
    u[52] = env.skyAmbient[0];
    u[53] = env.skyAmbient[1];
    u[54] = env.skyAmbient[2];
    u[55] = env.fogStart;

    // groundAmbient + fogEnd (56..59)
    u[56] = env.groundAmbient[0];
    u[57] = env.groundAmbient[1];
    u[58] = env.groundAmbient[2];
    u[59] = env.fogEnd;

    // fogColor + fogDensity (60..63)
    u[60] = env.fogColor[0];
    u[61] = env.fogColor[1];
    u[62] = env.fogColor[2];
    u[63] = env.fogDensity;

    // screenParams (64..67)
    const numLights = Math.min(env.pointLights.length, 8);
    u[64] = 1 / Math.max(targetW, 1);
    u[65] = 1 / Math.max(targetH, 1);
    u[66] = numLights;
    u[67] = useTextureArray ? 1 : 0;

    // pointLights (68..131)
    for (let i = 0; i < 8; i++) {
      const pOff = 68 + i * 4;
      const cOff = 100 + i * 4;

      if (i < numLights) {
        const pl = env.pointLights[i]!;
        u[pOff] = pl.position.x;
        u[pOff + 1] = pl.position.y;
        u[pOff + 2] = pl.position.z;
        u[pOff + 3] = pl.radius;

        u[cOff] = pl.color[0];
        u[cOff + 1] = pl.color[1];
        u[cOff + 2] = pl.color[2];
        u[cOff + 3] = pl.intensity;
      } else {
        u[pOff] = 0;
        u[pOff + 1] = 0;
        u[pOff + 2] = 0;
        u[pOff + 3] = 1;
        u[cOff] = 0;
        u[cOff + 1] = 0;
        u[cOff + 2] = 0;
        u[cOff + 3] = 0;
      }
    }
  }

  // ==================== WEBGL2 IMPLEMENTATION ====================

  private _ensureGlGeometry(geom: Geometry3D): GlGeometryResource {
    let res = this._glGeoms.get(geom.id);

    if (res !== undefined) {
      return res;
    }

    const gl = this._gl!;
    const vbo = gl.createBuffer()!;
    gl.bindBuffer(gl.ARRAY_BUFFER, vbo);
    gl.bufferData(gl.ARRAY_BUFFER, geom.vertices, gl.STATIC_DRAW);

    const ibo = gl.createBuffer()!;
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, ibo);
    gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, geom.indices, gl.STATIC_DRAW);

    gl.bindBuffer(gl.ARRAY_BUFFER, null);
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, null);

    const bytes = geom.vertices.byteLength + geom.indices.byteLength;
    this._bookAlloc(bytes);
    this._bookUpload(bytes);

    res = {
      vbo,
      ibo,
      indexType: geom.indices instanceof Uint32Array ? gl.UNSIGNED_INT : gl.UNSIGNED_SHORT,
      indexCount: geom.indexCount,
      bytes,
    };
    this._glGeoms.set(geom.id, res);

    return res;
  }

  private _ensureGlTexArray(asset: TextureArrayAsset): GlTexArrayResource {
    let res = this._glTexArrays.get(asset.id);

    if (res !== undefined) {
      return res;
    }

    const gl = this._gl!;
    const tex = gl.createTexture()!;
    const layers = asset.layers.length;
    gl.activeTexture(gl.TEXTURE14);
    gl.bindTexture(gl.TEXTURE_2D_ARRAY, tex);
    gl.texStorage3D(gl.TEXTURE_2D_ARRAY, 1, gl.RGBA8, asset.width, asset.height, layers);

    for (let i = 0; i < layers; i++) {
      gl.texSubImage3D(gl.TEXTURE_2D_ARRAY, 0, 0, 0, i, asset.width, asset.height, 1, gl.RGBA, gl.UNSIGNED_BYTE, asset.layers[i]!);
    }

    const filter = asset.nearest ? gl.NEAREST : gl.LINEAR;
    gl.texParameteri(gl.TEXTURE_2D_ARRAY, gl.TEXTURE_MIN_FILTER, filter);
    gl.texParameteri(gl.TEXTURE_2D_ARRAY, gl.TEXTURE_MAG_FILTER, filter);
    gl.texParameteri(gl.TEXTURE_2D_ARRAY, gl.TEXTURE_WRAP_S, gl.REPEAT);
    gl.texParameteri(gl.TEXTURE_2D_ARRAY, gl.TEXTURE_WRAP_T, gl.REPEAT);
    gl.bindTexture(gl.TEXTURE_2D_ARRAY, null);

    const bytes = asset.width * asset.height * 4 * layers;
    this._bookAlloc(bytes);
    res = { tex, bytes };
    this._glTexArrays.set(asset.id, res);

    return res;
  }

  private _syncGlLayer(layer: InstancedLayer3D): { res: GlLayerResource; geom: GlGeometryResource } {
    const gl = this._gl!;
    const geom = this._ensureGlGeometry(layer.geometry);
    let res = this._glLayers.get(layer.id);
    const neededRows = Math.max(1, Math.ceil(layer.capacity / GL_INSTANCES_PER_ROW));
    const neededOrderCap = Math.max(16, layer.capacity);

    if (res === undefined) {
      const instanceTex = gl.createTexture()!;
      const orderVbo = gl.createBuffer()!;
      const vao = gl.createVertexArray()!;

      gl.activeTexture(gl.TEXTURE15);
      gl.bindTexture(gl.TEXTURE_2D, instanceTex);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
      gl.texStorage2D(gl.TEXTURE_2D, 1, gl.RGBA32F, GL_INSTANCE_TEX_WIDTH, neededRows);
      gl.bindTexture(gl.TEXTURE_2D, null);

      gl.bindBuffer(gl.ARRAY_BUFFER, orderVbo);
      gl.bufferData(gl.ARRAY_BUFFER, neededOrderCap * 4, gl.DYNAMIC_DRAW);
      gl.bindBuffer(gl.ARRAY_BUFFER, null);

      gl.bindVertexArray(vao);
      gl.bindBuffer(gl.ARRAY_BUFFER, geom.vbo);
      gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, geom.ibo);
      gl.enableVertexAttribArray(0);
      gl.vertexAttribPointer(0, 3, gl.FLOAT, false, VERTEX3D_STRIDE, 0);
      gl.enableVertexAttribArray(1);
      gl.vertexAttribPointer(1, 3, gl.FLOAT, false, VERTEX3D_STRIDE, 12);
      gl.enableVertexAttribArray(2);
      gl.vertexAttribPointer(2, 2, gl.FLOAT, false, VERTEX3D_STRIDE, 24);
      gl.enableVertexAttribArray(3);
      gl.vertexAttribPointer(3, 4, gl.FLOAT, false, VERTEX3D_STRIDE, 32);

      gl.bindBuffer(gl.ARRAY_BUFFER, orderVbo);
      gl.enableVertexAttribArray(4);
      gl.vertexAttribIPointer(4, 1, gl.UNSIGNED_INT, 4, 0);
      gl.vertexAttribDivisor(4, 1);
      gl.bindVertexArray(null);
      gl.bindBuffer(gl.ARRAY_BUFFER, null);

      const bytes = neededRows * GL_INSTANCES_PER_ROW * INSTANCE_BYTES + neededOrderCap * 4;
      this._bookAlloc(bytes);
      res = { instanceTex, texRows: neededRows, orderVbo, orderCapacity: neededOrderCap, vao, geometryId: layer.geometry.id, bytes };
      this._glLayers.set(layer.id, res);
      layer.dirtyTracker.markAll(layer.count);
      layer.markOrderDirty();
    } else if (res.texRows < neededRows || res.orderCapacity < neededOrderCap) {
      this._bookFree(res.bytes);
      gl.deleteTexture(res.instanceTex);
      const nextTex = gl.createTexture()!;
      gl.activeTexture(gl.TEXTURE15);
      gl.bindTexture(gl.TEXTURE_2D, nextTex);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
      gl.texStorage2D(gl.TEXTURE_2D, 1, gl.RGBA32F, GL_INSTANCE_TEX_WIDTH, neededRows);
      gl.bindTexture(gl.TEXTURE_2D, null);

      gl.bindBuffer(gl.ARRAY_BUFFER, res.orderVbo);
      gl.bufferData(gl.ARRAY_BUFFER, neededOrderCap * 4, gl.DYNAMIC_DRAW);
      gl.bindBuffer(gl.ARRAY_BUFFER, null);

      res.instanceTex = nextTex;
      res.texRows = neededRows;
      res.orderCapacity = neededOrderCap;
      res.bytes = neededRows * GL_INSTANCES_PER_ROW * INSTANCE_BYTES + neededOrderCap * 4;
      this._bookAlloc(res.bytes);
      layer.dirtyTracker.markAll(layer.count);
      layer.markOrderDirty();
    }

    layer.lastInstanceUploadedBytes = 0;
    layer.lastOrderUploadedBytes = 0;

    if (layer.uploadStrategy === 'repack') {
      // Baseline mode: upload full repacked instance buffer every frame
      const vis = layer.visibleCount;
      const uploadRows = Math.ceil(vis / GL_INSTANCES_PER_ROW);

      if (uploadRows > 0) {
        gl.activeTexture(gl.TEXTURE15);
        gl.bindTexture(gl.TEXTURE_2D, res.instanceTex);
        // The staging store includes padding for the final texture row.
        gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, GL_INSTANCE_TEX_WIDTH, uploadRows, gl.RGBA, gl.FLOAT, layer.repackData, 0);
        const bytes = uploadRows * GL_INSTANCES_PER_ROW * INSTANCE_BYTES;
        layer.lastInstanceUploadedBytes = bytes;
        this.metrics.instanceUploadedBytes += bytes;
        this.metrics.dirtyUploadRanges += 1;
        this._bookUpload(bytes);
      }

      layer.dirtyTracker.clear();
      layer.clearOrderDirty();
    } else {
      // Persistent camera-independent storage + 64-slot block-coalesced dirty-range uploads
      const { ranges, count: rangeCount } = layer.dirtyTracker.consume(layer.count);

      if (rangeCount > 0) {
        gl.activeTexture(gl.TEXTURE15);
        gl.bindTexture(gl.TEXTURE_2D, res.instanceTex);

        for (let i = 0; i < rangeCount; i++) {
          const r = ranges[i]!;
          const firstRow = Math.floor(r.start / GL_INSTANCES_PER_ROW);
          const lastRow = Math.floor((r.start + r.count - 1) / GL_INSTANCES_PER_ROW);
          const rowCount = lastRow - firstRow + 1;
          const srcOffsetFloats = firstRow * GL_INSTANCES_PER_ROW * INSTANCE_FLOATS;
          const availableFloats = layer.instanceData.length - srcOffsetFloats;
          const neededFloats = rowCount * GL_INSTANCES_PER_ROW * INSTANCE_FLOATS;

          if (availableFloats >= neededFloats) {
            gl.texSubImage2D(
              gl.TEXTURE_2D,
              0,
              0,
              firstRow,
              GL_INSTANCE_TEX_WIDTH,
              rowCount,
              gl.RGBA,
              gl.FLOAT,
              layer.instanceData,
              srcOffsetFloats,
            );
          } else {
            // Tail row partial safety copy (only if capacity isn't multiple of 64)
            const padded = new Float32Array(neededFloats);
            padded.set(layer.instanceData.subarray(srcOffsetFloats));
            gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, firstRow, GL_INSTANCE_TEX_WIDTH, rowCount, gl.RGBA, gl.FLOAT, padded, 0);
          }

          const bytes = rowCount * GL_INSTANCES_PER_ROW * INSTANCE_BYTES;
          layer.lastInstanceUploadedBytes += bytes;
          this.metrics.instanceUploadedBytes += bytes;
          this.metrics.dirtyUploadRanges += 1;
          this._bookUpload(bytes);
        }
      }

      // Separate compact visibility/ordering index buffer (only uploaded when changed!)
      if (layer.orderDirty && layer.visibleCount > 0) {
        gl.bindBuffer(gl.ARRAY_BUFFER, res.orderVbo);
        gl.bufferSubData(gl.ARRAY_BUFFER, 0, layer.orderIndices, 0, layer.visibleCount);
        gl.bindBuffer(gl.ARRAY_BUFFER, null);
        const bytes = layer.visibleCount * 4;
        layer.lastOrderUploadedBytes = bytes;
        this.metrics.orderUploadedBytes += bytes;
        this._bookUpload(bytes);
        layer.clearOrderDirty();
      }
    }

    return { res, geom };
  }

  private _drawGlLayer(
    gl: WebGL2RenderingContext,
    layer: InstancedLayer3D,
    res: GlLayerResource,
    geom: GlGeometryResource,
    isShadowPass: boolean,
    renderMode: number,
  ): void {
    gl.activeTexture(gl.TEXTURE15);
    gl.bindTexture(gl.TEXTURE_2D, res.instanceTex);
    gl.uniform1i(this._glLocInstTexWidth, GL_INSTANCE_TEX_WIDTH);
    gl.uniform1i(this._glLocUseOrder, layer.uploadStrategy === 'repack' ? 0 : 1);
    gl.uniform1i(this._glLocShadowPass, isShadowPass ? 1 : 0);
    gl.uniform1i(this._glLocRenderMode, renderMode);

    gl.bindVertexArray(res.vao);

    if (layer.textureBatchMode === 'single-per-draw' && layer.visibleCount > 1) {
      // Naive 1-texture-per-draw baseline: split draw call whenever texSlot changes in sorted order
      const order = layer.orderIndices;
      const n = layer.visibleCount;
      let runStart = 0;

      while (runStart < n) {
        const firstSlot = layer.getTexSlot(order[runStart]!);
        let runEnd = runStart + 1;

        while (runEnd < n && layer.getTexSlot(order[runEnd]!) === firstSlot) {
          runEnd++;
        }

        const runLen = runEnd - runStart;
        gl.bindBuffer(gl.ARRAY_BUFFER, res.orderVbo);
        gl.vertexAttribIPointer(4, 1, gl.UNSIGNED_INT, 4, runStart * 4);
        gl.drawElementsInstanced(gl.TRIANGLES, geom.indexCount, geom.indexType, 0, runLen);
        this.metrics.drawCalls++;

        if (isShadowPass) {
          this.metrics.shadowDrawCalls++;
        } else if (renderMode === 0) {
          this.metrics.opaqueDrawCalls++;
        } else {
          this.metrics.transparentDrawCalls++;
        }

        runStart = runEnd;
      }

      // Restore base offset 0 on divisor-1 attribute
      gl.bindBuffer(gl.ARRAY_BUFFER, res.orderVbo);
      gl.vertexAttribIPointer(4, 1, gl.UNSIGNED_INT, 4, 0);
    } else {
      gl.drawElementsInstanced(gl.TRIANGLES, geom.indexCount, geom.indexType, 0, layer.visibleCount);
      this.metrics.drawCalls++;

      if (isShadowPass) {
        this.metrics.shadowDrawCalls++;
      } else if (renderMode === 0) {
        this.metrics.opaqueDrawCalls++;
      } else {
        this.metrics.transparentDrawCalls++;
      }
    }

    gl.bindVertexArray(null);
  }

  private _renderWebGl2(
    view: SpatialView,
    target: RenderTexture,
    opaqueLayers: readonly InstancedLayer3D[],
    sortedLayers: readonly InstancedLayer3D[],
    wboitLayers: readonly InstancedLayer3D[],
    shadowCasters: readonly InstancedLayer3D[],
    textures: SpatialTextureBindingSet,
    clearColor: Color | null,
    runShadow: boolean,
  ): void {
    const backend = this.backend as WebGl2Backend;
    const gl = this._gl!;

    // Upload scene UBO once
    gl.bindBuffer(gl.UNIFORM_BUFFER, this._glSceneUbo);
    gl.bufferSubData(gl.UNIFORM_BUFFER, 0, this._uniformData);
    gl.bindBufferBase(gl.UNIFORM_BUFFER, 0, this._glSceneUbo);
    this.metrics.uniformUploadedBytes += UNIFORM_BYTES;
    this._bookUpload(UNIFORM_BYTES);

    // Sync all participating layers once before passes
    const synced = new Map<number, { res: GlLayerResource; geom: GlGeometryResource }>();
    const allLayers = new Set<InstancedLayer3D>([...opaqueLayers, ...sortedLayers, ...wboitLayers, ...shadowCasters]);

    for (const layer of allLayers) {
      synced.set(layer.id, this._syncGlLayer(layer));
    }

    // Ensure Texture2DArray is uploaded before passes
    const arrRes = textures.textureArray ? this._ensureGlTexArray(textures.textureArray) : null;

    // ---- Pass 1: Optional directional shadow map into DepthTexture ----
    let shadowTarget: RenderTexture | null = null;

    if (runShadow) {
      shadowTarget = this._ensureShadowTarget();
      backend.passCoordinator.withChildPass(
        {
          target: shadowTarget,
          view: this._dummyView,
          load: 'clear',
          clearColor: CLEAR_TRANSPARENT,
          stencil: StencilAttachmentMode.None,
        },
        () => {
          for (let i = 0; i < 12; i++) {
            const tex = textures.textures[i] ?? this._whiteTexture;
            backend.bindTexture(tex, i);
          }

          gl.activeTexture(gl.TEXTURE14);
          gl.bindTexture(gl.TEXTURE_2D_ARRAY, arrRes ? arrRes.tex : this._glFallbackArrayTex);
          gl.bindBufferBase(gl.UNIFORM_BUFFER, 0, this._glSceneUbo);
          gl.viewport(0, 0, shadowTarget!.width, shadowTarget!.height);
          gl.useProgram(this._glProgram);
          backend.setBlendMode(null);
          gl.colorMask(false, false, false, false);

          for (const layer of shadowCasters) {
            backend.setPipelineState(layer.cullMode === 'none' ? OPAQUE_STATE_NONE : OPAQUE_STATE_BACK);
            const entry = synced.get(layer.id)!;
            this._drawGlLayer(gl, layer, entry.res, entry.geom, true, 3);
          }

          gl.colorMask(true, true, true, true);
          backend.setPipelineState(null);
        },
      );
    }

    // ---- Pass 2: Main spatial opaque + sorted transparent pass into target ----
    backend.passCoordinator.withChildPass(
      {
        target,
        view: this._dummyView,
        load: clearColor !== null ? 'clear' : 'load',
        clearColor,
        stencil: StencilAttachmentMode.None,
      },
      () => {
        // Bind all scene & depth textures INSIDE the pass (after first-time target FBO creation)
        // and BEFORE viewport/UBO so texture normalization never clobbers unit 0 or GL state!
        for (let i = 0; i < 12; i++) {
          const tex = textures.textures[i] ?? this._whiteTexture;
          backend.bindTexture(tex, i);
        }

        backend.bindTexture(shadowTarget?.depthTexture ?? this._whiteTexture, 12);
        backend.bindTexture(this._whiteTexture, 13);
        gl.activeTexture(gl.TEXTURE14);
        gl.bindTexture(gl.TEXTURE_2D_ARRAY, arrRes ? arrRes.tex : this._glFallbackArrayTex);
        gl.bindBufferBase(gl.UNIFORM_BUFFER, 0, this._glSceneUbo);

        // Compute WebGL2 bottom-left viewport from SpatialView normalized viewport
        const vx = Math.round(view.viewport.x * target.width);
        const vw = Math.max(1, Math.round(view.viewport.width * target.width));
        const vh = Math.max(1, Math.round(view.viewport.height * target.height));
        const vyTop = Math.round(view.viewport.y * target.height);
        const vyGl = target.height - (vyTop + vh);
        gl.viewport(vx, vyGl, vw, vh);

        gl.useProgram(this._glProgram);

        // Opaque + cutout layers
        backend.setBlendMode(null);
        gl.disable(gl.BLEND);

        for (const layer of opaqueLayers) {
          backend.setPipelineState(layer.cullMode === 'none' ? OPAQUE_STATE_NONE : OPAQUE_STATE_BACK);
          const entry = synced.get(layer.id)!;
          this._drawGlLayer(gl, layer, entry.res, entry.geom, false, 0);
        }

        // Back-to-front sorted transparent layers (premultiplied alpha)
        if (sortedLayers.length > 0) {
          gl.enable(gl.BLEND);
          gl.blendFuncSeparate(gl.ONE, gl.ONE_MINUS_SRC_ALPHA, gl.ONE, gl.ONE_MINUS_SRC_ALPHA);

          for (const layer of sortedLayers) {
            backend.setPipelineState(layer.cullMode === 'back' ? TRANSPARENT_STATE_BACK : TRANSPARENT_STATE_NONE);
            const entry = synced.get(layer.id)!;
            this._drawGlLayer(gl, layer, entry.res, entry.geom, false, 1);
          }
        }

        // Unbind DepthTexture from unit 12 to prevent WebGL2 feedback loop on next frame!
        backend.bindTexture(null, 12);
        backend.bindTexture(null, 13);
        backend.setPipelineState(null);
        backend.setBlendMode(null);
      },
    );

    // ---- Pass 3 & 4: Optional WBOIT MRT accumulation + fullscreen composite ----
    if (wboitLayers.length > 0) {
      const { accum, reveal, mrt } = this._ensureWboitTargets(target.width, target.height);
      const vx = Math.round(view.viewport.x * target.width);
      const vw = Math.max(1, Math.round(view.viewport.width * target.width));
      const vh = Math.max(1, Math.round(view.viewport.height * target.height));
      const vyTop = Math.round(view.viewport.y * target.height);
      const vyGl = target.height - (vyTop + vh);

      backend.passCoordinator.withChildPass(
        {
          target: mrt,
          view: this._dummyView,
          load: 'load',
          clearColor: null,
          stencil: StencilAttachmentMode.None,
        },
        () => {
          for (let i = 0; i < 12; i++) {
            const tex = textures.textures[i] ?? this._whiteTexture;
            backend.bindTexture(tex, i);
          }

          backend.bindTexture(shadowTarget?.depthTexture ?? this._whiteTexture, 12);
          backend.bindTexture(target.depthTexture!, 13);
          gl.activeTexture(gl.TEXTURE14);
          gl.bindTexture(gl.TEXTURE_2D_ARRAY, arrRes ? arrRes.tex : this._glFallbackArrayTex);
          gl.bindBufferBase(gl.UNIFORM_BUFFER, 0, this._glSceneUbo);
          gl.viewport(vx, vyGl, vw, vh);
          gl.clearBufferfv(gl.COLOR, 0, [0, 0, 0, 0]);
          gl.clearBufferfv(gl.COLOR, 1, [1, 1, 1, 1]);

          gl.useProgram(this._glProgram);
          backend.setPipelineState(null);
          gl.disable(gl.DEPTH_TEST);
          gl.depthMask(false);
          gl.enable(gl.BLEND);

          if (this._glDrawBuffersIndexed !== null) {
            this._glDrawBuffersIndexed.blendFunciOES(0, gl.ONE, gl.ONE);
            this._glDrawBuffersIndexed.blendFunciOES(1, gl.ZERO, gl.ONE_MINUS_SRC_COLOR);
          } else {
            // Accumulation and revealage require different blend equations. Route
            // one output at a time when indexed blending is unavailable.
            gl.drawBuffers([gl.COLOR_ATTACHMENT0, gl.NONE]);
            gl.blendFuncSeparate(gl.ONE, gl.ONE, gl.ONE, gl.ONE);
          }

          for (const layer of wboitLayers) {
            const entry = synced.get(layer.id)!;
            this._drawGlLayer(gl, layer, entry.res, entry.geom, false, 2);
          }

          if (this._glDrawBuffersIndexed === null) {
            gl.drawBuffers([gl.NONE, gl.COLOR_ATTACHMENT1]);
            gl.blendFuncSeparate(gl.ZERO, gl.ONE_MINUS_SRC_COLOR, gl.ZERO, gl.ONE_MINUS_SRC_ALPHA);

            for (const layer of wboitLayers) {
              const entry = synced.get(layer.id)!;
              this._drawGlLayer(gl, layer, entry.res, entry.geom, false, 2);
            }

            gl.drawBuffers([gl.COLOR_ATTACHMENT0, gl.COLOR_ATTACHMENT1]);
          }

          // Unbind DepthTextures immediately before leaving pass
          backend.bindTexture(null, 12);
          backend.bindTexture(null, 13);
          gl.blendFuncSeparate(gl.ONE, gl.ONE_MINUS_SRC_ALPHA, gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
          backend.setBlendMode(null);
        },
      );

      // Composite WBOIT result over main color target (preserve existing color & depth)
      backend.passCoordinator.withChildPass(
        {
          target,
          view: this._dummyView,
          load: 'load',
          clearColor: null,
          stencil: StencilAttachmentMode.None,
        },
        () => {
          gl.viewport(vx, vyGl, vw, vh);
          backend.bindTexture(accum, 0);
          backend.bindTexture(reveal, 1);
          gl.useProgram(this._glCompProgram);
          gl.disable(gl.DEPTH_TEST);
          gl.depthMask(false);
          gl.disable(gl.CULL_FACE);
          gl.enable(gl.BLEND);
          gl.blendFuncSeparate(gl.ONE, gl.ONE_MINUS_SRC_ALPHA, gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
          gl.bindVertexArray(this._glCompVao);
          gl.drawArrays(gl.TRIANGLES, 0, 3);
          gl.bindVertexArray(null);
          this.metrics.drawCalls++;
          this.metrics.wboitCompositeDraws++;
          backend.bindTexture(null, 0);
          backend.bindTexture(null, 1);
          backend.setBlendMode(null);
        },
      );
    }

    // Restore clean GL state for ExoJS 2D renderers & external RenderTexture writers (e.g. FluidField)
    for (let i = 0; i < 12; i++) {
      backend.bindTexture(null, i);
    }

    gl.useProgram(null);
    gl.bindVertexArray(null);
    gl.activeTexture(gl.TEXTURE14);
    gl.bindTexture(gl.TEXTURE_2D_ARRAY, null);
    gl.activeTexture(gl.TEXTURE15);
    gl.bindTexture(gl.TEXTURE_2D, null);
    gl.activeTexture(gl.TEXTURE0);
    backend.setPipelineState(null);
    backend.setBlendMode(null);
  }

  // ==================== WEBGPU IMPLEMENTATION ====================

  private _ensureGpuGeometry(geom: Geometry3D): GpuGeometryResource {
    let res = this._gpuGeoms.get(geom.id);

    if (res !== undefined) {
      return res;
    }

    const device = this._device!;
    const vSize = Math.ceil(geom.vertices.byteLength / 4) * 4;
    const iSize = Math.ceil(geom.indices.byteLength / 4) * 4;

    const vbo = device.createBuffer({
      label: `spatial-vbo-${geom.label}`,
      size: vSize,
      usage: GPUBufferUsage.VERTEX | GPUBufferUsage.COPY_DST,
    });
    device.queue.writeBuffer(vbo, 0, geom.vertices.buffer, geom.vertices.byteOffset, geom.vertices.byteLength);

    const ibo = device.createBuffer({
      label: `spatial-ibo-${geom.label}`,
      size: iSize,
      usage: GPUBufferUsage.INDEX | GPUBufferUsage.COPY_DST,
    });

    if (geom.indices.byteLength === iSize) {
      device.queue.writeBuffer(ibo, 0, geom.indices.buffer, geom.indices.byteOffset, geom.indices.byteLength);
    } else {
      const padded = new Uint8Array(iSize);
      padded.set(new Uint8Array(geom.indices.buffer, geom.indices.byteOffset, geom.indices.byteLength));
      device.queue.writeBuffer(ibo, 0, padded);
    }

    const bytes = vSize + iSize;
    this._bookAlloc(bytes);
    this._bookUpload(bytes);

    res = {
      vbo,
      ibo,
      indexFormat: geom.indices instanceof Uint32Array ? 'uint32' : 'uint16',
      indexCount: geom.indexCount,
      bytes,
    };
    this._gpuGeoms.set(geom.id, res);

    return res;
  }

  private _ensureGpuTexArray(asset: TextureArrayAsset): GpuTexArrayResource {
    let res = this._gpuTexArrays.get(asset.id);

    if (res !== undefined) {
      return res;
    }

    const device = this._device!;
    const layerCount = asset.layers.length;
    const tex = device.createTexture({
      label: `spatial-tex-array-${asset.id}`,
      size: [asset.width, asset.height, layerCount],
      format: 'rgba8unorm',
      usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST,
    });

    for (let i = 0; i < layerCount; i++) {
      const layerBytes = asset.layers[i]!;
      device.queue.writeTexture(
        { texture: tex, origin: [0, 0, i] },
        layerBytes.buffer as ArrayBuffer,
        { offset: layerBytes.byteOffset, bytesPerRow: asset.width * 4, rowsPerImage: asset.height },
        [asset.width, asset.height, 1],
      );
    }

    const view = tex.createView({ dimension: '2d-array', arrayLayerCount: layerCount });
    const sampler = asset.nearest ? this._gpuNearestSampler! : this._gpuLinearSampler!;
    const bytes = asset.width * asset.height * 4 * layerCount;
    this._bookAlloc(bytes);

    res = { tex, view, sampler, bytes };
    this._gpuTexArrays.set(asset.id, res);

    return res;
  }

  private _syncGpuLayer(layer: InstancedLayer3D): { res: GpuLayerResource; geom: GpuGeometryResource } {
    const device = this._device!;
    const geom = this._ensureGpuGeometry(layer.geometry);
    let res = this._gpuLayers.get(layer.id);
    const neededCap = Math.max(16, layer.capacity);

    if (res === undefined || res.instanceCapacity < neededCap || res.orderCapacity < neededCap) {
      if (res !== undefined) {
        res.instanceBuf.destroy();
        res.orderBuf.destroy();
        this._bookFree(res.bytes);
      }

      const instBytes = neededCap * INSTANCE_BYTES;
      const orderBytes = neededCap * 4;
      const instanceBuf = device.createBuffer({
        label: `spatial-inst-${layer.label}`,
        size: instBytes,
        usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST,
      });
      const orderBuf = device.createBuffer({
        label: `spatial-order-${layer.label}`,
        size: orderBytes,
        usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST,
      });

      const bytes = instBytes + orderBytes;
      this._bookAlloc(bytes);
      res = { instanceBuf, instanceCapacity: neededCap, orderBuf, orderCapacity: neededCap, bytes };
      this._gpuLayers.set(layer.id, res);
      layer.dirtyTracker.markAll(layer.count);
      layer.markOrderDirty();
    }

    layer.lastInstanceUploadedBytes = 0;
    layer.lastOrderUploadedBytes = 0;

    if (layer.uploadStrategy === 'repack') {
      const vis = layer.visibleCount;

      if (vis > 0) {
        const bytes = vis * INSTANCE_BYTES;
        device.queue.writeBuffer(res.instanceBuf, 0, layer.repackData.buffer, layer.repackData.byteOffset, bytes);
        layer.lastInstanceUploadedBytes = bytes;
        this.metrics.instanceUploadedBytes += bytes;
        this.metrics.dirtyUploadRanges += 1;
        this._bookUpload(bytes);
      }

      layer.dirtyTracker.clear();
      layer.clearOrderDirty();
    } else {
      const { ranges, count: rangeCount } = layer.dirtyTracker.consume(layer.count);

      for (let i = 0; i < rangeCount; i++) {
        const r = ranges[i]!;
        const byteOffset = r.start * INSTANCE_BYTES;
        const byteLength = r.count * INSTANCE_BYTES;
        device.queue.writeBuffer(
          res.instanceBuf,
          byteOffset,
          layer.instanceData.buffer,
          layer.instanceData.byteOffset + byteOffset,
          byteLength,
        );
        layer.lastInstanceUploadedBytes += byteLength;
        this.metrics.instanceUploadedBytes += byteLength;
        this.metrics.dirtyUploadRanges += 1;
        this._bookUpload(byteLength);
      }

      if (layer.orderDirty && layer.visibleCount > 0) {
        const bytes = layer.visibleCount * 4;
        device.queue.writeBuffer(res.orderBuf, 0, layer.orderIndices.buffer, layer.orderIndices.byteOffset, bytes);
        layer.lastOrderUploadedBytes = bytes;
        this.metrics.orderUploadedBytes += bytes;
        this._bookUpload(bytes);
        layer.clearOrderDirty();
      }
    }

    return { res, geom };
  }

  private _getGpuPipeline(
    mode: 'opaque' | 'transparent' | 'shadow' | 'wboit',
    colorFormat: GPUTextureFormat,
    cullMode: 'none' | 'back' | 'front',
  ): GPURenderPipeline {
    const key = `${mode}:${colorFormat}:${cullMode}`;
    let pipeline = this._gpuPipelines.get(key);

    if (pipeline !== undefined) {
      return pipeline;
    }

    const device = this._device!;
    const vertexBufferLayout: GPUVertexBufferLayout = {
      arrayStride: VERTEX3D_STRIDE,
      stepMode: 'vertex',
      attributes: [
        { shaderLocation: 0, offset: 0, format: 'float32x3' },
        { shaderLocation: 1, offset: 12, format: 'float32x3' },
        { shaderLocation: 2, offset: 24, format: 'float32x2' },
        { shaderLocation: 3, offset: 32, format: 'float32x4' },
      ],
    };

    if (mode === 'wboit') {
      pipeline = device.createRenderPipeline({
        label: `spatial-pipe-${key}`,
        layout: this._gpuPipelineLayout!,
        vertex: { module: this._gpuShader!, entryPoint: 'vs_main', buffers: [vertexBufferLayout] },
        fragment: {
          module: this._gpuShader!,
          entryPoint: 'fs_wboit',
          targets: [
            {
              format: 'rgba16float',
              blend: {
                color: { srcFactor: 'one', dstFactor: 'one', operation: 'add' },
                alpha: { srcFactor: 'one', dstFactor: 'one', operation: 'add' },
              },
            },
            {
              format: 'rgba8unorm',
              blend: {
                color: { srcFactor: 'zero', dstFactor: 'one-minus-src', operation: 'add' },
                alpha: { srcFactor: 'zero', dstFactor: 'one-minus-src', operation: 'add' },
              },
            },
          ],
        },
        primitive: { topology: 'triangle-list', cullMode, frontFace: 'ccw' },
      });
    } else if (mode === 'shadow') {
      pipeline = device.createRenderPipeline({
        label: `spatial-pipe-${key}`,
        layout: this._gpuPipelineLayout!,
        vertex: { module: this._gpuShader!, entryPoint: 'vs_main', buffers: [vertexBufferLayout] },
        fragment: {
          module: this._gpuShader!,
          entryPoint: 'fs_shadow',
          targets: [{ format: colorFormat, writeMask: 0 }],
        },
        primitive: { topology: 'triangle-list', cullMode, frontFace: 'ccw' },
        depthStencil: { format: 'depth24plus-stencil8', depthWriteEnabled: true, depthCompare: 'less-equal' },
      });
    } else {
      const isTransparent = mode === 'transparent';
      pipeline = device.createRenderPipeline({
        label: `spatial-pipe-${key}`,
        layout: this._gpuPipelineLayout!,
        vertex: { module: this._gpuShader!, entryPoint: 'vs_main', buffers: [vertexBufferLayout] },
        fragment: {
          module: this._gpuShader!,
          entryPoint: 'fs_main',
          targets: [
            isTransparent
              ? {
                  format: colorFormat,
                  blend: {
                    color: { srcFactor: 'one', dstFactor: 'one-minus-src-alpha', operation: 'add' },
                    alpha: { srcFactor: 'one', dstFactor: 'one-minus-src-alpha', operation: 'add' },
                  },
                }
              : { format: colorFormat },
          ],
        },
        primitive: { topology: 'triangle-list', cullMode, frontFace: 'ccw' },
        depthStencil: { format: 'depth24plus-stencil8', depthWriteEnabled: !isTransparent, depthCompare: 'less-equal' },
      });
    }

    this._gpuPipelines.set(key, pipeline);

    return pipeline;
  }

  private _getGpuCompPipeline(colorFormat: GPUTextureFormat): GPURenderPipeline {
    let pipeline = this._gpuCompPipelines.get(colorFormat);

    if (pipeline !== undefined) {
      return pipeline;
    }

    pipeline = this._device!.createRenderPipeline({
      label: `wboit-comp-${colorFormat}`,
      layout: this._gpuCompLayout!,
      vertex: { module: this._gpuCompShader!, entryPoint: 'vs_main' },
      fragment: {
        module: this._gpuCompShader!,
        entryPoint: 'fs_main',
        targets: [
          {
            format: colorFormat,
            blend: {
              color: { srcFactor: 'one', dstFactor: 'one-minus-src-alpha', operation: 'add' },
              alpha: { srcFactor: 'one', dstFactor: 'one-minus-src-alpha', operation: 'add' },
            },
          },
        ],
      },
      primitive: { topology: 'triangle-list', cullMode: 'none' },
    });
    this._gpuCompPipelines.set(colorFormat, pipeline);

    return pipeline;
  }

  private _allocCtrlSlot(useOrderIndex: boolean, shadowPass: boolean, renderMode: number): number {
    const slot = this._gpuCtrlSlotCursor % MAX_CTRL_SLOTS;
    this._gpuCtrlSlotCursor++;
    const offset = slot * CTRL_SLOT_STRIDE;
    this._gpuCtrlScratch[0] = useOrderIndex ? 1 : 0;
    this._gpuCtrlScratch[1] = shadowPass ? 1 : 0;
    this._gpuCtrlScratch[2] = renderMode;
    this._gpuCtrlScratch[3] = 0;
    this._device!.queue.writeBuffer(this._gpuCtrlUbo!, offset, this._gpuCtrlScratch);
    this.metrics.uniformUploadedBytes += 16;
    this._bookUpload(16);

    return offset;
  }

  private _drawGpuLayer(
    pass: GPURenderPassEncoder,
    layer: InstancedLayer3D,
    res: GpuLayerResource,
    geom: GpuGeometryResource,
    bg1: GPUBindGroup,
    bg2: GPUBindGroup,
    mode: 'opaque' | 'transparent' | 'shadow' | 'wboit',
    colorFormat: GPUTextureFormat,
  ): void {
    const device = this._device!;
    const bg0 = device.createBindGroup({
      layout: this._gpuBgl0!,
      entries: [
        { binding: 0, resource: { buffer: this._gpuSceneUbo! } },
        { binding: 1, resource: { buffer: this._gpuCtrlUbo!, offset: 0, size: 16 } },
        { binding: 2, resource: { buffer: res.instanceBuf } },
        { binding: 3, resource: { buffer: res.orderBuf } },
      ],
    });

    const isShadow = mode === 'shadow';
    const renderMode = mode === 'opaque' ? 0 : mode === 'transparent' ? 1 : mode === 'wboit' ? 2 : 3;
    const ctrlOffset = this._allocCtrlSlot(layer.uploadStrategy !== 'repack', isShadow, renderMode);

    const cull = mode === 'wboit' ? 'none' : layer.cullMode;
    const pipeline = this._getGpuPipeline(mode, colorFormat, cull);
    pass.setPipeline(pipeline);
    pass.setBindGroup(0, bg0, [ctrlOffset]);
    pass.setBindGroup(1, bg1);
    pass.setBindGroup(2, bg2);
    pass.setVertexBuffer(0, geom.vbo);
    pass.setIndexBuffer(geom.ibo, geom.indexFormat);

    if (layer.textureBatchMode === 'single-per-draw' && layer.visibleCount > 1) {
      const order = layer.orderIndices;
      const n = layer.visibleCount;
      let runStart = 0;

      while (runStart < n) {
        const firstSlot = layer.getTexSlot(order[runStart]!);
        let runEnd = runStart + 1;

        while (runEnd < n && layer.getTexSlot(order[runEnd]!) === firstSlot) {
          runEnd++;
        }

        const runLen = runEnd - runStart;
        pass.drawIndexed(geom.indexCount, runLen, 0, 0, runStart);
        this.metrics.drawCalls++;

        if (isShadow) {
          this.metrics.shadowDrawCalls++;
        } else if (renderMode === 0) {
          this.metrics.opaqueDrawCalls++;
        } else {
          this.metrics.transparentDrawCalls++;
        }

        runStart = runEnd;
      }
    } else {
      pass.drawIndexed(geom.indexCount, layer.visibleCount, 0, 0, 0);
      this.metrics.drawCalls++;

      if (isShadow) {
        this.metrics.shadowDrawCalls++;
      } else if (renderMode === 0) {
        this.metrics.opaqueDrawCalls++;
      } else {
        this.metrics.transparentDrawCalls++;
      }
    }
  }

  private _renderWebGpu(
    view: SpatialView,
    target: RenderTexture,
    opaqueLayers: readonly InstancedLayer3D[],
    sortedLayers: readonly InstancedLayer3D[],
    wboitLayers: readonly InstancedLayer3D[],
    shadowCasters: readonly InstancedLayer3D[],
    textures: SpatialTextureBindingSet,
    clearColor: Color | null,
    runShadow: boolean,
  ): void {
    const backend = this._gpu!;
    const device = this._device!;
    const depthCoord = this._internals.passCoordinator;

    // Upload scene UBO once
    device.queue.writeBuffer(this._gpuSceneUbo!, 0, this._uniformData.buffer, this._uniformData.byteOffset, UNIFORM_BYTES);
    this.metrics.uniformUploadedBytes += UNIFORM_BYTES;
    this._bookUpload(UNIFORM_BYTES);

    // Sync all participating layers
    const synced = new Map<number, { res: GpuLayerResource; geom: GpuGeometryResource }>();
    const allLayers = new Set<InstancedLayer3D>([...opaqueLayers, ...sortedLayers, ...wboitLayers, ...shadowCasters]);

    for (const layer of allLayers) {
      synced.set(layer.id, this._syncGpuLayer(layer));
    }

    // Build texture table bind group (@group(2)) from genuine ExoJS Textures
    const texEntries: GPUBindGroupEntry[] = [];

    for (let i = 0; i < 12; i++) {
      const tex = textures.textures[i] ?? this._whiteTexture;
      texEntries.push({ binding: i, resource: backend.getTextureBinding(tex).view });
    }

    const bg2 = device.createBindGroup({ layout: this._gpuBgl2!, entries: texEntries });

    const arrRes = textures.textureArray ? this._ensureGpuTexArray(textures.textureArray) : null;
    const arrayView = arrRes ? arrRes.view : this._gpuFallbackArrayView!;
    const firstTex = textures.textures[0];
    const preferNearest = firstTex !== undefined && 'scaleMode' in firstTex && firstTex.scaleMode === ScaleModes.Nearest;
    const sampler = arrRes ? arrRes.sampler : preferNearest ? this._gpuNearestSampler! : this._gpuLinearSampler!;

    // ---- Pass 1: Optional directional shadow map into DepthTexture ----
    let shadowTarget: RenderTexture | null = null;

    if (runShadow) {
      shadowTarget = this._ensureShadowTarget();
      const shadowBg1 = device.createBindGroup({
        layout: this._gpuBgl1!,
        entries: [
          { binding: 0, resource: sampler },
          { binding: 1, resource: arrayView },
          { binding: 2, resource: this._gpuFallbackDepthView! },
          { binding: 3, resource: this._gpuFallbackDepthView! },
        ],
      });
      const shadowColorFmt = backend.getTextureFormat(shadowTarget);

      backend.passCoordinator.withChildPass(
        {
          target: shadowTarget,
          view: this._dummyView,
          load: 'clear',
          clearColor: CLEAR_TRANSPARENT,
          stencil: StencilAttachmentMode.None,
        },
        () => {
          depthCoord?.beginDepthWrites?.();

          try {
            const active = backend.passCoordinator.acquirePass();
            active.pass.setViewport(0, 0, shadowTarget!.width, shadowTarget!.height, 0, 1);

            for (const layer of shadowCasters) {
              const entry = synced.get(layer.id)!;
              this._drawGpuLayer(active.pass, layer, entry.res, entry.geom, shadowBg1, bg2, 'shadow', shadowColorFmt);
            }
          } finally {
            depthCoord?.endDepthWrites?.();
          }
        },
      );
    }

    // ---- Pass 2: Main spatial opaque + sorted transparent pass ----
    const targetFormat = backend.getTextureFormat(target);
    const vx = Math.round(view.viewport.x * target.width);
    const vy = Math.round(view.viewport.y * target.height);
    const vw = Math.max(1, Math.round(view.viewport.width * target.width));
    const vh = Math.max(1, Math.round(view.viewport.height * target.height));

    const shadowDepthView =
      shadowTarget?.depthTexture !== undefined && shadowTarget.depthTexture !== null
        ? backend.getTextureBinding(shadowTarget.depthTexture).view
        : this._gpuFallbackDepthView!;

    const mainBg1 = device.createBindGroup({
      layout: this._gpuBgl1!,
      entries: [
        { binding: 0, resource: sampler },
        { binding: 1, resource: arrayView },
        { binding: 2, resource: shadowDepthView },
        { binding: 3, resource: this._gpuFallbackDepthView! },
      ],
    });

    if (opaqueLayers.length > 0 || sortedLayers.length > 0 || clearColor !== null) {
      backend.passCoordinator.withChildPass(
        {
          target,
          view: this._dummyView,
          load: clearColor !== null ? 'clear' : 'load',
          clearColor,
          stencil: StencilAttachmentMode.None,
        },
        () => {
          depthCoord?.beginDepthWrites?.();

          try {
            const active = backend.passCoordinator.acquirePass();
            active.pass.setViewport(vx, vy, vw, vh, 0, 1);

            for (const layer of opaqueLayers) {
              const entry = synced.get(layer.id)!;
              this._drawGpuLayer(active.pass, layer, entry.res, entry.geom, mainBg1, bg2, 'opaque', targetFormat);
            }

            for (const layer of sortedLayers) {
              const entry = synced.get(layer.id)!;
              this._drawGpuLayer(active.pass, layer, entry.res, entry.geom, mainBg1, bg2, 'transparent', targetFormat);
            }
          } finally {
            depthCoord?.endDepthWrites?.();
          }
        },
      );
    }

    // ---- Pass 3 & 4: Optional WBOIT MRT accumulation + fullscreen composite ----
    if (wboitLayers.length > 0) {
      const { accum, reveal, mrt } = this._ensureWboitTargets(target.width, target.height);
      const opaqueDepthView = backend.getTextureBinding(target.depthTexture!).view;
      const wboitBg1 = device.createBindGroup({
        layout: this._gpuBgl1!,
        entries: [
          { binding: 0, resource: sampler },
          { binding: 1, resource: arrayView },
          { binding: 2, resource: shadowDepthView },
          { binding: 3, resource: opaqueDepthView },
        ],
      });

      // Clear accum to (0,0,0,0) and reveal to (1,1,1,1) cleanly via ExoJS child passes
      backend.passCoordinator.withChildPass(
        { target: accum, view: this._dummyView, load: 'clear', clearColor: CLEAR_TRANSPARENT, stencil: StencilAttachmentMode.None },
        () => {
          backend.passCoordinator.acquirePass();
        },
      );
      backend.passCoordinator.withChildPass(
        { target: reveal, view: this._dummyView, load: 'clear', clearColor: CLEAR_REVEAL, stencil: StencilAttachmentMode.None },
        () => {
          backend.passCoordinator.acquirePass();
        },
      );

      backend.passCoordinator.withChildPass(
        { target: mrt, view: this._dummyView, load: 'load', clearColor: null, stencil: StencilAttachmentMode.None },
        () => {
          const active = backend.passCoordinator.acquirePass();
          active.pass.setViewport(vx, vy, vw, vh, 0, 1);

          for (const layer of wboitLayers) {
            const entry = synced.get(layer.id)!;
            this._drawGpuLayer(active.pass, layer, entry.res, entry.geom, wboitBg1, bg2, 'wboit', 'rgba16float');
          }
        },
      );

      // Composite WBOIT onto target (preserve color)
      const compBg = device.createBindGroup({
        layout: this._gpuCompBgl!,
        entries: [
          { binding: 0, resource: this._gpuLinearSampler! },
          { binding: 1, resource: backend.getTextureBinding(accum).view },
          { binding: 2, resource: backend.getTextureBinding(reveal).view },
        ],
      });

      backend.passCoordinator.withChildPass(
        { target, view: this._dummyView, load: 'load', clearColor: null, stencil: StencilAttachmentMode.None },
        () => {
          const active = backend.passCoordinator.acquirePass();
          active.pass.setViewport(vx, vy, vw, vh, 0, 1);
          active.pass.setPipeline(this._getGpuCompPipeline(targetFormat));
          active.pass.setBindGroup(0, compBg);
          active.pass.draw(3, 1, 0, 0);
          this.metrics.drawCalls++;
          this.metrics.wboitCompositeDraws++;
        },
      );
    }
  }

  public disposeLayer(layerId: number): void {
    if (this._gl !== null) {
      const res = this._glLayers.get(layerId);

      if (res !== undefined) {
        this._gl.deleteTexture(res.instanceTex);
        this._gl.deleteBuffer(res.orderVbo);
        this._gl.deleteVertexArray(res.vao);
        this._bookFree(res.bytes);
        this._glLayers.delete(layerId);
      }
    } else if (this._device !== null) {
      const res = this._gpuLayers.get(layerId);

      if (res !== undefined) {
        res.instanceBuf.destroy();
        res.orderBuf.destroy();
        this._bookFree(res.bytes);
        this._gpuLayers.delete(layerId);
      }
    }
  }

  public destroy(): void {
    if (this._destroyed) {
      return;
    }

    this._destroyed = true;

    if (this._gl !== null) {
      const gl = this._gl;

      for (const g of this._glGeoms.values()) {
        gl.deleteBuffer(g.vbo);
        gl.deleteBuffer(g.ibo);
        this._bookFree(g.bytes);
      }

      this._glGeoms.clear();

      for (const l of this._glLayers.values()) {
        gl.deleteTexture(l.instanceTex);
        gl.deleteBuffer(l.orderVbo);
        gl.deleteVertexArray(l.vao);
        this._bookFree(l.bytes);
      }

      this._glLayers.clear();

      for (const ta of this._glTexArrays.values()) {
        gl.deleteTexture(ta.tex);
        this._bookFree(ta.bytes);
      }

      this._glTexArrays.clear();

      if (this._glSceneUbo !== null) {
        gl.deleteBuffer(this._glSceneUbo);
        this._bookFree(UNIFORM_BYTES);
      }

      if (this._glFallbackArrayTex !== null) {
        gl.deleteTexture(this._glFallbackArrayTex);
      }

      if (this._glCompVao !== null) {
        gl.deleteVertexArray(this._glCompVao);
      }

      if (this._glProgram !== null) {
        gl.deleteProgram(this._glProgram);
      }

      if (this._glCompProgram !== null) {
        gl.deleteProgram(this._glCompProgram);
      }
    } else if (this._device !== null) {
      for (const g of this._gpuGeoms.values()) {
        g.vbo.destroy();
        g.ibo.destroy();
        this._bookFree(g.bytes);
      }

      this._gpuGeoms.clear();

      for (const l of this._gpuLayers.values()) {
        l.instanceBuf.destroy();
        l.orderBuf.destroy();
        this._bookFree(l.bytes);
      }

      this._gpuLayers.clear();

      for (const ta of this._gpuTexArrays.values()) {
        ta.tex.destroy();
        this._bookFree(ta.bytes);
      }

      this._gpuTexArrays.clear();

      this._gpuSceneUbo?.destroy();
      this._bookFree(UNIFORM_BYTES);
      this._gpuCtrlUbo?.destroy();
      this._bookFree(CTRL_SLOT_STRIDE * MAX_CTRL_SLOTS);
      this._gpuFallbackDepthTex?.destroy();
      this._gpuFallbackArrayTex?.destroy();
      this._gpuPipelines.clear();
      this._gpuCompPipelines.clear();
    }

    this._shadowTarget?.destroy();
    this._wboitMrt?.destroy();
    this._whiteTexture.destroy();
  }
}
