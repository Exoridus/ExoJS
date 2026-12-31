/// <reference types="@webgpu/types" />

import { Color } from '#core/Color';
import type { RenderBackend } from '#rendering/RenderBackend';
import { StencilAttachmentMode } from '#rendering/pass/RenderPassDescriptor';
import type { WebGpuBackend } from '#rendering/webgpu/WebGpuBackend';
import { RenderBackendType } from '#rendering/RenderBackendType';
import type { GpuParticleFieldBindings } from '#vfx/particles/GpuParticleFieldBindings';
import type { ParticleSystem } from '#vfx/particles/ParticleSystem';

import exchangeWgsl from '#vfx/shaders/vfx-fluid-exchange.wgsl';

import { isVfxBackendAvailable } from './backendAvailability';
import type { FluidField } from './FluidField';

/** Exchange parameters of a {@link FluidParticleCoupling}. */
export interface FluidParticleCouplingOptions {
  /** Mass of one particle, in the same unit as `fluidDensity` times a cell area. Positive. */
  readonly mass: number;
  /** Relative-velocity decay rate in inverse seconds, at most 1e6. The update is exponential. */
  readonly dragRate: number;
  /** Fluid mass per unit area. Defaults to 1. */
  readonly fluidDensity?: number;
  /** Program stages that exchange. Defaults to every stage. */
  readonly stages?: readonly number[];
  /** Declared f32 particle attributes holding a finite carried amount of density or heat. */
  readonly carriedDensity?: string;
  readonly carriedTemperature?: string;
  /** Release rates of the carried amounts in inverse seconds. Default 1. */
  readonly densityRelease?: number;
  readonly temperatureRelease?: number;
}

/**
 * Conservative two-way coupling between a device particle population and a {@link FluidField}.
 *
 * Per step the order is fixed: `fluid.execute`, then `particles.update`, then {@link apply}.
 * The particle step reads the published fluid velocity once and, from those same inputs, records
 * the fluid's face and cell increments as fixed-point integers; the particle's velocity and carried
 * amounts change by exactly those integers. {@link apply} then adds them to the fluid and publishes it.
 * Nothing is read back and no per-particle CPU work happens.
 *
 * Per axis a particle exchanges only with the faces of its bilinear stencil whose two cells are fluid
 * (solids and domain walls excluded), renormalized over them; the fluid loses what the particle gains
 * through the adjoint of that stencil, scaled by `1 / (fluidDensity * cellArea)`. With no open face the
 * particle is not coupled this step. The relative velocity decays as `exp(-dragRate * dt)` for an isolated
 * particle at any step size or resolution; many particles per cell can overshoot unless their total mass
 * stays below the cell's fluid mass.
 *
 * Conserved, in exact arithmetic of the fixed-point increments: `mass * velocity` summed over the particles
 * plus `fluidDensity * cellArea` times the face velocities summed per axis, and each carried amount plus the
 * matching fluid concentration times cell area. Projection, solids, dissipation, buoyancy and the scalar
 * clamp of the fluid step are sources and sinks of their own and change those totals. Fluid textures are
 * RGBA16F, so published totals match to half-float rounding.
 *
 * Requires the WebGPU particle population strategy. The field and population stay externally owned;
 * this object owns only its accumulator and pipelines.
 */
export class FluidParticleCoupling {
  public readonly particles: ParticleSystem;
  public readonly fluid: FluidField;

  private readonly _rest: Omit<FluidParticleCouplingOptions, 'stages'>;
  private readonly _stages: number;
  private _base: GpuParticleFieldBindings = {};
  private _device: GPUDevice | null = null;
  private _backend: WebGpuBackend | null = null;
  private _detachFields: (() => void) | null = null;
  private _accumulator: GPUBuffer | null = null;
  private _applyVelocity: GPURenderPipeline | null = null;
  private _applyScalars: GPURenderPipeline | null = null;
  private _groups = new WeakMap<GPUTextureView, GPUBindGroup>();
  private _scalarGroups = new WeakMap<GPUTextureView, GPUBindGroup>();
  private _destroyed = false;

  public constructor(particles: ParticleSystem, fluid: FluidField, options: FluidParticleCouplingOptions) {
    const { stages: selected, ...rest } = options;
    let stages = selected === undefined ? 0xffffffff : 0;

    for (const stage of selected ?? []) {
      if (!Number.isInteger(stage) || stage < 0 || stage > 31) {
        throw new RangeError('FluidParticleCoupling stages must be indices 0-31.');
      }

      stages |= 1 << stage;
    }

    this.particles = particles;
    this.fluid = fluid;
    this._rest = rest;
    this._stages = stages >>> 0;
  }

  /** Logical owned buffer bytes: four int32 planes per fluid texel. */
  public get memoryBytes(): number {
    return this._accumulator === null ? 0 : this.fluid.width * this.fluid.height * 16;
  }

  /** The int32 exchange accumulator, valid between a particle step and {@link apply}. @internal */
  public get accumulator(): GPUBuffer | null {
    return this._accumulator;
  }

