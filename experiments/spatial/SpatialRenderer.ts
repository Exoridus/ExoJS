import { Color, RenderTexture, Sprite, TextureFormat, type RenderingContext } from '@codexo/exojs';
import { BlendModes, createWebGl2ShaderProgram, WebGl2Backend, WebGl2Shader, WebGpuBackend } from '@codexo/exojs/renderer-sdk';

import { geometries, type GeometryName } from './geometry';
import type { SpatialCamera } from './SpatialCamera';
import type { SpatialPopulation } from './SpatialPopulation';
import fragmentSource from './spatial.frag';
import vertexSource from './spatial.vert';
import wgslSource from './spatial.wgsl';

interface GlGeometry {
  readonly vao: WebGLVertexArrayObject;
  readonly vertex: WebGLBuffer;
  readonly index: WebGLBuffer;
  readonly count: number;
}
interface GpuGeometry {
  readonly vertex: GPUBuffer;
  readonly index: GPUBuffer;
  readonly count: number;
}
interface GpuTextureGroup {
  readonly view: GPUTextureView;
  readonly sampler: GPUSampler;
  readonly group: GPUBindGroup;
}

// These methods exist at the inspected runtime revision but are stripped from
// shipped declarations by @internal. This explicit local contract is a research
// seam, not a claim that the current public renderer SDK supports spatial depth.
interface ResearchBackendInternals {
  flushPending(): unknown;
  readonly accountant: { allocate(bytes: number): void; free(bytes: number): void; recordBufferUpload(bytes: number): void };
}
type ResearchBackend = (WebGl2Backend | WebGpuBackend) & ResearchBackendInternals;
interface ResearchDepthCoordinator {
  beginDepthWrites(): void;
  endDepthWrites(): void;
}

/** Experimental native pass: shares ExoJS's device, targets, textures, pass coordinator and output transform. */
export class SpatialRenderer {
  public readonly target: RenderTexture;
  public readonly composite: Sprite;
  public pipelineChanges = 0;
  public bindingRequests = 0;
  public uploadCalls = 0;
  public spatialDraws = 0;
  public generation = 0;
  private backend: ResearchBackend | null = null;
  private shader: WebGl2Shader | null = null;
  private glInstance: WebGLBuffer | null = null;
  private readonly glGeometries = new Map<GeometryName, GlGeometry>();
  private readonly gpuGeometries = new Map<GeometryName, GpuGeometry>();
  private gpuInstance: GPUBuffer | null = null;
  private gpuUniforms: GPUBuffer | null = null;
  private gpuOpaque: GPURenderPipeline | null = null;
  private gpuTransparent: GPURenderPipeline | null = null;
  private readonly gpuTextureGroups = new Map<number, GpuTextureGroup>();
  private readonly unsubscribe: Array<() => void> = [];
  private allocated = 0;
  private instanceBytes = 0;
  private lastPopulation = -1;
  private lastCamera = -1;
  private destroyed = false;
  private readonly clearColor = new Color(15, 23, 31);

  public constructor(
    public readonly width: number,
    public readonly height: number,
    public readonly depth: boolean,
  ) {
    this.target = new RenderTexture(width, height, { format: TextureFormat.Rgba8Srgb, depth });
    this.composite = new Sprite(this.target);
  }

  public draw(context: RenderingContext, camera: SpatialCamera, population: SpatialPopulation): void {
    if (this.destroyed) throw new Error('SpatialRenderer was destroyed.');
    const candidate = context.backend;
    if (!(candidate instanceof WebGl2Backend) && !(candidate instanceof WebGpuBackend)) throw new Error('Unsupported research backend.');
    const backend = candidate as ResearchBackend;
    if (this.backend === null) this.connect(backend);
    if (this.backend !== backend) throw new Error('Spatial resources cannot cross renderer ownership.');
    this.pipelineChanges = 0;
    this.bindingRequests = 0;
    this.uploadCalls = 0;
    this.spatialDraws = 0;
    backend.flushPending();
    const previousTarget = backend.renderTarget;
    const previousView = backend.view;
    backend.setRenderTarget(this.target);
    backend.setView(this.target.view);
    backend.clear(this.clearColor);
    try {
      if (backend instanceof WebGl2Backend) this.drawGl(backend, camera, population);
      else this.drawGpu(backend, camera, population);
      this.lastCamera = camera.revision;
      this.lastPopulation = population.revision;
    } finally {
      backend.flushPending();
      backend.setRenderTarget(previousTarget);
      backend.setView(previousView);
    }
    context.render(this.composite, { view: context.screenView });
  }

