/// <reference types="@webgpu/types" />

import { Color } from '#core/Color';
import type { RenderBackend } from '#rendering/RenderBackend';
import { StencilAttachmentMode } from '#rendering/pass/RenderPassDescriptor';
import type { WebGpuBackend } from '#rendering/webgpu/WebGpuBackend';
import { RenderBackendType } from '#rendering/RenderBackendType';

import wgsl from '#vfx/shaders/vfx-fluid-pressure.wgsl';

import { pressureSolvers } from './fluidImplementations';
import type { FluidField } from './FluidField';
import { validateFluidNumber } from './fluidValidation';

/** Pressure execution strategy of a {@link ComputePressure} solver. */
export type ComputePressureStrategy = 'auto' | 'fused' | 'fragment';

/** Options of a {@link ComputePressure} solver. */
export interface ComputePressureOptions {
  /** Damped Jacobi sweeps per projection, 4 through 128; the fused strategy rounds up to a multiple of `sweepsPerDispatch`. Defaults to 32. */
  readonly iterations?: number;
  /** Sweeps fused in workgroup memory per dispatch, 1 through 4. Defaults to 4. */
  readonly sweepsPerDispatch?: number;
  /**
   * `'fused'` runs workgroup-local compute sweeps and requires WebGPU; `'fragment'` runs the portable
   * fragment passes on any backend. `'auto'` (default) selects fused on WebGPU and fragment on WebGL2.
   */
  readonly strategy?: ComputePressureStrategy;
}

/**
 * Damped Jacobi pressure solve for a {@link FluidField} that keeps several sweeps inside one compute
 * dispatch, assigned through {@link FluidFieldOptions.pressureSolver}.
 *
 * Each workgroup loads a 16 by 16 tile plus a halo of `sweepsPerDispatch` cells into workgroup memory,
 * relaxes it and writes only the tile interior, so N sweeps cost about N / sweepsPerDispatch dispatches
 * in one compute pass plus one pass that publishes the potential, instead of N fullscreen passes. The
 * stencil, relaxation factor, domain walls and solid cells are those of the fragment solver and the sweeps
 * are arithmetically identical to it; they run in float32 instead of RGBA16F, so results agree to
 * half-float rounding. Pressure is held in two float32 buffers (8 bytes per cell). Obstacles must be
 * published before the solve, as every projection does.
 *
 * The strategy resolves once per solver and is reported by {@link resolvedStrategy} after the first solve.
 * Assign one instance to one field; importing this class is the only way the compute solver reaches a bundle.
 */
export class ComputePressure {
  public readonly iterations: number;
  public readonly sweepsPerDispatch: number;
  public readonly strategy: ComputePressureStrategy;
  public readonly renderTextures = 0;

  private _resolved: 'fused' | 'fragment' | null = null;
  private _device: GPUDevice | null = null;
  private _buffers: [GPUBuffer, GPUBuffer] | null = null;
  private _uniform: GPUBuffer | null = null;
  private _relax: GPUComputePipeline | null = null;
  private _write: GPURenderPipeline | null = null;
  private _groups = new WeakMap<GPUTextureView, WeakMap<GPUTextureView, GPUBindGroup[]>>();
  private _writeGroups = new Map<GPUBuffer, GPUBindGroup>();

  public constructor(options: ComputePressureOptions = {}) {
    this.iterations = validateFluidNumber(options.iterations ?? 32, 'compute pressure iterations', 4, 128);
    this.sweepsPerDispatch = validateFluidNumber(options.sweepsPerDispatch ?? 4, 'compute pressure sweepsPerDispatch', 1, 4);
    this.strategy = options.strategy ?? 'auto';

    if (
      !Number.isInteger(this.iterations) ||
      !Number.isInteger(this.sweepsPerDispatch) ||
      !['auto', 'fused', 'fragment'].includes(this.strategy)
    ) {
      throw new RangeError('Invalid ComputePressure options.');
    }
    pressureSolvers.add(this);
  }

  /** The strategy in use, known after the first solve. */
  public get resolvedStrategy(): 'fused' | 'fragment' | null {
    return this._resolved;
  }

  public get memoryBytes(): number {
    return (this._buffers?.[0].size ?? 0) * 2;
  }

  /** @internal */
  public solvePressure(field: FluidField, backend: RenderBackend): void {
    const webgpu = backend.backendType === RenderBackendType.WebGpu;

    if (this.strategy === 'fused' && !webgpu) {
      throw new Error('Fused ComputePressure requires WebGPU.');
    }

    const automatic = webgpu ? 'fused' : 'fragment';

    this._resolved = this.strategy === 'auto' ? automatic : this.strategy;

    if (this._resolved === 'fused') {
      this._solve(field, backend as WebGpuBackend);

      return;
    }

    for (let iteration = 0; iteration < this.iterations; iteration++) {
      field._run(backend, 5, field.pressure);
    }
  }

