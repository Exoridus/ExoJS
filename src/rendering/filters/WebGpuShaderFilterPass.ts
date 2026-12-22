/// <reference types="@webgpu/types" />

import { Color } from '#core/Color';
import { BackendTargetPass } from '#rendering/BackendTargetPass';
import type { RenderBackend } from '#rendering/RenderBackend';
import type { RenderTexture } from '#rendering/texture/RenderTexture';
import { Texture } from '#rendering/texture/Texture';
import type { WebGpuBackend } from '#rendering/webgpu/WebGpuBackend';
import { WebGpuPipelineVariantCache } from '#rendering/webgpu/WebGpuPipelineVariantCache';

import type { ShaderFilterBindings, ShaderFilterUniformValue } from './ShaderFilter';

/**
 * Interleaved position+UV data for a fullscreen TRIANGLE_STRIP quad.
 * Layout per vertex: [posX, posY, uvX, uvY]
 *
 * Vertices (clip-space positions, 0..1 UVs):
 *   0: bottom-left  (-1, -1, 0, 1)
 *   1: bottom-right ( 1, -1, 1, 1)
 *   2: top-left     (-1,  1, 0, 0)
 *   3: top-right    ( 1,  1, 1, 0)
 *
 * Clip-space y grows upwards while texel row 0 is the TOP of a WebGPU texture,
 * so the bottom edge of the quad has to sample v = 1 for the pass to copy
 * texel row k of the input into row k of the output. With v = 0 at the
 * bottom (the WebGL2 layout, where row 0 IS the bottom) every pass mirrors
 * its input vertically - invisible while the effect domain equals the
 * content bounds, and wrong the moment a filter declares asymmetric reach or
 * samples away from its own texel.
 */
const quadVertexData = new Float32Array([-1, -1, 0, 1, 1, -1, 1, 1, -1, 1, 0, 0, 1, 1, 1, 0]);

/** Bytes per vertex: 2 floats position + 2 floats UV = 16 bytes */
const vertexStrideBytes = 16;

/** Resolution uniform buffer size: vec2<f32> = 8 bytes, padded to 16 */
const resolutionBufferBytes = 16;

/** Orientation uniform buffer size: f32 = 4 bytes, padded to 16 */
const orientationBufferBytes = 16;

/**
 * The `uOrientation` this backend binds. A WebGPU render texture stores the
 * effect domain top-down, so `v` grows ALONG the domain's y axis.
 *
 * Written once when the pass connects: it is constant for the backend.
 */
const orientationValue = new Float32Array([1, 0, 0, 0]);

/** Resource combinations of group 1 kept per filter. */
const maximumUserBindings = 32;

/** Whether the first `count` floats of two arrays are identical. */
const floatsEqual = (left: Float32Array, right: Float32Array, count: number): boolean => {
  for (let index = 0; index < count; index++) {
    if (left[index] !== right[index]) {
      return false;
    }
  }

  return true;
};

/** Whether two resource lists are the same objects in the same order. */
const sameResources = (left: readonly unknown[], right: readonly unknown[]): boolean => {
  if (left.length !== right.length) {
    return false;
  }

  for (let index = 0; index < left.length; index++) {
    if (left[index] !== right[index]) {
      return false;
    }
  }

  return true;
};

/** Returns true when the value is a texture (goes into a bind group, not a UBO). */
const isTextureValue = (value: ShaderFilterUniformValue): value is Texture | RenderTexture =>
  value instanceof Texture ||
  (typeof value === 'object' &&
    value !== null &&
    'width' in value &&
    'height' in value &&
    !(value instanceof Float32Array) &&
    !(value instanceof Int32Array) &&
    !Array.isArray(value));

interface WebGpuConnection {
  readonly device: GPUDevice;
  readonly vertexBuffer: GPUBuffer;
  readonly resolutionBuffer: GPUBuffer;
  readonly orientationBuffer: GPUBuffer;
  readonly autoBindGroupLayout: GPUBindGroupLayout;
  readonly userBindGroupLayout: GPUBindGroupLayout;
  readonly pipelineLayout: GPUPipelineLayout;
  readonly module: GPUShaderModule;
  /** One pipeline per colour-target format the filter has been applied into. */
  readonly pipelines: WebGpuPipelineVariantCache<GPURenderPipeline>;
  readonly sampler: GPUSampler;
  /** One buffer per uniform binding: one per declared block, else the packed buffer. */
  readonly userUniformBuffers: Array<GPUBuffer | null>;
  readonly textureLayout: readonly boolean[];
}

