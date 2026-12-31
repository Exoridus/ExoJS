import { DestroyScope } from '#core/DestroyScope';
import type { RenderBackend } from '#rendering/RenderBackend';
import { ShaderFilter } from '#rendering/filters/ShaderFilter';

import fragment from '#vfx/shaders/vfx-feedback.frag';
import wgsl from '#vfx/shaders/vfx-feedback.wgsl';

import { isVfxBackendAvailable } from './backendAvailability';
import { validateFluidNumber } from './fluidValidation';
import { GpuField, type GpuFieldBounds, type GpuFieldUnits } from './GpuField';

/** A bounded numeric history field, optionally transported by another GPU field. */
export interface FeedbackFieldOptions {
  readonly width?: number;
  readonly height?: number;
  readonly bounds?: GpuFieldBounds;
  /** Exponential decay rate per second, nonnegative. Defaults to one. */
  readonly decay?: number;
  /** Signed channel magnitude limit. Defaults to 32. */
  readonly maxValue?: number;
  /** Borrowed centered or packed MAC velocity, in domain units per second. */
  readonly velocity?: GpuField;
  readonly fixedStep?: number;
  readonly maxSubsteps?: number;
  /** Units of the history and its source; defaults to scalar. */
  readonly units?: GpuFieldUnits;
}

/** CPU submission diagnostics; this reusable record does not measure GPU duration. */
export interface FeedbackFieldStats {
  readonly steps: number;
  readonly lastSteps: number;
  readonly lastPasses: number;
  readonly droppedTime: number;
  readonly simulationTime: number;
  readonly cpuSubmissionMs: number;
  readonly memoryBytes: number;
}

/**
 * Persistent, optionally advected numeric RGBA history on native GPU surfaces.
 *
 * A centered source is integrated as a continuous rate while old history decays
 * exponentially. Velocity can come directly from FluidField's staggered field;
 * its separate face positions are reconstructed before advection. Fields may
 * have different resolutions and domain rectangles, but must share a backend.
 *
 * The instance owns only {@link field}; source and velocity are borrowed. Run
 * their producers first, then {@link execute}, then any consumer. Camera motion
 * does not reset a world-domain history. This is numeric data, not an automatic
 * scene-color afterimage or a camera reprojection system.
 */
export class FeedbackField {
  public readonly field: GpuField;
  public readonly fixedStep: number;
  public readonly maxSubsteps: number;
  public decay: number;
  public maxValue: number;
  public paused = false;

  private readonly _evolution = new Float32Array(4);
  private readonly _flags = new Float32Array(4);
  private readonly _historyDomain = new Float32Array(4);
  private readonly _sourceDomain = new Float32Array(4);
  private readonly _velocityDomain = new Float32Array(4);
  private readonly _filter: ShaderFilter;
  private readonly _resources = new DestroyScope();
  private readonly _stats = {
    steps: 0,
    lastSteps: 0,
    lastPasses: 0,
    droppedTime: 0,
    simulationTime: 0,
    cpuSubmissionMs: 0,
    memoryBytes: 0,
  };

  private _source: GpuField | null = null;
  private _velocity: GpuField | null = null;
  private _gain = 1;
  private _pendingTime = 0;
  private _destroyed = false;

  public constructor(options: FeedbackFieldOptions = {}) {
    this.decay = options.decay ?? 1;
    this.maxValue = options.maxValue ?? 32;
    this.fixedStep = validateFluidNumber(options.fixedStep ?? 1 / 60, 'feedback fixedStep', 1 / 240, 1 / 20);
    this.maxSubsteps = validateFluidNumber(options.maxSubsteps ?? 4, 'feedback maxSubsteps', 1, 8);

    if (!Number.isInteger(this.maxSubsteps)) {
      throw new RangeError('FeedbackField maxSubsteps must be an integer.');
    }

    this._validateParameters();
    this.field = new GpuField({
      width: options.width ?? 128,
      height: options.height ?? 128,
      ...(options.bounds === undefined ? {} : { bounds: options.bounds }),
      units: options.units ?? 'scalar',
      channels: ['history-r', 'history-g', 'history-b', 'history-a'],
    });
    this._resources.track(this.field);
    this.velocity = options.velocity ?? null;
    this._filter = new ShaderFilter({
      glsl: { fragment },
      wgsl,
      autoUpgrade: false,
      uniforms: {
        uEvolution: this._evolution,
        uFlags: this._flags,
        uHistoryDomain: this._historyDomain,
        uSourceDomain: this._sourceDomain,
        uVelocityDomain: this._velocityDomain,
        uSource: this.field.texture,
        uVelocity: this.field.texture,
      },
    });
    this._resources.track(this._filter);
    this._stats.memoryBytes = this.field.memoryBytes;
  }

  public get velocity(): GpuField | null {
    return this._velocity;
  }

  public set velocity(field: GpuField | null) {
    this._assertLive();

    if (field !== null && (field.destroyed || field.units !== 'domain-per-second')) {
      throw new Error('FeedbackField velocity requires a live field in domain-per-second units.');
    }

    this._velocity = field;
  }

  public get source(): GpuField | null {
    return this._source;
  }

  public get sourceGain(): number {
    return this._gain;
  }

  public get stats(): FeedbackFieldStats {
    return this._stats;
  }

  public get destroyed(): boolean {
    return this._destroyed;
  }

