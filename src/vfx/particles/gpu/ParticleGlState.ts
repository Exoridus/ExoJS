import type { Rectangle } from '#math/Rectangle';
import type { Texture } from '#rendering/texture/Texture';

import type { GlslContribution } from '#vfx/particles/modules/GlslContribution';
import { lookupSize } from '#vfx/particles/modules/particleLookup';
import type { ParticleTextureBinding, ParticleUniformPrimitive } from '#vfx/particles/modules/ParticleShaderContribution';
import type { ParticleUpdateModule } from '#vfx/particles/modules/ParticleUpdateModule';
import { getWgslFieldLayout, getWgslUniformByteSize } from '#vfx/particles/modules/WgslContribution';
import type { ParticleStorage } from '#vfx/particles/ParticleStorage';
import type { ParticleSystem } from '#vfx/particles/ParticleSystem';

import { composeParticleGlSource } from './particleGlSource';
import type { ParticleDeathRecord } from './ParticleGpuState';
import { ParticleModuleKeyCollisionError } from './ParticleModuleKeyCollisionError';
import fragmentSource from '#vfx/particles/gpu/shaders/particle-simulate.frag';

const stride = 84;
const strideWords = stride / 4;
const uploadBatchSize = 256;
const varyingNames = [
  'o_position',
  'o_scale',
  'o_angle',
  'o_color',
  'o_uv',
  'o_velocity',
  'o_speed',
  'o_timing',
  'o_textureIndex',
  'o_marker',
  'o_slot',
  'o_simScale',
  'o_seed',
];

interface ModuleSlot {
  module: ParticleUpdateModule;
  contribution: GlslContribution;
  data: DataView;
  fields: Array<{ location: WebGLUniformLocation | null; offset: number; type: ParticleUniformPrimitive; values: Float32Array }>;
}

interface StagingSlot {
  buffer: WebGLBuffer;
  data: ArrayBuffer;
  sync: WebGLSync | null;
  count: number;
}

/** Owns the transform-feedback simulation and its directly renderable ping-pong buffers. */
export class ParticleGlState {
  /** The first 40 bytes match quad instances; simulation channels occupy the remaining 44 bytes. */
  public readonly instanceStride = stride;
  public onDestroy: (() => void) | null = null;
  /** Buffer transfer and transform-feedback counts for the last update, excluding program creation and readbacks. */
  public lastUploadBytes = 0;
  public lastUploadCount = 0;
  public lastDispatchCount = 0;
  #pendingUploadBytes = 0;
  #pendingUploadCount = 0;

  readonly #buffers: WebGLBuffer[] = [];
  readonly #vaos: WebGLVertexArrayObject[] = [];
  readonly #feedbacks: WebGLTransformFeedback[] = [];
  readonly #textures: WebGLTexture[] = [];
  readonly #textureUniforms: Array<WebGLUniformLocation | null> = [];
  readonly #oldTextures: Array<WebGLTexture | null> = [];
  readonly #oldSamplers: Array<WebGLSampler | null> = [];
  readonly #expirySlots: number[] = [];
  readonly #markerSlots: number[] = [];
  readonly #uploadCapacity: number;
  readonly #scratchFloats: Float32Array<ArrayBuffer>;
  readonly #scratchUints: Uint32Array<ArrayBuffer>;
  readonly #expiry = new Float32Array([1]);
  readonly #staging: StagingSlot[] = [];
  readonly #staged: StagingSlot[] = [];
  #delivery: Promise<void> = Promise.resolve();
  #backlog: WebGLBuffer | null = null;
  #backlogCount = 0;
  #frames: WebGLTexture | null = null;
  #frameCount = 1;
  #program: WebGLProgram | null = null;
  #dtUniform: WebGLUniformLocation | null = null;
  #framesUniform: WebGLUniformLocation | null = null;
  #frameCountUniform: WebGLUniformLocation | null = null;
  #modules: ModuleSlot[] = [];
  #current = 0;
  #destroyed = false;
  #oldProgram: WebGLProgram | null = null;
  #oldVao: WebGLVertexArrayObject | null = null;
  #oldBuffer: WebGLBuffer | null = null;
  #oldRead: WebGLBuffer | null = null;
  #oldWrite: WebGLBuffer | null = null;
  #oldFeedback: WebGLTransformFeedback | null = null;
  #oldFeedbackBuffer: WebGLBuffer | null = null;
  #oldActiveTexture = 0;
  #oldDiscard = false;

