import { Signal } from '#core/Signal';
import { Box3 } from '#math/Box3';
import { Vector3 } from '#math/Vector3';
import type { Geometry3D } from '#rendering/3d/Geometry3D';
import { type SpatialDrawContext, SpatialRenderNode3D } from '#rendering/3d/SpatialRenderNode3D';
import { observeNativeBackendLifetime } from '#rendering/observeNativeBackendLifetime';
import type { RenderTexture } from '#rendering/texture/RenderTexture';
import type { Texture } from '#rendering/texture/Texture';
import type { TextureRegion } from '#rendering/texture/TextureRegion';
import type { WebGl2Backend } from '#rendering/webgl2/WebGl2Backend';
import { WebGpuBackend } from '#rendering/webgpu/WebGpuBackend';
import type { ParticleColliders3D } from '#vfx/3d/collision/ParticleColliders3D';
import { GpuParticlePopulation3D } from '#vfx/3d/gpu/GpuParticlePopulation3D';
import { ParticleRenderer3D } from '#vfx/3d/rendering/ParticleRenderer3D';

import { CpuParticlePopulation3D, normalizeParticleSubEmission3D, type ParticleSimulation3D } from './CpuParticlePopulation3D';
import { MorphToShape3D } from './MorphToShape3D';
import { ParticleCheckpoint3D } from './ParticleCheckpoint3D';
import type { ParticleShape3D } from './ParticleShape3D';
import { finiteParticle3D, integerParticle3D, packParticleColor3D } from './particleState3D';
import type { ParticleDiagnostics3D, ParticleEmission3D, ParticleSnapshot3D, ParticleSystemOptions3D } from './particleTypes3D';
import { readSpatialNumber } from './spatialSampling';

interface PendingStep {
  readonly dt: number;
  readonly commands: Uint32Array;
  readonly count: number;
  readonly settings: ParticleSimulation3D;
}

type ParticleParameters = Pick<
  ParticleSystem3D,
  | 'geometry'
  | 'texture'
  | 'lifetime'
  | 'size'
  | 'color'
  | 'opacity'
  | 'angularVelocity'
  | 'drag'
  | 'collisionRadius'
  | 'softDistance'
  | 'nearFade'
  | 'stretch'
  | 'emissive'
  | 'lit'
  | 'fadeIn'
  | 'fadeOut'
  | 'shape'
  | 'morph'
> & { readonly sequence: number };

const emissionFloatMembers = [0, 1, 2, 4, 5, 6, 7, 8, 9, 10, 11, 16, 17] as const;

const particleParameters = (options: ParticleSystemOptions3D): ParticleParameters => ({
  geometry: options.geometry ?? null,
  texture: options.texture ?? null,
  lifetime: finiteParticle3D(options.lifetime ?? 2, 'Particle lifetime', 0.000001),
  size: finiteParticle3D(options.size ?? 0.1, 'Particle size', 0),
  color: integerParticle3D(options.color ?? 0xffffff, 'Particle color', 0, 0xffffff),
  opacity: finiteParticle3D(options.opacity ?? 1, 'Particle opacity', 0, 1),
  angularVelocity: finiteParticle3D(options.angularVelocity ?? 0, 'Angular velocity'),
  drag: finiteParticle3D(options.drag ?? 0, 'Particle drag', 0),
  collisionRadius: finiteParticle3D(options.collisionRadius ?? 0, 'Collision radius', 0),
  softDistance: finiteParticle3D(options.softDistance ?? 0, 'Soft distance', 0),
  nearFade: finiteParticle3D(options.nearFade ?? 0, 'Near fade', 0),
  stretch: finiteParticle3D(options.stretch ?? 0.03, 'Particle stretch', 0),
  emissive: finiteParticle3D(options.emissive ?? 0, 'Particle emission', 0, 65504),
  lit: options.lit ?? false,
  fadeIn: finiteParticle3D(options.fadeIn ?? 0, 'Fade in', 0, 1),
  fadeOut: finiteParticle3D(options.fadeOut ?? 0.2, 'Fade out', 0, 1),
  shape: options.shape ?? null,
  morph: options.morph ?? null,
  sequence: integerParticle3D(options.seed ?? 0, 'Particle seed', 0, 0xffffffff),
});

