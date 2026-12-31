import { DestroyScope } from '#core/DestroyScope';
import { ShaderFilter } from '#rendering/filters/ShaderFilter';
import type { RenderBackend } from '#rendering/RenderBackend';
import { DataTexture } from '#rendering/texture/DataTexture';
import { TextureFormat } from '#rendering/types';
import fragment from '#vfx/shaders/fluid.frag';
import wgsl from '#vfx/shaders/fluid.wgsl';

import { isVfxBackendAvailable } from './backendAvailability';
import type { ComputePressure } from './ComputePressure';
import { pressureSolvers, scalarTransports } from './fluidImplementations';
import { type FluidObstacle } from './FluidObstacle';
import { FluidSource, type FluidSourceOptions } from './FluidSource';
import { validateFluidNumber, validateFluidResolution } from './fluidValidation';
import { GpuField, type GpuFieldBounds } from './GpuField';
import type { MacCormackAdvection } from './MacCormackAdvection';
import type { MultigridPressure } from './MultigridPressure';

/** Optional transport owned by its field. */
export type FluidTransport = MacCormackAdvection;

/** Native pressure implementations owned by their field. Omit for Jacobi. */
export type FluidPressureSolver = MultigridPressure | ComputePressure;

const validateTransport = (value: FluidTransport | null): void => {
  if (value !== null && (!scalarTransports.has(value) || typeof value.transportScalars !== 'function')) {
    throw new TypeError('Expected a MacCormackAdvection instance.');
  }
};

const validatePressureSolver = (solver: FluidPressureSolver | null): void => {
  if (solver !== null && (!pressureSolvers.has(solver) || typeof solver.solvePressure !== 'function')) {
    throw new TypeError('Expected a MultigridPressure or ComputePressure instance.');
  }
};

/** Bounded simulation controls; resolutions are independent of camera size and DPR. */
export interface FluidFieldOptions {
  /**
   * Scalar transport for density, temperature and dye. `null` (default) is one bilinear
   * semi-Lagrangian backtrace; a {@link MacCormackAdvection} sharpens plumes at extra cost. Velocity
   * always uses semi-Lagrangian transport. The field takes ownership of the strategy.
   */
  readonly advection?: FluidTransport | null;
  readonly width?: number;
  readonly height?: number;
  readonly bounds?: GpuFieldBounds;
  /** Damped Jacobi sweeps per projection, 4 through 128. Unused while a pressure solver is assigned. */
  readonly pressureIterations?: number;
  /**
   * Replaces the Jacobi pressure loop, for example with a {@link MultigridPressure}. `null`
   * (default) keeps Jacobi. The field takes ownership of the solver.
   */
  readonly pressureSolver?: FluidPressureSolver | null;
  readonly fixedStep?: number;
  readonly maxSubsteps?: number;
  readonly velocityDissipation?: number;
  readonly densityDissipation?: number;
  readonly temperatureDissipation?: number;
  readonly buoyancy?: number;
  readonly smokeWeight?: number;
  readonly vorticity?: number;
  /** Domain acceleration per second squared. */
  readonly windX?: number;
  readonly windY?: number;
  /** Upper velocity bound; a two-cell-per-step bound also applies. */
  readonly maxVelocity?: number;
}

/** Submission statistics, not GPU completion timings. The object is reused. */
export interface FluidFieldStats {
  readonly steps: number;
  readonly lastSteps: number;
  readonly lastPasses: number;
  readonly submittedPasses: number;
  readonly droppedTime: number;
  readonly simulationTime: number;
  readonly cpuSubmissionMs: number;
  readonly memoryBytes: number;
  readonly renderTextures: number;
}

interface MutableStats {
  steps: number;
  lastSteps: number;
  lastPasses: number;
  submittedPasses: number;
  droppedTime: number;
  simulationTime: number;
  cpuSubmissionMs: number;
  memoryBytes: number;
  renderTextures: number;
}

const sourceLimit = 32;
const obstacleLimit = 16;

/**
 * A GPU-resident 2D gas field with fixed stepping, staggered velocities, bounded
 * pressure projection, heat, dye, analytic solids and localized injection.
 *
 * Call {@link update} from scene updates. A FluidRenderer calls {@link execute}
 * before sampling; several renderers/cameras can share the same simulation.
 * Each queued step is consumed once. Alternatively call {@link simulate} from
 * an explicitly ordered native render pass. This is visual simulation, not
 * authoritative physics or a volumetric 3D fluid.
 *
 * All fields are owned by this object. Consumers borrow their live textures.
 * Velocity R lives on each cell's right face and G on its bottom face; both
 * store domain units per second with positive y down. Scalars and dye live at
 * cell centers. The pressure potential uses compatible face gradients and
 * cell divergence; finite iteration counts leave a measurable residual.
 */