  public constructor(
    public readonly gl: WebGL2RenderingContext,
    public readonly capacity: number,
    modules: readonly ParticleUpdateModule[],
    frames: readonly Rectangle[],
    texture: Texture,
    textureFrame: Rectangle,
    reportsDeaths = false,
  ) {
    this.#uploadCapacity = Math.min(capacity, uploadBatchSize);
    this.#scratchFloats = new Float32Array(this.#uploadCapacity * strideWords);
    this.#scratchUints = new Uint32Array(this.#scratchFloats.buffer, this.#scratchFloats.byteOffset, this.#scratchFloats.length);

    if (gl.getParameter(gl.MAX_TRANSFORM_FEEDBACK_INTERLEAVED_COMPONENTS) < 21 || gl.getParameter(gl.MAX_VERTEX_ATTRIBS) < 11) {
      throw new Error('Particle transform feedback requires 21 interleaved components and 11 vertex attributes.');
    }

    this._capture();

    try {
      for (let i = 0; i < 2; i++) {
        const buffer = this.#require(gl.createBuffer());

        this.#buffers.push(buffer);
        gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
        gl.bufferData(gl.ARRAY_BUFFER, capacity * stride, gl.DYNAMIC_COPY);
        const vao = this.#require(gl.createVertexArray());

        this.#vaos.push(vao);
        gl.bindVertexArray(vao);
        const attributes = [
          [2, 0],
          [1, 16],
          [1, 20],
          [2, 40],
          [1, 48],
          [2, 52],
          [1, 60],
          [1, 64],
          [1, 68],
          [2, 72],
          [1, 80],
        ];

        for (let index = 0; index < attributes.length; index++) {
          const [size, offset] = attributes[index]!;

          gl.enableVertexAttribArray(index);

          if (index === 2 || index === 6 || index === 8 || index === 10) {
            gl.vertexAttribIPointer(index, size!, gl.UNSIGNED_INT, stride, offset!);
          } else {
            gl.vertexAttribPointer(index, size!, gl.FLOAT, false, stride, offset!);
          }
        }

        const feedback = this.#require(gl.createTransformFeedback());

        this.#feedbacks.push(feedback);
        gl.bindTransformFeedback(gl.TRANSFORM_FEEDBACK, feedback);
        gl.bindBufferBase(gl.TRANSFORM_FEEDBACK_BUFFER, 0, buffer);
      }

      this.#frames = this.#require(gl.createTexture());
    } catch (error) {
      this.destroy();

      throw error;
    } finally {
      this._restore();
    }

    try {
      this.refreshFrames(frames, texture, textureFrame);
      this.setProgram(modules, reportsDeaths);
    } catch (error) {
      this.destroy();

      throw error;
    }
  }

  public get instanceBuffer(): WebGLBuffer {
    return this.#buffers[this.#current]!;
  }

  public get destroyed(): boolean {
    return this.#destroyed;
  }

