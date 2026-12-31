/// <reference types="@webgpu/types" />

import type { Matrix } from '#math/Matrix';
import type { WebGpuBackend } from '#rendering/webgpu/WebGpuBackend';

import type { GpuParticleFieldBindings, GpuParticleFieldSource, GpuParticleFluidExchange } from '#vfx/particles/GpuParticleFieldBindings';
import type { GpuParticleDiagnostics, GpuParticleEmissionOptions, GpuParticleProgram } from '#vfx/particles/GpuParticleProgram';
import type { GpuTrailSettings } from '#vfx/particles/renderModes/ParticleRenderMode';
import { ParticleSurfaceTriangles } from '#vfx/particles/sampling/ParticleSurface';

import { composeParticlePopulationSource } from './composeParticlePopulationSource';
import { validateGpuParticleEmission } from './validateGpuParticleEmission';
import { validateGpuParticleStep } from './validateGpuParticleStep';

const within = (value: number, max: number): boolean => value >= 0 && value <= max;

/** Velocity influence, restitution, friction, kill flag, contact radius and tracing iterations, validated. */
const fieldParameters = (bindings: GpuParticleFieldBindings): [number, number, number, number, number, number] => {
  const {
    velocityInfluence: influence = 1,
    collisionRestitution: restitution = 0.5,
    collisionFriction: friction = 0,
    collisionRadius: radius = 0,
    collisionIterations: iterations = 16,
    collisionResponse: response = 'bounce',
  } = bindings;

  if (!within(influence, 1e6) || !within(restitution, 1) || !within(friction, 1) || !within(radius, 1e6)) {
    throw new RangeError('Particle field influence and radius must be finite and nonnegative, restitution and friction in [0, 1].');
  }

  if (!Number.isInteger(iterations) || iterations < 1 || iterations > 64 || (response !== 'bounce' && response !== 'kill')) {
    throw new RangeError("Particle collision iterations must be 1 through 64 and response 'bounce' or 'kill'.");
  }

  return [influence, restitution, friction, response === 'kill' ? 1 : 0, radius, iterations];
};

/** A device-resident copy of a population's state; destroy its buffers when it is no longer needed. @internal */
export interface ParticlePopulationState {
  readonly device: GPUDevice;
  readonly program: GpuParticleProgram;
  readonly buffers: readonly GPUBuffer[];
  readonly step: number;
  readonly readBank: number;
  readonly elapsed: number;
  readonly layout: string;
  readonly publish: () => void;
}

/** Emission commands one step accepts; enough for hundreds of emitters sharing one population. */
const maxEmissions = 256;
const emissionBase = 72;
/** Texels per row of the surface texture; each triangle takes two rgba32float texels. */
const surfaceRowTexels = 4096;
const frameBytes = (emissionBase + maxEmissions * 8) * 4;
// A function: the WebGPU globals do not exist where this module is imported without WebGPU.
const copyable = (): number => GPUBufferUsage.COPY_SRC | GPUBufferUsage.COPY_DST;
const particleBytes = 80;
const arenaHeaderBytes = 160;
const workgroupSize = 64;
type Entry =
  | 'initialize'
  | 'begin'
  | 'simulate'
  | 'reserveEvents'
  | 'spawnEvents'
  | 'reserveHost'
  | 'spawnHost'
  | 'finalize'
  | 'trails'
  | 'boundsReset'
  | 'bounds';

/** Optional compute work compiled into a population's shader and recorded after each step. @internal */
export interface ParticleGpuExtension {
  /** WGSL appended to the population shader; entry points must be listed in the population's entry type. */
  readonly source: string;
  /** Called while the step's commands are recorded, after the compact list and indirect arguments are final. */
  record(encoder: GPUCommandEncoder, population: ParticleGpuPopulation): void;
}

/** Resources of the optional fluid exchange entry point, created on first binding. */
interface ExchangeState {
  readonly pipeline: GPUComputePipeline;
  readonly uniform: GPUBuffer;
  readonly stateGroup: GPUBindGroup;
  accumulator: GPUBuffer | null;
  /** Bind groups by velocity view, then solids view. */
  groups: WeakMap<GPUTextureView, WeakMap<GPUTextureView, GPUBindGroup>>;
  active: GPUBindGroup | null;
}

interface SharedProgram {
  readonly shader: GPUShaderModule;
  readonly layout: GPUBindGroupLayout;
  readonly fieldLayout: GPUBindGroupLayout;
  readonly pipelineLayout: GPUPipelineLayout;
  readonly pipelines: Map<Entry, GPUComputePipeline>;
  /** Live populations using this specialization; the last one to go drops it from the cache. */
  users: number;
}