export class FluidField {
  public readonly velocity: GpuField;
  public readonly scalars: GpuField;
  public readonly dye: GpuField;
  /** R divergence, G curl. Diagnostic values after the last projected step. */
  public readonly diagnosticsField: GpuField;
  /** R solid occupancy, GB solid velocity. Cells are stair-step approximations. */
  public readonly obstacleField: GpuField;
  /** Pressure potential, not physical pressure in pascals. */
  public readonly pressure: GpuField;

  public paused = false;
  public velocityDissipation: number;
  public densityDissipation: number;
  public temperatureDissipation: number;
  public buoyancy: number;
  public smokeWeight: number;
  public vorticity: number;
  public windX: number;
  public windY: number;
  public maxVelocity: number;

  public readonly fixedStep: number;
  public readonly maxSubsteps: number;
  public readonly pressureSolver: FluidPressureSolver | null;

  private readonly _fields: readonly GpuField[];
  private _advection: FluidTransport | null;
  /** Uniforms of the native solver filter, shared with transport strategies. @internal */
  public readonly _uniforms;
  private readonly _sources: FluidSource[] = [];
  private readonly _impulses: FluidSource[] = [];
  private readonly _obstacles: FluidObstacle[] = [];
  private readonly _sourceData = new DataTexture({ width: 4, height: sourceLimit * 2, format: TextureFormat.Rgba32F });
  private readonly _shapeData = new DataTexture({ width: 2, height: obstacleLimit, format: TextureFormat.Rgba32F });
  /** @internal */
  public readonly _control = new Float32Array(4);
  /** @internal */
  public readonly _step = new Float32Array(4);
  private readonly _domain = new Float32Array(4);
  /** @internal */
  public readonly _rates = new Float32Array(4);
  private readonly _forces = new Float32Array(4);
  private readonly _wind = new Float32Array(4);
  private readonly _filter: ShaderFilter;
  private readonly _resources = new DestroyScope();
  private readonly _stats: MutableStats = {
    steps: 0,
    lastSteps: 0,
    lastPasses: 0,
    submittedPasses: 0,
    droppedTime: 0,
    simulationTime: 0,
    cpuSubmissionMs: 0,
    memoryBytes: 0,
    renderTextures: 12,
  };

  private _pressureIterations: number;
  private _pendingTime = 0;
  private _destroyed = false;

