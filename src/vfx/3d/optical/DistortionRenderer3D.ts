/// <reference types="@webgpu/types" />

import type { WebGl2Backend } from '#rendering/webgl2/WebGl2Backend';
import { WebGpuBackend } from '#rendering/webgpu/WebGpuBackend';
import type { DepthTexture } from '#rendering/texture/DepthTexture';
import type { RenderTexture } from '#rendering/texture/RenderTexture';
import type { SpatialDrawContext } from '#rendering/3d/SpatialRenderNode3D';

import { readSpatialNumber } from '#vfx/3d/spatialSampling';

import { distortionProjectedRadius3D } from './distortionMath3D';
import { distortionShaderSources3D } from './distortionShaderSources3D';
import type { DistortionSource3D } from './DistortionSource3D';

const uniformBytes = 176;
const modes = { heat: 0, shockwave: 1, lens: 2 } as const;

const requireResource = <T>(resource: T | null): T => {
  if (resource === null) {
    throw new Error('Spatial distortion WebGL2 resource allocation failed.');
  }

  return resource;
};

const accumulation: GPUBlendState = {
  color: { srcFactor: 'one', dstFactor: 'one', operation: 'add' },
  alpha: { srcFactor: 'one', dstFactor: 'one', operation: 'add' },
};
const revealage: GPUBlendState = {
  color: { srcFactor: 'zero', dstFactor: 'one-minus-src', operation: 'add' },
  alpha: { srcFactor: 'zero', dstFactor: 'one-minus-src-alpha', operation: 'add' },
};

/** One native analytic quad; scene textures are borrowed for the current draw only. @internal */
export class DistortionRenderer3D {
  private readonly _data = new Float32Array(uniformBytes / 4);
  private _gpuUniform: GPUBuffer | null = null;
  private _gpuUniformGroup: GPUBindGroup | null = null;
  private _gpuTextureLayout: GPUBindGroupLayout | null = null;
  private _gpuPipeline: GPURenderPipeline | null = null;
  private _glProgram: WebGLProgram | null = null;
  private _glUniform: WebGLBuffer | null = null;
  private _glVao: WebGLVertexArrayObject | null = null;
  private _glColorLocation: WebGLUniformLocation | null = null;
  private _glDepthLocation: WebGLUniformLocation | null = null;
  private _bytes = 0;
  private _destroyed = false;

  public constructor(
    private readonly _backend: WebGl2Backend | WebGpuBackend,
    private readonly _source: DistortionSource3D,
  ) {}

  public draw(context: SpatialDrawContext, color: RenderTexture, depth: DepthTexture): void {
    if (this._destroyed) {
      throw new Error('The spatial distortion renderer has been destroyed.');
    }

    this._writeUniforms(context);

    if (this._backend instanceof WebGpuBackend) {
      this._drawGpu(this._backend, color, depth);
    } else {
      this._drawGl(this._backend, color, depth);
    }
  }

  public destroy(): void {
    if (this._destroyed) {
      return;
    }

    this._destroyed = true;

    if (this._backend instanceof WebGpuBackend) {
      this._gpuUniform?.destroy();
      this._gpuUniform = null;
      this._gpuUniformGroup = null;
      this._gpuTextureLayout = null;
      this._gpuPipeline = null;
    } else {
      const gl = this._backend.context;
      gl.deleteProgram(this._glProgram);
      gl.deleteBuffer(this._glUniform);
      gl.deleteVertexArray(this._glVao);
      this._glProgram = null;
      this._glUniform = null;
      this._glVao = null;
      this._glColorLocation = this._glDepthLocation = null;
    }

    this._backend.resourceAccounting.free(this._bytes);
    this._bytes = 0;
  }

