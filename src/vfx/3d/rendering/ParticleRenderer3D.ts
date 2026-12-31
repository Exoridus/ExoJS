/// <reference types="@webgpu/types" />

import { WebGl2Backend } from '#rendering/webgl2/WebGl2Backend';
import { WebGpuBackend } from '#rendering/webgpu/WebGpuBackend';
import { DepthTexture } from '#rendering/texture/DepthTexture';
import { MultiRenderTarget } from '#rendering/MultiRenderTarget';
import { RenderTexture } from '#rendering/texture/RenderTexture';
import { Texture } from '#rendering/texture/Texture';
import { TextureRegion } from '#rendering/texture/TextureRegion';
import type { Geometry3D } from '#rendering/3d/Geometry3D';
import type { SpatialDrawContext } from '#rendering/3d/SpatialRenderNode3D';

import type { CpuParticlePopulation3D } from '#vfx/3d/CpuParticlePopulation3D';
import type { GpuParticlePopulation3D } from '#vfx/3d/gpu/GpuParticlePopulation3D';
import type { ParticleSystem3D } from '#vfx/3d/ParticleSystem3D';
import { requireSpatialValue } from '#vfx/3d/requireSpatialValue';
import { readSpatialNumber } from '#vfx/3d/spatialSampling';

import { createParticleShaderSources3D } from './particleShaderSources3D';

const additive: GPUBlendState = {
  color: { srcFactor: 'one', dstFactor: 'one', operation: 'add' },
  alpha: { srcFactor: 'zero', dstFactor: 'one', operation: 'add' },
};
const accumulation: GPUBlendState = {
  color: { srcFactor: 'one', dstFactor: 'one', operation: 'add' },
  alpha: { srcFactor: 'one', dstFactor: 'one', operation: 'add' },
};
const revealage: GPUBlendState = {
  color: { srcFactor: 'zero', dstFactor: 'one-minus-src', operation: 'add' },
  alpha: { srcFactor: 'zero', dstFactor: 'one-minus-src-alpha', operation: 'add' },
};
const modes = { spherical: 0, cylindrical: 1, fixed: 2, velocity: 3, stretched: 4 } as const;

/** Native particle draw specialization, borrowing the Spatial renderer's active pass and depth. @internal */
export class ParticleRenderer3D {
  private readonly _data = new ArrayBuffer(384);
  private readonly _floats = new Float32Array(this._data);
  private readonly _words = new Uint32Array(this._data);
  private _uniform: GPUBuffer | null = null;
  private _cpuState: GPUBuffer | null = null;
  private _cpuArena: GPUBuffer | null = null;
  private _gpuVertex: GPUBuffer | null = null;
  private _gpuIndex: GPUBuffer | null = null;
  private _layout: GPUBindGroupLayout | null = null;
  private _textureLayout: GPUBindGroupLayout | null = null;
  private _pipelineLayout: GPUPipelineLayout | null = null;
  private _module: GPUShaderModule | null = null;
  private readonly _pipelines = new Map<string, GPURenderPipeline>();
  private _stateGroup: GPUBindGroup | null = null;
  private _stateIdentity: GPUBuffer | null = null;
  private _textureGroup: GPUBindGroup | null = null;
  private _textureView: GPUTextureView | null = null;
  private _textureSampler: GPUSampler | null = null;
  private _depthView: GPUTextureView | null = null;
  private _glProgram: WebGLProgram | null = null;
  private _glUniform: WebGLBuffer | null = null;
  private _glInstances: WebGLBuffer | null = null;
  private _glVertex: WebGLBuffer | null = null;
  private _glIndex: WebGLBuffer | null = null;
  private _glVao: WebGLVertexArrayObject | null = null;
  private _packed = new Uint32Array(0);
  private _uploadVersion = -1;
  private _geometryVersion = -1;
  private _bytes = 0;
  private _geometryBytes = 0;
  private _destroyed = false;

  public constructor(
    private readonly _backend: WebGl2Backend | WebGpuBackend,
    private readonly _system: ParticleSystem3D,
  ) {}