  public constructor(options: FluidFieldOptions = {}) {
    const width = validateFluidResolution(options.width ?? 128);
    const height = validateFluidResolution(options.height ?? 128);
    const bounds = options.bounds ?? { x: 0, y: 0, width, height };

    validateBounds(bounds);

    this.fixedStep = validateFluidNumber(options.fixedStep ?? 1 / 60, 'fixedStep', 1 / 240, 1 / 20);
    this.maxSubsteps = validateInteger(options.maxSubsteps ?? 4, 'maxSubsteps', 1, 8);
    this._pressureIterations = validateInteger(options.pressureIterations ?? 32, 'pressureIterations', 4, 128);
    const advection = options.advection ?? null;
    const solver = options.pressureSolver ?? null;
    validateTransport(advection);
    validatePressureSolver(solver);
    this._advection = advection;
    this.pressureSolver = solver;
    this.velocityDissipation = options.velocityDissipation ?? 0.12;
    this.densityDissipation = options.densityDissipation ?? 0.2;
    this.temperatureDissipation = options.temperatureDissipation ?? 1.2;
    this.buoyancy = options.buoyancy ?? 80;
    this.smokeWeight = options.smokeWeight ?? 2;
    this.vorticity = options.vorticity ?? 8;
    this.windX = options.windX ?? 0;
    this.windY = options.windY ?? 0;
    this.maxVelocity = options.maxVelocity ?? 600;
    this._validateParameters();

    const dimensions = { width, height, bounds };

    this.velocity = new GpuField({
      ...dimensions,
      layout: 'staggered',
      units: 'domain-per-second',
      channels: ['velocity-right-face', 'velocity-bottom-face', 'unused', 'one'],
    });
    this.scalars = new GpuField({ ...dimensions, channels: ['density', 'temperature', 'unused', 'one'] });
    this.dye = new GpuField({ ...dimensions, channels: ['red-density', 'green-density', 'blue-density', 'one'] });
    this.pressure = new GpuField({ ...dimensions, channels: ['pressure-potential', 'unused', 'unused', 'one'] });
    this.diagnosticsField = new GpuField({ ...dimensions, channels: ['divergence', 'curl', 'unused', 'one'] });
    this.obstacleField = new GpuField({ ...dimensions, channels: ['solid', 'wall-velocity-x', 'wall-velocity-y', 'one'] });
    this._fields = [this.velocity, this.scalars, this.dye, this.pressure, this.diagnosticsField, this.obstacleField];

    for (const field of this._fields) {
      this._resources.track(field);
    }

    this._resources.track(this._sourceData);
    this._resources.track(this._shapeData);

    // Raw vec4 slots have the same order as the WGSL Uniforms struct. Source
    // controls use tiny numeric textures; simulation texels never visit the CPU.
    this._uniforms = {
      uControl: this._control,
      uStep: this._step,
      uDomain: this._domain,
      uRates: this._rates,
      uForces: this._forces,
      uWind: this._wind,
      uVelocity: this.velocity.texture,
      uScalars: this.scalars.texture,
      uPressure: this.pressure.texture,
      uAux: this.diagnosticsField.texture,
      uObstacles: this.obstacleField.texture,
      uSources: this._sourceData,
      uShapes: this._shapeData,
      uDye: this.dye.texture,
    };
    this._filter = new ShaderFilter({ glsl: { fragment }, wgsl, autoUpgrade: false, uniforms: this._uniforms });
    this._resources.track(this._filter);
    this._updateMemory();
  }

  public get width(): number {
    return this.velocity.width;
  }

  public get height(): number {
    return this.velocity.height;
  }

  public get bounds(): GpuFieldBounds {
    return this.velocity.bounds;
  }

  public get destroyed(): boolean {
    return this._destroyed;
  }

  public get stats(): FluidFieldStats {
    // A transport strategy allocates on its first step.
    this._updateMemory();

    return this._stats;
  }

  public get advection(): FluidTransport | null {
    return this._advection;
  }

  /** Assigning takes ownership of the new strategy and destroys the replaced one. */
  public set advection(value: FluidTransport | null) {
    this._assertLive();

    validateTransport(value);

    if (value !== this._advection) {
      this._advection?.destroy();
      this._advection = value;
      this._updateMemory();
    }
  }

  public get pressureIterations(): number {
    return this._pressureIterations;
  }

  public set pressureIterations(value: number) {
    this._pressureIterations = validateInteger(value, 'pressureIterations', 4, 128);
  }

  /** Add a borrowed mutable source; at most 32 persistent sources. */
  public addSource(source: FluidSource): this {
    this._assertLive();

    if (!this._sources.includes(source)) {
      if (this._sources.length === sourceLimit) {
        throw new RangeError('FluidField supports at most 32 persistent sources.');
      }

      this._sources.push(source);
    }

    return this;
  }

  public removeSource(source: FluidSource): this {
    removeEntry(this._sources, source);

    return this;
  }

  /** Snapshot a one-shot injection; returns false when the 32-entry pending queue is full. */
  public impulse(options: FluidSourceOptions): boolean {
    this._assertLive();

    if (this._impulses.length === sourceLimit) {
      return false;
    }

    const impulse = new FluidSource(options);

    validateSource(impulse);
    impulse.color = [impulse.color[0], impulse.color[1], impulse.color[2]];
    this._impulses.push(impulse);

    return true;
  }

  public addObstacle(obstacle: FluidObstacle): this {
    this._assertLive();

    if (!this._obstacles.includes(obstacle)) {
      if (this._obstacles.length === obstacleLimit) {
        throw new RangeError('FluidField supports at most 16 analytic obstacles.');
      }

      this._obstacles.push(obstacle);
    }

    return this;
  }

  public removeObstacle(obstacle: FluidObstacle): this {
    removeEntry(this._obstacles, obstacle);

    return this;
  }

  /** Queue elapsed seconds. Excess catch-up time is dropped and counted explicitly. */
  public update(delta: number): void {
    this._assertLive();
    validateFluidNumber(delta, 'delta', 0, 3600);

    if (this.paused) {
      return;
    }

    const sum = this._pendingTime + delta;
    const limit = this.fixedStep * this.maxSubsteps;

    this._pendingTime = Math.min(sum, limit);
    this._stats.droppedTime += Math.max(0, sum - limit);
  }