/**
 * The WebGPU half of a {@link ShaderFilter}: builds the pipeline from the WGSL
 * module, assembles the bind groups, and draws the fullscreen quad.
 *
 * Not a {@link Filter} itself and not public - the filter owns it, decides when
 * it is built, and hands it the uniform record it keeps writing to, so a
 * `setUniform` call reaches this pass without copying anything.
 * @internal
 */
export class WebGpuShaderFilterPass {
  /** One redirect pass, re-pointed per application - see {@link BackendTargetPass.retarget}. */
  private readonly _pass: BackendTargetPass = new BackendTargetPass(backend => this._run(backend));
  /** `vec2<f32>` padded to the buffer's 16 bytes, reused to avoid a per-apply resolution array. */
  private readonly _resolutionScratch = new Float32Array(4);

  /** The one WGSL module, carrying both entry points. */
  private readonly _source: string;
  /** The filter's live bindings, read on every draw. */
  private readonly _bindings: ShaderFilterBindings;
  /** The filter's live uniform record, read on every draw. */
  private readonly _uniforms: Readonly<Record<string, ShaderFilterUniformValue>>;
  /** Block revision last uploaded into each declared block's buffer. */
  private readonly _blockRevisions: number[] = [];

  private _connection: WebGpuConnection | null = null;
  /** The textures the running pass reads from and writes to, staged by {@link apply}. */
  private _passInput: RenderTexture | null = null;
  private _passOutput: RenderTexture | null = null;
  /**
   * Group 0's inputs are the connection's fixed buffers plus the input texture's
   * view, so it is a pure function of that view. One filter usually reads several
   * textures per frame - a multi-pass filter alternates between two, a shared one
   * serves several nodes - so every live view keeps its group.
   */
  private _autoBindings = new WeakMap<GPUTextureView, GPUBindGroup>();
  /**
   * Group 1's inputs are the uniform buffers and the bound texture/sampler views.
   * `keys` records exactly those, in binding order. An iterative solver alternates
   * its textures between passes, so the most recent combinations are kept, newest
   * last. The list is bounded because an entry keeps replaced views reachable.
   */
  private readonly _userBindings: Array<{ readonly keys: readonly unknown[]; readonly group: GPUBindGroup }> = [];
  /**
   * Whether the two per-pass uniform buffers already hold what this pass would
   * write, and the packed bytes the user buffer was last given.
   *
   * A filter pass runs at least once per filtered node per frame, and its
   * uniforms are constant across almost all of them - a colour matrix, a blur
   * radius, a LUT strength are set when the filter is configured and then left
   * alone - so writing them every pass put one `queue.writeBuffer` per uniform
   * block on every frame for bytes the GPU already had. WebGL2 never paid it:
   * its uniforms go through `gl.uniform*` against the program's own state.
   */
  private _resolutionWritten = false;
  private _userUniformWritten = false;
  private _userUniformStaging = new Float32Array(0);
  private _userUniformStagingInts = new Int32Array(0);
  private _userUniformMirror = new Float32Array(0);

  public constructor(source: string, bindings: ShaderFilterBindings) {
    this._source = source;
    this._bindings = bindings;
    this._uniforms = bindings.uniforms;
  }

  /**
   * Execute the WGSL shader pass: flush uniforms, build bind groups, and render
   * the input texture into `output`.
   */
  public apply(backend: RenderBackend, input: RenderTexture, output: RenderTexture, _resolution = 1): void {
    const gpuBackend = backend as WebGpuBackend;

    this._ensureConnected(gpuBackend, output);

    // Staged on the instance rather than captured so each application reuses the
    // pass object and callback.
    this._passInput = input;
    this._passOutput = output;

    backend.execute(this._pass.retarget(output, output.view, Color.transparentBlack));
  }

  public destroy(): void {
    if (this._connection !== null) {
      this._connection.vertexBuffer.destroy();
      this._connection.resolutionBuffer.destroy();
      this._connection.orientationBuffer.destroy();

      for (const buffer of this._connection.userUniformBuffers) {
        buffer?.destroy();
      }

      this._connection = null;
    }

    this._resolutionWritten = false;
    this._userUniformWritten = false;
    this._blockRevisions.length = 0;
    this._autoBindings = new WeakMap();
    this._userBindings.length = 0;
  }