  public setProgram(modules: readonly ParticleUpdateModule[], reportsDeaths = false): void {
    const gl = this.gl;
    const contributions = modules.map(module => {
      const contribution = module.glsl?.();

      if (!contribution) {
        throw new Error('Particle transform feedback requires GLSL contributions.');
      }

      return contribution;
    });
    const keys = new Map<string, string>();

    for (let i = 0; i < contributions.length; i++) {
      const key = contributions[i]!.key;
      const previous = keys.get(key);

      if (previous !== undefined) {
        throw new ParticleModuleKeyCollisionError(key, previous, modules[i]!.constructor.name);
      }

      keys.set(key, modules[i]!.constructor.name);
    }

    const textureCount = contributions.reduce((count, item) => count + (item.textures?.length ?? 0), 1);

    if (
      textureCount > gl.getParameter(gl.MAX_VERTEX_TEXTURE_IMAGE_UNITS) ||
      textureCount > gl.getParameter(gl.MAX_COMBINED_TEXTURE_IMAGE_UNITS)
    ) {
      throw new Error('Particle transform feedback exceeds the available vertex texture units.');
    }

    const program = this._compile(composeParticleGlSource(contributions));

    this._capture(textureCount);

    try {
      this._deleteProgram();
      this.#program = program;
      gl.useProgram(program);
      this.#dtUniform = gl.getUniformLocation(program, 'u_dt');
      this.#framesUniform = gl.getUniformLocation(program, 'u_frames');
      this.#frameCountUniform = gl.getUniformLocation(program, 'u_frameCount');
      this.#modules = contributions.map((contribution, index) => {
        const data = new DataView(new ArrayBuffer(Math.max(4, getWgslUniformByteSize(contribution.uniforms ?? []))));
        let offset = 0;
        const fields = (contribution.uniforms ?? []).map(field => {
          const layout = getWgslFieldLayout(field.type);

          offset = Math.ceil(offset / layout.align) * layout.align;
          const result = {
            location: gl.getUniformLocation(program, `u_${contribution.key}.${field.name}`),
            offset,
            type: field.type,
            values: new Float32Array(data.buffer, offset, layout.size / 4),
          };

          offset += layout.size;

          return result;
        });
        const module = modules[index]!;
        const textureData = module.textureData?.();

        for (const binding of contribution.textures ?? []) {
          const pixels = textureData?.get(binding.name);

          if (!pixels) {
            throw new Error(`Missing particle lookup texture: ${contribution.key}.${binding.name}`);
          }

          this._uploadLookup(contribution.key, binding, pixels);
        }

        return { module, contribution, data, fields };
      });