  /** Execute queued fixed steps before a dependent renderer samples the fields. */
  public execute(backend: RenderBackend): void {
    this._assertLive();

    if (!this._canSubmit(backend)) {
      return;
    }

    const start = performance.now();
    const stats = this._stats;

    this._prepare(backend);

    if (!this.paused && this._pendingTime + 1e-10 >= this.fixedStep) {
      this._validateParameters();
      this._packInputs();
      this._updateUniforms();
      this._run(backend, 0, this.obstacleField);

      while (this._pendingTime + 1e-10 >= this.fixedStep && stats.lastSteps < this.maxSubsteps) {
        this._control[3] = stats.lastSteps === 0 ? 1 : 0;
        this._step[1] = stats.simulationTime;
        this._simulateStep(backend);
        this._pendingTime = Math.max(0, this._pendingTime - this.fixedStep);
        stats.lastSteps++;
        stats.steps++;
        stats.simulationTime += this.fixedStep;
      }

      this._impulses.length = 0;
    }

    stats.submittedPasses += stats.lastPasses;
    stats.cpuSubmissionMs = performance.now() - start;
  }

  /** Explicitly queue and execute a duration from an ordered native render pass. */
  public simulate(backend: RenderBackend, delta: number): void {
    this.update(delta);
    this.execute(backend);
  }

  /**
   * Project a velocity field written by another GPU producer without advecting
   * scalars, consuming queued time or injecting sources. Prepare and publish
   * velocity's write surface before this call. Solid boundary velocities are
   * enforced and diagnostics refreshed. The bounded solve is approximate.
   * @advanced
   */
  public project(backend: RenderBackend): void {
    this._assertLive();

    if (!this._canSubmit(backend)) {
      return;
    }

    const start = performance.now();

    this._prepare(backend);
    this._validateParameters();
    this._packInputs();
    this._updateUniforms();
    this._run(backend, 0, this.obstacleField);
    this._project(backend);
    this._stats.submittedPasses += this._stats.lastPasses;
    this._stats.cpuSubmissionMs = performance.now() - start;
  }

  /** Discard temporal history and queued impulses. Persistent sources/obstacles remain. */
  public reset(): void {
    this._assertLive();

    for (const field of this._fields) {
      field.reset();
    }

    this._pendingTime = 0;
    this._impulses.length = 0;
    this._stats.simulationTime = 0;
  }

  /** Change simulation texels, preserving the domain and resetting all history. */
  public resize(width: number, height: number): void {
    this._assertLive();
    validateFluidResolution(width);
    validateFluidResolution(height);

    if (width === this.width && height === this.height) {
      return;
    }

    for (const field of this._fields) {
      field.resize(width, height);
    }

    this._pendingTime = 0;
    this._impulses.length = 0;
    this._stats.simulationTime = 0;
    this._updateMemory();
  }

  /** Replace the world/domain rectangle and reset history rather than reinterpret it. */
  public setBounds(bounds: GpuFieldBounds): void {
    this._assertLive();
    validateBounds(bounds);

    if (
      bounds.x === this.bounds.x &&
      bounds.y === this.bounds.y &&
      bounds.width === this.bounds.width &&
      bounds.height === this.bounds.height
    ) {
      return;
    }

    for (const field of this._fields) {
      field.setBounds(bounds);
    }

    this._pendingTime = 0;
    this._impulses.length = 0;
    this._stats.simulationTime = 0;
  }

  public destroy(): void {
    if (this._destroyed) {
      return;
    }

    this._destroyed = true;
    this._sources.length = 0;
    this._obstacles.length = 0;
    this._impulses.length = 0;
    this._advection?.destroy();
    this.pressureSolver?.destroy();
    this._resources.destroy();
  }

  private _simulateStep(backend: RenderBackend): void {
    this._run(backend, 1, this.velocity);
    this._run(backend, 2, this.diagnosticsField);
    this._run(backend, 3, this.velocity);
    this._project(backend);

    if (this._advection === null) {
      this._run(backend, 7, this.scalars);
      this._run(backend, 8, this.dye);
    } else {
      this._advection.transportScalars(this, backend);
    }
  }