  /**
   * Allocate the accumulator for the current fluid resolution and bind the fluid to the population,
   * merging `base` (for example collision or scalar sampling) into its field bindings. Call before the
   * first particle update and again after resizing the fluid; {@link apply} calls it when needed.
   */
  public attach(backend: RenderBackend, base: GpuParticleFieldBindings = this._base): void {
    this._assertLive();

    if (backend.backendType !== RenderBackendType.WebGpu) {
      throw new Error('FluidParticleCoupling requires WebGPU.');
    }

    const gpu = backend as WebGpuBackend;
    const bytes = this.fluid.width * this.fluid.height * 16;

    if (this._device !== gpu.device) {
      this._release();
      this._device = gpu.device;
    }

    this._backend = gpu;

    if (this._accumulator?.size !== bytes) {
      this._destroyAccumulator();
      this._accumulator = gpu.device.createBuffer({
        label: 'fluid-particle-coupling:accumulator',
        size: bytes,
        usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_SRC | GPUBufferUsage.COPY_DST,
      });
      this._groups = new WeakMap();
    }

    const current = (): GPUBuffer => this._buffer();

    this._base = base;
    this._detachFields = this.particles._borrowGpuFields(
      {
        ...base,
        velocity: this.fluid.velocity,
        exchange: {
          // Resolved on every particle step, so a resized fluid never sees a destroyed buffer.
          get accumulator() {
            return current();
          },
          solids: this.fluid.obstacleField,
          stages: this._stages,
          ...this._rest,
        },
      },
      base,
    );
  }

  /**
   * Add everything the last particle steps exchanged to the fluid velocity, density and temperature,
   * publish both fields and clear the accumulator. Call after every `particles.update`; two updates
   * before one apply both read the same fluid state and their increments add. Returns false when the
   * backend is recovering or the coupling is destroyed.
   */
  public apply(backend: RenderBackend): boolean {
    if (this._destroyed || this.particles.destroyed || this.fluid.destroyed || !isVfxBackendAvailable(backend)) {
      return false;
    }

    if (backend.backendType !== RenderBackendType.WebGpu) {
      throw new Error('FluidParticleCoupling requires WebGPU.');
    }

    const gpu = backend as WebGpuBackend;

    if (this._device !== gpu.device || this._accumulator?.size !== this.fluid.width * this.fluid.height * 16) {
      this.attach(gpu);
    }

    this.fluid.velocity.prepare(gpu);
    this.fluid.scalars.prepare(gpu);
    this.particles.gpuPopulation?.publish();
    const [velocity, scalars] = this._pipelines(gpu.device);

    gpu.flushPending();
    this._pass(gpu, velocity, this._groups, this.fluid.velocity);
    this._pass(gpu, scalars, this._scalarGroups, this.fluid.scalars);

    return true;
  }

  public destroy(): void {
    if (!this._destroyed) {
      this._destroyed = true;
      this._detachFields?.();
      this._detachFields = null;
      this._release();
    }
  }

  private _pass(
    gpu: WebGpuBackend,
    pipeline: GPURenderPipeline,
    groups: WeakMap<GPUTextureView, GPUBindGroup>,
    field: FluidField['velocity'],
  ): void {
    const source = gpu.getTextureBinding(field.texture).view;
    const accumulator = this._buffer();
    let group = groups.get(source);

    if (group === undefined) {
      group = gpu.device.createBindGroup({
        layout: pipeline.getBindGroupLayout(0),
        entries: [
          { binding: 0, resource: source },
          { binding: 1, resource: { buffer: accumulator } },
        ],
      });
      groups.set(source, group);
    }

    const target = field.writeTexture;

    gpu.passCoordinator.withChildPass(
      { target, view: target.view, load: 'clear', clearColor: Color.transparentBlack, stencil: StencilAttachmentMode.None },
      () => {
        const pass = gpu.passCoordinator.acquirePass().pass;

        pass.setPipeline(pipeline);
        pass.setBindGroup(0, group);
        pass.draw(3);
        gpu.passCoordinator.markPassDraws();
        gpu.stats.batches++;
        gpu.stats.drawCalls++;
      },
    );
    gpu.passCoordinator.endPass();
    field.swap();
  }

  private _pipelines(device: GPUDevice): [GPURenderPipeline, GPURenderPipeline] {
    if (this._applyVelocity !== null && this._applyScalars !== null) {
      return [this._applyVelocity, this._applyScalars];
    }

    const module = device.createShaderModule({ label: 'fluid-exchange', code: exchangeWgsl });
    const create = (entryPoint: string): GPURenderPipeline =>
      device.createRenderPipeline({
        label: `fluid-exchange:${entryPoint}`,
        layout: 'auto',
        vertex: { module, entryPoint: 'vertexMain' },
        fragment: { module, entryPoint, targets: [{ format: 'rgba16float' }] },
        primitive: { topology: 'triangle-list' },
      });

    this._applyVelocity = create('applyVelocity');
    this._applyScalars = create('applyScalars');

    return [this._applyVelocity, this._applyScalars];
  }

  private _buffer(): GPUBuffer {
    if (this._accumulator === null) {
      throw new Error('FluidParticleCoupling is not attached.');
    }

    return this._accumulator;
  }

  private _destroyAccumulator(): void {
    if (this._accumulator === null) {
      return;
    }

    // Both the particle step and the fluid publication can have recorded work using this buffer.
    this.particles.gpuPopulation?.publish();
    this._backend?.flushPending();
    this._accumulator.destroy();
    this._accumulator = null;
  }

  private _release(): void {
    this._destroyAccumulator();
    this._applyVelocity = null;
    this._applyScalars = null;
    this._device = null;
    this._backend = null;
    this._groups = new WeakMap();
    this._scalarGroups = new WeakMap();
  }

  private _assertLive(): void {
    if (this._destroyed) {
      throw new Error('FluidParticleCoupling has been destroyed.');
    }
  }
}