interface SharedDeviceResources {
  readonly zeroFieldView: GPUTextureView;
  readonly programs: Map<string, SharedProgram>;
  /** Steps of every population on this device since the last submission; one queue.submit for all of them. */
  encoder: GPUCommandEncoder | null;
  submission: number;
}

const submitShared = (device: GPUDevice, shared: SharedDeviceResources): void => {
  const encoder = shared.encoder;

  if (encoder !== null) {
    shared.encoder = null;
    shared.submission++;
    device.queue.submit([encoder.finish()]);
  }
};

// Immutable compiled programs and layouts are shared per device and exact specialization, so
// repeated effects create only their own buffers. Entries live as long as the device.
const sharedResources = new WeakMap<GPUDevice, SharedDeviceResources>();

const populationBufferType = (binding: number): GPUBufferBindingType => {
  if (binding === 0) {
    return 'uniform';
  }

  return binding === 4 ? 'read-only-storage' : 'storage';
};

/** Packed device execution state owned by one existing ParticleSystem. @internal */
export class ParticleGpuPopulation {
  public readonly instanceStrideBytes = 40;
  public readonly instanceIndirectOffset = 64;
  /** Byte offset of the per-instance `[velocity.x, velocity.y, stage, 0]` records when the program exports motion. */
  public readonly motionOffsetBytes: number;
  public readonly trailStrideBytes = 20;
  public readonly trailIndirectOffset = 128;
  public readonly instanceBuffer: GPUBuffer;
  public readonly trailBuffer: GPUBuffer;
  public readonly indirectBuffer: GPUBuffer;
  public readonly device: GPUDevice;
  public readonly capacity: number;
  public readonly program: GpuParticleProgram;
  public readonly byteLength: number;
  public lastDispatchCount = 0;
  public lastUploadCount = 0;
  public lastUploadBytes = 0;

  private readonly _trail: GpuTrailSettings | null;
  private readonly _extension: ParticleGpuExtension | null;
  private readonly _dispatchArguments: GPUBuffer;
  private readonly _particles: GPUBuffer;
  private readonly _attributes: GPUBuffer;
  private readonly _frame: GPUBuffer;
  private readonly _buffers: GPUBuffer[] = [];
  private readonly _code: string;
  /** Every buffer that carries simulation state from one step to the next. */
  private readonly _state: GPUBuffer[];
  private readonly _shared: SharedProgram;
  private readonly _deviceResources: SharedDeviceResources;
  private _recordedSubmission = -1;
  private _borrowsFields = false;
  private readonly _softwareAdapter: boolean;
  private readonly _bindGroup: GPUBindGroup;
  private readonly _zeroFieldView: GPUTextureView;
  private _surface: ParticleSurfaceTriangles | null = null;
  private _surfaceTexture: GPUTexture | null = null;
  private _surfaceView: GPUTextureView | null = null;
  private _fieldBindGroup: GPUBindGroup;
  private _exchange: ExchangeState | null = null;
  /** Bind groups keyed by each field view in binding order. */
  private readonly _fieldGroups = new WeakMap<GPUTextureView, unknown>();
  private readonly _frameData = new ArrayBuffer(frameBytes);
  private readonly _floats = new Float32Array(this._frameData);
  private readonly _words = new Uint32Array(this._frameData);
  private _readBank = 0;
  private _commandCount = 0;
  private _requested = 0;
  private _epoch = 0;
  private _step = 0;
  private _elapsed = 0;
  private _destroyed = false;

