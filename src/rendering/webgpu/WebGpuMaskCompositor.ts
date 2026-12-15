/// <reference types="@webgpu/types" />

import type { Matrix } from '#math/Matrix';
import { packAffineMat4 } from '#rendering/affinePacking';
import type { GpuResourceAccountant } from '#rendering/GpuResourceAccountant';
import type { RenderTexture } from '#rendering/texture/RenderTexture';
import type { Texture } from '#rendering/texture/Texture';
import type { BlendModes } from '#rendering/types';

import { getWebGpuBlendState } from './blendState';
import compositorShaderSourceModule from './shaders/mask-compositor.wgsl';
import { stencilContentDepthStencilState, WebGpuStencilMode } from './stencilState';
import type { WebGpuBackend } from './WebGpuBackend';

/** WGSL source for the mask compositor pipeline. @internal */
export const compositorShaderSource: string = compositorShaderSourceModule;

// 4 floats per vertex: position(x, y) + texcoord(u, v).
const vertexStrideBytes = 16;

// 16 floats per mat4x4 projection uniform.
const projectionUniformBytes = 64;

/**
 * Single-quad two-texture compositor used by
 * `WebGpuBackend.composeWithAlphaMask`. Renders the content texture
 * onto the active render target with each output texel's color and alpha both
 * scaled by the mask texture's alpha, so the result stays premultiplied. Both
 * textures are sampled with stretched-fit UVs over the destination rectangle.
 *
 * Pipelines are cached per (target format, blend mode, and whether the
 * geometric stencil clip is active). The compositor is not a
 * {@link AbstractWebGpuRenderer} and never participates in renderer registry
 * dispatch - the manager invokes it directly.
 */
export class WebGpuMaskCompositor {
  private readonly _projectionData: Float32Array = new Float32Array(16);
  private readonly _vertexData: Float32Array = new Float32Array(16); // 4 verts * 4 floats
  private readonly _indexData: Uint16Array = new Uint16Array([0, 1, 2, 0, 2, 3]);
  private readonly _pipelines: Map<string, GPURenderPipeline> = new Map<string, GPURenderPipeline>();

  private _device: GPUDevice | null = null;
  private _accountant: GpuResourceAccountant | null = null;
  private _shaderModule: GPUShaderModule | null = null;
  private _projectionBindGroupLayout: GPUBindGroupLayout | null = null;
  private _textureBindGroupLayout: GPUBindGroupLayout | null = null;
  private _pipelineLayout: GPUPipelineLayout | null = null;
  private _vertexBuffer: GPUBuffer | null = null;
  private _indexBuffer: GPUBuffer | null = null;
  private _projectionBuffer: GPUBuffer | null = null;
  private _projectionBindGroup: GPUBindGroup | null = null;

  public connect(device: GPUDevice, accountant: GpuResourceAccountant | null = null): void {
    if (this._device !== null) {
      return;
    }

    this._device = device;
    this._accountant = accountant;
    this._shaderModule = device.createShaderModule({ label: 'mask:shader', code: compositorShaderSource });

    this._projectionBindGroupLayout = device.createBindGroupLayout({
      label: 'mask:bind-group-layout:projection',
      entries: [
        {
          binding: 0,
          visibility: GPUShaderStage.VERTEX,
          buffer: { type: 'uniform' },
        },
      ],
    });

    this._textureBindGroupLayout = device.createBindGroupLayout({
      label: 'mask:bind-group-layout:texture',
      entries: [
        { binding: 0, visibility: GPUShaderStage.FRAGMENT, texture: {} },
        { binding: 1, visibility: GPUShaderStage.FRAGMENT, sampler: {} },
        { binding: 2, visibility: GPUShaderStage.FRAGMENT, texture: {} },
        { binding: 3, visibility: GPUShaderStage.FRAGMENT, sampler: {} },
      ],
    });

    this._pipelineLayout = device.createPipelineLayout({
      label: 'mask:pipeline-layout',
      bindGroupLayouts: [this._projectionBindGroupLayout, this._textureBindGroupLayout],
    });

    this._vertexBuffer = device.createBuffer({
      label: 'mask:vertex-buffer',
      size: 4 * vertexStrideBytes,
      usage: GPUBufferUsage.VERTEX | GPUBufferUsage.COPY_DST,
    });

    this._indexBuffer = device.createBuffer({
      label: 'mask:index-buffer',
      size: 6 * Uint16Array.BYTES_PER_ELEMENT,
      usage: GPUBufferUsage.INDEX | GPUBufferUsage.COPY_DST,
    });

    device.queue.writeBuffer(this._indexBuffer, 0, this._indexData);
    this._accountant?.recordBufferUpload(this._indexData.byteLength);

    this._projectionBuffer = device.createBuffer({
      label: 'mask:uniform-buffer:projection',
      size: projectionUniformBytes,
      usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
    });

    this._projectionBindGroup = device.createBindGroup({
      label: 'mask:bind-group:projection',
      layout: this._projectionBindGroupLayout,
      entries: [{ binding: 0, resource: { buffer: this._projectionBuffer } }],
    });
  }

  public disconnect(): void {
    if (this._device === null) {
      return;
    }

    this._vertexBuffer?.destroy();
    this._indexBuffer?.destroy();
    this._projectionBuffer?.destroy();

    this._vertexBuffer = null;
    this._indexBuffer = null;
    this._projectionBuffer = null;
    this._projectionBindGroup = null;
    this._pipelineLayout = null;
    this._textureBindGroupLayout = null;
    this._projectionBindGroupLayout = null;
    this._shaderModule = null;
    this._pipelines.clear();
    this._device = null;
    this._accountant = null;
  }

