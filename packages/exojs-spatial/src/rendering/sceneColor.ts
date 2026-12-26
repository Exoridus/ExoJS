import { Texture, TextureFormat } from '@codexo/exojs';
import type { WebGl2Backend, WebGpuBackend } from '@codexo/exojs/renderer-sdk';

import sceneColorFragment from './shaders/sceneColor.frag';
import sceneColorShader from './shaders/sceneColor.wgsl';
import type { SpatialFrame, SpatialFrameMetrics } from './spatialRendering';

// Snapshot alpha is reserved for depth. Array-layer sampling uses the existing
// spatial material layout on both devices, even with a full PBR map table.
export class WebGl2SceneColor {
  private _snapshot: { texture: WebGLTexture; framebuffer: WebGLFramebuffer; width: number; height: number; bytes: number } | null = null;
  private _copy: { program: WebGLProgram; origin: WebGLUniformLocation | null; hasDepth: WebGLUniformLocation | null } | null = null;

  public constructor(
    private readonly _backend: WebGl2Backend,
    private readonly _metrics: SpatialFrameMetrics,
    private readonly _allocate: (bytes: number) => void,
    private readonly _free: (bytes: number) => void,
    private readonly _link: (fragment: string) => WebGLProgram,
  ) {}

  public capture(gl: WebGL2RenderingContext, frame: SpatialFrame, vao: WebGLVertexArrayObject): void {
    const { x, y, width, height } = frame.viewport;

    if (!this._copy) {
      const program = this._link(sceneColorFragment);
      gl.useProgram(program);
      gl.uniform1i(gl.getUniformLocation(program, 'sceneColor'), 0);
      gl.uniform1i(gl.getUniformLocation(program, 'sceneDepth'), 1);
      this._copy = { program, origin: gl.getUniformLocation(program, 'origin'), hasDepth: gl.getUniformLocation(program, 'hasDepth') };
    }

    if (this._snapshot?.width !== width || this._snapshot.height !== height) {
      const floating = this._backend.supportsColorFormat(TextureFormat.Rgba16F);
      const bytes = width * height * (floating ? 8 : 4);
      const texture = this._require(gl.createTexture());
      let framebuffer: WebGLFramebuffer | null = null;

      try {
        framebuffer = this._require(gl.createFramebuffer());
        this._backend.bindTexture(null, 14);
        gl.bindTexture(gl.TEXTURE_2D_ARRAY, texture);
        gl.texStorage3D(gl.TEXTURE_2D_ARRAY, 1, floating ? gl.RGBA16F : gl.RGBA8, width, height, 1);
        gl.texParameteri(gl.TEXTURE_2D_ARRAY, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
        gl.texParameteri(gl.TEXTURE_2D_ARRAY, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
        gl.texParameteri(gl.TEXTURE_2D_ARRAY, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
        gl.texParameteri(gl.TEXTURE_2D_ARRAY, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
        gl.bindFramebuffer(gl.DRAW_FRAMEBUFFER, framebuffer);
        gl.framebufferTextureLayer(gl.DRAW_FRAMEBUFFER, gl.COLOR_ATTACHMENT0, texture, 0, 0);

        if (gl.checkFramebufferStatus(gl.DRAW_FRAMEBUFFER) !== gl.FRAMEBUFFER_COMPLETE) {
          throw new Error('Spatial scene color framebuffer incomplete.');
        }
      } catch (error) {
        gl.deleteTexture(texture);
        gl.deleteFramebuffer(framebuffer);

        throw error;
      }

      this._dropSnapshot(gl);
      this._snapshot = { texture, framebuffer, width, height, bytes };
      this._allocate(bytes);
    }

    gl.bindFramebuffer(gl.DRAW_FRAMEBUFFER, this._snapshot.framebuffer);
    gl.viewport(0, 0, width, height);
    gl.disable(gl.SCISSOR_TEST);
    gl.disable(gl.DEPTH_TEST);
    gl.disable(gl.STENCIL_TEST);
    gl.disable(gl.BLEND);
    gl.disable(gl.CULL_FACE);
    gl.colorMask(true, true, true, true);
    gl.useProgram(this._copy.program);
    this._backend.bindTexture(frame.target, 0);
    this._backend.bindTexture(frame.target.depthTexture ?? Texture.white, 1);
    gl.uniform1i(this._copy.hasDepth, frame.target.depthTexture === null ? 0 : 1);
    gl.uniform2i(this._copy.origin, x, frame.target.height - y - height);
    gl.bindVertexArray(vao);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
    this._backend.stats.drawCalls++;
    this._metrics.drawCalls++;
    this._metrics.sceneColorPasses++;

    if (frame.target.depthTexture === null) {
      this._metrics.sceneColorWithoutDepth++;
    }
  }

  private _dropSnapshot(gl: WebGL2RenderingContext): void {
    if (this._snapshot) {
      gl.deleteTexture(this._snapshot.texture);
      gl.deleteFramebuffer(this._snapshot.framebuffer);
      this._free(this._snapshot.bytes);
      this._snapshot = null;
    }
  }

  private _require<T>(resource: T | null): T {
    if (resource === null) {
      throw new Error('Unable to allocate the spatial snapshot.');
    }

    return resource;
  }

  public get texture(): WebGLTexture {
    return this._snapshot!.texture;
  }

  public destroy(): void {
    const gl = this._backend.context;
    this._dropSnapshot(gl);

    if (this._copy) {
      gl.deleteProgram(this._copy.program);
    }
  }
}

export class WebGpuSceneColor {
  private _snapshot: { texture: GPUTexture; view: GPUTextureView; attachment: GPUTextureView } | null = null;
  private _copy: GPURenderPipeline | null = null;
  private _inputs: { color: GPUTextureView; depth: GPUTextureView; group: GPUBindGroup } | null = null;

  public constructor(
    private readonly _backend: WebGpuBackend,
    private readonly _metrics: SpatialFrameMetrics,
    private readonly _allocate: (bytes: number) => void,
    private readonly _free: (bytes: number) => void,
  ) {}

  public capture(frame: SpatialFrame, fallback: GPUTextureView): void {
    this._backend.flushPending();
    const device = this._backend.device;
    const { x, y, width, height } = frame.viewport;

    if (!this._copy) {
      const module = device.createShaderModule({ code: sceneColorShader, label: 'spatial-scene-color' });
      const layout = device.createBindGroupLayout({
        entries: [
          { binding: 0, visibility: GPUShaderStage.FRAGMENT, texture: { sampleType: 'unfilterable-float' } },
          { binding: 1, visibility: GPUShaderStage.FRAGMENT, texture: { sampleType: 'depth' } },
        ],
      });
      this._copy = device.createRenderPipeline({
        layout: device.createPipelineLayout({ bindGroupLayouts: [layout] }),
        vertex: { module, entryPoint: 'vertexMain' },
        fragment: { module, entryPoint: 'fragmentMain', targets: [{ format: 'rgba16float' }] },
      });
    }

    if (this._snapshot?.texture.width !== width || this._snapshot.texture.height !== height) {
      const texture = device.createTexture({
        label: 'spatial-scene-color',
        size: [width, height],
        format: 'rgba16float',
        usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.TEXTURE_BINDING,
      });

      if (this._snapshot) {
        const previous = this._snapshot.texture;
        this._free(previous.width * previous.height * 8);
        previous.destroy();
      }

      this._snapshot = { texture, view: texture.createView({ dimension: '2d-array' }), attachment: texture.createView() };
      this._allocate(width * height * 8);
    }

    const color = this._backend.getTextureBinding(frame.target).view;
    const depth = frame.target.depthTexture === null ? fallback : this._backend.getTextureBinding(frame.target.depthTexture).view;

    if (this._inputs?.color !== color || this._inputs.depth !== depth) {
      const group = device.createBindGroup({
        layout: this._copy.getBindGroupLayout(0),
        entries: [
          { binding: 0, resource: color },
          { binding: 1, resource: depth },
        ],
      });
      this._inputs = { color, depth, group };
    }

    const encoder = device.createCommandEncoder();
    const pass = encoder.beginRenderPass({
      colorAttachments: [{ view: this._snapshot.attachment, loadOp: 'clear', storeOp: 'store', clearValue: [0, 0, 0, 0] }],
    });
    pass.setPipeline(this._copy);
    pass.setBindGroup(0, this._inputs.group);
    // Two 16-bit pixel offsets fit in firstInstance without a per-view uniform upload.
    pass.draw(3, 1, 0, y * 65536 + x);
    pass.end();
    this._backend.submit(encoder.finish(), false);
    this._backend.stats.drawCalls++;
    this._metrics.drawCalls++;
    this._metrics.sceneColorPasses++;

    if (frame.target.depthTexture === null) {
      this._metrics.sceneColorWithoutDepth++;
    }
  }

  public get view(): GPUTextureView {
    return this._snapshot!.view;
  }

  public destroy(): void {
    this._snapshot?.texture.destroy();
  }
}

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