const validateParticleModes = (settings: Pick<ParticleSystem3D, 'execution' | 'simulationSpace' | 'transparency' | 'billboard'>): void => {
  if (
    !['auto', 'cpu', 'gpu'].includes(settings.execution) ||
    !['local', 'world'].includes(settings.simulationSpace) ||
    !['additive', 'weighted'].includes(settings.transparency) ||
    !['spherical', 'cylindrical', 'fixed', 'velocity', 'stretched'].includes(settings.billboard)
  ) {
    throw new RangeError('Unknown spatial particle execution, space or presentation mode.');
  }
};

const particleSheet = (options: ParticleSystemOptions3D): ParticleSystem3D['sheet'] => ({
  columns: integerParticle3D(options.sheet?.columns ?? 1, 'Sheet columns', 1, 4096),
  rows: integerParticle3D(options.sheet?.rows ?? 1, 'Sheet rows', 1, 4096),
  fps: finiteParticle3D(options.sheet?.fps ?? 0, 'Sheet rate', 0),
});

/**
 * Native spatial particles with specialized CPU/WebGPU populations and one shared effect lifecycle.
 * Add the node to a SpatialView root; call update(seconds) independently of camera visibility.
 * Auto uses CPU below 4096 slots and for WebGL2; larger WebGPU populations remain device-owned.
 */
export class ParticleSystem3D extends SpatialRenderNode3D implements ParticleSimulation3D {
  public readonly capacity: number;
  public readonly execution: 'auto' | 'cpu' | 'gpu';
  public readonly simulationSpace: 'local' | 'world';
  public override readonly transparency: 'additive' | 'weighted';
  public readonly billboard: 'spherical' | 'cylindrical' | 'fixed' | 'velocity' | 'stretched';
  private _geometry: Geometry3D | null;
  public readonly acceleration = new Vector3();
  public readonly velocity = new Vector3();
  public readonly onReset = new Signal<['clear' | 'device-loss']>();
  public readonly subEmission: ReturnType<typeof normalizeParticleSubEmission3D>;
  public readonly eventCapacity: number;
  public readonly maxEmittersPerStep: number;
  public readonly sheet: { readonly columns: number; readonly rows: number; readonly fps: number };
  public texture: Texture | RenderTexture | TextureRegion | null;
  public lifetime: number;
  public size: number;
  public color: number;
  public opacity: number;
  public angularVelocity: number;
  public drag: number;
  public colliders: ParticleColliders3D | null;
  public collisionRadius: number;
  public softDistance: number;
  public nearFade: number;
  public stretch: number;
  public emissive: number;
  public lit: boolean;
  public fadeIn: number;
  public fadeOut: number;
  /** Optional visual emission quality. Does not change update timing or existing particles. */
  public quality = 1;
  public readonly bounds: Box3 | null;

  private _shape: ParticleShape3D | null;
  private _morph: MorphToShape3D | null;
  private _cpu: CpuParticlePopulation3D | null = null;
  private _gpu: GpuParticlePopulation3D | null = null;
  private _backend: WebGl2Backend | WebGpuBackend | null = null;
  private _renderer: ParticleRenderer3D | null = null;
  private _releaseBackend: (() => void) | null = null;
  private readonly _commands: Uint32Array;
  private readonly _commandFloats: Float32Array;
  private readonly _pending: PendingStep[] = [];
  private readonly _checkpoints = new Set<ParticleCheckpoint3D>();
  private readonly _worldBounds = new Box3();
  private _commandCount = 0;
  private _requested = 0;
  private _sequence: number;
  private _version = 1;
  private _elapsed = 0;
  // At most five bounded generations. Each pair conservatively combines youngest age
  // and longest lifetime; f32 age addition matches both simulators without host readback.
  private readonly _drainAge = new Float32Array(5);
  private readonly _drainLifetime = new Float32Array(5);
  private _destroyingPopulation = false;
  private _pendingLifetime = 0;
  private _qualityRemainder = 0;

