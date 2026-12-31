/// <reference types="@webgpu/types" />

import { Color } from '#core/Color';
import type { Matrix } from '#math/Matrix';
import type { RenderBackend } from '#rendering/RenderBackend';
import { StencilAttachmentMode } from '#rendering/pass/RenderPassDescriptor';
import type { WebGpuBackend } from '#rendering/webgpu/WebGpuBackend';
import { ShaderFilter } from '#rendering/filters/ShaderFilter';
import { RenderBackendType } from '#rendering/RenderBackendType';
import type { ParticleSystem } from '#vfx/particles/ParticleSystem';

import copyFragment from '#vfx/shaders/vfx-field-copy.frag';
import copyWgsl from '#vfx/shaders/vfx-field-copy.wgsl';
import contributionWgsl from '#vfx/shaders/vfx-particle-field.wgsl';

import { isVfxBackendAvailable } from './backendAvailability';
import type { GpuField, GpuFieldBounds } from './GpuField';

/** Fixed world-space deposition kernel and channel rates for one borrowed population. */
export interface ParticleFieldContributionOptions {
  /** Compact radial kernel radius in domain units. Defaults to `12`. */
  readonly radius?: number;
  /** Peak RGBA channel increments per second per particle. Defaults to `[1, 0, 0, 0]`. */
  readonly rates?: readonly [number, number, number, number];
  /**
   * `true` (default) adds each step to the previous publication. `false` publishes a snapshot of
   * the current particles instead: the field is cleared and each kernel peaks at `rates`, not
   * `rates * delta`. Snapshots suit per-frame consumers such as a {@link DistortionField} map.
   */
  readonly accumulate?: boolean;
  /**
   * `'scalar'` (default) deposits `rates` into a centered scalar field. `'velocity'` deposits each
   * particle's velocity, scaled by `rates[0]`, into a velocity field such as `FluidField.velocity`;
   * a staggered field receives each component on its own face. Requires a program that exports motion.
   */
  readonly mode?: 'scalar' | 'velocity';
  /**
   * Deposit only particles of this program stage. A short-lived stage spawned by an event rule turns
   * events such as deaths or collisions into field splats. Requires a program that exports motion.
   */
  readonly stage?: number;
}

/**
 * Rasterizes one device-owned particle population directly into a centered numeric field.
 *
 * Call once per simulation step, after particle simulation and before the next field consumer.
 * The old publication is copied to the distinct write surface (or, for a snapshot, the surface is
 * cleared), then an indexed indirect draw deposits bounded radial kernels. Only after both passes
 * does the new surface become visible.
 * No population count, particle position or field value is read back to the CPU.
 *
 * A fluid feedback step can run fluid -> particles -> deposit -> next fluid step. This explicit
 * one-step delay avoids same-pass read/write aliasing and makes camera count irrelevant. The
 * field and population remain externally owned. Device loss replaces only this object's GPU
 * resources; each call resolves the current borrowed population and field publication anew.
 *
 * This strategy requires WebGPU and ParticleSystem.gpuProgram. Host-authored and WebGL2
 * populations keep their existing execution contracts and are rejected rather than read back.
 */
export class ParticleFieldContribution {
  public readonly particles: ParticleSystem;
  public readonly field: GpuField;
  public readonly accumulate: boolean;
  public readonly mode: 'scalar' | 'velocity';
  public readonly stage: number | undefined;

  private readonly _copy: ShaderFilter;
  private readonly _uniforms = new Float32Array(20);
  private _device: GPUDevice | null = null;
  private _pipeline: GPURenderPipeline | null = null;
  private _uniformBuffer: GPUBuffer | null = null;
  private _indices: GPUBuffer | null = null;
  private _groups = new WeakMap<GPUBuffer, GPUBindGroup>();
  private _radius = 12;
  private _rates: readonly [number, number, number, number] = Object.freeze([1, 0, 0, 0]);
  private _destroyed = false;

  public constructor(particles: ParticleSystem, field: GpuField, options: ParticleFieldContributionOptions = {}) {
    const mode = options.mode ?? 'scalar';

    if (mode === 'velocity' ? field.units !== 'domain-per-second' : field.layout !== 'center' || field.units !== 'scalar') {
      throw new TypeError('ParticleFieldContribution requires a centered scalar GpuField, or a velocity field in velocity mode.');
    }

    if (options.stage !== undefined && (!Number.isInteger(options.stage) || options.stage < 0 || options.stage > 31)) {
      throw new RangeError('ParticleFieldContribution stage must be an integer program stage index.');
    }

    this.mode = mode;
    this.stage = options.stage;

    this.particles = particles;
    this.field = field;
    this.radius = options.radius ?? 12;
    this.rates = options.rates ?? [1, 0, 0, 0];
    this.accumulate = options.accumulate ?? true;
    this._copy = new ShaderFilter({ glsl: { fragment: copyFragment }, wgsl: copyWgsl });
  }