  public draw(
    context: SpatialDrawContext,
    cpu: CpuParticlePopulation3D | null,
    gpu: GpuParticlePopulation3D | null,
    version: number,
  ): void {
    if (this._destroyed) {
      throw new Error('Spatial particle renderer has been destroyed.');
    }

    const geometry = this._system.geometry;

    if (geometry?.destroyed === true) {
      return;
    }

    const texture = this._sampleTexture();

    if (texture instanceof DepthTexture) {
      throw new TypeError('Spatial particles require a color texture; depth uses the native depth binding.');
    }

    if (
      texture instanceof RenderTexture &&
      (texture === context.target || (context.target instanceof MultiRenderTarget && context.target.attachments.includes(texture)))
    ) {
      throw new Error('Spatial particles cannot sample their own color target.');
    }

    this._writeUniforms(context);

    if (this._backend instanceof WebGpuBackend) {
      this._drawGpu(context, cpu, gpu, version);
    } else {
      if (cpu === null) {
        throw new Error('WebGL2 spatial particles require CPU execution.');
      }

      this._drawGl(context, cpu, version);
    }
  }

  public destroy(): void {
    if (this._destroyed) {
      return;
    }

    this._destroyed = true;

    if (this._backend instanceof WebGpuBackend) {
      this._uniform?.destroy();
      this._cpuState?.destroy();
      this._cpuArena?.destroy();
      this._gpuVertex?.destroy();
      this._gpuIndex?.destroy();
      this._pipelines.clear();
    } else {
      const gl = this._backend.context;
      gl.deleteProgram(this._glProgram);
      gl.deleteBuffer(this._glUniform);
      gl.deleteBuffer(this._glInstances);
      gl.deleteBuffer(this._glVertex);
      gl.deleteBuffer(this._glIndex);
      gl.deleteVertexArray(this._glVao);
    }

    this._backend.resourceAccounting.free(this._bytes);
    this._bytes = 0;
    this._packed = new Uint32Array(0);
    this._stateGroup = this._textureGroup = null;
    this._textureView = this._depthView = null;
  }

  private _writeUniforms(context: SpatialDrawContext): void {
    const system = this._system;
    const f = this._floats;
    const w = this._words;
    const camera = context.camera;
    f.fill(0);
    f.set(camera.viewProjectionMatrix.elements, 0);

    if (system.simulationSpace === 'local') {
      f.set(system.getWorldMatrix().elements, 16);
    } else {
      f[16] = f[21] = f[26] = f[31] = 1;
    }

    f.set(camera.viewMatrix.elements, 32);
    f.set([camera.right.x, camera.right.y, camera.right.z, 0, camera.up.x, camera.up.y, camera.up.z, 0], 48);
    w.set(
      [system.capacity, system.gpuPopulation?.bank ?? 0, system.geometry === null ? modes[system.billboard] : 5, system.lit ? 1 : 0],
      56,
    );
    f.set([system.softDistance, system.nearFade, system.emissive, system.stretch], 60);
    f.set([system.sheet.columns, system.sheet.rows, system.sheet.fps, system.texture === null && system.geometry === null ? 1 : 0], 64);
    const projection = camera.projectionMatrix.elements;
    f.set(
      [
        readSpatialNumber(projection, 10),
        readSpatialNumber(projection, 14),
        readSpatialNumber(projection, 11),
        readSpatialNumber(projection, 15),
      ],
      68,
    );
    f.set([context.target.width, context.target.height, system.fadeIn, system.fadeOut], 72);
    const environment = context.environment;
    f.set(
      [
        environment.skyAmbient[0] * environment.ambientIntensity,
        environment.skyAmbient[1] * environment.ambientIntensity,
        environment.skyAmbient[2] * environment.ambientIntensity,
        0,
      ],
      76,
    );
    const sun = environment.sunDirection;
    const magnitude = Math.hypot(sun.x, sun.y, sun.z) || 1;
    f.set([sun.x / magnitude, sun.y / magnitude, sun.z / magnitude, 0], 80);
    f.set(
      [
        environment.sunColor[0] * environment.sunIntensity,
        environment.sunColor[1] * environment.sunIntensity,
        environment.sunColor[2] * environment.sunIntensity,
        0,
      ],
      84,
    );
    const texture = this._sampleTexture();
    const opaque = this._backend.shouldForceOpaqueTextureSample(texture);
    // The SDK flag requests association for stored straight samples; normalized
    // image uploads and RenderTextures already contain associated RGB.
    const straightStorage =
      this._backend.shouldPremultiplyTextureSample(texture) ||
      (texture instanceof Texture && texture.alphaMode !== 'premultiplied' && !texture.premultiplyAlpha);
    const associated = !opaque && !straightStorage;
    w.set(
      [
        associated ? 1 : 0,
        opaque ? 1 : 0,
        texture.flipY && (this._backend instanceof WebGl2Backend || texture instanceof Texture) ? 1 : 0,
        0,
      ],
      88,
    );
    const region = system.texture instanceof TextureRegion ? system.texture : null;
    f.set(region === null ? [0, 0, 1, 1] : [region.u0, region.v0, region.u1 - region.u0, region.v1 - region.v0], 92);
  }

