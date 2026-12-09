/// <reference types="@webgpu/types" />

import { Color } from '@codexo/exojs';
import { type RenderBackend, RenderBackendType, StencilAttachmentMode, type WebGpuBackend } from '@codexo/exojs/renderer-sdk';

import wgsl from '#shaders/vfx-fluid-pressure.wgsl';

import type { FluidField, FluidPressureSolver } from './FluidField';
import { validateFluidNumber } from './fluidValidation';

/** Pressure execution strategy of a {@link ComputePressure} solver. */
export type ComputePressureStrategy = 'auto' | 'fused' | 'fragment';

/** Options of a {@link ComputePressure} solver. */
export interface ComputePressureOptions {
  /**
   * Relaxation sweeps per projection, 4 through 128. The fused strategy rounds up to a multiple of
   * `sweepsPerDispatch`. Defaults to 32.
   */
  readonly iterations?: number;
  /** Sweeps fused in workgroup memory per dispatch, 1 through 4. Defaults to 4. */
  readonly sweepsPerDispatch?: number;
  /**
   * Smoother of the fused strategy. `'red-black'` (default) is undamped Gauss-Seidel and roughly
   * halves the residual of Jacobi per sweep; `'jacobi'` is the damped Jacobi sweep of the fragment path.
   */
  readonly smoother?: 'red-black' | 'jacobi';
  /**
   * `'fused'` runs workgroup-local compute sweeps and requires WebGPU; `'fragment'` runs the portable
   * damped-Jacobi fragment passes on any backend. `'auto'` (default) picks fused on hardware WebGPU
   * adapters and fragment on WebGL2 and software adapters.
   */
  readonly strategy?: ComputePressureStrategy;
}

const tile = 16;

/**
 * Pressure solve for a {@link FluidField} that keeps several relaxation sweeps inside one compute
 * dispatch, assigned through {@link FluidFieldOptions.pressureSolver}.
 *
 * Each workgroup loads a 16 by 16 tile plus a halo of the fused sweeps into workgroup memory, relaxes
 * it, and writes only the tile interior, so N sweeps cost about N / sweepsPerDispatch dispatches and
 * one pass that publishes the potential, instead of N fullscreen passes. The stencil, domain walls and
 * solid cells are those of the fragment solver; sweeps run in float32 instead of RGBA16F, so the
 * result agrees with the fragment path to half-float rounding when the smoother is `'jacobi'`.
 * Obstacles must be published before the solve, as every projection does.
 *
 * The strategy resolves once per solver: `'auto'` selects the fragment path on WebGL2 and on software
 * adapters (`GPUAdapterInfo.isFallbackAdapter`), which emulate workgroup memory and barriers per
 * invocation. {@link resolvedStrategy} reports it after the first solve. Assign one instance to one
 * field; importing this class is the only way the compute solver reaches a bundle.
 */
export class ComputePressure implements FluidPressureSolver {
  public readonly iterations: number;
  public readonly sweepsPerDispatch: number;
  public readonly smoother: 'red-black' | 'jacobi';
  public readonly strategy: ComputePressureStrategy;

  private _resolved: 'fused' | 'fragment' | null = null;
  private _device: GPUDevice | null = null;
  private _field: FluidField | null = null;
  private _buffers: [GPUBuffer, GPUBuffer] | null = null;
  private _uniform: GPUBuffer | null = null;
  private _relax: GPUComputePipeline | null = null;
  private _write: GPURenderPipeline | null = null;
  private _groups = new WeakMap<GPUTextureView, WeakMap<GPUTextureView, [GPUBindGroup, GPUBindGroup]>>();
  private _writeGroups = new Map<GPUBuffer, GPUBindGroup>();
  private _destroyed = false;

  public constructor(options: ComputePressureOptions = {}) {
    this.iterations = validateFluidNumber(options.iterations ?? 32, 'compute pressure iterations', 4, 128);
    this.sweepsPerDispatch = validateFluidNumber(options.sweepsPerDispatch ?? 4, 'compute pressure sweepsPerDispatch', 1, 4);

    if (!Number.isInteger(this.iterations) || !Number.isInteger(this.sweepsPerDispatch)) {
      throw new RangeError('ComputePressure iterations and sweepsPerDispatch must be integers.');
    }

    this.smoother = options.smoother ?? 'red-black';
    this.strategy = options.strategy ?? 'auto';

    if (!['red-black', 'jacobi'].includes(this.smoother) || !['auto', 'fused', 'fragment'].includes(this.strategy)) {
      throw new RangeError('ComputePressure smoother must be red-black or jacobi; strategy must be auto, fused or fragment.');
    }
  }

  /** The strategy in use, known after the first solve. */
  public get resolvedStrategy(): 'fused' | 'fragment' | null {
    return this._resolved;
  }

  public get memoryBytes(): number {
    return this._buffers === null ? 0 : this._buffers[0].size * 2;
  }

  public readonly renderTextures = 0;

  /** @internal */
  public solvePressure(field: FluidField, backend: RenderBackend): void {
    if (this._destroyed) {
      throw new Error('ComputePressure has been destroyed.');
    }

    if (this._field !== null && this._field !== field) {
      throw new Error('ComputePressure serves one FluidField; create one per field.');
    }

    this._field = field;

    if (this._resolve(backend) === 'fragment') {
      for (let iteration = 0; iteration < this.iterations; iteration++) {
        field._run(backend, 5, field.pressure);
      }

      return;
    }

    this._solveFused(field, backend as WebGpuBackend);
  }