  public get radius(): number {
    return this._radius;
  }

  public set radius(value: number) {
    if (!Number.isFinite(value) || value < 0.0001 || value > 1e6) {
      throw new RangeError('ParticleFieldContribution radius must be finite in 0.0001..1000000.');
    }

    this._radius = value;
  }

  public get rates(): readonly [number, number, number, number] {
    return this._rates;
  }

  public set rates(value: readonly [number, number, number, number]) {
    const rates: readonly number[] = value;

    if (rates.length !== 4 || rates.some(rate => !Number.isFinite(rate) || Math.abs(rate) > 4096)) {
      throw new RangeError('ParticleFieldContribution rates require four finite values in -4096..4096.');
    }

    this._rates = Object.freeze([value[0], value[1], value[2], value[3]]);
  }

  /** Logical owned buffer bytes. Does not count shader caches or either borrowed resource. */
  public get memoryBytes(): number {
    return this._uniformBuffer === null ? 0 : 96;
  }

  /**
   * Publish one deposition step. Delta zero is a true no-op; delta must be in `[0, 1]` seconds.
   * The existing field is clamped to +/-16000 and aggregate peak increments to +/-4096 per step
   * using the actual device count. That bound keeps dense overlap finite in RGBA16F. It is an
   * explicit visual saturation policy, not a mass-conserving fluid source or gameplay collision.
   * Returns false during recovery, after the source is destroyed, or before its first GPU step.
   */
  public deposit(backend: RenderBackend, delta: number): boolean {
    if (this._destroyed) {
      throw new Error('ParticleFieldContribution has been destroyed.');
    }

    if (!Number.isFinite(delta) || delta < 0 || delta > 1) {
      throw new RangeError('ParticleFieldContribution delta must be finite in 0..1 seconds.');
    }

    if (backend.backendType !== RenderBackendType.WebGpu) {
      throw new Error('ParticleFieldContribution requires the native WebGPU particle population strategy.');
    }

    if (delta === 0 || this.particles.destroyed || !isVfxBackendAvailable(backend)) {
      return false;
    }

    const gpu = backend as WebGpuBackend;
    const population = this._population(gpu);

    if (population === null) {
      return false;
    }

    const motion = this.mode === 'velocity' || this.stage !== undefined;

    population.publish();

    const transform = this.particles.getParticleTransform();
    const bounds = this.field.bounds;
    const relativeX = transform.x - bounds.x;
    const relativeY = transform.y - bounds.y;

    validateMapping(bounds, transform, relativeX, relativeY);
    this.field.prepare(gpu);
    this._prepare(gpu.device, population.instanceStrideBytes);
    const pipeline = this._pipeline;
    const uniformBuffer = this._uniformBuffer;
    const indices = this._indices;

    if (pipeline === null || uniformBuffer === null || indices === null) {
      throw new Error('ParticleFieldContribution GPU resources were not prepared.');
    }

    const uniforms = this._writeUniforms(transform, relativeX, relativeY, delta, population.instanceIndirectOffset / 4 + 1);

    // End and submit any prior draw before rewriting this reusable uniform buffer.
    gpu.flushPending();
    gpu.device.queue.writeBuffer(uniformBuffer, 0, uniforms);
    const target = this.field.writeTexture;

    if (this.accumulate) {
      this._copy.apply(gpu, this.field.texture, target);
    }

    let bindGroup = this._groups.get(population.indirectBuffer);

    if (bindGroup === undefined) {
      bindGroup = gpu.device.createBindGroup({
        layout: pipeline.getBindGroupLayout(0),
        entries: [
          { binding: 0, resource: { buffer: uniformBuffer } },
          // Read-only storage and INDIRECT are compatible usages; no shader writes this arena.
          { binding: 1, resource: { buffer: population.indirectBuffer } },
        ],
      });
      this._groups.set(population.indirectBuffer, bindGroup);
    }

    const drawGroup = bindGroup;

    gpu.passCoordinator.withChildPass(
      this.accumulate
        ? { target, view: target.view, load: 'load', clearColor: null, stencil: StencilAttachmentMode.None }
        : { target, view: target.view, load: 'clear', clearColor: Color.transparentBlack, stencil: StencilAttachmentMode.None },
      () => {
        const pass = gpu.passCoordinator.acquirePass().pass;

        pass.setPipeline(pipeline);
        pass.setBindGroup(0, drawGroup);
        pass.setVertexBuffer(0, population.instanceBuffer);
        // Without exported motion the second stream is unused but still bound.
        pass.setVertexBuffer(1, population.instanceBuffer, motion ? population.motionOffsetBytes : 0);
        pass.setIndexBuffer(indices, 'uint16');
        pass.drawIndexedIndirect(population.indirectBuffer, population.instanceIndirectOffset);
        gpu.passCoordinator.markPassDraws();
        gpu.stats.batches++;
        gpu.stats.drawCalls++;
      },
    );
    gpu.passCoordinator.endPass();
    this.field.swap();

    return true;
  }