  public constructor(
    device: GPUDevice,
    capacity: number,
    program: GpuParticleProgram,
    trail: GpuTrailSettings | null = null,
    extension: ParticleGpuExtension | null = null,
  ) {
    if (!Number.isInteger(capacity) || capacity < 1 || capacity > 1_048_576) {
      throw new RangeError('GPU particle capacity must be an integer from 1 through 1048576.');
    }

    this.device = device;
    this._extension = extension;
    this._trail = trail;
    this.capacity = capacity;
    this.program = program;
    this.motionOffsetBytes = capacity * 40;
    const particleSize = capacity * particleBytes;
    const attributeSize = Math.max(4, (capacity + program.eventCapacity) * program.attributeNames.length * 4);
    const arenaSize = arenaHeaderBytes + capacity * 12;
    const sizes = [
      frameBytes,
      particleSize,
      arenaSize,
      program.eventCapacity * 96,
      program.copyData().byteLength,
      capacity * (program.exportMotion ? 56 : 40),
      attributeSize,
      trail === null ? 16 : capacity * (trail.points + 1) * 16,
      trail === null ? 4 : capacity * trail.points * 120,
    ];

    if (device.limits.maxStorageBuffersPerShaderStage < 8) {
      throw new RangeError('GPU particle programs require eight storage buffer bindings per compute stage.');
    }

    const maxStorage = device.limits.maxStorageBufferBindingSize;
    const maxBuffer = device.limits.maxBufferSize;

    if (sizes.some(size => size > maxBuffer) || sizes.slice(1).some(size => size > maxStorage)) {
      throw new RangeError('GPU particle population exceeds the active device buffer limits.');
    }

    if (Math.ceil(capacity / workgroupSize) > device.limits.maxComputeWorkgroupsPerDimension) {
      throw new RangeError('GPU particle population exceeds the active device dispatch limit.');
    }

    this.byteLength = sizes.reduce((sum, size) => sum + size, 32);
    this._dispatchArguments = this._buffer(32, GPUBufferUsage.COPY_DST | GPUBufferUsage.INDIRECT, 'dispatch-arguments');
    this._frame = this._buffer(frameBytes, GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST, 'frame');
    this._particles = this._buffer(particleSize, GPUBufferUsage.STORAGE | copyable(), 'state');
    this.indirectBuffer = this._buffer(arenaSize, GPUBufferUsage.STORAGE | GPUBufferUsage.INDIRECT | copyable(), 'arena');
    const events = this._buffer(program.eventCapacity * 96, GPUBufferUsage.STORAGE, 'events');
    const programData = program.copyData();
    const config = this._buffer(programData.byteLength, GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST, 'program');

    this.instanceBuffer = this._buffer(sizes[5]!, GPUBufferUsage.STORAGE | GPUBufferUsage.VERTEX | copyable(), 'instances');
    this._attributes = this._buffer(attributeSize, GPUBufferUsage.STORAGE | copyable(), 'attributes');
    const history = this._buffer(sizes[7]!, GPUBufferUsage.STORAGE | copyable(), 'history');
    this.trailBuffer = this._buffer(sizes[8]!, GPUBufferUsage.STORAGE | GPUBufferUsage.VERTEX | copyable(), 'ribbons');
    this._state = [this._particles, this.indirectBuffer, this.instanceBuffer, this._attributes, history, this.trailBuffer];
    device.queue.writeBuffer(config, 0, programData);
    // Older engines lack GPUDevice.adapterInfo; they run the hardware strategy.
    const adapterInfo = device.adapterInfo as GPUAdapterInfo | undefined;

    this._softwareAdapter = adapterInfo?.isFallbackAdapter ?? false;
    const code = composeParticlePopulationSource(program, trail, this._softwareAdapter ? 'software' : 'hardware', extension?.source);
    this._code = code;
    let deviceResources = sharedResources.get(device);

    if (deviceResources === undefined) {
      const zeroField = device.createTexture({
        label: 'particle-zero-field',
        size: [1, 1],
        format: 'rgba16float',
        usage: GPUTextureUsage.TEXTURE_BINDING,
      });

      deviceResources = { zeroFieldView: zeroField.createView(), programs: new Map(), encoder: null, submission: 0 };
      sharedResources.set(device, deviceResources);
    }

    let shared = deviceResources.programs.get(code);

    if (shared === undefined) {
      // No minBindingSize: capacity-dependent sizes would prevent sharing; dispatch validates them.
      const layout = device.createBindGroupLayout({
        label: 'particle-population',
        entries: sizes.map((_size, binding) => ({
          binding,
          visibility: GPUShaderStage.COMPUTE,
          buffer: { type: populationBufferType(binding) },
        })),
      });
      const fieldLayout = device.createBindGroupLayout({
        entries: [0, 1, 2, 3, 4, 5].map(binding => ({
          binding,
          visibility: GPUShaderStage.COMPUTE,
          texture: { sampleType: 'unfilterable-float' as const },
        })),
      });

      shared = {
        shader: device.createShaderModule({ label: 'particle-population', code }),
        layout,
        fieldLayout,
        pipelineLayout: device.createPipelineLayout({ bindGroupLayouts: [layout, fieldLayout] }),
        pipelines: new Map(),
        users: 0,
      };
      deviceResources.programs.set(code, shared);
    }

    shared.users++;
    this._shared = shared;
    this._deviceResources = deviceResources;
    this._zeroFieldView = deviceResources.zeroFieldView;
    this._fieldBindGroup = this._fieldGroup(...this._zeroFields());
    this._words.set([0, 0, 0xffffffff, 0xffffffff], 28);

    const resources = [
      this._frame,
      this._particles,
      this.indirectBuffer,
      events,
      config,
      this.instanceBuffer,
      this._attributes,
      history,
      this.trailBuffer,
    ];

    this._bindGroup = device.createBindGroup({
      layout: shared.layout,
      entries: resources.map((buffer, binding) => ({ binding, resource: { buffer } })),
    });
    this._floats.set([0, 0, 1, 1], 12);
    this.clear();
  }