  private connect(backend: ResearchBackend): void {
    this.backend = backend;
    const lost = (): void => {
      // Retire our accounting before forgetting dead handles. WebGPU resets
      // its tally later for recoverable losses, but intentionally destroyed
      // devices do not enter that recovery path.
      backend.accountant.free(this.allocated);
      this.clearHandles(false);
      this.generation++;
    };
    if (backend instanceof WebGl2Backend) this.unsubscribe.push(backend.onContextLost.subscribe(lost));
    else this.unsubscribe.push(backend.onDeviceLost.subscribe(lost));
  }

  private book(bytes: number): void {
    this.allocated += bytes;
    this.backend!.accountant.allocate(bytes);
  }
  private upload(bytes: number): void {
    this.uploadCalls++;
    this.backend!.accountant.recordBufferUpload(bytes);
  }

  private drawGl(backend: WebGl2Backend, camera: SpatialCamera, population: SpatialPopulation): void {
    const gl = backend.context;
    backend.bindVertexArrayObject(null);
    if (this.shader === null) {
      this.shader = new WebGl2Shader(vertexSource, fragmentSource).connect(createWebGl2ShaderProgram(gl, 'research-spatial'));
      this.glInstance = gl.createBuffer();
      if (this.glInstance === null) throw new Error('Spatial instance buffer allocation failed.');
      this.instanceBytes = Math.max(96, population.packed.byteLength);
      gl.bindBuffer(gl.ARRAY_BUFFER, this.glInstance);
      gl.bufferData(gl.ARRAY_BUFFER, this.instanceBytes, gl.DYNAMIC_DRAW);
      this.book(this.instanceBytes);
      for (const [name, geometry] of Object.entries(geometries)) {
        const vao = gl.createVertexArray();
        const vertex = gl.createBuffer();
        const index = gl.createBuffer();
        if (vao === null || vertex === null || index === null) throw new Error('Spatial geometry allocation failed.');
        gl.bindVertexArray(vao);
        gl.bindBuffer(gl.ARRAY_BUFFER, vertex);
        gl.bufferData(gl.ARRAY_BUFFER, geometry.vertices, gl.STATIC_DRAW);
        gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, index);
        gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, geometry.indices, gl.STATIC_DRAW);
        for (const [location, size, offset] of [
          [0, 3, 0],
          [1, 3, 12],
          [2, 2, 24],
        ]) {
          gl.enableVertexAttribArray(location!);
          gl.vertexAttribPointer(location!, size!, gl.FLOAT, false, 32, offset!);
        }
        this.glGeometries.set(name as GeometryName, { vao, vertex, index, count: geometry.indices.length });
        const bytes = geometry.vertices.byteLength + geometry.indices.byteLength;
        this.book(bytes);
        this.upload(geometry.vertices.byteLength);
        this.upload(geometry.indices.byteLength);
      }
      gl.bindVertexArray(null);
    }
    backend.bindShader(this.shader);
    if (camera.revision !== this.lastCamera) {
      this.shader.getUniform('uViewProjection').setValue(camera.viewProjection);
      this.shader.getUniform('uRight').setValue(camera.uniforms.subarray(16, 20));
      this.shader.getUniform('uUp').setValue(camera.uniforms.subarray(20, 24));
      this.shader.getUniform('uEye').setValue(camera.uniforms.subarray(24, 28));
      this.shader.getUniform('uTexture').setValue(new Int32Array([0]));
      // Uniform API traffic is reported separately from bufferUploadBytes.
    }
    this.shader.sync();
    if (population.revision !== this.lastPopulation && population.submitted > 0) {
      gl.bindBuffer(gl.ARRAY_BUFFER, this.glInstance);
      gl.bufferSubData(gl.ARRAY_BUFFER, 0, population.packed, 0, population.submitted * 24);
      this.upload(population.submitted * 96);
    }
    if (this.depth) {
      backend.setDepthWrite(true);
      gl.depthFunc(gl.LESS);
    }
    let lastTransparent: boolean | null = null;
    try {
      for (const group of population.groups) {
        const geometry = this.glGeometries.get(group.geometry)!;
        backend.setBlendMode(BlendModes.Normal);
        if (this.depth) gl.depthMask(!group.transparent);
        if (lastTransparent !== group.transparent) {
          this.pipelineChanges++;
          lastTransparent = group.transparent;
        }
        backend.bindTexture(population.textures[group.texture]!, 0);
        this.bindingRequests++;
        gl.bindVertexArray(geometry.vao);
        gl.bindBuffer(gl.ARRAY_BUFFER, this.glInstance);
        for (let attribute = 0; attribute < 6; attribute++) {
          const location = 3 + attribute;
          gl.enableVertexAttribArray(location);
          gl.vertexAttribPointer(location, 4, gl.FLOAT, false, 96, group.offset * 96 + attribute * 16);
          gl.vertexAttribDivisor(location, 1);
        }
        gl.drawElementsInstanced(gl.TRIANGLES, geometry.count, gl.UNSIGNED_SHORT, 0, group.count);
        backend.stats.drawCalls++;
        backend.stats.batches++;
        this.spatialDraws++;
      }
    } finally {
      gl.bindVertexArray(null);
      if (this.depth) {
        gl.depthFunc(gl.ALWAYS);
        gl.depthMask(true);
        backend.setDepthWrite(false);
      }
      backend.bindShader(null);
    }
  }

  private drawGpu(backend: WebGpuBackend, camera: SpatialCamera, population: SpatialPopulation): void {
    const device = backend.device;
    if (this.gpuInstance === null) {
      this.instanceBytes = Math.max(96, population.packed.byteLength);
      this.gpuInstance = device.createBuffer({
        label: 'spatial-instances',
        size: this.instanceBytes,
        usage: GPUBufferUsage.VERTEX | GPUBufferUsage.COPY_DST,
      });
      this.gpuUniforms = device.createBuffer({
        label: 'spatial-camera',
        size: 128,
        usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
      });
      this.book(this.instanceBytes + 128);
      for (const [name, geometry] of Object.entries(geometries)) {
        const vertex = device.createBuffer({
          label: `spatial-${name}-vertices`,
          size: geometry.vertices.byteLength,
          usage: GPUBufferUsage.VERTEX | GPUBufferUsage.COPY_DST,
        });
        const indexSize = Math.ceil(geometry.indices.byteLength / 4) * 4;
        const index = device.createBuffer({
          label: `spatial-${name}-indices`,
          size: indexSize,
          usage: GPUBufferUsage.INDEX | GPUBufferUsage.COPY_DST,
        });
        device.queue.writeBuffer(vertex, 0, geometry.vertices);
        device.queue.writeBuffer(index, 0, geometry.indices);
        this.gpuGeometries.set(name as GeometryName, { vertex, index, count: geometry.indices.length });
        this.book(geometry.vertices.byteLength + indexSize);
        this.upload(geometry.vertices.byteLength);
        this.upload(geometry.indices.byteLength);
      }
      const shader = device.createShaderModule({ label: 'research-spatial', code: wgslSource });
      const layout = device.createBindGroupLayout({
        entries: [
          { binding: 0, visibility: GPUShaderStage.VERTEX, buffer: { type: 'uniform' } },
          { binding: 1, visibility: GPUShaderStage.FRAGMENT, texture: {} },
          { binding: 2, visibility: GPUShaderStage.FRAGMENT, sampler: {} },
        ],
      });
      const pipelineLayout = device.createPipelineLayout({ bindGroupLayouts: [layout] });
      const create = (transparent: boolean): GPURenderPipeline =>
        device.createRenderPipeline({
          label: `research-spatial-${transparent ? 'transparent' : 'opaque'}`,
          layout: pipelineLayout,
          vertex: {
            module: shader,
            entryPoint: 'vertex',
            buffers: [
              {
                arrayStride: 32,
                attributes: [
                  { shaderLocation: 0, offset: 0, format: 'float32x3' },
                  { shaderLocation: 1, offset: 12, format: 'float32x3' },
                  { shaderLocation: 2, offset: 24, format: 'float32x2' },
                ],
              },
              {
                arrayStride: 96,
                stepMode: 'instance',
                attributes: Array.from({ length: 6 }, (_, index) => ({
                  shaderLocation: index + 3,
                  offset: index * 16,
                  format: 'float32x4' as const,
                })),
              },
            ],
          },
          fragment: {
            module: shader,
            entryPoint: 'fragment',
            targets: [
              {
                format: backend.renderTargetFormat,
                blend: {
                  color: { srcFactor: 'one', dstFactor: 'one-minus-src-alpha' },
                  alpha: { srcFactor: 'one', dstFactor: 'one-minus-src-alpha' },
                },
              },
            ],
          },
          primitive: { topology: 'triangle-list', cullMode: 'none' },
          ...(this.depth
            ? { depthStencil: { format: 'depth24plus-stencil8' as const, depthWriteEnabled: !transparent, depthCompare: 'less' as const } }
            : {}),
        });
      this.gpuOpaque = create(false);
      this.gpuTransparent = create(true);
    }
    if (camera.revision !== this.lastCamera) {
      device.queue.writeBuffer(this.gpuUniforms!, 0, camera.uniforms);
      this.upload(128);
    }
    if (population.revision !== this.lastPopulation && population.submitted > 0) {
      device.queue.writeBuffer(this.gpuInstance, 0, population.packed, 0, population.submitted * 24);
      this.upload(population.submitted * 96);
    }
    const depthCoordinator = backend.passCoordinator as typeof backend.passCoordinator & ResearchDepthCoordinator;
    if (this.depth) depthCoordinator.beginDepthWrites();
    try {
      const { pass } = backend.passCoordinator.acquirePass();
      let previousPipeline: GPURenderPipeline | null = null;
      for (const group of population.groups) {
        const pipeline = group.transparent ? this.gpuTransparent! : this.gpuOpaque!;
        if (pipeline !== previousPipeline) {
          pass.setPipeline(pipeline);
          this.pipelineChanges++;
          previousPipeline = pipeline;
        }
        const binding = backend.getTextureBinding(population.textures[group.texture]!);
        let cached = this.gpuTextureGroups.get(group.texture);
        if (cached === undefined || cached.view !== binding.view || cached.sampler !== binding.sampler) {
          cached = {
            view: binding.view,
            sampler: binding.sampler,
            group: device.createBindGroup({
              layout: pipeline.getBindGroupLayout(0),
              entries: [
                { binding: 0, resource: { buffer: this.gpuUniforms! } },
                { binding: 1, resource: binding.view },
                { binding: 2, resource: binding.sampler },
              ],
            }),
          };
          this.gpuTextureGroups.set(group.texture, cached);
        }
        const geometry = this.gpuGeometries.get(group.geometry)!;
        pass.setBindGroup(0, cached.group);
        this.bindingRequests++;
        pass.setVertexBuffer(0, geometry.vertex);
        pass.setVertexBuffer(1, this.gpuInstance, group.offset * 96, group.count * 96);
        pass.setIndexBuffer(geometry.index, 'uint16');
        pass.drawIndexed(geometry.count, group.count);
        backend.passCoordinator.markPassDraws();
        backend.stats.drawCalls++;
        backend.stats.batches++;
        this.spatialDraws++;
      }
    } finally {
      if (this.depth) depthCoordinator.endDepthWrites();
      else backend.passCoordinator.endPass();
    }
  }

  private clearHandles(release: boolean): void {
    if (release && this.backend instanceof WebGl2Backend) {
      const gl = this.backend.context;
      this.backend.bindVertexArrayObject(null).bindShader(null);
      this.shader?.destroy();
      if (this.glInstance !== null) gl.deleteBuffer(this.glInstance);
      for (const geometry of this.glGeometries.values()) {
        gl.deleteVertexArray(geometry.vao);
        gl.deleteBuffer(geometry.vertex);
        gl.deleteBuffer(geometry.index);
      }
    }
    if (release) {
      this.gpuInstance?.destroy();
      this.gpuUniforms?.destroy();
      for (const geometry of this.gpuGeometries.values()) {
        geometry.vertex.destroy();
        geometry.index.destroy();
      }
      this.backend?.accountant.free(this.allocated);
    }
    this.shader = null;
    this.glInstance = null;
    this.gpuInstance = null;
    this.gpuUniforms = null;
    this.gpuOpaque = null;
    this.gpuTransparent = null;
    this.glGeometries.clear();
    this.gpuGeometries.clear();
    this.gpuTextureGroups.clear();
    this.allocated = 0;
    this.lastPopulation = -1;
    this.lastCamera = -1;
  }

  public destroy(): void {
    if (this.destroyed) return;
    this.destroyed = true;
    this.backend?.flushPending();
    this.clearHandles(true);
    for (const unsubscribe of this.unsubscribe) unsubscribe();
    this.unsubscribe.length = 0;
    this.composite.destroy();
    if (this.backend instanceof WebGpuBackend) {
      // Switching away drops a target's depth/stencil destruction listener
      // when switching away from it. Binding our owned target for destruction
      // keeps that listener alive and releases its depth allocation. This is
      // an explicit experimental workaround, not a production lifecycle fix.
      const previousTarget = this.backend.renderTarget;
      const previousView = this.backend.view;
      this.backend.setRenderTarget(this.target);
      try {
        this.target.destroy();
      } finally {
        this.backend.setRenderTarget(previousTarget === this.target ? null : previousTarget);
        if (previousTarget !== this.target) this.backend.setView(previousView);
      }
    } else this.target.destroy();
  }
}
