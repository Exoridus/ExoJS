import { observeNativeBackendLifetime } from '#rendering/observeNativeBackendLifetime';
import { StencilAttachmentMode } from '#rendering/pass/RenderPassDescriptor';
import { WebGl2Backend } from '#rendering/webgl2/WebGl2Backend';
import type { WebGpuBackend } from '#rendering/webgpu/WebGpuBackend';
import type { RenderTexture } from '#rendering/texture/RenderTexture';

import fragment from '#rendering/3d/lighting/shaders/compose.frag';
import vertex from '#rendering/3d/lighting/shaders/compose.vert';
import gpu from '#rendering/3d/lighting/shaders/compose.wgsl';

interface GlResources {
  readonly program: WebGLProgram;
  readonly uniform: WebGLBuffer;
  readonly vao: WebGLVertexArrayObject;
  readonly release: () => void;
}
interface GpuResources {
  readonly uniform: GPUBuffer;
  readonly sampler: GPUSampler;
  readonly layout: GPUBindGroupLayout;
  readonly module: GPUShaderModule;
  readonly pipelines: Map<GPUTextureFormat, GPURenderPipeline>;
  readonly views: Array<GPUTextureView | null>;
  readonly release: () => void;
  group: GPUBindGroup | null;
}

const uniformBytes = 256;

/** Full-resolution composition preserves the destination depth for later transparent draws. */
export class LightingComposite {
  private readonly _gl = new Map<WebGl2Backend, GlResources>();
  private readonly _gpu = new Map<WebGpuBackend, GpuResources>();

  public apply(
    backend: WebGl2Backend | WebGpuBackend,
    destination: RenderTexture,
    textures: readonly RenderTexture[],
    uniforms: Float32Array,
  ): void {
    if (backend instanceof WebGl2Backend) {
      this._applyGl(backend, destination, textures, uniforms);
    } else {
      this._applyGpu(backend, destination, textures, uniforms);
    }
  }

  public destroy(): void {
    for (const backend of this._gl.keys()) {
      this._releaseGl(backend);
    }

    for (const backend of this._gpu.keys()) {
      this._releaseGpu(backend);
    }
  }

  private _applyGl(backend: WebGl2Backend, target: RenderTexture, textures: readonly RenderTexture[], uniforms: Float32Array): void {
    backend.withNativeState(gl => {
      let resource = this._gl.get(backend);

      if (resource === undefined) {
        const program = linkProgram(gl);
        const uniform = gl.createBuffer();
        const vao = gl.createVertexArray();

        if (isAllocationMissing(uniform) || isAllocationMissing(vao)) {
          gl.deleteProgram(program);
          gl.deleteBuffer(uniform);
          gl.deleteVertexArray(vao);

          throw new Error('Spatial lighting could not allocate its composition resources.');
        }

        gl.bindBuffer(gl.UNIFORM_BUFFER, uniform);
        gl.bufferData(gl.UNIFORM_BUFFER, uniformBytes, gl.DYNAMIC_DRAW);
        backend.resourceAccounting.allocate(uniformBytes);
        gl.useProgram(program);
        gl.uniformBlockBinding(program, gl.getUniformBlockIndex(program, 'LightingUniforms'), 0);

        for (const [index, name] of ['uSurface', 'uDiffuse', 'uIndirect', 'uShaded'].entries()) {
          gl.uniform1i(gl.getUniformLocation(program, name), index);
        }

        resource = {
          program,
          uniform,
          vao,
          release: observeNativeBackendLifetime(backend, () => this._releaseGl(backend)),
        };
        this._gl.set(backend, resource);
      }

      const active = resource;
      gl.bindBuffer(gl.UNIFORM_BUFFER, active.uniform);
      gl.bufferSubData(gl.UNIFORM_BUFFER, 0, uniforms);
      gl.bindBufferBase(gl.UNIFORM_BUFFER, 0, active.uniform);
      backend.resourceAccounting.recordBufferUpload(uniformBytes);
      backend.passCoordinator.withChildPass(
        { target, view: null, load: 'load', clearColor: null, stencil: StencilAttachmentMode.None },
        () => {
          gl.useProgram(active.program);
          gl.bindVertexArray(active.vao);
          gl.viewport(0, 0, target.width, target.height);
          gl.disable(gl.SCISSOR_TEST);
          gl.disable(gl.DEPTH_TEST);
          gl.depthMask(false);
          gl.disable(gl.CULL_FACE);
          gl.disable(gl.BLEND);
          gl.colorMask(true, true, true, true);

          for (let index = 0; index < textures.length; index++) {
            backend.bindTexture(textures[index]!, index);
          }

          gl.drawArrays(gl.TRIANGLES, 0, 3);
          backend.stats.drawCalls++;
        },
      );
    }, 4);
  }