  public destroy(): void {
    if (!this._destroyed) {
      this._destroyed = true;
      this._release();
    }
  }

  private _resolve(backend: RenderBackend): 'fused' | 'fragment' {
    if (this._resolved !== null) {
      return this._resolved;
    }

    const webgpu = backend.backendType === RenderBackendType.WebGpu;

    if (this.strategy === 'fused' && !webgpu) {
      throw new Error('ComputePressure strategy "fused" requires the WebGPU backend.');
    }

    const software = webgpu && ((backend as WebGpuBackend).device.adapterInfo as GPUAdapterInfo | undefined)?.isFallbackAdapter === true;

    const automatic = webgpu && !software ? 'fused' : 'fragment';

    this._resolved = this.strategy === 'auto' ? automatic : this.strategy;

    return this._resolved;
  }

  private _solveFused(field: FluidField, gpu: WebGpuBackend): void {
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

    const [relax, write, uniform] = this._prepare(device);
    const [first, second] = this._buffers;
    const spacingX = field.bounds.width / field.width;
    const spacingY = field.bounds.height / field.height;
    const finest = Math.min(spacingX, spacingY);
    const sweeps = this.sweepsPerDispatch;
    const dispatches = Math.ceil(this.iterations / sweeps);
    const redBlack = this.smoother === 'red-black';
    const data = new ArrayBuffer(32);

    new Uint32Array(data).set([field.width, field.height, sweeps, redBlack ? 1 : 0]);
    new Float32Array(data).set(
      [(finest / spacingX) ** 2, (finest / spacingY) ** 2, finest / (field._step[2] ?? 1), redBlack ? 1 : (field._step[3] ?? 2 / 3)],
      4,
    );

    gpu.flush();
    gpu.passCoordinator.endPass();
    device.queue.writeBuffer(uniform, 0, data);

    const divergence = gpu.getTextureBinding(field.diagnosticsField.texture).view;
    const solids = gpu.getTextureBinding(field.obstacleField.texture).view;
    let byDivergence = this._groups.get(divergence);

    if (byDivergence === undefined) {
      byDivergence = new WeakMap();
      this._groups.set(divergence, byDivergence);
    }

    let groups = byDivergence.get(solids);

    if (groups === undefined) {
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

      groups = [create(first, second), create(second, first)];
      byDivergence.set(solids, groups);
    }

    const encoder = device.createCommandEncoder({ label: 'fluid-pressure' });
    encoder.clearBuffer(first);
    const pass = encoder.beginComputePass({ label: 'fluid-pressure-relax' });

    pass.setPipeline(relax);

    for (let dispatch = 0; dispatch < dispatches; dispatch++) {
      pass.setBindGroup(0, groups[dispatch % 2]);
      pass.dispatchWorkgroups(Math.ceil(field.width / tile), Math.ceil(field.height / tile));
    }

    pass.end();
    device.queue.submit([encoder.finish()]);
    field._addPasses(dispatches);
    this._publish(field, gpu, write, dispatches % 2 === 0 ? first : second, uniform);
  }

  private _publish(field: FluidField, gpu: WebGpuBackend, pipeline: GPURenderPipeline, buffer: GPUBuffer, uniform: GPUBuffer): void {
    let group = this._writeGroups.get(buffer);

    if (group === undefined) {
      group = gpu.device.createBindGroup({
        layout: pipeline.getBindGroupLayout(0),
        entries: [
          { binding: 0, resource: { buffer: uniform } },
          { binding: 1, resource: { buffer } },
        ],
      });
      this._writeGroups.set(buffer, group);
    }

    const target = field.pressure.writeTexture;
    const bindGroup = group;

    gpu.passCoordinator.withChildPass(
      { target, view: target.view, load: 'clear', clearColor: Color.transparentBlack, stencil: StencilAttachmentMode.None },
      () => {
        const pass = gpu.passCoordinator.acquirePass().pass;

        pass.setPipeline(pipeline);
        pass.setBindGroup(0, bindGroup);
        pass.draw(3);
        gpu.passCoordinator.markPassDraws();
        gpu.stats.batches++;
        gpu.stats.drawCalls++;
      },
    );
    gpu.passCoordinator.endPass();
    field.pressure.swap();
    field._addPasses(1);
  }

  private _prepare(device: GPUDevice): [GPUComputePipeline, GPURenderPipeline, GPUBuffer] {
    if (this._relax !== null && this._write !== null && this._uniform !== null) {
      return [this._relax, this._write, this._uniform];
    }

    const module = device.createShaderModule({ label: 'fluid-pressure', code: wgsl });

    this._uniform = device.createBuffer({
      label: 'fluid-pressure:parameters',
      size: 32,
      usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
    });
    this._relax = device.createComputePipeline({ label: 'fluid-pressure:relax', layout: 'auto', compute: { module, entryPoint: 'relax' } });
    this._write = device.createRenderPipeline({
      label: 'fluid-pressure:write',
      layout: 'auto',
      vertex: { module, entryPoint: 'vertexMain' },
      fragment: { module, entryPoint: 'writePressure', targets: [{ format: 'rgba16float' }] },
      primitive: { topology: 'triangle-list' },
    });

    return [this._relax, this._write, this._uniform];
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