  /**
   * Borrow a centered source rate in matching units. Existing history remains;
   * call reset explicitly when replacing the effect should discard it.
   */
  public setSource(source: GpuField | null, gain = 1): this {
    this._assertLive();
    validateFluidNumber(gain, 'feedback source gain', -1000, 1000);

    if (source !== null && (source.destroyed || source.layout !== 'center' || source.units !== this.field.units)) {
      throw new Error('FeedbackField source requires a live centered field with matching units.');
    }

    this._source = source;
    this._gain = gain;

    return this;
  }

  /** Queue seconds; excess bounded catch-up time is dropped explicitly. */
  public update(delta: number): void {
    this._assertLive();
    validateFluidNumber(delta, 'feedback delta', 0, 3600);

    if (this.paused) {
      return;
    }

    const sum = this._pendingTime + delta;
    const limit = this.fixedStep * this.maxSubsteps;

    this._pendingTime = Math.min(sum, limit);
    this._stats.droppedTime += Math.max(0, sum - limit);
  }

  /** Consume queued fixed steps, once across all cameras and consumers. */
  public execute(backend: RenderBackend): void {
    this._assertLive();

    if (!isVfxBackendAvailable(backend)) {
      this._stats.lastSteps = 0;
      this._stats.lastPasses = 0;
      this._stats.cpuSubmissionMs = 0;

      return;
    }

    const start = performance.now();

    this._stats.lastSteps = 0;
    this._stats.lastPasses = this.field.ready ? 0 : 2;
    this.field.prepare(backend);

    if (!this.paused && this._pendingTime + 1e-10 >= this.fixedStep) {
      this._validateParameters();
      this._source?.prepare(backend);
      this._velocity?.prepare(backend);
      this._updateUniforms();

      while (this._pendingTime + 1e-10 >= this.fixedStep && this._stats.lastSteps < this.maxSubsteps) {
        this._filter.setUniform('uSource', this._source?.texture ?? this.field.texture);
        this._filter.setUniform('uVelocity', this._velocity?.texture ?? this.field.texture);
        this._filter.apply(backend, this.field.texture, this.field.writeTexture);
        this.field.swap();
        this._pendingTime = Math.max(0, this._pendingTime - this.fixedStep);
        this._stats.lastSteps++;
        this._stats.lastPasses++;
        this._stats.steps++;
        this._stats.simulationTime += this.fixedStep;
      }
    }

    this._stats.cpuSubmissionMs = performance.now() - start;
  }

  public simulate(backend: RenderBackend, delta: number): void {
    this.update(delta);
    this.execute(backend);
  }

  /** Discard history and queued time; borrowed input fields are untouched. */
  public reset(): void {
    this._assertLive();
    this.field.reset();
    this._pendingTime = 0;
    this._stats.simulationTime = 0;
  }

  /** Resize history texels independently of all producers; resets history. */
  public resize(width: number, height: number): void {
    this._assertLive();

    if (width === this.field.width && height === this.field.height) {
      return;
    }

    this.field.resize(width, height);
    this._pendingTime = 0;
    this._stats.simulationTime = 0;
    this._stats.memoryBytes = this.field.memoryBytes;
  }

  public setBounds(bounds: GpuFieldBounds): void {
    this._assertLive();
    const generation = this.field.generation;

    this.field.setBounds(bounds);

    if (generation !== this.field.generation) {
      this._pendingTime = 0;
      this._stats.simulationTime = 0;
    }
  }

  public destroy(): void {
    if (this._destroyed) {
      return;
    }

    this._destroyed = true;
    this._source = null;
    this._velocity = null;
    this._resources.destroy();
  }

  private _updateUniforms(): void {
    this._evolution[0] = Math.exp(-this.decay * this.fixedStep);
    this._evolution[1] = this.decay === 0 ? this.fixedStep : -Math.expm1(-this.decay * this.fixedStep) / this.decay;
    this._evolution[2] = this._gain;
    this._evolution[3] = this.maxValue;
    this._flags[0] = this._source === null ? 0 : 1;
    this._flags[1] = this._velocity === null ? 0 : 1;
    this._flags[2] = this._velocity?.layout === 'staggered' ? 1 : 0;
    this._flags[3] = this.fixedStep;
    packDomain(this._historyDomain, this.field.bounds, this.field.bounds);
    packDomain(this._sourceDomain, this._source?.bounds ?? this.field.bounds, this.field.bounds);
    packDomain(this._velocityDomain, this._velocity?.bounds ?? this.field.bounds, this.field.bounds);
  }

  private _validateParameters(): void {
    validateFluidNumber(this.decay, 'feedback decay', 0, 100);
    validateFluidNumber(this.maxValue, 'feedback maxValue', 1e-4, 1024);
  }

  private _assertLive(): void {
    if (this._destroyed) {
      throw new Error('FeedbackField has been destroyed.');
    }
  }
}

const packDomain = (output: Float32Array, bounds: GpuFieldBounds, origin: GpuFieldBounds): void => {
  output[0] = bounds.x - origin.x;
  output[1] = bounds.y - origin.y;
  output[2] = bounds.width;
  output[3] = bounds.height;

  if (
    !Number.isFinite(output[0]) ||
    !Number.isFinite(output[1]) ||
    !Number.isFinite(output[2]) ||
    !Number.isFinite(output[3]) ||
    output[2] < 1e-20 ||
    output[3] < 1e-20
  ) {
    throw new RangeError('FeedbackField input domains require finite float32 relative coordinates and extents of at least 1e-20.');
  }
};