  private _sampleTexture(): Texture | RenderTexture {
    const texture = this._system.texture;
    const source = texture instanceof TextureRegion ? texture.texture : texture;

    if (source?.destroyed === true) {
      throw new Error('Spatial particles require a live borrowed texture.');
    }

    return source ?? Texture.white;
  }

  private _drawGpu(
    context: SpatialDrawContext,
    cpu: CpuParticlePopulation3D | null,
    gpu: GpuParticlePopulation3D | null,
    version: number,
  ): void {
    const backend = this._backend as WebGpuBackend;
    const device = backend.device;
    const system = this._system;

    if (this._uniform === null) {
      this._initializeGpu(context);
    }

    const state = gpu?.state ?? requireSpatialValue(this._cpuState);
    const arena = gpu?.arena ?? requireSpatialValue(this._cpuArena);

    if (cpu !== null && version !== this._uploadVersion) {
      device.queue.writeBuffer(state, 0, cpu.state.buffer, cpu.state.byteOffset, cpu.state.byteLength);
      device.queue.writeBuffer(arena, (32 + system.capacity) * 4, cpu.alive.buffer, cpu.alive.byteOffset, cpu.count * 4);
      backend.resourceAccounting.recordBufferUpload(cpu.state.byteLength + cpu.count * 4);
      this._uploadVersion = version;
    }

    if (this._stateIdentity !== state) {
      this._stateIdentity = state;
      this._stateGroup = device.createBindGroup({
        layout: requireSpatialValue(this._layout),
        entries: [
          { binding: 0, resource: { buffer: requireSpatialValue(this._uniform) } },
          { binding: 1, resource: { buffer: state } },
          { binding: 2, resource: { buffer: arena } },
        ],
      });
    }

    device.queue.writeBuffer(requireSpatialValue(this._uniform), 0, this._data);
    backend.resourceAccounting.recordBufferUpload(384);
    const texture = backend.getTextureBinding(this._sampleTexture());
    const depth = context.sceneDepth === null ? null : backend.getTextureBinding(context.sceneDepth).view;

    if (
      this._textureGroup === null ||
      this._textureView !== texture.view ||
      this._textureSampler !== texture.sampler ||
      this._depthView !== depth
    ) {
      this._textureView = texture.view;
      this._textureSampler = texture.sampler;
      this._depthView = depth;
      const entries: GPUBindGroupEntry[] = [
        { binding: 0, resource: texture.sampler },
        { binding: 1, resource: texture.view },
      ];

      if (depth !== null) {
        entries.push({ binding: 2, resource: depth });
      }

      this._textureGroup = device.createBindGroup({ layout: requireSpatialValue(this._textureLayout), entries });
    }

    const geometry = system.geometry;

    if (geometry !== null) {
      this._syncGpuGeometry(geometry);
    }

    const pipeline = this._getGpuPipeline(context, geometry);

    const pass = backend.passCoordinator.acquirePass().pass;
    pass.setPipeline(pipeline);
    pass.setBindGroup(0, this._stateGroup);
    pass.setBindGroup(1, this._textureGroup);

    if (geometry !== null) {
      pass.setVertexBuffer(0, this._gpuVertex);
      pass.setIndexBuffer(requireSpatialValue(this._gpuIndex), geometry.indices instanceof Uint32Array ? 'uint32' : 'uint16');

      if (gpu !== null) {
        pass.drawIndexedIndirect(gpu.arena, 64);
      } else {
        pass.drawIndexed(geometry.indexCount, requireSpatialValue(cpu).count);
      }
    } else if (gpu !== null) {
      pass.drawIndirect(gpu.arena, 64);
    } else {
      pass.draw(6, requireSpatialValue(cpu).count);
    }

    backend.stats.drawCalls++;
    backend.passCoordinator.markPassDraws();
  }