  private _population(gpu: WebGpuBackend): NonNullable<ParticleSystem['gpuPopulation']> | null {
    const population = this.particles.gpuPopulation;

    if (population === null) {
      if (this.particles.populationOwnership !== 'device') {
        throw new Error('ParticleFieldContribution requires ParticleSystem.gpuProgram.');
      }

      return null;
    }

    if (population.device !== gpu.device) {
      throw new Error('Particles and their contribution field must use the same WebGPU device.');
    }

    if ((this.mode === 'velocity' || this.stage !== undefined) && !population.program.exportMotion) {
      throw new Error('Velocity and stage-filtered deposits require GpuParticleProgram exportMotion.');
    }

    return population;
  }

  private _writeUniforms(transform: Matrix, relativeX: number, relativeY: number, delta: number, countIndex: number): Float32Array {
    const uniforms = this._uniforms;
    const bounds = this.field.bounds;
    const staggered = this.field.layout === 'staggered';

    uniforms.set([bounds.width, bounds.height, this._radius, this.accumulate ? delta : 1], 0);
    uniforms.set([transform.a, transform.c, transform.b, transform.d, relativeX, relativeY, countIndex, 0], 4);
    uniforms.set(this._rates, 12);
    uniforms[16] = staggered ? (0.5 * bounds.width) / this.field.width / this._radius : 0;
    uniforms[17] = staggered ? (0.5 * bounds.height) / this.field.height / this._radius : 0;
    uniforms[18] = this.mode === 'velocity' ? 1 : 0;
    uniforms[19] = this.stage ?? -1;

    return uniforms;
  }

  /** Release only the owned copy filter and GPU buffers. */
  public destroy(): void {
    if (this._destroyed) {
      return;
    }

    this._destroyed = true;
    this._release();
    this._copy.destroy();
  }

  private _prepare(device: GPUDevice, stride: number): void {
    if (device === this._device) {
      return;
    }

    this._release();
    this._device = device;
    this._uniformBuffer = device.createBuffer({
      label: 'particle-field:uniforms',
      size: 80,
      usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
    });
    this._indices = device.createBuffer({
      label: 'particle-field:indices',
      size: 16,
      usage: GPUBufferUsage.INDEX | GPUBufferUsage.COPY_DST,
    });
    device.queue.writeBuffer(this._indices, 0, new Uint16Array([0, 1, 2, 0, 2, 3, 0, 0]));
    const module = device.createShaderModule({ label: 'particle-field', code: contributionWgsl });

    this._pipeline = device.createRenderPipeline({
      label: 'particle-field',
      layout: 'auto',
      vertex: {
        module,
        entryPoint: 'vertexMain',
        buffers: [
          { arrayStride: stride, stepMode: 'instance', attributes: [{ shaderLocation: 0, offset: 0, format: 'float32x2' }] },
          {
            arrayStride: 16,
            stepMode: 'instance',
            attributes: [
              { shaderLocation: 1, offset: 0, format: 'float32x2' },
              { shaderLocation: 2, offset: 8, format: 'uint32' },
            ],
          },
        ],
      },
      fragment: {
        module,
        entryPoint: 'fragmentMain',
        targets: [
          {
            format: 'rgba16float',
            blend: {
              color: { srcFactor: 'one', dstFactor: 'one', operation: 'add' },
              alpha: { srcFactor: 'one', dstFactor: 'one', operation: 'add' },
            },
          },
        ],
      },
      primitive: { topology: 'triangle-list' },
    });
  }

  private _release(): void {
    this._uniformBuffer?.destroy();
    this._indices?.destroy();
    this._uniformBuffer = null;
    this._indices = null;
    this._pipeline = null;
    this._device = null;
    this._groups = new WeakMap();
  }
}

const bounded = (value: number, limit: number): boolean => Number.isFinite(value) && Math.abs(value) <= limit;

const validateMapping = (bounds: GpuFieldBounds, transform: Matrix, relativeX: number, relativeY: number): void => {
  // The device population already bounds positions to 1e15. These limits leave a wide
  // float32 arithmetic margin for its affine products, even outside the deposition domain.
  if (
    Math.fround(bounds.width) < 2 ** -126 ||
    Math.fround(bounds.height) < 2 ** -126 ||
    !bounded(transform.a, 1e15) ||
    !bounded(transform.b, 1e15) ||
    !bounded(transform.c, 1e15) ||
    !bounded(transform.d, 1e15) ||
    !bounded(relativeX, 1e30) ||
    !bounded(relativeY, 1e30)
  ) {
    throw new RangeError(
      'ParticleFieldContribution requires normal float32 extents, affine terms within +/-1e15 and relative translations within +/-1e30.',
    );
  }
};