  private _applyGpu(backend: WebGpuBackend, target: RenderTexture, textures: readonly RenderTexture[], uniforms: Float32Array): void {
    // A caller can already have this destination bound. Submit any prior draw
    // before replacing a reused uniform buffer, even when no target switch occurs.
    backend.flushPending();
    const device = backend.device;
    let resource = this._gpu.get(backend);

    if (resource === undefined) {
      const entries: GPUBindGroupLayoutEntry[] = [
        { binding: 0, visibility: GPUShaderStage.FRAGMENT, buffer: { type: 'uniform' } },
        { binding: 1, visibility: GPUShaderStage.FRAGMENT, sampler: { type: 'filtering' } },
      ];

      for (let binding = 2; binding < 6; binding++) {
        entries.push({ binding, visibility: GPUShaderStage.FRAGMENT, texture: { sampleType: 'float' } });
      }

      resource = {
        uniform: device.createBuffer({ size: uniformBytes, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST }),
        sampler: device.createSampler({ minFilter: 'nearest', magFilter: 'nearest' }),
        layout: device.createBindGroupLayout({ entries }),
        module: device.createShaderModule({ code: gpu, label: 'spatial-illumination-compose' }),
        pipelines: new Map(),
        views: [null, null, null, null],
        group: null,
        release: observeNativeBackendLifetime(backend, () => this._releaseGpu(backend)),
      };
      backend.resourceAccounting.allocate(uniformBytes);
      this._gpu.set(backend, resource);
    }

    const active = resource;
    device.queue.writeBuffer(active.uniform, 0, uniforms.buffer, uniforms.byteOffset, uniformBytes);
    backend.resourceAccounting.recordBufferUpload(uniformBytes);
    let changed = active.group === null;

    for (let index = 0; index < textures.length; index++) {
      const view = backend.getTextureBinding(textures[index]!).view;
      changed ||= active.views[index] !== view;
      active.views[index] = view;
    }

    if (changed) {
      const entries: GPUBindGroupEntry[] = [
        { binding: 0, resource: { buffer: active.uniform } },
        { binding: 1, resource: active.sampler },
      ];

      for (let index = 0; index < active.views.length; index++) {
        entries.push({ binding: index + 2, resource: active.views[index]! });
      }

      active.group = device.createBindGroup({ layout: active.layout, entries });
    }

    const format = backend.getTextureFormat(target);
    let pipeline = active.pipelines.get(format);

    if (pipeline === undefined) {
      pipeline = device.createRenderPipeline({
        label: 'spatial-illumination-compose',
        layout: device.createPipelineLayout({ bindGroupLayouts: [active.layout] }),
        vertex: { module: active.module, entryPoint: 'vertexMain' },
        fragment: { module: active.module, entryPoint: 'fragmentMain', targets: [{ format }] },
        primitive: { topology: 'triangle-list' },
      });
      active.pipelines.set(format, pipeline);
    }

    const selected = pipeline;
    backend.passCoordinator.withChildPass(
      { target, view: null, load: 'load', clearColor: null, stencil: StencilAttachmentMode.None },
      () => {
        const pass = backend.passCoordinator.acquirePass().pass;
        pass.setViewport(0, 0, target.width, target.height, 0, 1);
        pass.setScissorRect(0, 0, target.width, target.height);
        pass.setPipeline(selected);
        pass.setBindGroup(0, active.group);
        pass.draw(3);
        backend.stats.drawCalls++;
        backend.passCoordinator.markPassDraws();
      },
    );
  }

  private _releaseGl(backend: WebGl2Backend): void {
    const resource = this._gl.get(backend);

    if (resource === undefined) {
      return;
    }

    resource.release();
    backend.context.deleteBuffer(resource.uniform);
    backend.context.deleteVertexArray(resource.vao);
    backend.context.deleteProgram(resource.program);
    backend.resourceAccounting.free(uniformBytes);
    this._gl.delete(backend);
  }

  private _releaseGpu(backend: WebGpuBackend): void {
    const resource = this._gpu.get(backend);

    if (resource === undefined) {
      return;
    }

    resource.release();
    resource.uniform.destroy();
    backend.resourceAccounting.free(uniformBytes);
    this._gpu.delete(backend);
  }
}

const linkProgram = (gl: WebGL2RenderingContext): WebGLProgram => {
  const program = gl.createProgram();
  const vs = gl.createShader(gl.VERTEX_SHADER);
  const fs = gl.createShader(gl.FRAGMENT_SHADER);

  if (isAllocationMissing(program) || vs === null || fs === null) {
    gl.deleteProgram(program);
    gl.deleteShader(vs);
    gl.deleteShader(fs);

    throw new Error('Spatial lighting could not allocate its composition shader.');
  }

  try {
    gl.shaderSource(vs, vertex);
    gl.compileShader(vs);
    gl.shaderSource(fs, fragment);
    gl.compileShader(fs);
    gl.attachShader(program, vs);
    gl.attachShader(program, fs);
    gl.linkProgram(program);

    if (gl.getProgramParameter(program, gl.LINK_STATUS) !== true) {
      const message = [gl.getProgramInfoLog(program), gl.getShaderInfoLog(vs), gl.getShaderInfoLog(fs)].find(
        value => value !== null && value.length > 0,
      );

      throw new Error(message ?? 'Spatial composition link failed.');
    }

    return program;
  } catch (error) {
    gl.deleteProgram(program);

    throw error;
  } finally {
    gl.deleteShader(vs);
    gl.deleteShader(fs);
  }
};

// WebGL allocation APIs can fail at runtime even where the DOM declaration is non-nullable.
const isAllocationMissing = (resource: unknown): boolean => resource === null;