  private _getGpuPipeline(context: SpatialDrawContext, geometry: Geometry3D | null): GPURenderPipeline {
    const backend = this._backend as WebGpuBackend;
    const device = backend.device;
    const format = context.weighted ? 'rgba16float' : backend.getTextureFormat(context.target as RenderTexture);
    const samples = context.weighted ? 1 : backend.getRenderTargetSampleCount(context.target);
    const key = `${format}/${samples}/${geometry?.stride ?? 0}`;
    let pipeline = this._pipelines.get(key);

    if (pipeline === undefined) {
      const buffers: GPUVertexBufferLayout[] =
        geometry === null
          ? []
          : [
              {
                arrayStride: geometry.stride,
                attributes: [
                  { shaderLocation: 0, offset: 0, format: 'float32x3' },
                  { shaderLocation: 1, offset: 12, format: 'float32x3' },
                  { shaderLocation: 2, offset: 24, format: 'float32x2' },
                ],
              },
            ];
      pipeline = device.createRenderPipeline({
        layout: requireSpatialValue(this._pipelineLayout),
        vertex: { module: requireSpatialValue(this._module), entryPoint: 'vertexMain', buffers },
        fragment: {
          module: requireSpatialValue(this._module),
          entryPoint: context.weighted ? 'weightedFragmentMain' : 'fragmentMain',
          targets: context.weighted
            ? [
                { format: 'rgba16float', blend: accumulation },
                { format: 'rgba8unorm', blend: revealage },
              ]
            : [{ format, blend: additive }],
        },
        primitive: { topology: 'triangle-list', cullMode: 'none' },
        multisample: { count: samples },
        ...(context.weighted
          ? {}
          : { depthStencil: { format: 'depth24plus-stencil8' as const, depthWriteEnabled: false, depthCompare: 'less-equal' as const } }),
      });
      this._pipelines.set(key, pipeline);
    }

    return pipeline;
  }

  private _initializeGpu(context: SpatialDrawContext): void {
    const backend = this._backend as WebGpuBackend;
    const device = backend.device;
    const weighted = context.weighted;
    this._uniform = this._gpuBuffer(384, GPUBufferUsage.UNIFORM);

    if (this._system.gpuPopulation === null) {
      this._cpuState = this._gpuBuffer(this._system.capacity * 64, GPUBufferUsage.STORAGE);
      this._cpuArena = this._gpuBuffer((32 + this._system.capacity * 3) * 4, GPUBufferUsage.STORAGE);
    }

    this._layout = device.createBindGroupLayout({
      entries: [
        { binding: 0, visibility: GPUShaderStage.VERTEX | GPUShaderStage.FRAGMENT, buffer: { type: 'uniform' } },
        { binding: 1, visibility: GPUShaderStage.VERTEX, buffer: { type: 'read-only-storage' } },
        { binding: 2, visibility: GPUShaderStage.VERTEX, buffer: { type: 'read-only-storage' } },
      ],
    });
    const textureEntries: GPUBindGroupLayoutEntry[] = [
      { binding: 0, visibility: GPUShaderStage.FRAGMENT, sampler: { type: 'filtering' } },
      { binding: 1, visibility: GPUShaderStage.FRAGMENT, texture: { sampleType: 'float' } },
    ];

    if (weighted) {
      textureEntries.push({ binding: 2, visibility: GPUShaderStage.FRAGMENT, texture: { sampleType: 'depth' } });
    }

    this._textureLayout = device.createBindGroupLayout({ entries: textureEntries });
    this._pipelineLayout = device.createPipelineLayout({ bindGroupLayouts: [this._layout, this._textureLayout] });
    this._module = device.createShaderModule({
      label: 'spatial-particles',
      code: createParticleShaderSources3D(weighted, this._system.geometry !== null).gpu,
    });
  }