  private _project(backend: RenderBackend): void {
    this._run(backend, 4, this.diagnosticsField);
    this._run(backend, 9, this.pressure);

    if (this.pressureSolver) {
      this.pressureSolver.solvePressure(this, backend);
    } else {
      for (let iteration = 0; iteration < this._pressureIterations; iteration++) {
        this._run(backend, 5, this.pressure);
      }
    }

    this._run(backend, 6, this.velocity);
    this._run(backend, 2, this.diagnosticsField);
    this._run(backend, 4, this.diagnosticsField);
  }

  private _prepare(backend: RenderBackend): void {
    this._stats.lastSteps = 0;
    this._stats.lastPasses = 0;

    for (const field of this._fields) {
      const initializationPasses = field.ready ? 0 : 2;

      field.prepare(backend);
      this._stats.lastPasses += initializationPasses;
    }
  }

  private _canSubmit(backend: RenderBackend): boolean {
    if (isVfxBackendAvailable(backend)) {
      return true;
    }

    this._stats.lastSteps = 0;
    this._stats.lastPasses = 0;
    this._stats.cpuSubmissionMs = 0;

    return false;
  }

  /** Account passes submitted by a pressure solver outside {@link _run}. @internal */
  public _addPasses(count: number): void {
    this._stats.lastPasses += count;
  }

  /** @internal */
  public _run(backend: RenderBackend, operation: number, output: GpuField, filter = this._filter): void {
    this._control[0] = operation;
    filter.setUniform('uVelocity', this.velocity.texture);
    filter.setUniform('uScalars', this.scalars.texture);
    filter.setUniform('uPressure', this.pressure.texture);
    filter.setUniform('uAux', this.diagnosticsField.texture);
    filter.setUniform('uObstacles', this.obstacleField.texture);
    filter.setUniform('uDye', this.dye.texture);
    filter.apply(backend, output.texture, output.writeTexture);
    output.swap();
    this._stats.lastPasses++;
  }

  private _updateUniforms(): void {
    const bounds = this.bounds;

    // Keep shader arithmetic local: a small field far from the world origin
    // must not lose its cell spacing in float32 coordinate subtraction.
    this._domain[0] = 0;
    this._domain[1] = 0;
    this._domain[2] = bounds.width;
    this._domain[3] = bounds.height;
    this._step[0] = this.fixedStep;
    // Short characteristics permit a bounded four-segment obstacle trace.
    this._step[2] = Math.min(this.maxVelocity, (2 * Math.min(bounds.width / this.width, bounds.height / this.height)) / this.fixedStep);
    this._step[3] = 2 / 3;
    this._rates[0] = this.velocityDissipation;
    this._rates[1] = this.densityDissipation;
    this._rates[2] = this.temperatureDissipation;
    this._rates[3] = this.densityDissipation;
    this._forces[0] = this.buoyancy;
    this._forces[1] = this.smokeWeight;
    this._forces[2] = this.vorticity;
    this._forces[3] = 32;
    this._wind[0] = this.windX;
    this._wind[1] = this.windY;
  }

  private _packInputs(): void {
    const data = this._sourceData.buffer;
    let count = 0;

    for (const source of this._sources) {
      if (source.enabled) {
        packSource(data, count++, source, false, this.bounds);
      }
    }

    for (const impulse of this._impulses) {
      if (impulse.enabled) {
        packSource(data, count++, impulse, true, this.bounds);
      }
    }

    this._control[1] = count;
    this._sourceData.commit();
    count = 0;

    for (const obstacle of this._obstacles) {
      if (!obstacle.enabled) {
        continue;
      }

      validateObstacleKind(obstacle.kind);

      const offset = count++ * 8;
      const shapes = this._shapeData.buffer;
      const radius = obstacle.kind === 'circle' ? validateFluidNumber(obstacle.radius, 'obstacle radius', 1e-4) : 0;

      shapes[offset] = validateFluidNumber(obstacle.x, 'obstacle x') - this.bounds.x;
      shapes[offset + 1] = validateFluidNumber(obstacle.y, 'obstacle y') - this.bounds.y;
      shapes[offset + 2] = radius || validateFluidNumber(obstacle.width, 'obstacle width', 1e-4) / 2;
      shapes[offset + 3] = radius || validateFluidNumber(obstacle.height, 'obstacle height', 1e-4) / 2;
      shapes[offset + 4] = validateFluidNumber(obstacle.velocityX, 'obstacle velocityX');
      shapes[offset + 5] = validateFluidNumber(obstacle.velocityY, 'obstacle velocityY');
      shapes[offset + 6] = obstacle.kind === 'circle' ? 0 : 1;
      shapes[offset + 7] = 1;
    }

    this._control[2] = count;
    this._shapeData.commit();
  }