  public emit(count: number, options: GpuParticleEmissionOptions = {}): void {
    this._assertLive();

    validateGpuParticleEmission(this.capacity, this.program.stageCount, count, options);

    if (count === 0) {
      return;
    }

    if (this._commandCount === maxEmissions || this._requested + count > this.capacity) {
      throw new RangeError('emitGpu commands exceed the bounded per-step command or particle budget.');
    }

    // Bits 31 and 30 of the stage word flag shape and surface sampling; stages are below 32.
    const stage =
      ((options.stage ?? 0) | (options.fromShape === true ? 0x80000000 : 0) | (options.fromSurface === true ? 0x40000000 : 0)) >>> 0;
    const seed = options.seed ?? this._step;
    const values = [options.x ?? 0, options.y ?? 0, options.velocityX ?? 0, options.velocityY ?? 0];

    const base = emissionBase + this._commandCount * 8;

    this._floats.set(values, base);
    this._words.set([count, stage, seed, this._requested], base + 4);
    this._requested += count;
    this._commandCount++;
  }

  /** Resolves live borrowed publications; the producing field must be stepped before this call. */
  public setFields(
    backend: WebGpuBackend | null,
    bindings: GpuParticleFieldBindings | null,
    surfaceTransform: Matrix | false | null = null,
  ): void {
    this._words.set([0, 0, 0xffffffff, 0xffffffff], 28);
    this._floats[38] = 0;
    this._floats[46] = 0;
    this._floats[55] = 0;
    this._floats[62] = 0;
    this._borrowsFields = bindings !== null;

    if (this._exchange !== null) {
      this._exchange.active = null;
    }

    if (bindings === null) {
      this._fieldBindGroup = this._fieldGroup(...this._zeroFields());

      return;
    }

    if (backend?.device !== this.device) {
      throw new Error('Particle fields require the same native WebGPU backend as their population.');
    }

    const [influence, restitution, ...contact] = fieldParameters(bindings);

    const velocity = this._resolveField(backend, bindings.velocity, 16, false);
    const scalars = this._resolveField(backend, bindings.scalars, 20, true);
    const collision = this._resolveField(backend, bindings.collision, 32, true);
    const shape = this._resolveField(backend, bindings.shape, 40, true);
    const distance = this._resolveField(backend, bindings.distance, 48, true, true);
    const surface = this._resolveSurface(bindings, surfaceTransform);

    this._writeFieldParameters(bindings, influence, restitution);
    this._floats.set([bindings.distance?.orientation ?? 1, contact[2], contact[3], bindings.distance === undefined ? 0 : 1], 52);
    this._floats.set([contact[0], contact[1], 0, 0], 64);
    this._resolveExchange(backend, bindings, velocity);

    this._scalarDestination(bindings, bindings.densityAttribute, 30);
    this._scalarDestination(bindings, bindings.temperatureAttribute, 31);
    this._fieldBindGroup = this._fieldGroup(velocity, scalars, collision, shape, distance, surface);
    backend.flushPending();
  }

  public update(dt: number): void {
    this._assertLive();

    validateGpuParticleStep(dt);

    this._writeFrame(dt);
    const encoder = this._encoder();

    this.lastDispatchCount = 0;
    this.dispatch(encoder, 'begin', 1);
    this._dispatchExchange(encoder);
    this.dispatch(encoder, 'simulate', null, 96);

    if (this.program.eventCount > 0) {
      this.dispatch(encoder, 'reserveEvents', 1);
      this.dispatch(encoder, 'spawnEvents', null, 112);
    }

    if (this._requested > 0) {
      this.dispatch(encoder, 'reserveHost', 1);
      this.dispatch(encoder, 'spawnHost', Math.ceil(this._requested / workgroupSize));
    }

    this.dispatch(encoder, 'finalize', 1);

    if (this._trail !== null) {
      this.dispatch(encoder, 'trails', null, 96);
    }

    this._extension?.record(encoder, this);

    // A borrowed field can be destroyed or resized before a deferred submission, which would
    // invalidate the steps of every population sharing it; such steps submit at once. Software
    // adapters execute one large command buffer serially, so they keep per-population submissions.
    if (this._borrowsFields || this._softwareAdapter) {
      this.publish();
    }

    this._readBank = 1 - this._readBank;
    this._commandCount = 0;
    this._requested = 0;
    this._step = (this._step + 1) >>> 0;
  }

  /** Four floats an extension reads as `frame.extension`. */
  public setExtensionParameters(x: number, y = 0, z = 0, w = 0): void {
    this._floats.set([x, y, z, w], 68);
  }

  /** The current frame's single atlas region. The caller owns its texture. */
  public setUv(minX: number, minY: number, maxX: number, maxY: number): void {
    this._floats.set([minX, minY, maxX, maxY], 12);
  }