  public compose(
    manager: WebGpuBackend,
    content: Texture | RenderTexture,
    mask: Texture | RenderTexture,
    x: number,
    y: number,
    width: number,
    height: number,
    blendMode: BlendModes,
  ): void {
    if (this._device === null) {
      throw new Error('WebGpuMaskCompositor: not connected.');
    }

    if (width <= 0 || height <= 0) {
      return;
    }

    const device = this._device;

    this._writeQuadVertices(x, y, x + width, y + height);
    device.queue.writeBuffer(this._vertexBuffer!, 0, this._vertexData);
    this._accountant?.recordBufferUpload(this._vertexData.byteLength);

    this._writeProjectionMatrix(manager.view.getTransform());
    device.queue.writeBuffer(this._projectionBuffer!, 0, this._projectionData);
    this._accountant?.recordBufferUpload(this._projectionData.byteLength);

    const contentBinding = manager.getTextureBinding(content);
    const maskBinding = manager.getTextureBinding(mask);

    const textureBindGroup = device.createBindGroup({
      label: 'mask:bind-group:texture',
      layout: this._textureBindGroupLayout!,
      entries: [
        { binding: 0, resource: contentBinding.view },
        { binding: 1, resource: contentBinding.sampler },
        { binding: 2, resource: maskBinding.view },
        { binding: 3, resource: maskBinding.sampler },
      ],
    });

    const targetFormat = manager.renderTargetFormat;
    // A geometric stencil clip can wrap the mask block (RenderEffectExecutor
    // pushes the clip outermost), so the compositor may draw into a
    // stencil-enabled pass. Select the matching pipeline variant - a stencil-free
    // pipeline is incompatible with the pass's depth/stencil attachment.
    const stencil = manager.passCoordinator.stencilMode;
    const pipeline = this._getOrCreatePipeline(targetFormat, blendMode, stencil, manager.renderTargetSampleCount);

    // The coordinator owns the GPU pass (load/clear resolution, pass count and
    // scissor are applied there) and ends + submits it below.
    const pass = manager.passCoordinator.acquirePass().pass;

    pass.setPipeline(pipeline);
    pass.setBindGroup(0, this._projectionBindGroup);
    pass.setBindGroup(1, textureBindGroup);
    pass.setVertexBuffer(0, this._vertexBuffer);
    pass.setIndexBuffer(this._indexBuffer!, 'uint16');
    pass.drawIndexed(6);

    manager.passCoordinator.markPassDraws();
    manager.stats.batches++;
    manager.stats.drawCalls++;

    manager.passCoordinator.endPass();
  }

  private _getOrCreatePipeline(
    format: GPUTextureFormat,
    blendMode: BlendModes,
    stencil: WebGpuStencilMode,
    sampleCount = 1,
  ): GPURenderPipeline {
    const key = `${format}|${blendMode}|${stencil}|${sampleCount}`;
    const cached = this._pipelines.get(key);

    if (cached !== undefined) {
      return cached;
    }

    const device = this._device!;
    const descriptor: GPURenderPipelineDescriptor = {
      label: 'mask:render-pipeline',
      multisample: { count: sampleCount },
      layout: this._pipelineLayout!,
      vertex: {
        module: this._shaderModule!,
        entryPoint: 'vertexMain',
        buffers: [
          {
            arrayStride: vertexStrideBytes,
            attributes: [
              { shaderLocation: 0, offset: 0, format: 'float32x2' },
              { shaderLocation: 1, offset: 8, format: 'float32x2' },
            ],
          },
        ],
      },
      fragment: {
        module: this._shaderModule!,
        entryPoint: 'fragmentMain',
        targets: [
          {
            format,
            blend: getWebGpuBlendState(blendMode),
          },
        ],
      },
      primitive: { topology: 'triangle-list' },
    };

    // Under an active clip the coordinator's pass carries a depth/stencil
    // attachment; test (never write) the stencil so the composite is restricted
    // to the clipped region, mirroring the sprite/mesh content pipelines.
    if (stencil !== WebGpuStencilMode.None) {
      descriptor.depthStencil = stencilContentDepthStencilState(stencil === WebGpuStencilMode.Clip);
    }

    const pipeline = device.createRenderPipeline(descriptor);

    this._pipelines.set(key, pipeline);

    return pipeline;
  }

  private _writeQuadVertices(left: number, top: number, right: number, bottom: number): void {
    const view = this._vertexData;

    // Vertex 0: top-left (UV 0, 0)
    view[0] = left;
    view[1] = top;
    view[2] = 0;
    view[3] = 0;

    // Vertex 1: top-right (UV 1, 0)
    view[4] = right;
    view[5] = top;
    view[6] = 1;
    view[7] = 0;

    // Vertex 2: bottom-right (UV 1, 1)
    view[8] = right;
    view[9] = bottom;
    view[10] = 1;
    view[11] = 1;

    // Vertex 3: bottom-left (UV 0, 1)
    view[12] = left;
    view[13] = bottom;
    view[14] = 0;
    view[15] = 1;
  }

  private _writeProjectionMatrix(viewMatrix: Matrix): void {
    packAffineMat4(viewMatrix, this._projectionData);
  }
}
