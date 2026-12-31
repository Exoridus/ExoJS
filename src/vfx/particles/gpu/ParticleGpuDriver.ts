/// <reference types="@webgpu/types" />

import type { Matrix } from '#math/Matrix';
import type { ReadonlyRectangle } from '#math/Rectangle';
import type { RenderBackend } from '#rendering/RenderBackend';
import type { WebGpuBackend } from '#rendering/webgpu/WebGpuBackend';
import type { Texture } from '#rendering/texture/Texture';

import type { GpuParticleAdaptation } from '#vfx/particles/GpuParticleAdaptation';
import type { GpuParticleFieldBindings } from '#vfx/particles/GpuParticleFieldBindings';
import type { GpuParticleDiagnostics, GpuParticleEmissionOptions, GpuParticleProgram } from '#vfx/particles/GpuParticleProgram';
import type { GpuTrailSettings } from '#vfx/particles/renderModes/ParticleRenderMode';

import type { ParticleGpuPopulation } from './ParticleGpuPopulation';
import { validateGpuParticleEmission } from './validateGpuParticleEmission';
import { validateGpuParticleStep } from './validateGpuParticleStep';

/**
 * Device-owned execution of one ParticleSystem. Created only through a GpuParticleProgram, so
 * host-authored systems never retain it. Queues bounded commands until the device is known. @internal
 */
export class ParticleGpuDriver {
  public population: ParticleGpuPopulation | null = null;
  public diagnostics: GpuParticleDiagnostics | null = null;

  private readonly _emissions: Array<{ count: number; options: GpuParticleEmissionOptions }> = [];
  private _requested = 0;
  private _fields: GpuParticleFieldBindings | null = null;
  private _diagnosticRequest = 0;

  public constructor(
    public readonly program: GpuParticleProgram,
    public readonly capacity: number,
    public adaptation: GpuParticleAdaptation | null = null,
  ) {}

  public emit(count: number, options: GpuParticleEmissionOptions): void {
    validateGpuParticleEmission(this.capacity, this.program.stageCount, count, options);

    if (count === 0) {
      return;
    }

    const full = this._emissions.length === 256 || this._requested + count > this.capacity;

    if (this.adaptation !== null) {
      count = this.adaptation.admit(count, options, full);

      if (count <= 0) {
        return;
      }
    }

    if (full || this._requested + count > this.capacity) {
      throw new RangeError('emitGpu exceeds the bounded per-step command or particle budget.');
    }

    this._emissions.push({ count, options: { ...options } });
    this._requested += count;
  }

  /** The bound emission surface, whose scene transform the owning system resolves each step. */
  public get surface(): GpuParticleFieldBindings['surface'] {
    return this._fields?.surface;
  }

  /** Whether emitGpu commands wait for the next step. */
  public get pending(): boolean {
    return this._emissions.length > 0;
  }

  public setFields(bindings: GpuParticleFieldBindings | null): void {
    this._fields = bindings === null ? null : { ...bindings };
    this.adaptation?.noteFields(bindings);
  }

  public borrowFields(bindings: GpuParticleFieldBindings, fallback: GpuParticleFieldBindings): () => void {
    this.setFields(bindings);
    const installed = this._fields;

    return () => {
      if (this._fields === installed) {
        this.setFields(fallback);
      }
    };
  }

  public async readDiagnostics(): Promise<GpuParticleDiagnostics> {
    const population = this.population;

    if (population === null) {
      throw new Error('Device particle population has not been prepared. Attach to WebGPU and update first.');
    }

    const request = ++this._diagnosticRequest;
    const diagnostics = await population.readDiagnostics();

    if (population !== this.population) {
      throw new Error('Particle population inspection was cancelled by backend replacement.');
    }

    if (request === this._diagnosticRequest) {
      this.diagnostics = diagnostics;
    }

    return diagnostics;
  }

  /** Returns whether a population is ready; false before a backend is known. */
  public compile(backend: RenderBackend | null, explicitDevice: GPUDevice | null, trail: GpuTrailSettings | null): boolean {
    const backendDevice = (backend as { device?: GPUDevice } | null)?.device ?? null;
    const device = explicitDevice ?? backendDevice;

    if (explicitDevice !== null && backendDevice !== null && explicitDevice !== backendDevice) {
      throw new Error('Particle population device does not match the rendering backend.');
    }

    if (device === null) {
      if (backend !== null) {
        throw new Error('GpuParticleProgram requires a WebGPU backend. Use the ordinary host strategy on WebGL2 or CPU.');
      }

      return false;
    }

    if (this.population === null) {
      this.adaptation?.attach(this.program, trail);
      this.population = this.program.createPopulation(device, this.capacity, trail, this.adaptation);
    }

    return true;
  }

  public update(
    dt: number,
    backend: RenderBackend | null,
    texture: Texture,
    frame: ReadonlyRectangle,
    surfaceTransform: Matrix | false | null = null,
    quad: Float32Array | null = null,
  ): void {
    validateGpuParticleStep(dt);
    const population = this.population;

    if (population === null) {
      return;
    }

    if (this.adaptation !== null) {
      dt = this.adaptation.schedule(dt);

      if (dt < 0) {
        return;
      }

      validateGpuParticleStep(dt);
      this.adaptation.advance(dt, population, quad!);
    }

    const width = Math.max(1, texture.width);
    const height = Math.max(1, texture.height);
    const minY = frame.y / height;
    const maxY = (frame.y + frame.height) / height;

    population.setUv(frame.x / width, texture.flipY ? maxY : minY, (frame.x + frame.width) / width, texture.flipY ? minY : maxY);
    const gpu = backend as WebGpuBackend | null;
    population.setFields(gpu, this._fields, surfaceTransform);
    gpu?.flushPending();

    for (const command of this._emissions) {
      population.emit(command.count, command.options);
    }

    this._emissions.length = 0;
    this._requested = 0;
    population.update(dt);
  }

  public clear(): void {
    this.population?.clear();
    this.adaptation?.reset();
    this.adaptation?.noteFields(this._fields);
    this._emissions.length = 0;
    this._requested = 0;
    this.diagnostics = null;
  }

  public release(): void {
    this.population?.destroy();
    this.population = null;
    this.adaptation?.invalidate();
  }

  public destroy(): void {
    this.release();
    this.adaptation?.detach();
    this._emissions.length = 0;
    this._requested = 0;
    this.diagnostics = null;
    this._fields = null;
  }
}