  private _validateParameters(): void {
    validateFluidNumber(this.velocityDissipation, 'velocityDissipation', 0, 100);
    validateFluidNumber(this.densityDissipation, 'densityDissipation', 0, 100);
    validateFluidNumber(this.temperatureDissipation, 'temperatureDissipation', 0, 100);
    validateFluidNumber(this.buoyancy, 'buoyancy', -1000, 1000);
    validateFluidNumber(this.smokeWeight, 'smokeWeight', -1000, 1000);
    validateFluidNumber(this.vorticity, 'vorticity', 0, 50);
    validateFluidNumber(this.windX, 'windX', -10000, 10000);
    validateFluidNumber(this.windY, 'windY', -10000, 10000);
    validateFluidNumber(this.maxVelocity, 'maxVelocity', 1e-4, 10000);
  }

  private _updateMemory(): void {
    const transport = this._advection?.memoryBytes ?? 0;
    const solver = this.pressureSolver;

    this._stats.memoryBytes =
      this.width * this.height * 96 +
      transport +
      (solver?.memoryBytes ?? 0) +
      this._sourceData.buffer.byteLength +
      this._shapeData.buffer.byteLength;
    this._stats.renderTextures = (transport ? 14 : 12) + (solver?.renderTextures ?? 0);
  }

  private _assertLive(): void {
    if (this._destroyed) {
      throw new Error('FluidField has been destroyed.');
    }
  }
}

const validateInteger = (value: number, name: string, minimum: number, maximum: number): number => {
  validateFluidNumber(value, name, minimum, maximum);

  if (!Number.isInteger(value)) {
    throw new RangeError(`FluidField ${name} must be an integer.`);
  }

  return value;
};

const validateBounds = (bounds: GpuFieldBounds): void => {
  validateFluidNumber(bounds.x, 'bounds x');
  validateFluidNumber(bounds.y, 'bounds y');
  validateFluidNumber(bounds.width, 'bounds width', 1e-3);
  validateFluidNumber(bounds.height, 'bounds height', 1e-3);
};

const removeEntry = <T>(entries: T[], entry: T): void => {
  const index = entries.indexOf(entry);

  if (index !== -1) {
    entries.splice(index, 1);
  }
};

/** @internal */
export const validateSource = (source: FluidSource): void => {
  const color: readonly number[] = source.color;

  if (color.length !== 3) {
    throw new RangeError('FluidField source color must contain exactly three linear RGB components.');
  }

  validateFluidNumber(source.x, 'source x');
  validateFluidNumber(source.y, 'source y');
  validateFluidNumber(source.radius, 'source radius', 1e-4);
  validateFluidNumber(source.density, 'source density', 0, 10000);
  validateFluidNumber(source.temperature, 'source temperature', 0, 10000);
  validateFluidNumber(source.velocityX, 'source velocityX');
  validateFluidNumber(source.velocityY, 'source velocityY');
  validateFluidNumber(source.radialVelocity, 'source radialVelocity');
  validateFluidNumber(source.spin, 'source spin');

  for (const value of color) {
    validateFluidNumber(value, 'source color', 0, 32);
  }
};

const validateObstacleKind = (kind: string): void => {
  if (kind !== 'circle' && kind !== 'box') {
    throw new RangeError('FluidField obstacle kind must be circle or box.');
  }
};

const packSource = (data: Float32Array, index: number, source: FluidSource, impulse: boolean, bounds: GpuFieldBounds): void => {
  validateSource(source);
  const offset = index * 16;

  data[offset] = source.x - bounds.x;
  data[offset + 1] = source.y - bounds.y;
  data[offset + 2] = source.radius;
  data[offset + 3] = impulse ? 1 : 0;
  data[offset + 4] = source.velocityX;
  data[offset + 5] = source.velocityY;
  data[offset + 6] = source.radialVelocity;
  data[offset + 7] = source.spin;
  data[offset + 8] = source.density;
  data[offset + 9] = source.temperature;
  data[offset + 10] = 0;
  data[offset + 11] = 0;
  data[offset + 12] = source.color[0];
  data[offset + 13] = source.color[1];
  data[offset + 14] = source.color[2];
  data[offset + 15] = 0;
};