  private _syncGpuGeometry(geometry: Geometry3D): void {
    if (this._geometryVersion === geometry.version) {
      return;
    }

    const backend = this._backend as WebGpuBackend;
    this._gpuVertex?.destroy();
    this._gpuIndex?.destroy();
    this._freeGeometry();
    this._gpuVertex = this._gpuBuffer(geometry.vertices.byteLength, GPUBufferUsage.VERTEX);
    const indexBytes = Math.ceil(geometry.indices.byteLength / 4) * 4;
    this._gpuIndex = this._gpuBuffer(indexBytes, GPUBufferUsage.INDEX);
    backend.device.queue.writeBuffer(
      this._gpuVertex,
      0,
      geometry.vertices.buffer,
      geometry.vertices.byteOffset,
      geometry.vertices.byteLength,
    );
    const indexData = new Uint8Array(indexBytes);
    indexData.set(new Uint8Array(geometry.indices.buffer, geometry.indices.byteOffset, geometry.indices.byteLength));
    backend.device.queue.writeBuffer(this._gpuIndex, 0, indexData);
    backend.resourceAccounting.recordBufferUpload(geometry.vertices.byteLength + indexBytes);
    this._geometryBytes = geometry.vertices.byteLength + indexBytes;
    this._geometryVersion = geometry.version;
  }

  private _drawGl(context: SpatialDrawContext, cpu: CpuParticlePopulation3D, version: number): void {
    const backend = this._backend as WebGl2Backend;
    const gl = backend.context;

    if (this._glProgram === null) {
      this._initializeGl(context);
    }

    gl.useProgram(this._glProgram);
    gl.bindVertexArray(this._glVao);
    gl.bindBuffer(gl.UNIFORM_BUFFER, this._glUniform);
    gl.bufferSubData(gl.UNIFORM_BUFFER, 0, new Uint8Array(this._data));
    gl.bindBufferBase(gl.UNIFORM_BUFFER, 1, this._glUniform);
    backend.resourceAccounting.recordBufferUpload(384);

    if (this._uploadVersion !== version) {
      if (this._packed.length < cpu.count * 16) {
        this._packed = new Uint32Array(Math.max(cpu.count * 16, this._packed.length * 2, 16));
      }

      for (let index = 0; index < cpu.count; index++) {
        const slot = readSpatialNumber(cpu.alive, index);

        for (let member = 0; member < 16; member++) {
          this._packed[index * 16 + member] = readSpatialNumber(cpu.state, member * this._system.capacity + slot);
        }
      }

      gl.bindBuffer(gl.ARRAY_BUFFER, this._glInstances);
      gl.bufferSubData(gl.ARRAY_BUFFER, 0, this._packed.subarray(0, cpu.count * 16));
      backend.resourceAccounting.recordBufferUpload(cpu.count * 64);
      this._uploadVersion = version;
    }

    const geometry = this._system.geometry;

    if (geometry !== null && this._geometryVersion !== geometry.version) {
      this._syncGlGeometry(geometry);
    }

    backend.bindTexture(this._sampleTexture(), 0);
    gl.uniform1i(gl.getUniformLocation(requireSpatialValue(this._glProgram), 'u_texture'), 0);

    if (context.sceneDepth !== null) {
      backend.bindTexture(context.sceneDepth, 1);
      gl.uniform1i(gl.getUniformLocation(requireSpatialValue(this._glProgram), 'u_sceneDepth'), 1);
    }

    gl.disable(gl.CULL_FACE);
    gl.depthMask(false);
    gl.colorMask(true, true, true, true);

    if (context.weighted) {
      gl.disable(gl.DEPTH_TEST);
    } else {
      gl.enable(gl.DEPTH_TEST);
      gl.depthFunc(gl.LEQUAL);
      gl.enable(gl.BLEND);
      gl.blendEquation(gl.FUNC_ADD);
      gl.blendFuncSeparate(gl.ONE, gl.ONE, gl.ZERO, gl.ONE);
    }

    if (geometry === null) {
      gl.drawArraysInstanced(gl.TRIANGLES, 0, 6, cpu.count);
    } else {
      gl.drawElementsInstanced(
        gl.TRIANGLES,
        geometry.indexCount,
        geometry.indices instanceof Uint32Array ? gl.UNSIGNED_INT : gl.UNSIGNED_SHORT,
        0,
        cpu.count,
      );
    }

    backend.stats.drawCalls++;
  }