  public clear(): void {
    this._assertLive();
    this._epoch++;
    this._readBank = 0;
    this._commandCount = 0;
    this._requested = 0;
    this._elapsed = 0;
    this._writeFrame(0);
    this.dispatch(this._encoder(), 'initialize', Math.ceil(this.capacity / workgroupSize));
  }

  /**
   * Copies the complete state on the device, without a readback. The copy restores into this
   * population or any other of the same program, capacity, trail settings and device.
   */
  public captureState(): ParticlePopulationState {
    this._assertIdle();
    const encoder = this._encoder();
    const buffers = this._state.map(source => {
      const copy = this.device.createBuffer({ label: 'particle-population-checkpoint', size: source.size, usage: copyable() });
      encoder.copyBufferToBuffer(source, 0, copy, 0, source.size);

      return copy;
    });

    const { device, _deviceResources: shared } = this;

    return {
      device,
      program: this.program,
      buffers,
      step: this._step,
      readBank: this._readBank,
      elapsed: this._elapsed,
      layout: this._layout(),
      publish: () => submitShared(device, shared),
    };
  }

  /** Replaces the complete state with a captured one; recorded commands keep their order. */
  public restoreState(state: ParticlePopulationState): void {
    this._assertIdle();

    if (
      state.device !== this.device ||
      state.layout !== this._layout() ||
      state.buffers.length !== this._state.length ||
      !this.program._matches(state.program)
    ) {
      throw new Error('A particle checkpoint requires the same program, population shape and device.');
    }

    const encoder = this._encoder();

    for (const [index, target] of this._state.entries()) {
      encoder.copyBufferToBuffer(state.buffers[index] ?? target, 0, target, 0, target.size);
    }

    this._step = state.step;
    this._readBank = state.readBank;
    this._elapsed = state.elapsed;
    this._epoch++;
  }

  private _layout(): string {
    return `${this._state.map(buffer => buffer.size).join(',')}|${this._code}`;
  }

  private _assertIdle(): void {
    this._assertLive();

    if (this._commandCount > 0) {
      throw new Error('Particle population state moves only between steps, with no queued emission commands.');
    }
  }

  /**
   * Submits recorded steps of every population on this device. Consumers call this before their own
   * submission reads population buffers; otherwise steps submit together at the next microtask.
   */
  public publish(): void {
    submitShared(this.device, this._deviceResources);
  }

  public async readDiagnostics(): Promise<GpuParticleDiagnostics> {
    const bytes = await this._read(this.indirectBuffer, arenaHeaderBytes);
    const words = new Uint32Array(bytes);

    return {
      alive: words[0]!,
      free: words[2]!,
      retired: words[13]!,
      born: words[9]!,
      died: words[10]!,
      events: Math.min(words[3]!, this.program.eventCapacity),
      droppedEvents: words[11]!,
      droppedAllocations: words[12]!,
      depthLimitedEvents: words[15]!,
      truncatedCrossingRules: words[21]!,
      invalidParticles: words[22]!,
      uncoveredShapeSamples: words[23]!,
    };
  }

  /** Explicit debugging/qualification readback. Never called by scheduling, simulation or rendering. @internal */
  public async readState(): Promise<{ particles: ArrayBuffer; attributes: ArrayBuffer; arena: ArrayBuffer }> {
    const [particles, attributes, arena] = await Promise.all([
      this._read(this._particles, this.capacity * particleBytes).then(state => (this._softwareAdapter ? state : this._interleave(state))),
      this._read(this._attributes, Math.max(4, (this.capacity + this.program.eventCapacity) * this.program.attributeNames.length * 4)),
      this._read(this.indirectBuffer, arenaHeaderBytes + this.capacity * 12),
    ]);

    return { particles, attributes, arena };
  }

  public destroy(): void {
    if (this._destroyed) {
      return;
    }

    // Recorded commands may still reference these buffers.
    this.publish();
    this._destroyed = true;
    this._epoch++;

    for (const buffer of this._buffers) {
      buffer.destroy();
    }

    this._buffers.length = 0;
    this._surfaceTexture?.destroy();
    this._surfaceTexture = null;
    this._surfaceView = null;
    this._exchange = null;

    if (--this._shared.users === 0) {
      for (const [code, program] of this._deviceResources.programs) {
        if (program === this._shared) {
          this._deviceResources.programs.delete(code);
        }
      }
    }
  }

  private _interleave(soa: ArrayBuffer): ArrayBuffer {
    const words = particleBytes / 4;
    const source = new Uint32Array(soa);
    const target = new Uint32Array(source.length);

    for (let slot = 0; slot < this.capacity; slot++) {
      for (let member = 0; member < words; member++) {
        target[slot * words + member] = source[member * this.capacity + slot]!;
      }
    }

    return target.buffer;
  }