  public constructor(options: ParticleSystemOptions3D) {
    super();
    const parameters = particleParameters(options);
    this.capacity = integerParticle3D(options.capacity, 'Spatial particle capacity', 1, 0x00ffffff);
    this.execution = options.execution ?? 'auto';
    this.simulationSpace = options.simulationSpace ?? 'local';
    this.transparency = options.transparency ?? 'additive';
    this.billboard = options.billboard ?? 'spherical';

    validateParticleModes(this);

    this._geometry = parameters.geometry;
    this.texture = parameters.texture;
    this.lifetime = parameters.lifetime;
    this.size = parameters.size;
    this.color = parameters.color;
    this.opacity = parameters.opacity;
    this.angularVelocity = parameters.angularVelocity;
    this.drag = parameters.drag;

    if (options.velocity !== undefined) {
      this.velocity.copy(options.velocity);
    }

    if (options.acceleration !== undefined) {
      this.acceleration.copy(options.acceleration);
    }

    this.colliders = options.colliders ?? null;
    this.collisionRadius = parameters.collisionRadius;
    this.softDistance = parameters.softDistance;
    this.nearFade = parameters.nearFade;
    this.stretch = parameters.stretch;
    this.emissive = parameters.emissive;
    this.lit = parameters.lit;
    this.fadeIn = parameters.fadeIn;
    this.fadeOut = parameters.fadeOut;
    const subEmission = normalizeParticleSubEmission3D(options.subEmission);
    this.subEmission = subEmission === null ? null : Object.freeze(subEmission);
    this.eventCapacity = integerParticle3D(
      options.eventCapacity ?? (this.subEmission === null ? 0 : Math.min(this.capacity, 4096)),
      'Event capacity',
      0,
      this.capacity,
    );
    this.maxEmittersPerStep = integerParticle3D(options.maxEmittersPerStep ?? 1024, 'Emitter command capacity', 1, 4096);
    this._commands = new Uint32Array(this.maxEmittersPerStep * 20);
    this._commandFloats = new Float32Array(this._commands.buffer, this._commands.byteOffset, this._commands.length);
    this._sequence = parameters.sequence;
    this._shape = parameters.shape;
    this._morph = parameters.morph;
    this.bounds = options.bounds?.clone() ?? null;
    this.sheet = particleSheet(options);
    this._validateStep();

    if (this.execution === 'cpu' || (this.execution === 'auto' && this.capacity < 4096)) {
      this._cpu = new CpuParticlePopulation3D(this.capacity, this.eventCapacity);
    }
  }

  public get geometry(): Geometry3D | null {
    return this._geometry;
  }

  public get shape(): ParticleShape3D | null {
    return this._shape;
  }

  public get morph(): MorphToShape3D | null {
    return this._morph;
  }

  public get elapsed(): number {
    return this._elapsed;
  }

  /** Exact for CPU execution; null denotes device ownership, never a stale host count. */
  public get activeCount(): number | null {
    return this._cpu?.count ?? null;
  }

  /** Conservative drain contract usable without a count readback. */
  public get hasParticles(): boolean {
    return this._commandCount > 0 || (this._cpu !== null ? this._cpu.count > 0 : this._drainLifetime.some(lifetime => lifetime > 0));
  }

  /** @internal Borrowed device resources for the native VFX draw implementation. */
  public get gpuPopulation(): GpuParticlePopulation3D | null {
    return this._gpu;
  }

  public setShape(shape: ParticleShape3D | null): this {
    this._assertPopulationAlive();
    this._validateWorldGeometry(shape, this._morph);
    this._shape = shape;
    this.markChanged();

    return this;
  }

  public setMorph(morph: MorphToShape3D | null): this {
    this._assertPopulationAlive();
    this._validateWorldGeometry(this._shape, morph);
    this._morph = morph;
    this.markChanged();

    return this;
  }