  private _initializeGl(context: SpatialDrawContext): void {
    const gl = (this._backend as WebGl2Backend).context;
    const sources = createParticleShaderSources3D(context.weighted, this._system.geometry !== null);

    const compile = (type: number, source: string): WebGLShader => {
      const shader = gl.createShader(type);

      if (shader === null) {
        throw new Error('Spatial particle shader allocation failed.');
      }

      gl.shaderSource(shader, source);
      gl.compileShader(shader);

      if (gl.getShaderParameter(shader, gl.COMPILE_STATUS) !== true) {
        const log = gl.getShaderInfoLog(shader) ?? 'Unknown shader error.';
        gl.deleteShader(shader);

        throw new Error(`Spatial particle shader failed: ${log}`);
      }

      return shader;
    };

    const vertex = compile(gl.VERTEX_SHADER, sources.vertex);
    const fragment = compile(gl.FRAGMENT_SHADER, sources.fragment);
    const program = gl.createProgram();
    gl.attachShader(program, vertex);
    gl.attachShader(program, fragment);
    gl.linkProgram(program);
    gl.deleteShader(vertex);
    gl.deleteShader(fragment);

    if (gl.getProgramParameter(program, gl.LINK_STATUS) !== true) {
      const log = gl.getProgramInfoLog(program) ?? 'Unknown program error.';
      gl.deleteProgram(program);

      throw new Error(`Spatial particle program failed: ${log}`);
    }

    this._glProgram = program;
    gl.uniformBlockBinding(program, gl.getUniformBlockIndex(program, 'ParticleDraw3D'), 1);
    this._glUniform = gl.createBuffer();
    gl.bindBuffer(gl.UNIFORM_BUFFER, this._glUniform);
    gl.bufferData(gl.UNIFORM_BUFFER, 384, gl.DYNAMIC_DRAW);
    this._allocate(384);
    this._glVao = gl.createVertexArray();
    gl.bindVertexArray(this._glVao);
    this._glInstances = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, this._glInstances);
    gl.bufferData(gl.ARRAY_BUFFER, this._system.capacity * 64, gl.DYNAMIC_DRAW);
    this._allocate(this._system.capacity * 64);

    for (let index = 0; index < 4; index++) {
      gl.enableVertexAttribArray(index);

      if (index === 3) {
        gl.vertexAttribIPointer(index, 4, gl.UNSIGNED_INT, 64, index * 16);
      } else {
        gl.vertexAttribPointer(index, 4, gl.FLOAT, false, 64, index * 16);
      }

      gl.vertexAttribDivisor(index, 1);
    }
  }

  private _syncGlGeometry(geometry: Geometry3D): void {
    const gl = (this._backend as WebGl2Backend).context;
    gl.deleteBuffer(this._glVertex);
    gl.deleteBuffer(this._glIndex);
    this._freeGeometry();
    this._glVertex = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, this._glVertex);
    gl.bufferData(gl.ARRAY_BUFFER, geometry.vertices, gl.DYNAMIC_DRAW);

    for (let index = 0; index < 3; index++) {
      const location = index + 4;
      gl.enableVertexAttribArray(location);
      gl.vertexAttribPointer(location, index === 2 ? 2 : 3, gl.FLOAT, false, geometry.stride, index * 12);
    }

    this._glIndex = gl.createBuffer();
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, this._glIndex);
    gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, geometry.indices, gl.DYNAMIC_DRAW);
    this._geometryBytes = geometry.vertices.byteLength + geometry.indices.byteLength;
    this._allocate(this._geometryBytes);
    this._backend.resourceAccounting.recordBufferUpload(this._geometryBytes);
    this._geometryVersion = geometry.version;
  }

  private _gpuBuffer(size: number, usage: number): GPUBuffer {
    const buffer = (this._backend as WebGpuBackend).device.createBuffer({ size, usage: usage | GPUBufferUsage.COPY_DST });
    this._allocate(size);

    return buffer;
  }

  private _allocate(bytes: number): void {
    this._bytes += bytes;
    this._backend.resourceAccounting.allocate(bytes);
  }

  private _freeGeometry(): void {
    this._bytes -= this._geometryBytes;
    this._backend.resourceAccounting.free(this._geometryBytes);
    this._geometryBytes = 0;
  }
}