  private _writeFieldParameters(bindings: GpuParticleFieldBindings, influence: number, restitution: number): void {
    this._floats.set([influence, bindings.velocity?.orientation ?? 1, bindings.scalars?.orientation ?? 1, 0], 24);
    this._words[28] = bindings.velocity === undefined || bindings.exchange !== undefined ? 0 : 1;
    this._words[29] = bindings.velocity?.layout === 'staggered' ? 1 : 0;
    this._floats.set([bindings.collision?.orientation ?? 1, restitution, bindings.collision === undefined ? 0 : 1, 0], 36);
    this._floats.set([bindings.shape?.orientation ?? 1, 0, bindings.shape === undefined ? 0 : 1, 0], 44);
  }

  private _scalarDestination(bindings: GpuParticleFieldBindings, name: string | undefined, offset: number): void {
    if (name === undefined) {
      return;
    }

    const index = this.program.attributeNames.indexOf(name);

    if (bindings.scalars === undefined || index === -1 || this.program.attributeTypes[index] !== 'f32') {
      throw new Error('Particle scalar sampling requires a scalar field and a declared f32 destination attribute.');
    }

    this._words[offset] = index;
  }

  private _resolveField(
    backend: WebGpuBackend,
    field: GpuParticleFieldSource | undefined,
    offset: number,
    scalar: boolean,
    distance = false,
  ): GPUTextureView {
    if (field === undefined) {
      return this._zeroFieldView;
    }

    if (
      field.destroyed ||
      (scalar
        ? field.layout !== 'center' || (field.units !== 'scalar' && !(distance && field.units === 'domain'))
        : field.units !== 'domain-per-second')
    ) {
      throw new Error('Particle field layout, units or lifetime are incompatible.');
    }

    field.prepare(backend);

    if ((field.orientation !== 1 && field.orientation !== -1) || (field.layout !== 'center' && field.layout !== 'staggered')) {
      throw new Error('Particle fields require a known layout and native texture orientation.');
    }

    const bounds = field.bounds;

    if (
      ![bounds.x, bounds.y, bounds.width, bounds.height, bounds.x + bounds.width, bounds.y + bounds.height].every(value =>
        Number.isFinite(Math.fround(value)),
      ) ||
      Math.fround(bounds.width) < 2 ** -126 ||
      Math.fround(bounds.height) < 2 ** -126 ||
      Math.fround(bounds.x + bounds.width) <= Math.fround(bounds.x) ||
      Math.fround(bounds.y + bounds.height) <= Math.fround(bounds.y)
    ) {
      throw new RangeError(
        'Particle field domain requires finite distinct absolute Float32 corners and positive normal extents; rebase narrow translated domains.',
      );
    }

    if (offset >= 0) {
      this._floats.set([bounds.x, bounds.y, bounds.width, bounds.height], offset);
    }

    return backend.getTextureBinding(field.texture).view;
  }

  private _zeroFields(): GPUTextureView[] {
    return [0, 1, 2, 3, 4, 5].map(() => this._zeroFieldView);
  }

  /** Uploads corners and the area table after a geometry change and publishes the surface transform. */
  private _resolveSurface(bindings: GpuParticleFieldBindings, transform: Matrix | false | null): GPUTextureView {
    const source = bindings.surface;

    if (source === undefined) {
      return this._zeroFieldView;
    }

    const triangles = (this._surface ??= new ParticleSurfaceTriangles());

    if (triangles.update(source) && triangles.count > 0) {
      this._uploadSurface(triangles);
    }

    // false: the source node is destroyed or its transform into simulation space is singular.
    const m = transform === false ? null : transform;
    const valid = triangles.area > 0 && transform !== false && (m === null || [m.a, m.b, m.c, m.d, m.x, m.y].every(Number.isFinite));
    this._floats.set(m === null ? [1, 0, 0, 1] : [m.a, m.b, m.c, m.d], 56);
    this._floats.set([m?.x ?? 0, m?.y ?? 0, valid ? triangles.count : 0, valid ? triangles.area : 0], 60);

    return this._surfaceView ?? this._zeroFieldView;
  }

  private _uploadSurface(triangles: ParticleSurfaceTriangles): void {
    const texels = triangles.count * 2;
    const width = Math.min(texels, surfaceRowTexels);
    const height = Math.ceil(texels / surfaceRowTexels);

    if (this._surfaceTexture === null || this._surfaceTexture.width < width || this._surfaceTexture.height < height) {
      this._surfaceTexture?.destroy();
      this._surfaceTexture = this.device.createTexture({
        label: 'particle-surface',
        size: [surfaceRowTexels, height],
        format: 'rgba32float',
        usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST,
      });
      this._surfaceView = this._surfaceTexture.createView();
    }

    const data = new Float32Array(surfaceRowTexels * height * 4);

    for (let triangle = 0; triangle < triangles.count; triangle++) {
      data.set(triangles.corners.subarray(triangle * 6, triangle * 6 + 6), triangle * 8);
      data[triangle * 8 + 6] = triangles.cumulative[triangle] ?? 0;
    }

    this.device.queue.writeTexture({ texture: this._surfaceTexture }, data, { bytesPerRow: surfaceRowTexels * 16 }, [
      surfaceRowTexels,
      height,
    ]);
  }