  /** Commands snapshot their transforms and attributes; several emitters can share this population. */
  public emit(count: number, options: ParticleEmission3D = {}): void {
    this._assertPopulationAlive();
    integerParticle3D(count, 'Particle emission count', 0, 0xffffffff);
    this._validateWorldGeometry(this._shape, this._morph);
    finiteParticle3D(this.quality, 'Particle quality', 0, 1);
    const admitted = count * this.quality + this._qualityRemainder;
    count = Math.floor(admitted);
    const remainder = admitted - count;

    if (count === 0) {
      this._qualityRemainder = remainder;

      return;
    }

    if (this._commandCount >= this.maxEmittersPerStep || this._requested + count > 0xffffffff) {
      throw new RangeError('Spatial particle emission exceeds its bounded per-step command capacity.');
    }

    const o = this._commandCount * 20;
    const f = this._commandFloats;
    const w = this._commands;
    const position = options.position;
    const velocity = options.velocity ?? this.velocity;
    f[o] = finiteParticle3D(position?.x ?? 0, 'Emission X');
    f[o + 1] = finiteParticle3D(position?.y ?? 0, 'Emission Y');
    f[o + 2] = finiteParticle3D(position?.z ?? 0, 'Emission Z');
    f[o + 4] = finiteParticle3D(velocity.x, 'Velocity X');
    f[o + 5] = finiteParticle3D(velocity.y, 'Velocity Y');
    f[o + 6] = finiteParticle3D(velocity.z, 'Velocity Z');
    const lifetime = this._writeEmissionAppearance(o, options);
    w[o + 13] = integerParticle3D(options.seed ?? this._sequence, 'Emission seed', 0, 0xffffffff);
    w[o + 14] = integerParticle3D(options.emitterId ?? 0, 'Emitter identity', 0, 0xffffffff);
    w[o + 15] = this._requested;
    f[o + 16] = finiteParticle3D(options.radius ?? 0, 'Emission radius', 0);
    f[o + 17] = finiteParticle3D(options.spread ?? 0, 'Emission velocity spread', 0);
    f[o + 18] = f[o + 19] = 0;

    if (this.simulationSpace === 'world') {
      this._transformCommand(o);
    }

    for (const member of emissionFloatMembers) {
      if (!Number.isFinite(f[o + member])) {
        throw new RangeError('Spatial particle emission products must fit finite Float32 values.');
      }
    }

    w[o + 3] = count;
    this._qualityRemainder = remainder;
    this._sequence = (this._sequence + count) >>> 0;
    this._commandCount++;
    this._requested += count;
    this._pendingLifetime = Math.max(this._pendingLifetime, Math.fround(lifetime));
    this.markChanged();
  }

  /** Simulation time is independent of all view renders; camera-only redraws never advance particles. */
  public update(deltaSeconds: number): void {
    this._assertPopulationAlive();
    finiteParticle3D(deltaSeconds, 'Spatial particle delta', 0, 60);
    this._validateStep();

    if (this._gpu !== null) {
      this._gpu.step(deltaSeconds, this._commands, this._commandCount, this);
    } else if (this._cpu !== null) {
      this._cpu.step(deltaSeconds, this._commands, this._commandCount, this);
    } else if (this._pending.length < 64) {
      this._pending.push({
        dt: deltaSeconds,
        commands: this._commands.slice(0, this._commandCount * 20),
        count: this._commandCount,
        settings: this._snapshotSettings(),
      });
    } else if (this.execution === 'auto') {
      // Hidden populations must keep progressing even when no view has prepared them.
      this._cpu = new CpuParticlePopulation3D(this.capacity, this.eventCapacity);
      this._replayPending();
      this._cpu.step(deltaSeconds, this._commands, this._commandCount, this);
    } else {
      throw new RangeError(
        'Explicit GPU particles require initialize(backend) before more than 64 queued updates; no steps were discarded.',
      );
    }

    this._elapsed += deltaSeconds;
    this._advanceDrain(deltaSeconds);
    this._commandCount = this._requested = this._pendingLifetime = 0;
    this._version++;
    this.markChanged();
  }

  /** Initialize explicitly before long offscreen GPU simulation; view rendering also prepares automatically. */
  public initialize(backend: WebGl2Backend | WebGpuBackend): this {
    this.prepareSpatial(backend);

    return this;
  }