  /**
   * Group 0 for `view`, built once per view: a recreated GPU texture has a new one.
   */
  private _autoBindGroupFor(device: GPUDevice, conn: WebGpuConnection, view: GPUTextureView): GPUBindGroup {
    const cached = this._autoBindings.get(view);

    if (cached !== undefined) {
      return cached;
    }

    const group = device.createBindGroup({
      layout: conn.autoBindGroupLayout,
      entries: [
        { binding: 0, resource: { buffer: conn.resolutionBuffer } },
        { binding: 1, resource: view },
        { binding: 2, resource: conn.sampler },
        { binding: 3, resource: { buffer: conn.orientationBuffer } },
      ],
    });

    this._autoBindings.set(view, group);

    return group;
  }

  /**
   * Group 1 for `entries`, rebuilt only for a combination of resource identities in
   * `keys` that no recent pass used. A uniform buffer keeps its identity while it is only written
   * to, so a warm pass reuses its group.
   */
  private _userBindGroupFor(conn: WebGpuConnection, entries: GPUBindGroupEntry[], keys: readonly unknown[]): GPUBindGroup {
    const cached = this._userBindings;

    for (let index = cached.length - 1; index >= 0; index--) {
      const binding = cached[index]!;

      if (sameResources(binding.keys, keys)) {
        return binding.group;
      }
    }

    const group = conn.device.createBindGroup({ layout: conn.userBindGroupLayout, entries });

    if (cached.length === maximumUserBindings) {
      cached.shift();
    }

    cached.push({ keys, group });

    return group;
  }

  /** The pass body - see {@link _pass}. */
  private _run(backend: RenderBackend): void {
    const gpu = backend as WebGpuBackend;
    const conn = this._connection!;
    const device = conn.device;
    const input = this._passInput!;
    const output = this._passOutput!;

    // ---- Update auto-bound resolution uniform ----
    // Only when the target extent actually differs: a chain re-applying the same
    // filter into equally sized targets would otherwise re-upload the same two
    // floats once per pass per frame.
    if (!this._resolutionWritten || this._resolutionScratch[0] !== output.width || this._resolutionScratch[1] !== output.height) {
      this._resolutionScratch[0] = output.width;
      this._resolutionScratch[1] = output.height;

      device.queue.writeBuffer(conn.resolutionBuffer, 0, this._resolutionScratch);
      gpu.accountant.recordBufferUpload(this._resolutionScratch.byteLength);

      this._resolutionWritten = true;
    }

    // ---- Build auto-bind group (group 0) ----
    // `getTextureBinding` resolves the working render texture's own GPU view,
    // so a plain `textureSample` on `uTexture` already returns the
    // hardware-decoded linear color ShaderFilter's color contract promises -
    // no sRGB view is chosen or manually decoded here.
    const inputBinding = gpu.getTextureBinding(input);
    const autoBindGroup = this._autoBindGroupFor(device, conn, inputBinding.view);

    // ---- Build user bind group (group 1) ----
    const userBindGroup = this._buildUserBindGroup(gpu, conn);

    // ---- Encode render pass ----
    // The coordinator owns the GPU pass (it runs inside the surrounding
    // BackendTargetPass child pass, so load/clear is already resolved to
    // a clear of the output target) and ends + submits it below.
    const pass = gpu.passCoordinator.acquirePass().pass;

    pass.setPipeline(conn.pipelines.get(gpu.getTextureFormat(output), gpu.getRenderTargetSampleCount(output))!);
    pass.setVertexBuffer(0, conn.vertexBuffer);
    pass.setBindGroup(0, autoBindGroup);
    pass.setBindGroup(1, userBindGroup);
    pass.draw(4);

    gpu.passCoordinator.markPassDraws();
    gpu.stats.drawCalls++;

    gpu.passCoordinator.endPass();
  }

  private _createPipeline(
    device: GPUDevice,
    module: GPUShaderModule,
    layout: GPUPipelineLayout,
    targetFormat: GPUTextureFormat,
    sampleCount: number,
  ): GPURenderPipeline {
    return device.createRenderPipeline({
      layout,
      multisample: { count: sampleCount },
      vertex: {
        module,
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
        module,
        entryPoint: 'fragmentMain',
        targets: [{ format: targetFormat }],
      },
      primitive: { topology: 'triangle-strip' },
    });
  }