  private _writeUniforms(context: SpatialDrawContext): void {
    const camera = context.camera;
    const source = this._source;
    const world = source.getWorldMatrix();
    const matrix = world.elements;
    const x = readSpatialNumber(matrix, 12);
    const y = readSpatialNumber(matrix, 13);
    const z = readSpatialNumber(matrix, 14);
    const view = camera.viewMatrix.elements;
    const distance = -(
      readSpatialNumber(view, 2) * x +
      readSpatialNumber(view, 6) * y +
      readSpatialNumber(view, 10) * z +
      readSpatialNumber(view, 14)
    );
    const right = camera.right;
    const up = camera.up;
    const f = this._data;
    const gpu = this._backend instanceof WebGpuBackend;
    const viewport = context.viewport;
    f.set(camera.viewProjectionMatrix.elements, 0);
    f.set([x, y, z, distance], 16);
    f.set([right.x, right.y, right.z, distortionProjectedRadius3D(world, right, source.radius)], 20);
    f.set([up.x, up.y, up.z, distortionProjectedRadius3D(world, up, source.radius)], 24);
    f.set([source.strength, source.opacity, source.phase, modes[source.mode]], 28);
    f.set([viewport.x, gpu ? viewport.y : context.target.height - viewport.y - viewport.height, viewport.width, viewport.height], 32);
    f.set([context.target.width, context.target.height, source.softDistance, gpu ? -1 : 1], 36);
    const projection = camera.projectionMatrix.elements;
    f.set(
      [
        readSpatialNumber(projection, 10),
        readSpatialNumber(projection, 14),
        readSpatialNumber(projection, 11),
        readSpatialNumber(projection, 15),
      ],
      40,
    );

    for (let index = 0; index < f.length; index++) {
      if (!Number.isFinite(f[index])) {
        throw new RangeError('Spatial distortion transforms must fit finite Float32 values.');
      }
    }
  }

  private _drawGpu(backend: WebGpuBackend, color: RenderTexture, depth: DepthTexture): void {
    if (this._gpuPipeline === null) {
      this._initializeGpu(backend);
    }

    const uniform = this._gpuUniform;
    const uniformGroup = this._gpuUniformGroup;
    const textureLayout = this._gpuTextureLayout;
    const pipeline = this._gpuPipeline;

    if (uniform === null || uniformGroup === null || textureLayout === null || pipeline === null) {
      throw new Error('Spatial distortion GPU resources are unavailable.');
    }

    backend.device.queue.writeBuffer(uniform, 0, this._data.buffer);
    backend.resourceAccounting.recordBufferUpload(uniformBytes);
    const scene = backend.getTextureBinding(color);
    const sceneDepth = backend.getTextureBinding(depth);
    const textures = backend.device.createBindGroup({
      label: 'spatial-distortion-scene',
      layout: textureLayout,
      entries: [
        { binding: 0, resource: scene.sampler },
        { binding: 1, resource: scene.view },
        { binding: 2, resource: sceneDepth.view },
      ],
    });
    const pass = backend.passCoordinator.acquirePass().pass;
    pass.setPipeline(pipeline);
    pass.setBindGroup(0, uniformGroup);
    pass.setBindGroup(1, textures);
    pass.draw(6);
    backend.stats.drawCalls++;
    backend.passCoordinator.markPassDraws();
  }

  private _initializeGpu(backend: WebGpuBackend): void {
    const device = backend.device;
    const uniformLayout = device.createBindGroupLayout({
      entries: [{ binding: 0, visibility: GPUShaderStage.VERTEX | GPUShaderStage.FRAGMENT, buffer: { type: 'uniform' } }],
    });
    const textures = device.createBindGroupLayout({
      entries: [
        { binding: 0, visibility: GPUShaderStage.FRAGMENT, sampler: { type: 'filtering' } },
        { binding: 1, visibility: GPUShaderStage.FRAGMENT, texture: { sampleType: 'float' } },
        { binding: 2, visibility: GPUShaderStage.FRAGMENT, texture: { sampleType: 'depth' } },
      ],
    });
    const module = device.createShaderModule({ code: distortionShaderSources3D.gpu, label: 'spatial-distortion' });
    const pipeline = device.createRenderPipeline({
      label: 'spatial-distortion-weighted',
      layout: device.createPipelineLayout({ bindGroupLayouts: [uniformLayout, textures] }),
      vertex: { module, entryPoint: 'vertexMain' },
      fragment: {
        module,
        entryPoint: 'fragmentMain',
        targets: [
          { format: 'rgba16float', blend: accumulation },
          { format: 'rgba8unorm', blend: revealage },
        ],
      },
      primitive: { topology: 'triangle-list', cullMode: 'none' },
    });
    const uniform = device.createBuffer({
      label: 'spatial-distortion-uniform',
      size: uniformBytes,
      usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
    });
    this._gpuUniform = uniform;
    this._bytes = uniformBytes;
    backend.resourceAccounting.allocate(uniformBytes);
    this._gpuUniformGroup = device.createBindGroup({ layout: uniformLayout, entries: [{ binding: 0, resource: { buffer: uniform } }] });
    this._gpuTextureLayout = textures;
    this._gpuPipeline = pipeline;
  }