  public destroy(): void {
    this._release();
  }

  private _solve(field: FluidField, gpu: WebGpuBackend): void {
    const device = gpu.device;
    const cells = field.width * field.height;

    if (this._device !== device) {
      this._release();
      this._device = device;
    }

    if (this._buffers?.[0].size !== cells * 4) {
      this._destroyBuffers();
      this._buffers = [0, 1].map(index =>
        device.createBuffer({ label: `fluid-pressure:${index}`, size: cells * 4, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST }),
      ) as [GPUBuffer, GPUBuffer];
      this._groups = new WeakMap();
      this._writeGroups = new Map();
    }

    if (this._relax === null || this._write === null || this._uniform === null) {
      const module = device.createShaderModule({ label: 'fluid-pressure', code: wgsl });

      this._uniform = device.createBuffer({
        label: 'fluid-pressure:parameters',
        size: 32,
        usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
      });
      this._relax = device.createComputePipeline({
        label: 'fluid-pressure:relax',
        layout: 'auto',
        compute: { module, entryPoint: 'relax' },
      });
      this._write = device.createRenderPipeline({
        label: 'fluid-pressure:write',
        layout: 'auto',
        vertex: { module, entryPoint: 'vertexMain' },
        fragment: { module, entryPoint: 'writePressure', targets: [{ format: 'rgba16float' }] },
        primitive: { topology: 'triangle-list' },
      });
    }

    const [first, second] = this._buffers;
    const uniform = this._uniform;
    const relax = this._relax;
    const write = this._write;
    const spacingX = field.bounds.width / field.width;
    const spacingY = field.bounds.height / field.height;
    const finest = Math.min(spacingX, spacingY);
    const sweeps = this.sweepsPerDispatch;
    const dispatches = Math.ceil(this.iterations / sweeps);
    const data = new ArrayBuffer(32);

    new Uint32Array(data).set([field.width, field.height, sweeps]);
    new Float32Array(data).set(
      [(finest / spacingX) ** 2, (finest / spacingY) ** 2, finest / (field._step[2] ?? 1), field._step[3] ?? 2 / 3],
      4,
    );

    gpu.flushPending();
    device.queue.writeBuffer(uniform, 0, data);

    const divergence = gpu.getTextureBinding(field.diagnosticsField.texture).view;
    const solids = gpu.getTextureBinding(field.obstacleField.texture).view;
    const byDivergence = this._groups.get(divergence) ?? new WeakMap<GPUTextureView, GPUBindGroup[]>();
    const create = (from: GPUBuffer, to: GPUBuffer): GPUBindGroup =>
      device.createBindGroup({
        layout: relax.getBindGroupLayout(0),
        entries: [
          { binding: 0, resource: { buffer: uniform } },
          { binding: 1, resource: { buffer: from } },
          { binding: 2, resource: { buffer: to } },
          { binding: 3, resource: divergence },
          { binding: 4, resource: solids },
        ],
      });
    const groups = byDivergence.get(solids) ?? [create(first, second), create(second, first)];

    byDivergence.set(solids, groups);
    this._groups.set(divergence, byDivergence);

    const encoder = device.createCommandEncoder({ label: 'fluid-pressure' });

    encoder.clearBuffer(first);
    const pass = encoder.beginComputePass({ label: 'fluid-pressure-relax' });

    pass.setPipeline(relax);

    for (let dispatch = 0; dispatch < dispatches; dispatch++) {
      pass.setBindGroup(0, groups[dispatch % 2]);
      pass.dispatchWorkgroups(Math.ceil(field.width / 16), Math.ceil(field.height / 16));
    }

    pass.end();
    device.queue.submit([encoder.finish()]);
    this._publish(field, gpu, write, uniform, dispatches % 2 === 0 ? first : second);
    field._addPasses(dispatches + 1);
  }

  private _publish(field: FluidField, gpu: WebGpuBackend, pipeline: GPURenderPipeline, uniform: GPUBuffer, buffer: GPUBuffer): void {
    const group =
      this._writeGroups.get(buffer) ??
      gpu.device.createBindGroup({
        layout: pipeline.getBindGroupLayout(0),
        entries: [
          { binding: 0, resource: { buffer: uniform } },
          { binding: 1, resource: { buffer } },
        ],
      });
    const target = field.pressure.writeTexture;

    this._writeGroups.set(buffer, group);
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
    field.pressure.swap();
  }

  private _destroyBuffers(): void {
    for (const buffer of this._buffers ?? []) {
      buffer.destroy();
    }

    this._buffers = null;
  }

  private _release(): void {
    this._destroyBuffers();
    this._uniform?.destroy();
    this._uniform = null;
    this._relax = null;
    this._write = null;
    this._device = null;
    this._groups = new WeakMap();
    this._writeGroups = new Map();
  }
}