  private _ensureConnected(backend: WebGpuBackend, output: RenderTexture): void {
    // Device and texture sample types are part of the pipeline layout's compatibility contract.
    if (
      this._connection !== null &&
      (this._connection.device !== backend.device || !this._matchesTextureLayout(backend, this._connection.textureLayout))
    ) {
      this.destroy();
    }

    if (this._connection !== null) {
      const format = backend.getTextureFormat(output);
      const sampleCount = backend.getRenderTargetSampleCount(output);

      if (!this._connection.pipelines.has(format, sampleCount)) {
        this._connection.pipelines.set(
          format,
          sampleCount,
          this._createPipeline(this._connection.device, this._connection.module, this._connection.pipelineLayout, format, sampleCount),
        );
      }

      return;
    }

    const device = backend.device;

    // One module for both stages, the way every other WGSL source in the engine
    // is built: `vertexMain` and `fragmentMain` live in the same compilation.
    const module = device.createShaderModule({ code: this._source });

    // ---- Group 0 layout: resolution uniform + input texture + sampler + orientation ----
    const autoBindGroupLayout = device.createBindGroupLayout({
      entries: [
        {
          binding: 0,
          visibility: GPUShaderStage.FRAGMENT | GPUShaderStage.VERTEX,
          buffer: { type: 'uniform' },
        },
        {
          binding: 1,
          visibility: GPUShaderStage.FRAGMENT,
          texture: {},
        },
        {
          binding: 2,
          visibility: GPUShaderStage.FRAGMENT,
          sampler: {},
        },
        {
          binding: 3,
          visibility: GPUShaderStage.FRAGMENT | GPUShaderStage.VERTEX,
          buffer: { type: 'uniform' },
        },
      ],
    });

    // ---- Group 1 layout: user UBO + optional texture/sampler pairs ----
    const userBindGroupLayout = this._buildUserBindGroupLayout(backend, device);

    // ---- Pipeline layout ----
    const pipelineLayout = device.createPipelineLayout({
      bindGroupLayouts: [autoBindGroupLayout, userBindGroupLayout],
    });

    // ---- Render pipeline ----
    // `output` is always a temporary offscreen RenderTexture (see Filter.apply
    // docs) - never the canvas/root target directly - and this pipeline is
    // built and cached before BackendTargetPass redirects rendering into it.
    // Reading `backend.renderTargetFormat` here would reflect whatever target
    // is *currently* bound (typically still the canvas), not the format
    // `output` will actually have, producing a permanent color-target format
    // mismatch that WebGPU validation silently rejects on every draw.
    const targetFormat = backend.getTextureFormat(output);
    const sampleCount = backend.getRenderTargetSampleCount(output);
    const pipelines = new WebGpuPipelineVariantCache<GPURenderPipeline>();

    pipelines.set(targetFormat, sampleCount, this._createPipeline(device, module, pipelineLayout, targetFormat, sampleCount));

    // ---- Vertex buffer (fullscreen quad, static) ----
    const vertexBuffer = device.createBuffer({
      size: quadVertexData.byteLength,
      usage: GPUBufferUsage.VERTEX | GPUBufferUsage.COPY_DST,
    });

    device.queue.writeBuffer(vertexBuffer, 0, quadVertexData);
    backend.accountant.recordBufferUpload(quadVertexData.byteLength);

    // ---- Resolution uniform buffer ----
    const resolutionBuffer = device.createBuffer({
      size: resolutionBufferBytes,
      usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
    });

    // ---- Orientation uniform buffer ----
    const orientationBuffer = device.createBuffer({
      size: orientationBufferBytes,
      usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
    });

    device.queue.writeBuffer(orientationBuffer, 0, orientationValue);
    backend.accountant.recordBufferUpload(orientationValue.byteLength);

    // ---- Sampler ----
    const sampler = device.createSampler({
      magFilter: 'linear',
      minFilter: 'linear',
      addressModeU: 'clamp-to-edge',
      addressModeV: 'clamp-to-edge',
    });

    this._connection = {
      device,
      vertexBuffer,
      resolutionBuffer,
      orientationBuffer,
      autoBindGroupLayout,
      userBindGroupLayout,
      pipelineLayout,
      module,
      pipelines,
      sampler,
      userUniformBuffers: new Array<GPUBuffer | null>(Math.max(this._bindings.blocks.length, 1)).fill(null),
      textureLayout: this._collectTextures().map(texture => backend.isNonFilterableTexture(texture)),
    };

    // Fresh buffers hold nothing this pass wrote, whatever it wrote to the
    // previous connection's (a device restore replaces every one of them).
    this._resolutionWritten = false;
    this._userUniformWritten = false;
    this._blockRevisions.length = 0;
  }