  private _drawGl(backend: WebGl2Backend, color: RenderTexture, depth: DepthTexture): void {
    if (this._glProgram === null) {
      this._initializeGl(backend);
    }

    const gl = backend.context;
    gl.useProgram(this._glProgram);
    gl.bindVertexArray(this._glVao);
    gl.bindBuffer(gl.UNIFORM_BUFFER, this._glUniform);
    gl.bufferSubData(gl.UNIFORM_BUFFER, 0, this._data);
    gl.bindBufferBase(gl.UNIFORM_BUFFER, 1, this._glUniform);
    backend.resourceAccounting.recordBufferUpload(uniformBytes);
    backend.bindTexture(color, 0);
    backend.bindTexture(depth, 1);
    gl.uniform1i(this._glColorLocation, 0);
    gl.uniform1i(this._glDepthLocation, 1);
    gl.disable(gl.CULL_FACE);
    gl.disable(gl.DEPTH_TEST);
    gl.depthMask(false);
    gl.colorMask(true, true, true, true);
    // Indexed blend state (or the two-pass fallback) belongs to the Spatial pass.
    gl.drawArrays(gl.TRIANGLES, 0, 6);
    backend.stats.drawCalls++;
  }

  private _initializeGl(backend: WebGl2Backend): void {
    const gl = backend.context;
    const program = gl.createProgram();
    const uniform = gl.createBuffer();
    const vao = gl.createVertexArray();
    let vertex: WebGLShader | null = null;
    let fragment: WebGLShader | null = null;

    try {
      requireResource(program);
      requireResource(uniform);
      requireResource(vao);

      vertex = this._compileGl(gl, gl.VERTEX_SHADER, distortionShaderSources3D.vertex);
      fragment = this._compileGl(gl, gl.FRAGMENT_SHADER, distortionShaderSources3D.fragment);
      gl.attachShader(program, vertex);
      gl.attachShader(program, fragment);
      gl.linkProgram(program);

      if (gl.getProgramParameter(program, gl.LINK_STATUS) !== true) {
        throw new Error(`Spatial distortion program failed: ${gl.getProgramInfoLog(program) ?? 'Unknown link error.'}`);
      }

      gl.uniformBlockBinding(program, gl.getUniformBlockIndex(program, 'DistortionDraw3D'), 1);
      gl.bindBuffer(gl.UNIFORM_BUFFER, uniform);
      gl.bufferData(gl.UNIFORM_BUFFER, uniformBytes, gl.DYNAMIC_DRAW);
      this._glProgram = program;
      this._glUniform = uniform;
      this._glVao = vao;
      this._glColorLocation = gl.getUniformLocation(program, 'u_sceneColor');
      this._glDepthLocation = gl.getUniformLocation(program, 'u_sceneDepth');
      this._bytes = uniformBytes;
      backend.resourceAccounting.allocate(uniformBytes);
    } catch (error) {
      gl.deleteProgram(program);
      gl.deleteBuffer(uniform);
      gl.deleteVertexArray(vao);

      throw error;
    } finally {
      gl.deleteShader(vertex);
      gl.deleteShader(fragment);
    }
  }

  private _compileGl(gl: WebGL2RenderingContext, type: number, source: string): WebGLShader {
    const shader = gl.createShader(type);

    if (shader === null) {
      throw new Error('Spatial distortion shader allocation failed.');
    }

    gl.shaderSource(shader, source);
    gl.compileShader(shader);

    if (gl.getShaderParameter(shader, gl.COMPILE_STATUS) !== true) {
      const log = gl.getShaderInfoLog(shader) ?? 'Unknown compilation error.';
      gl.deleteShader(shader);

      throw new Error(`Spatial distortion shader failed: ${log}`);
    }

    return shader;
  }
}