  public override prepareSpatial(backend: WebGl2Backend | WebGpuBackend): void {
    this._assertPopulationAlive();

    this._validateBackend(backend);

    if (this._cpu === null && this._gpu === null) {
      if (backend instanceof WebGpuBackend && this.execution !== 'cpu' && this._supportsGpu(backend)) {
        this._gpu = new GpuParticlePopulation3D(
          backend,
          this.capacity,
          this.eventCapacity,
          this.maxEmittersPerStep,
          this.geometry?.indexCount ?? 6,
        );
      } else {
        if (this.execution === 'gpu') {
          throw new RangeError('Spatial particle capacity exceeds this WebGPU device storage limits.');
        }

        this._cpu = new CpuParticlePopulation3D(this.capacity, this.eventCapacity);
      }
    }

    if (this._backend === null) {
      this._backend = backend;
      const lose = (): void => this._loseDevice();
      this._releaseBackend = observeNativeBackendLifetime(backend, lose, () => {
        this._backend = this._releaseBackend = null;
        lose();
      });
    }

    this._gpu?.setDrawVertices(this.geometry?.indexCount ?? 6);
    this._replayPending();

    if (this._commandCount > 0) {
      this.update(0);
    }

    this._renderer ??= new ParticleRenderer3D(backend, this);
  }

  public override drawSpatial(context: SpatialDrawContext): void {
    this._validatePresentation();

    if (this.bounds !== null && !context.camera.frustum.intersectsBox(this.getWorldBounds(this._worldBounds))) {
      return;
    }

    if (this._renderer === null) {
      throw new Error('Prepare spatial particles before drawing them.');
    }

    this._renderer.draw(context, this._cpu, this._gpu, this._version);
  }

  public override getWorldBounds(out: Box3): Box3 {
    if (this.bounds === null) {
      out.min.set(-Infinity, -Infinity, -Infinity);
      out.max.set(Infinity, Infinity, Infinity);

      return out;
    }

    out.copy(this.bounds);

    if (this.simulationSpace === 'local') {
      out.applyMatrix4(this.getWorldMatrix());
    }

    return out;
  }

  public clearParticles(): void {
    this._assertPopulationAlive();
    this._cpu?.clear();
    this._gpu?.clear();
    this._pending.length = 0;
    this._commandCount = this._requested = this._pendingLifetime = this._elapsed = this._qualityRemainder = 0;
    this._drainAge.fill(0);
    this._drainLifetime.fill(0);
    this._version++;
    this.markChanged();
    this.onReset.dispatch('clear');
  }

  public async readDiagnostics(): Promise<ParticleDiagnostics3D> {
    this._assertPopulationAlive();

    if (this._gpu !== null) {
      return this._gpu.readDiagnostics();
    }

    if (this._cpu !== null) {
      return { ...this._cpu.stats };
    }

    throw new Error('Spatial particle execution has not been initialized.');
  }

  /** Explicit optional readback for diagnostics; GPU simulation/rendering never call it. */
  public async readParticles(): Promise<readonly ParticleSnapshot3D[]> {
    this._assertPopulationAlive();

    if (this._cpu !== null) {
      return this._cpu.readState();
    }

    if (this._gpu === null) {
      throw new Error('Spatial particle execution has not been initialized.');
    }

    const { state, arena, bank } = await this._gpu.readState();
    const f = new Float32Array(state.buffer, state.byteOffset, state.length);
    const result: ParticleSnapshot3D[] = [];

    for (let i = 0; i < readSpatialNumber(arena, 0); i++) {
      const slot = readSpatialNumber(arena, 32 + this.capacity * (1 + bank) + i);
      const at = (member: number): number => member * this.capacity + slot;
      result.push({
        slot,
        position: [readSpatialNumber(f, at(0)), readSpatialNumber(f, at(1)), readSpatialNumber(f, at(2))],
        age: readSpatialNumber(f, at(3)),
        velocity: [readSpatialNumber(f, at(4)), readSpatialNumber(f, at(5)), readSpatialNumber(f, at(6))],
        lifetime: readSpatialNumber(f, at(7)),
        size: [readSpatialNumber(f, at(8)), readSpatialNumber(f, at(9))],
        rotation: readSpatialNumber(f, at(10)),
        color: readSpatialNumber(state, at(12)),
        seed: readSpatialNumber(state, at(13)),
        emitterId: readSpatialNumber(state, at(14)),
        generation: readSpatialNumber(state, at(15)) & 65535,
        depth: (readSpatialNumber(state, at(15)) >>> 16) & 255,
      });
    }

    return result;
  }