  /** Textures this filter binds after its uniform buffers, in declaration order. */
  private _collectTextures(): Array<Texture | RenderTexture> {
    const textures: Array<Texture | RenderTexture> = [];

    for (const value of Object.values(this._uniforms)) {
      if (isTextureValue(value)) {
        textures.push(value);
      }
    }

    for (const texture of Object.values(this._bindings.textures)) {
      textures.push(texture);
    }

    return textures;
  }

  private _matchesTextureLayout(backend: WebGpuBackend, layout: readonly boolean[]): boolean {
    let index = 0;

    for (const name in this._uniforms) {
      if (!Object.prototype.hasOwnProperty.call(this._uniforms, name)) {
        continue;
      }

      const value = this._uniforms[name]!;

      if (isTextureValue(value) && backend.isNonFilterableTexture(value) !== layout[index++]) {
        return false;
      }
    }

    for (const name in this._bindings.textures) {
      if (
        Object.prototype.hasOwnProperty.call(this._bindings.textures, name) &&
        backend.isNonFilterableTexture(this._bindings.textures[name]!) !== layout[index++]
      ) {
        return false;
      }
    }

    return index === layout.length;
  }

  /**
   * Build the GPUBindGroupLayout for group 1 (user uniforms).
   * Texture slot count or sample-type changes rebuild this layout and its pipelines before the next draw.
   *
   * Layout:
   *   binding 0 - uniform buffer (scalar/vector uniforms), if any scalar uniforms exist
   *   binding 1, 3, 5, ... - texture entries (one per texture uniform, in order)
   *   binding 2, 4, 6, ... - sampler entries (paired with textures)
   */
  private _buildUserBindGroupLayout(backend: WebGpuBackend, device: GPUDevice): GPUBindGroupLayout {
    // A uniform binding is unconditional: `_buildUserBindGroup` always binds a
    // buffer at binding 0 (a 16-byte dummy when there are no scalar uniforms),
    // so a layout that omitted it rejected the bind group outright - which is
    // what a texture-only filter such as `LutFilter`'s rgb1d mode produces. A
    // layout entry the shader never reads is valid; a bind group entry the
    // layout never declared is not.
    const uniformBindings = Math.max(this._bindings.blocks.length, 1);
    const entries: GPUBindGroupLayoutEntry[] = [];

    for (let binding = 0; binding < uniformBindings; binding++) {
      entries.push({ binding, visibility: GPUShaderStage.FRAGMENT | GPUShaderStage.VERTEX, buffer: { type: 'uniform' } });
    }

    let bindingIndex = uniformBindings;

    for (const texture of this._collectTextures()) {
      // A 32-bit float texture is only filterable where the device carries the
      // optional `float32-filterable` feature, so declaring one as an ordinary
      // filterable float would fail validation on every device without it. It
      // is bound as data instead, which is what such a texture holds in a
      // filter: a lookup table, geometry, an index. WGSL reads it with
      // `textureLoad`, and the sampler beside it exists only to fill the pair.
      const data = backend.isNonFilterableTexture(texture);

      entries.push({
        binding: bindingIndex,
        visibility: GPUShaderStage.FRAGMENT,
        texture: data ? { sampleType: 'unfilterable-float' } : {},
      });
      bindingIndex++;
      entries.push({
        binding: bindingIndex,
        visibility: GPUShaderStage.FRAGMENT,
        sampler: data ? { type: 'non-filtering' } : {},
      });
      bindingIndex++;
    }

    return device.createBindGroupLayout({ entries });
  }