      if (reportsDeaths && !this.#backlog) {
        this.#backlog = this.#require(gl.createBuffer());
        gl.bindBuffer(gl.COPY_WRITE_BUFFER, this.#backlog);
        gl.bufferData(gl.COPY_WRITE_BUFFER, this.capacity * stride, gl.DYNAMIC_COPY);

        for (let i = 0; i < 3; i++) {
          const buffer = this.#require(gl.createBuffer());

          this.#staging.push({ buffer, data: new ArrayBuffer(this.capacity * stride), sync: null, count: 0 });
          gl.bindBuffer(gl.COPY_WRITE_BUFFER, buffer);
          gl.bufferData(gl.COPY_WRITE_BUFFER, this.capacity * stride, gl.STREAM_READ);
        }
      } else if (!reportsDeaths) {
        this._deleteDeaths();
      }
    } catch (error) {
      this._deleteProgram();

      throw error;
    } finally {
      this._restore();
    }
  }

  public refreshFrames(frames: readonly Rectangle[], texture: Texture, textureFrame: Rectangle): void {
    if (this.#destroyed) {
      return;
    }

    const gl = this.gl;
    const count = Math.max(1, frames.length);

    if (count > gl.getParameter(gl.MAX_TEXTURE_SIZE)) {
      throw new Error('Particle atlas exceeds the transform feedback frame lookup size.');
    }

    const data = new Float32Array(count * 4);

    for (let i = 0; i < count; i++) {
      const frame = frames[i] ?? textureFrame;

      data.set(
        [
          frame.left / texture.width,
          (texture.flipY ? frame.bottom : frame.top) / texture.height,
          frame.right / texture.width,
          (texture.flipY ? frame.top : frame.bottom) / texture.height,
        ],
        i * 4,
      );
    }

    this._capture(1);

    try {
      gl.activeTexture(gl.TEXTURE0);
      gl.bindTexture(gl.TEXTURE_2D, this.#frames);
      this._textureParameters();
      this._uploadPixels(gl.RGBA32F, count, gl.RGBA, gl.FLOAT, data);
      this.#frameCount = count;
    } finally {
      this._restore();
    }
  }

  public uploadDirty(system: ParticleSystem, slots: Iterable<number>): void {
    const gl = this.gl;
    const previous = gl.getParameter(gl.ARRAY_BUFFER_BINDING) as WebGLBuffer | null;

    gl.bindBuffer(gl.ARRAY_BUFFER, this.instanceBuffer);

    try {
      let first = -1;
      let last = -1;

      for (const slot of slots) {
        if (first < 0) {
          first = slot;
          last = slot;
        } else if (last - first + 1 < this.#uploadCapacity && (slot === last + 1 || slot === first - 1)) {
          first = Math.min(first, slot);
          last = Math.max(last, slot);
        } else {
          this._uploadRange(system._storage, first, last - first + 1);
          first = slot;
          last = slot;
        }
      }

      if (first >= 0) {
        this._uploadRange(system._storage, first, last - first + 1);
      }
    } finally {
      gl.bindBuffer(gl.ARRAY_BUFFER, previous);
    }
  }

  private _uploadRange(storage: ParticleStorage, first: number, count: number): void {
    const f = this.#scratchFloats;
    const u = this.#scratchUints;

    for (let i = 0; i < count; i++) {
      const slot = first + i;
      const offset = i * strideWords;

      f[offset] = storage.posX[slot]!;
      f[offset + 1] = storage.posY[slot]!;
      f[offset + 2] = storage.scaleX[slot]!;
      f[offset + 3] = storage.scaleY[slot]!;
      f[offset + 4] = storage.rotations[slot]!;
      u[offset + 5] = storage.color[slot]!;
      f[offset + 10] = storage.velX[slot]!;
      f[offset + 11] = storage.velY[slot]!;
      f[offset + 12] = storage.rotationSpeeds[slot]!;
      f[offset + 13] = storage.elapsed[slot]!;
      f[offset + 14] = storage.lifetime[slot]!;
      u[offset + 15] = storage.frame[slot]!;
      f[offset + 16] = 0;
      u[offset + 17] = slot;
      f[offset + 18] = storage.scaleX[slot]!;
      f[offset + 19] = storage.scaleY[slot]!;
      u[offset + 20] = storage.seed[slot]!;
    }

    this.gl.bufferSubData(this.gl.ARRAY_BUFFER, first * stride, f, 0, count * strideWords);
    this.#pendingUploadBytes += count * stride;
    this.#pendingUploadCount++;
  }

  public uploadExpiry(slot: number, report = true): void {
    this.#markerSlots.push(slot);

    if (report) {
      this.#expirySlots.push(slot);
    }
  }

  private _flushExpiries(): void {
    if (this.#markerSlots.length === 0) {
      return;
    }

    const gl = this.gl;

    gl.bindBuffer(gl.ARRAY_BUFFER, this.instanceBuffer);

    for (const slot of this.#markerSlots) {
      gl.bufferSubData(gl.ARRAY_BUFFER, slot * stride + 64, this.#expiry);
      this.lastUploadBytes += 4;
      this.lastUploadCount++;
    }

    this.#markerSlots.length = 0;
  }

  /** Advances simulation and returns whether a death batch was staged, including any earlier backlog. */
  public dispatch(dt: number, liveCount: number, _pendingDeathCount = 0): boolean {
    if (this.#destroyed || !this.#program || this.gl.isContextLost()) {
      return false;
    }

    const gl = this.gl;

    this.lastUploadBytes = this.#pendingUploadBytes;
    this.lastUploadCount = this.#pendingUploadCount;
    this.lastDispatchCount = 0;
    this.#pendingUploadBytes = 0;
    this.#pendingUploadCount = 0;
    this._capture(this.#textures.length + 1);

    try {
      this._flushExpiries();
      gl.useProgram(this.#program);
      gl.uniform1f(this.#dtUniform, dt);
      gl.uniform1ui(this.#frameCountUniform, this.#frameCount);
      gl.uniform1i(this.#framesUniform, 0);
      gl.activeTexture(gl.TEXTURE0);
      gl.bindTexture(gl.TEXTURE_2D, this.#frames);

      for (let i = 0; i < this.#textures.length; i++) {
        gl.activeTexture(gl.TEXTURE0 + i + 1);
        gl.bindTexture(gl.TEXTURE_2D, this.#textures[i]!);
        gl.uniform1i(this.#textureUniforms[i]!, i + 1);
      }

      for (const slot of this.#modules) {
        slot.module.writeUniforms?.(slot.data, 0, dt);

        for (const field of slot.fields) {
          if (field.type === 'f32') {
            gl.uniform1f(field.location, slot.data.getFloat32(field.offset, true));
          } else if (field.type === 'u32') {
            gl.uniform1ui(field.location, slot.data.getUint32(field.offset, true));
          } else if (field.type === 'i32') {
            gl.uniform1i(field.location, slot.data.getInt32(field.offset, true));
          } else if (field.type === 'vec2<f32>') {
            gl.uniform2fv(field.location, field.values);
          } else {
            gl.uniform4fv(field.location, field.values);
          }
        }
      }

      if (liveCount > 0) {
        const next = 1 - this.#current;

        gl.bindVertexArray(this.#vaos[this.#current]!);
        gl.bindTransformFeedback(gl.TRANSFORM_FEEDBACK, this.#feedbacks[next]!);
        gl.enable(gl.RASTERIZER_DISCARD);
        gl.beginTransformFeedback(gl.POINTS);
        gl.drawArrays(gl.POINTS, 0, liveCount);
        this.lastDispatchCount++;
        gl.endTransformFeedback();
        gl.bindTransformFeedback(gl.TRANSFORM_FEEDBACK, null);
        this.#current = next;
      }

      const staged = this._stageDeaths();

      this.#expirySlots.length = 0;

      return staged;
    } finally {
      this._restore();
    }
  }

  public readDeaths(consume: (records: readonly ParticleDeathRecord[]) => void): Promise<void> {
    const slot = this.#staged.shift();

    if (!slot) {
      return this.#delivery;
    }

    const sync = slot.sync;

    const deliver = async (): Promise<void> => {
      if (!sync) {
        return;
      }

      try {
        while (!this.#destroyed && slot.sync === sync) {
          const status = this.gl.clientWaitSync(sync, 0, 0);

          if (status === this.gl.WAIT_FAILED) {
            return;
          }

          if (status !== this.gl.TIMEOUT_EXPIRED) {
            break;
          }

          await new Promise<void>(resolve => {
            setTimeout(resolve, 0);
          });
        }

        if (this.#destroyed || slot.sync !== sync) {
          return;
        }

        const gl = this.gl;
        const previous = gl.getParameter(gl.COPY_READ_BUFFER_BINDING) as WebGLBuffer | null;
        const view = new Float32Array(slot.data, 0, slot.count * strideWords);
        const uints = new Uint32Array(slot.data);

        gl.bindBuffer(gl.COPY_READ_BUFFER, slot.buffer);

        try {
          gl.getBufferSubData(gl.COPY_READ_BUFFER, 0, view);
        } finally {
          gl.bindBuffer(gl.COPY_READ_BUFFER, previous);
        }

        const records: ParticleDeathRecord[] = [];

        for (let i = 0; i < slot.count; i++) {
          const o = i * strideWords;

          records.push({
            x: view[o]!,
            y: view[o + 1]!,
            velocityX: view[o + 10]!,
            velocityY: view[o + 11]!,
            rotation: view[o + 4]!,
            scaleX: view[o + 18]!,
            scaleY: view[o + 19]!,
            elapsed: view[o + 13]!,
            color: uints[o + 5]!,
            slot: uints[o + 17]!,
          });
        }

        consume(records);
      } finally {
        if (slot.sync === sync) {
          this.gl.deleteSync(sync);
          slot.sync = null;
          slot.count = 0;
        }
      }
    };

    const result = this.#delivery.then(deliver, deliver);

    this.#delivery = result.catch(() => {
      // A failed consumer must not prevent subsequent batches from releasing their resources.
    });

    return result;
  }

  public destroy(): void {
    if (this.#destroyed) {
      return;
    }

    this.#destroyed = true;
    this._deleteProgram();
    this._deleteDeaths();

    for (const vao of this.#vaos) {
      this.gl.deleteVertexArray(vao);
    }

    for (const feedback of this.#feedbacks) {
      this.gl.deleteTransformFeedback(feedback);
    }

    for (const buffer of this.#buffers) {
      this.gl.deleteBuffer(buffer);
    }

    this.gl.deleteTexture(this.#frames);
    this.onDestroy?.();
    this.onDestroy = null;
  }

  public discardDeaths(): void {
    this.#backlogCount = 0;
    this.#expirySlots.length = 0;
    this.#markerSlots.length = 0;

    for (const slot of this.#staged) {
      this.gl.deleteSync(slot.sync);
      slot.sync = null;
      slot.count = 0;
    }

    this.#staged.length = 0;
  }

  private _stageDeaths(): boolean {
    if (!this.#backlog) {
      return false;
    }

    const gl = this.gl;

    gl.bindBuffer(gl.COPY_READ_BUFFER, this.instanceBuffer);
    gl.bindBuffer(gl.COPY_WRITE_BUFFER, this.#backlog);

    // Slot reuse must not overwrite deaths waiting for a free asynchronous staging buffer.
    for (const slot of this.#expirySlots) {
      if (this.#backlogCount >= this.capacity) {
        break;
      }

      gl.copyBufferSubData(gl.COPY_READ_BUFFER, gl.COPY_WRITE_BUFFER, slot * stride, this.#backlogCount++ * stride, stride);
    }

    if (!this.#backlogCount) {
      return false;
    }

    let staging: StagingSlot | undefined;

    for (const slot of this.#staging) {
      if (slot.sync === null) {
        staging = slot;
        break;
      }
    }

    if (!staging) {
      return false;
    }

    gl.bindBuffer(gl.COPY_READ_BUFFER, this.#backlog);
    gl.bindBuffer(gl.COPY_WRITE_BUFFER, staging.buffer);
    gl.copyBufferSubData(gl.COPY_READ_BUFFER, gl.COPY_WRITE_BUFFER, 0, 0, this.#backlogCount * stride);
    staging.sync = this.#require(gl.fenceSync(gl.SYNC_GPU_COMMANDS_COMPLETE, 0));
    staging.count = this.#backlogCount;
    this.#backlogCount = 0;
    this.#staged.push(staging);
    gl.flush();

    return true;
  }

  private _compile(source: string): WebGLProgram {
    const gl = this.gl;
    const program = this.#require(gl.createProgram());
    const shaders: WebGLShader[] = [];

    try {
      for (const [type, text] of [
        [gl.VERTEX_SHADER, source],
        [gl.FRAGMENT_SHADER, fragmentSource],
      ] as const) {
        const shader = this.#require(gl.createShader(type));

        shaders.push(shader);
        gl.shaderSource(shader, text);
        gl.compileShader(shader);

        if (gl.getShaderParameter(shader, gl.COMPILE_STATUS) !== true) {
          throw new Error(`Particle transform feedback shader: ${gl.getShaderInfoLog(shader) ?? 'unknown error'}`);
        }

        gl.attachShader(program, shader);
      }

      gl.transformFeedbackVaryings(program, varyingNames, gl.INTERLEAVED_ATTRIBS);
      gl.linkProgram(program);

      if (gl.getProgramParameter(program, gl.LINK_STATUS) !== true) {
        throw new Error(`Particle transform feedback program: ${gl.getProgramInfoLog(program) ?? 'unknown error'}`);
      }

      return program;
    } catch (error) {
      gl.deleteProgram(program);

      throw error;
    } finally {
      for (const shader of shaders) {
        gl.deleteShader(shader);
      }
    }
  }

  private _deleteProgram(): void {
    this.gl.deleteProgram(this.#program);
    this.#program = null;

    for (const texture of this.#textures) {
      this.gl.deleteTexture(texture);
    }

    this.#textures.length = 0;
    this.#textureUniforms.length = 0;
  }

  private _deleteDeaths(): void {
    this.gl.deleteBuffer(this.#backlog);
    this.#backlog = null;
    this.#backlogCount = 0;

    for (const slot of this.#staging) {
      this.gl.deleteSync(slot.sync);
      this.gl.deleteBuffer(slot.buffer);
      slot.sync = null;
    }

    this.#staging.length = 0;
    this.#staged.length = 0;
  }

  private _uploadLookup(key: string, binding: ParticleTextureBinding, pixels: Float32Array<ArrayBuffer> | Uint8Array<ArrayBuffer>): void {
    const gl = this.gl;
    const scalar = binding.format === 'r32float';
    const floating = binding.format !== 'rgba8unorm';
    const width = binding.width ?? lookupSize;
    const height = binding.height ?? 1;
    const maxSize = gl.getParameter(gl.MAX_TEXTURE_SIZE) as number;

    if (
      !Number.isSafeInteger(width) ||
      !Number.isSafeInteger(height) ||
      width < 1 ||
      height < 1 ||
      width > maxSize ||
      height > maxSize ||
      pixels.length !== width * height * (scalar ? 1 : 4) ||
      (floating ? !(pixels instanceof Float32Array) : !(pixels instanceof Uint8Array))
    ) {
      throw new RangeError(`Invalid particle lookup texture: ${key}.${binding.name}`);
    }

    const lookup = this.#require(gl.createTexture());

    this.#textures.push(lookup);
    this.#textureUniforms.push(gl.getUniformLocation(this.#program!, `u_${key}_${binding.name}`));
    gl.activeTexture(gl.TEXTURE0 + this.#textures.length);
    gl.bindTexture(gl.TEXTURE_2D, lookup);
    this._textureParameters();
    let internalFormat: number = gl.RGBA8;

    if (floating) {
      internalFormat = scalar ? gl.R32F : gl.RGBA32F;
    }

    this._uploadPixels(internalFormat, width, scalar ? gl.RED : gl.RGBA, floating ? gl.FLOAT : gl.UNSIGNED_BYTE, pixels, height);
  }

  private _textureParameters(): void {
    const gl = this.gl;

    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
  }

  private _uploadPixels(
    internalFormat: number,
    width: number,
    format: number,
    type: number,
    data: Float32Array<ArrayBuffer> | Uint8Array<ArrayBuffer>,
    height = 1,
  ): void {
    const gl = this.gl;
    const unpack = gl.getParameter(gl.PIXEL_UNPACK_BUFFER_BINDING) as WebGLBuffer | null;
    const parameters = [
      gl.UNPACK_ALIGNMENT,
      gl.UNPACK_ROW_LENGTH,
      gl.UNPACK_SKIP_PIXELS,
      gl.UNPACK_SKIP_ROWS,
      gl.UNPACK_FLIP_Y_WEBGL,
      gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL,
    ];
    const previous = parameters.map(parameter => Number(gl.getParameter(parameter)));

    gl.bindBuffer(gl.PIXEL_UNPACK_BUFFER, null);

    try {
      for (let i = 0; i < parameters.length; i++) {
        gl.pixelStorei(parameters[i]!, i === 0 ? 1 : 0);
      }

      gl.texImage2D(gl.TEXTURE_2D, 0, internalFormat, width, height, 0, format, type, data);
    } finally {
      for (let i = 0; i < parameters.length; i++) {
        gl.pixelStorei(parameters[i]!, previous[i]!);
      }

      gl.bindBuffer(gl.PIXEL_UNPACK_BUFFER, unpack);
    }
  }

  #require<T>(resource: T | null): T {
    if (resource === null) {
      throw new Error('Particle transform feedback resource allocation failed.');
    }

    return resource;
  }

  private _capture(textureUnits = 0): void {
    const gl = this.gl;

    this.#oldProgram = gl.getParameter(gl.CURRENT_PROGRAM) as WebGLProgram | null;
    this.#oldVao = gl.getParameter(gl.VERTEX_ARRAY_BINDING) as WebGLVertexArrayObject | null;
    this.#oldBuffer = gl.getParameter(gl.ARRAY_BUFFER_BINDING) as WebGLBuffer | null;
    this.#oldRead = gl.getParameter(gl.COPY_READ_BUFFER_BINDING) as WebGLBuffer | null;
    this.#oldWrite = gl.getParameter(gl.COPY_WRITE_BUFFER_BINDING) as WebGLBuffer | null;
    this.#oldFeedback = gl.getParameter(gl.TRANSFORM_FEEDBACK_BINDING) as WebGLTransformFeedback | null;
    this.#oldFeedbackBuffer = gl.getParameter(gl.TRANSFORM_FEEDBACK_BUFFER_BINDING) as WebGLBuffer | null;
    this.#oldDiscard = gl.isEnabled(gl.RASTERIZER_DISCARD);
    this.#oldActiveTexture = gl.getParameter(gl.ACTIVE_TEXTURE) as number;
    this.#oldTextures.length = textureUnits;
    this.#oldSamplers.length = textureUnits;

    for (let i = 0; i < textureUnits; i++) {
      gl.activeTexture(gl.TEXTURE0 + i);
      this.#oldTextures[i] = gl.getParameter(gl.TEXTURE_BINDING_2D) as WebGLTexture | null;
      this.#oldSamplers[i] = gl.getParameter(gl.SAMPLER_BINDING) as WebGLSampler | null;
      gl.bindSampler(i, null);
    }
  }

  private _restore(): void {
    const gl = this.gl;

    gl.useProgram(this.#oldProgram);
    gl.bindVertexArray(this.#oldVao);
    gl.bindBuffer(gl.ARRAY_BUFFER, this.#oldBuffer);
    gl.bindBuffer(gl.COPY_READ_BUFFER, this.#oldRead);
    gl.bindBuffer(gl.COPY_WRITE_BUFFER, this.#oldWrite);
    gl.bindTransformFeedback(gl.TRANSFORM_FEEDBACK, this.#oldFeedback);
    gl.bindBuffer(gl.TRANSFORM_FEEDBACK_BUFFER, this.#oldFeedbackBuffer);

    if (this.#oldDiscard) {
      gl.enable(gl.RASTERIZER_DISCARD);
    } else {
      gl.disable(gl.RASTERIZER_DISCARD);
    }

    for (let i = 0; i < this.#oldTextures.length; i++) {
      gl.activeTexture(gl.TEXTURE0 + i);
      gl.bindTexture(gl.TEXTURE_2D, this.#oldTextures[i]!);
      gl.bindSampler(i, this.#oldSamplers[i]!);
    }

    gl.activeTexture(this.#oldActiveTexture);
  }
}