  /**
   * Owns simulation state, allocation, event counters, seed sequence and conservative drain state.
   * Live/borrowed controls (forces, morph, colliders, textures) remain current on restoration.
   * Replay is deterministic for identical subsequent controls and steps on the same backend;
   * device allocation order and floating-point arithmetic need not agree across adapters.
   */
  public captureCheckpoint(): ParticleCheckpoint3D {
    this._assertPopulationAlive();

    if (this._pending.length > 0 || this._commandCount > 0) {
      throw new Error('Advance pending spatial particle commands before capturing a checkpoint.');
    }

    const cpu = this._cpu?.capture();
    const gpu = this._gpu?.checkpoint();

    if (cpu === undefined && gpu === undefined) {
      throw new Error('Initialize spatial particles before capturing a checkpoint.');
    }

    const ownerCpu = this._cpu;
    const ownerGpu = this._gpu;
    const elapsed = this._elapsed;
    const drainAge = [...this._drainAge];
    const drainLifetime = [...this._drainLifetime];
    const sequence = this._sequence;
    const quality = this._qualityRemainder;
    const bytes = gpu?.bytes ?? (cpu === undefined ? 0 : cpu.state.byteLength + cpu.alive.byteLength + cpu.free.byteLength);
    const checkpoint = new ParticleCheckpoint3D(
      this,
      bytes,
      () => {
        this._assertPopulationAlive();

        if (ownerCpu !== this._cpu || ownerGpu !== this._gpu) {
          throw new Error('Spatial checkpoint was invalidated by execution-resource replacement.');
        }

        if (cpu !== undefined && ownerCpu !== null) {
          ownerCpu.restore(cpu);
        }

        if (gpu !== undefined && ownerGpu !== null) {
          ownerGpu.restore(gpu);
        }

        this._pending.length = 0;
        this._commandCount = this._requested = this._pendingLifetime = 0;
        this._elapsed = elapsed;
        this._drainAge.set(drainAge);
        this._drainLifetime.set(drainLifetime);
        this._sequence = sequence;
        this._qualityRemainder = quality;
        this._version++;
        this.markChanged();
      },
      () => {
        gpu?.destroy();
        this._checkpoints.delete(checkpoint);
      },
    );
    this._checkpoints.add(checkpoint);

    return checkpoint;
  }

  public restoreCheckpoint(checkpoint: ParticleCheckpoint3D): void {
    this._assertPopulationAlive();
    checkpoint.restore(this);
  }

  public override destroy(): void {
    if (this.destroyed || this._destroyingPopulation) {
      return;
    }

    this._destroyingPopulation = true;
    const errors: unknown[] = [];

    const release = (dispose: () => void): void => {
      try {
        dispose();
      } catch (error) {
        errors.push(error);
      }
    };

    release(() => this._releaseBackend?.());
    this._backend = this._releaseBackend = null;

    for (const checkpoint of this._checkpoints) {
      release(() => checkpoint.destroy());
    }

    this._checkpoints.clear();
    release(() => this._renderer?.destroy());
    this._renderer = null;
    release(() => this._gpu?.destroy());
    this._gpu = null;
    this._cpu = null;
    this._pending.length = 0;
    this._commands.fill(0);
    this._commandCount = this._requested = this._pendingLifetime = 0;
    this._drainAge.fill(0);
    this._drainLifetime.fill(0);
    this._geometry = null;
    this._shape = this._morph = null;
    this.colliders = this.texture = null;
    release(() => super.destroy());
    release(() => this.onReset.destroy());

    if (errors.length > 0) {
      throw errors.length === 1 ? errors[0] : new AggregateError(errors, 'Spatial particle teardown failed.');
    }
  }

  private _loseDevice(): void {
    if (this.destroyed || this._destroyingPopulation) {
      return;
    }

    this._renderer?.destroy();
    this._renderer = null;

    if (this._gpu !== null) {
      for (const checkpoint of this._checkpoints) {
        checkpoint.destroy();
      }

      this._gpu.destroy();
      this._gpu = null;
      this._pending.length = 0;
      this._commandCount = this._requested = this._pendingLifetime = 0;
      this._drainAge.fill(0);
      this._drainLifetime.fill(0);
      this.onReset.dispatch('device-loss');
    }

    this._markSimulationChanged();
  }

  private _markSimulationChanged(): void {
    if (!this.destroyed) {
      this._version++;
      this.markChanged();
    }
  }