  /**
   * Build and return the GPUBindGroup for group 1 on each frame.
   * Marshals scalar uniforms into the user uniform buffer and assembles
   * texture/sampler bind group entries.
   */
  private _buildUserBindGroup(backend: WebGpuBackend, conn: WebGpuConnection): GPUBindGroup {
    const device = conn.device;
    const entries: GPUBindGroupEntry[] = [];
    // Resource identities in binding order, so a pass with unchanged inputs can
    // reach for the group it already built instead of making an identical one.
    const keys: unknown[] = [];
    const blocks = this._bindings.blocks;

    if (blocks.length > 0) {
      // Indexed rather than `for...of`: a filter pass runs at least once per
      // filtered node per frame, and the array iterator would allocate.
      for (let index = 0; index < blocks.length; index++) {
        const block = blocks[index]!;
        let buffer = conn.userUniformBuffers[index] ?? null;

        if (buffer === null) {
          buffer = device.createBuffer({ size: block.byteLength, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
          conn.userUniformBuffers[index] = buffer;
          this._blockRevisions[index] = -1;
        }

        if (this._blockRevisions[index] !== block.revision) {
          const data = block.float32;

          device.queue.writeBuffer(buffer, 0, data.buffer, data.byteOffset, block.byteLength);
          backend.accountant.recordBufferUpload(block.byteLength);
          this._blockRevisions[index] = block.revision;
        }

        entries.push({ binding: index, resource: { buffer } });
        keys.push(buffer);
      }

      this._pushTextureEntries(backend, entries, keys, blocks.length);

      return this._userBindGroupFor(conn, entries, keys);
    }

    // ---- Collect scalar uniforms and marshal into a UBO ----
    const scalarEntries = Object.entries(this._uniforms).filter(([, v]) => !isTextureValue(v));

    if (scalarEntries.length > 0) {
      // Each uniform gets a 16-byte aligned slot (conservative WGSL alignment)
      const bufferSize = scalarEntries.length * 16;
      const floatCount = bufferSize / 4;

      if (this._userUniformStaging.length < floatCount) {
        this._userUniformStaging = new Float32Array(floatCount);
        this._userUniformStagingInts = new Int32Array(this._userUniformStaging.buffer, this._userUniformStaging.byteOffset, floatCount);
        this._userUniformMirror = new Float32Array(floatCount);
        this._userUniformWritten = false;
      }

      const data = this._userUniformStaging;

      // Reused across passes, so the slots the loop below leaves untouched (a
      // vec2 in a 16-byte slot, a uniform removed from the record) must not keep
      // the previous pass's floats.
      data.fill(0, 0, floatCount);

      let slot = 0;

      for (const [, value] of scalarEntries) {
        const baseFloatIndex = slot * 4; // 16 bytes = 4 floats per slot

        if (typeof value === 'number') {
          data[baseFloatIndex] = value;
        } else if (value instanceof Float32Array) {
          data.set(value, baseFloatIndex);
        } else if (value instanceof Int32Array) {
          // An i32 uniform needs the integer's own bits, not its float conversion.
          this._userUniformStagingInts.set(value, baseFloatIndex);
        } else {
          // Readonly tuple [a], [a,b], [a,b,c], [a,b,c,d]
          const arr = value as readonly number[];

          for (let i = 0; i < arr.length; i++) {
            // In-bounds: `i` < `arr.length`.
            data[baseFloatIndex + i] = arr[i]!;
          }
        }

        slot++;
      }

      // Reuse / create user uniform buffer
      let buffer = conn.userUniformBuffers[0] ?? null;

      if (buffer === null || buffer.size < bufferSize) {
        buffer?.destroy();
        buffer = device.createBuffer({
          size: bufferSize,
          usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
        });
        conn.userUniformBuffers[0] = buffer;
        this._userUniformWritten = false;
      }

      if (!this._userUniformWritten || !floatsEqual(data, this._userUniformMirror, floatCount)) {
        device.queue.writeBuffer(buffer, 0, data, 0, floatCount);
        backend.accountant.recordBufferUpload(floatCount * Float32Array.BYTES_PER_ELEMENT);
        this._userUniformMirror.set(data.subarray(0, floatCount));
        this._userUniformWritten = true;
      }

      entries.push({
        binding: 0,
        resource: { buffer },
      });
      keys.push(buffer);
    } else {
      // No scalar uniforms - still need binding 0 to satisfy the layout.
      // Create a minimal 16-byte dummy buffer if needed.
      conn.userUniformBuffers[0] ??= device.createBuffer({
        size: 16,
        usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
      });

      entries.push({
        binding: 0,
        resource: { buffer: conn.userUniformBuffers[0] },
      });
      keys.push(conn.userUniformBuffers[0]);
    }

    this._pushTextureEntries(backend, entries, keys, 1);

    return this._userBindGroupFor(conn, entries, keys);
  }

  /** Append one texture/sampler pair per bound texture, starting at `bindingIndex`. */
  private _pushTextureEntries(backend: WebGpuBackend, entries: GPUBindGroupEntry[], keys: unknown[], bindingIndex: number): void {
    for (const texture of this._collectTextures()) {
      const binding = backend.getTextureBinding(texture);

      entries.push({ binding: bindingIndex, resource: binding.view });
      keys.push(binding.view);
      bindingIndex++;
      entries.push({ binding: bindingIndex, resource: binding.sampler });
      keys.push(binding.sampler);
      bindingIndex++;
    }
  }
}