  private _resolveExchange(backend: WebGpuBackend, bindings: GpuParticleFieldBindings, velocityView: GPUTextureView): void {
    const { exchange, velocity } = bindings;

    if (exchange === undefined) {
      return;
    }

    if (velocity?.layout !== 'staggered') {
      throw new Error('Particle fluid exchange needs a staggered velocity field.');
    }

    const solids = this._resolveField(backend, exchange.solids, -1, true);
    const { width, height } = velocity.texture;
    const { accumulator } = exchange;

    if (exchange.solids.texture.width !== width || exchange.solids.texture.height !== height || accumulator.size < width * height * 16) {
      throw new RangeError('Particle fluid exchange resources must match the velocity field.');
    }

    const state = (this._exchange ??= this._createExchange());

    if (state.accumulator !== accumulator) {
      state.accumulator = accumulator;
      state.groups = new WeakMap();
    }

    this.device.queue.writeBuffer(state.uniform, 0, this._exchangeData(exchange, velocity));
    const bySolids = state.groups.get(velocityView) ?? new WeakMap<GPUTextureView, GPUBindGroup>();

    state.groups.set(velocityView, bySolids);
    state.active =
      bySolids.get(solids) ??
      this.device.createBindGroup({
        layout: state.pipeline.getBindGroupLayout(2),
        entries: [
          { binding: 0, resource: velocityView },
          { binding: 1, resource: solids },
          { binding: 2, resource: { buffer: state.uniform } },
          { binding: 3, resource: { buffer: accumulator } },
        ],
      });
    bySolids.set(solids, state.active);
  }

  private _createExchange(): ExchangeState {
    const pipeline = this.device.createComputePipeline({
      label: 'particle-exchange',
      layout: 'auto',
      compute: { module: this._shared.shader, entryPoint: 'exchangeFluid' },
    });
    const buffers = [this._frame, this._particles, this.indirectBuffer, this._attributes];

    return {
      pipeline,
      uniform: this._buffer(64, GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST, 'exchange'),
      stateGroup: this.device.createBindGroup({
        layout: pipeline.getBindGroupLayout(0),
        entries: [0, 1, 2, 6].map((binding, index) => ({ binding, resource: { buffer: buffers[index]! } })),
      }),
      accumulator: null,
      groups: new WeakMap(),
      active: null,
    };
  }

  private _exchangeData(exchange: GpuParticleFluidExchange, velocity: GpuParticleFieldSource): ArrayBuffer {
    const density = exchange.fluidDensity ?? 1;
    const rates = [exchange.densityRelease ?? 1, exchange.temperatureRelease ?? 1];
    const finite = [exchange.mass, density, exchange.dragRate, ...rates];

    if (finite.some(value => !(value >= 0 && value <= 1e12)) || exchange.mass <= 0 || density <= 0) {
      throw new RangeError('Particle fluid exchange parameters are out of range.');
    }

    const channels = [exchange.carriedDensity, exchange.carriedTemperature].map(name => {
      const index = name === undefined ? 0xffff : this.program.attributeNames.indexOf(name);

      if (index === -1 || this.program.attributeTypes[index] === 'u32') {
        throw new Error('Particle fluid exchange needs declared f32 attributes.');
      }

      return index;
    });
    const data = new ArrayBuffer(64);
    const { x, y, width, height } = velocity.bounds;

    new Float32Array(data).set([
      x,
      y,
      width,
      height,
      exchange.mass,
      density,
      exchange.dragRate,
      velocity.orientation,
      0,
      0,
      0,
      0,
      ...rates,
    ]);
    new Uint32Array(data).set([(exchange.stages ?? 0xffffffff) >>> 0, channels[0]! | (channels[1]! << 16)], 8);

    return data;
  }

  private _dispatchExchange(encoder: GPUCommandEncoder): void {
    const state = this._exchange;

    if (state?.active == null) {
      return;
    }

    encoder.copyBufferToBuffer(this.indirectBuffer, 96, this._dispatchArguments, 0, 12);
    const pass = encoder.beginComputePass({ label: 'particle-exchange' });

    pass.setPipeline(state.pipeline);
    pass.setBindGroup(0, state.stateGroup);
    pass.setBindGroup(2, state.active);
    pass.dispatchWorkgroupsIndirect(this._dispatchArguments, 0);
    pass.end();
    this.lastDispatchCount++;
  }