  private _validateBackend(backend: WebGl2Backend | WebGpuBackend): void {
    if (backend._isDestroyed || (backend instanceof WebGpuBackend ? backend.deviceLost : backend.contextLost)) {
      throw new Error('The spatial particle backend is lost or destroyed.');
    }

    if (this._backend !== null && this._backend !== backend) {
      throw new Error('A spatial particle population belongs to one native backend.');
    }

    if (
      backend instanceof WebGpuBackend &&
      (this.capacity * 64 > backend.device.limits.maxStorageBufferBindingSize ||
        (32 + this.capacity * 3) * 4 > backend.device.limits.maxStorageBufferBindingSize)
    ) {
      throw new RangeError('Spatial particle presentation exceeds this WebGPU device storage limits.');
    }

    if (this.execution === 'gpu' && !(backend instanceof WebGpuBackend)) {
      throw new Error('Explicit GPU-owned spatial simulation requires WebGPU. Select auto or cpu for WebGL2.');
    }
  }

  private _supportsGpu(backend: WebGpuBackend): boolean {
    const limits = backend.device.limits;

    return (
      this.capacity * 64 <= limits.maxStorageBufferBindingSize &&
      (32 + this.capacity * 3) * 4 <= limits.maxStorageBufferBindingSize &&
      this.maxEmittersPerStep * 80 <= limits.maxStorageBufferBindingSize &&
      Math.max(1, this.eventCapacity) * 64 <= limits.maxStorageBufferBindingSize &&
      Math.ceil(this.capacity / 64) <= limits.maxComputeWorkgroupsPerDimension &&
      limits.maxStorageBuffersPerShaderStage >= 6
    );
  }

  private _replayPending(): void {
    const execution = this._gpu ?? this._cpu;

    if (execution === null) {
      return;
    }

    // Remove only after a successful step; a failure cannot silently discard later commands.
    while (this._pending.length > 0) {
      const pending = this._pending[0];

      if (pending === undefined) {
        break;
      }

      execution.step(pending.dt, pending.commands, pending.count, pending.settings);
      this._pending.shift();
    }
  }

  private _snapshotSettings(): ParticleSimulation3D {
    const source = this._morph;
    const morph =
      source === null
        ? null
        : new MorphToShape3D(source.correspondence, {
            duration: source.duration,
            progress: source.progress,
            dispersion: source.dispersion,
            stagger: source.stagger,
            seed: source.seed,
            blendColors: source.blendColors,
          });

    if (source !== null && morph !== null) {
      morph.sourceOffset.copy(source.sourceOffset);
      morph.targetOffset.copy(source.targetOffset);
    }

    return {
      acceleration: this.acceleration.clone(),
      drag: this.drag,
      collisionRadius: this.collisionRadius,
      colliders: this.colliders?.clone() ?? null,
      shape: this._shape,
      morph,
      subEmission: this.subEmission,
    };
  }

  private _advanceDrain(delta: number): void {
    const rule = this.subEmission;
    const dt = Math.fround(delta);

    for (let depth = this._drainLifetime.length - 1; depth >= 0; depth--) {
      const lifetime = readSpatialNumber(this._drainLifetime, depth);

      if (lifetime <= 0) {
        continue;
      }

      if (rule !== null && rule.count > 0 && depth < rule.maxDepth && this.eventCapacity > 0) {
        this._drainLifetime[depth + 1] = Math.max(readSpatialNumber(this._drainLifetime, depth + 1), rule.lifetime);
        this._drainAge[depth + 1] = 0;
      }

      const age = Math.fround(readSpatialNumber(this._drainAge, depth) + dt);
      this._drainAge[depth] = age;

      if (age >= lifetime) {
        this._drainLifetime[depth] = 0;
      }
    }

    if (this._pendingLifetime > 0) {
      this._drainLifetime[0] = Math.max(readSpatialNumber(this._drainLifetime, 0), this._pendingLifetime);
      this._drainAge[0] = 0;
    }
  }

  private _validateWorldGeometry(shape: ParticleShape3D | null, morph: MorphToShape3D | null): void {
    if (this.simulationSpace !== 'world' || (shape === null && morph === null)) {
      return;
    }

    const elements = this.getWorldMatrix().elements;

    for (let index = 0; index < 16; index++) {
      if (elements[index] !== (index % 5 === 0 ? 1 : 0)) {
        throw new Error(
          'World-space sampled shapes and morphs require an identity world transform; use local simulation for transformed surfaces.',
        );
      }
    }
  }

  private _writeEmissionAppearance(o: number, options: ParticleEmission3D): number {
    const f = this._commandFloats;
    const w = this._commands;
    const lifetime = finiteParticle3D(options.lifetime ?? this.lifetime, 'Emission lifetime', 0.000001);
    f[o + 7] = lifetime;
    const size = finiteParticle3D(options.size ?? this.size, 'Emission size', 0);
    f[o + 8] = size * finiteParticle3D(options.scale?.x ?? 1, 'Emission scale X', 0);
    f[o + 9] = size * finiteParticle3D(options.scale?.y ?? 1, 'Emission scale Y', 0);
    f[o + 10] = finiteParticle3D(options.rotation ?? 0, 'Emission rotation');
    f[o + 11] = finiteParticle3D(options.angularVelocity ?? this.angularVelocity, 'Emission angular velocity');
    w[o + 12] = packParticleColor3D(
      integerParticle3D(options.color ?? this.color, 'Emission color', 0, 0xffffff),
      finiteParticle3D(options.opacity ?? this.opacity, 'Emission opacity', 0, 1),
    );

    return lifetime;
  }

  private _transformCommand(offset: number): void {
    const matrix = this.getWorldMatrix().elements;
    const f = this._commandFloats;

    for (const base of [offset, offset + 4]) {
      const x = readSpatialNumber(f, base);
      const y = readSpatialNumber(f, base + 1);
      const z = readSpatialNumber(f, base + 2);
      const point = base === offset;
      f[base] =
        readSpatialNumber(matrix, 0) * x +
        readSpatialNumber(matrix, 4) * y +
        readSpatialNumber(matrix, 8) * z +
        (point ? readSpatialNumber(matrix, 12) : 0);
      f[base + 1] =
        readSpatialNumber(matrix, 1) * x +
        readSpatialNumber(matrix, 5) * y +
        readSpatialNumber(matrix, 9) * z +
        (point ? readSpatialNumber(matrix, 13) : 0);
      f[base + 2] =
        readSpatialNumber(matrix, 2) * x +
        readSpatialNumber(matrix, 6) * y +
        readSpatialNumber(matrix, 10) * z +
        (point ? readSpatialNumber(matrix, 14) : 0);
    }

    f[offset + 8] =
      readSpatialNumber(f, offset + 8) *
      Math.hypot(readSpatialNumber(matrix, 0), readSpatialNumber(matrix, 1), readSpatialNumber(matrix, 2));
    f[offset + 9] =
      readSpatialNumber(f, offset + 9) *
      Math.hypot(readSpatialNumber(matrix, 4), readSpatialNumber(matrix, 5), readSpatialNumber(matrix, 6));
  }

  private _validateStep(): void {
    finiteParticle3D(this.acceleration.x, 'Acceleration X');
    finiteParticle3D(this.acceleration.y, 'Acceleration Y');
    finiteParticle3D(this.acceleration.z, 'Acceleration Z');
    finiteParticle3D(this.drag, 'Drag', 0);
    finiteParticle3D(this.collisionRadius, 'Collision radius', 0);
    this._validateWorldGeometry(this._shape, this._morph);
    this._validatePresentation();
  }

  private _validatePresentation(): void {
    finiteParticle3D(this.softDistance, 'Soft distance', 0);
    finiteParticle3D(this.nearFade, 'Near fade', 0);
    finiteParticle3D(this.emissive, 'Emission', 0, 65504);

    if (this.softDistance > 0 && this.transparency !== 'weighted') {
      throw new Error('Soft particles require weighted transparency; additive drawing uses hard depth testing.');
    }

    finiteParticle3D(this.stretch, 'Particle stretch', 0);
    finiteParticle3D(this.fadeIn, 'Fade in', 0, 1);
    finiteParticle3D(this.fadeOut, 'Fade out', 0, 1);
  }

  private _assertPopulationAlive(): void {
    if (this.destroyed || this._destroyingPopulation) {
      throw new Error('Spatial particle population has been destroyed.');
    }
  }
}