  private _fieldGroup(...views: GPUTextureView[]): GPUBindGroup {
    let level: WeakMap<GPUTextureView, unknown> = this._fieldGroups;

    for (const view of views.slice(0, -1)) {
      let next = level.get(view) as WeakMap<GPUTextureView, unknown> | undefined;

      if (next === undefined) {
        next = new WeakMap();
        level.set(view, next);
      }

      level = next;
    }

    const last = views.at(-1)!;
    let group = level.get(last) as GPUBindGroup | undefined;

    if (group === undefined) {
      group = this.device.createBindGroup({
        layout: this._shared.fieldLayout,
        entries: views.map((resource, binding) => ({ binding, resource })),
      });
      level.set(last, group);
    }

    return group;
  }

  // Created on first use: a program without events, trails or host emission never compiles those entry points.
  private _pipeline(entry: Entry): GPUComputePipeline {
    const { pipelines, pipelineLayout, shader } = this._shared;
    let pipeline = pipelines.get(entry);

    if (pipeline === undefined) {
      pipeline = this.device.createComputePipeline({
        label: `particle-${entry}`,
        layout: pipelineLayout,
        compute: { module: shader, entryPoint: entry },
      });
      pipelines.set(entry, pipeline);
    }

    return pipeline;
  }

  private _buffer(size: number, usage: GPUBufferUsageFlags, label: string): GPUBuffer {
    const buffer = this.device.createBuffer({ label: `particle-population-${label}`, size, usage });

    this._buffers.push(buffer);

    return buffer;
  }

  private _encoder(): GPUCommandEncoder {
    const shared = this._deviceResources;

    if (shared.encoder === null) {
      shared.encoder = this.device.createCommandEncoder({ label: 'particle-populations' });
      queueMicrotask(() => submitShared(this.device, shared));
    }

    this._recordedSubmission = shared.submission;

    return shared.encoder;
  }

  private _writeFrame(dt: number): void {
    // writeBuffer takes effect at once in queue order; a still-recorded step of this population must
    // be submitted first or it would read this step's frame data.
    if (this._deviceResources.encoder !== null && this._recordedSubmission === this._deviceResources.submission) {
      this.publish();
    }

    this._words.set([this.capacity, this._readBank, this._requested, this._commandCount], 0);
    this._words.set([this.program.eventCapacity, this.program.maxDepth, this.program.maxCrossings, this._step], 4);
    // Drift clock for procedural fields; wrapped so float32 keeps sub-millisecond resolution.
    this._elapsed = (this._elapsed + dt) % 4096;
    this._floats[8] = dt;
    this._floats[9] = this._elapsed;
    // Only the header and the commands queued for this step are uploaded.
    const bytes = (emissionBase + this._commandCount * 8) * 4;
    this.device.queue.writeBuffer(this._frame, 0, this._frameData, 0, bytes);
    this.lastUploadCount = 1;
    this.lastUploadBytes = bytes;
  }

  /** Records one entry point; a null group count dispatches indirectly from the arena word at the byte offset. @internal */
  public dispatch(encoder: GPUCommandEncoder, entry: Entry, groups: number | null, offset = 0): void {
    // Distinct passes make producer/consumer publication explicit; no cross-workgroup barrier is assumed.
    if (groups === null) {
      encoder.copyBufferToBuffer(this.indirectBuffer, offset, this._dispatchArguments, 0, 12);
    }

    const pass = encoder.beginComputePass({ label: `particle-${entry}` });

    pass.setPipeline(this._pipeline(entry));
    pass.setBindGroup(0, this._bindGroup);
    pass.setBindGroup(1, this._fieldBindGroup);

    if (groups === null) {
      pass.dispatchWorkgroupsIndirect(this._dispatchArguments, 0);
    } else {
      pass.dispatchWorkgroups(groups);
    }

    pass.end();
    this.lastDispatchCount++;
  }

  private async _read(sourceBuffer: GPUBuffer, size: number): Promise<ArrayBuffer> {
    this._assertLive();
    const epoch = this._epoch;
    const buffer = this.device.createBuffer({
      size,
      usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ,
      label: 'particle-population-inspection',
    });

    try {
      this.publish();
      const encoder = this.device.createCommandEncoder();

      encoder.copyBufferToBuffer(sourceBuffer, 0, buffer, 0, size);
      this.device.queue.submit([encoder.finish()]);
      await buffer.mapAsync(GPUMapMode.READ);

      if (epoch !== this._epoch) {
        throw new Error('Particle population inspection was cancelled by clear or destruction.');
      }

      return buffer.getMappedRange().slice(0, size);
    } finally {
      buffer.destroy();
    }
  }

  private _assertLive(): void {
    if (this._destroyed) {
      throw new Error('Particle population has been destroyed.');
    }
  }
}
