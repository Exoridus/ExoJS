/// <reference types="@webgpu/types" />

import type { WebGpuBackend } from '@codexo/exojs/renderer-sdk';

import type { GpuParticleFieldBindings, GpuParticleFieldSource } from '#GpuParticleFieldBindings';
import type { GpuParticleDiagnostics, GpuParticleEmissionOptions, GpuParticleProgram } from '#GpuParticleProgram';
import type { GpuTrailSettings } from '#renderModes/ParticleRenderMode';

import { composeParticlePopulationSource } from './composeParticlePopulationSource';
import { validateGpuParticleEmission } from './validateGpuParticleEmission';
import { validateGpuParticleStep } from './validateGpuParticleStep';

const frameBytes = 640;
const particleBytes = 80;
const arenaHeaderBytes = 160;
const workgroupSize = 64;
type Entry = 'initialize' | 'begin' | 'simulate' | 'reserveEvents' | 'spawnEvents' | 'reserveHost' | 'spawnHost' | 'finalize' | 'trails';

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
  private readonly _dispatchArguments: GPUBuffer;
  private readonly _particles: GPUBuffer;
  private readonly _attributes: GPUBuffer;
  private readonly _frame: GPUBuffer;
  private readonly _buffers: GPUBuffer[] = [];
  private readonly _pipelines = new Map<Entry, GPUComputePipeline>();
  private readonly _shader: GPUShaderModule;
  private readonly _pipelineLayout: GPUPipelineLayout;
  private readonly _softwareAdapter: boolean;
  private readonly _bindGroup: GPUBindGroup;
  private readonly _fieldLayout: GPUBindGroupLayout;
  private readonly _zeroField: GPUTexture;
  private readonly _zeroFieldView: GPUTextureView;
  private _fieldBindGroup: GPUBindGroup;
  private readonly _fieldGroups = new WeakMap<GPUTextureView, WeakMap<GPUTextureView, GPUBindGroup>>();
  private readonly _frameData = new ArrayBuffer(frameBytes);
  private readonly _floats = new Float32Array(this._frameData);
  private readonly _words = new Uint32Array(this._frameData);
  private _readBank = 0;
  private _commandCount = 0;
  private _requested = 0;
  private _epoch = 0;
  private _step = 0;
  private _destroyed = false;

  public constructor(device: GPUDevice, capacity: number, program: GpuParticleProgram, trail: GpuTrailSettings | null = null) {
    if (!Number.isInteger(capacity) || capacity < 1 || capacity > 1_048_576) {
      throw new RangeError('GPU particle capacity must be an integer from 1 through 1048576.');
    }

    this.device = device;
    this._trail = trail;
    this.capacity = capacity;
    this.program = program;
    const particleSize = capacity * particleBytes;
    const attributeSize = Math.max(4, (capacity + program.eventCapacity) * program.attributeNames.length * 4);
    const arenaSize = arenaHeaderBytes + capacity * 12;
    const sizes = [
      frameBytes,
      particleSize,
      arenaSize,
      program.eventCapacity * 96,
      program.copyData().byteLength,
      capacity * 40,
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
    this._particles = this._buffer(particleSize, GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_SRC, 'state');
    this.indirectBuffer = this._buffer(arenaSize, GPUBufferUsage.STORAGE | GPUBufferUsage.INDIRECT | GPUBufferUsage.COPY_SRC, 'arena');
    const events = this._buffer(program.eventCapacity * 96, GPUBufferUsage.STORAGE, 'events');
    const programData = program.copyData();
    const config = this._buffer(programData.byteLength, GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST, 'program');

    this.instanceBuffer = this._buffer(
      capacity * 40,
      GPUBufferUsage.STORAGE | GPUBufferUsage.VERTEX | GPUBufferUsage.COPY_SRC,
      'instances',
    );
    this._attributes = this._buffer(attributeSize, GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_SRC, 'attributes');
    const history = this._buffer(sizes[7]!, GPUBufferUsage.STORAGE, 'history');
    this.trailBuffer = this._buffer(sizes[8]!, GPUBufferUsage.STORAGE | GPUBufferUsage.VERTEX | GPUBufferUsage.COPY_SRC, 'ribbons');
    device.queue.writeBuffer(config, 0, programData);
    // Older engines lack GPUDevice.adapterInfo; they run the hardware strategy.
    const adapterInfo = device.adapterInfo as GPUAdapterInfo | undefined;

    this._softwareAdapter = adapterInfo?.isFallbackAdapter ?? false;
    const code = composeParticlePopulationSource(program, trail, this._softwareAdapter ? 'software' : 'hardware');
    this._shader = device.createShaderModule({ label: 'particle-population', code });
    const layout = device.createBindGroupLayout({
      label: 'particle-population',
      entries: sizes.map((size, binding) => ({
        binding,
        visibility: GPUShaderStage.COMPUTE,
        buffer: { type: populationBufferType(binding), minBindingSize: size },
      })),
    });
    this._fieldLayout = device.createBindGroupLayout({
      entries: [0, 1].map(binding => ({
        binding,
        visibility: GPUShaderStage.COMPUTE,
        texture: { sampleType: 'unfilterable-float' as const },
      })),
    });
    this._zeroField = device.createTexture({
      label: 'particle-zero-field',
      size: [1, 1],
      format: 'rgba16float',
      usage: GPUTextureUsage.TEXTURE_BINDING,
    });
    this._zeroFieldView = this._zeroField.createView();
    this._fieldBindGroup = this._fieldGroup(this._zeroFieldView, this._zeroFieldView);
    this._words.set([0, 0, 0xffffffff, 0xffffffff], 156);
    this._pipelineLayout = device.createPipelineLayout({ bindGroupLayouts: [layout, this._fieldLayout] });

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

    this._bindGroup = device.createBindGroup({ layout, entries: resources.map((buffer, binding) => ({ binding, resource: { buffer } })) });
    this._floats.set([0, 0, 1, 1], 12);
    this.clear();
  }

  public emit(count: number, options: GpuParticleEmissionOptions = {}): void {
    this._assertLive();

    validateGpuParticleEmission(this.capacity, this.program.stageCount, count, options);

    if (count === 0) {
      return;
    }

    if (this._commandCount === 16 || this._requested + count > this.capacity) {
      throw new RangeError('emitGpu commands exceed the bounded per-step command or particle budget.');
    }

    const stage = options.stage ?? 0;
    const seed = options.seed ?? this._step;
    const values = [options.x ?? 0, options.y ?? 0, options.velocityX ?? 0, options.velocityY ?? 0];

    const base = 16 + this._commandCount * 8;

    this._floats.set(values, base);
    this._words.set([count, stage, seed, this._requested], base + 4);
    this._requested += count;
    this._commandCount++;
  }

  /** Resolves live borrowed publications; the producing field must be stepped before this call. */
  public setFields(backend: WebGpuBackend | null, bindings: GpuParticleFieldBindings | null): void {
    this._words.set([0, 0, 0xffffffff, 0xffffffff], 156);

    if (bindings === null) {
      this._fieldBindGroup = this._fieldGroup(this._zeroFieldView, this._zeroFieldView);

      return;
    }

    if (backend?.device !== this.device) {
      throw new Error('Particle fields require the same native WebGPU backend as their population.');
    }

    const influence = bindings.velocityInfluence ?? 1;

    if (!Number.isFinite(influence) || influence < 0 || influence > 1e6) {
      throw new RangeError('Particle field velocity influence must be finite and nonnegative.');
    }

    const resolve = (field: GpuParticleFieldSource | undefined, offset: number, scalar: boolean): GPUTextureView => {
      if (field === undefined) {
        return this._zeroFieldView;
      }

      if (field.destroyed || (scalar ? field.layout !== 'center' || field.units !== 'scalar' : field.units !== 'domain-per-second')) {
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

      this._floats.set([bounds.x, bounds.y, bounds.width, bounds.height], offset);

      return backend.getTextureBinding(field.texture).view;
    };

    const velocity = resolve(bindings.velocity, 144, false);
    const scalars = resolve(bindings.scalars, 148, true);

    this._floats.set([influence, bindings.velocity?.orientation ?? 1, bindings.scalars?.orientation ?? 1, 0], 152);
    this._words[156] = bindings.velocity === undefined ? 0 : 1;
    this._words[157] = bindings.velocity?.layout === 'staggered' ? 1 : 0;

    for (const [name, offset] of [
      [bindings.densityAttribute, 158],
      [bindings.temperatureAttribute, 159],
    ] as const) {
      if (name !== undefined) {
        const index = this.program.attributeNames.indexOf(name);

        if (bindings.scalars === undefined || index === -1 || this.program.attributeTypes[index] !== 'f32') {
          throw new Error('Particle scalar sampling requires a scalar field and a declared f32 destination attribute.');
        }

        this._words[offset] = index;
      }
    }

    this._fieldBindGroup = this._fieldGroup(velocity, scalars);
    backend.flush();
  }

  public update(dt: number): void {
    this._assertLive();

    validateGpuParticleStep(dt);

    this._writeFrame(dt);
    const encoder = this.device.createCommandEncoder({ label: 'particle-population-step' });

    this.lastDispatchCount = 0;
    this._dispatch(encoder, 'begin', 1);
    this._dispatch(encoder, 'simulate', null, 96);

    if (this.program.eventCount > 0) {
      this._dispatch(encoder, 'reserveEvents', 1);
      this._dispatch(encoder, 'spawnEvents', null, 112);
    }

    if (this._requested > 0) {
      this._dispatch(encoder, 'reserveHost', 1);
      this._dispatch(encoder, 'spawnHost', Math.ceil(this._requested / workgroupSize));
    }

    this._dispatch(encoder, 'finalize', 1);

    if (this._trail !== null) {
      this._dispatch(encoder, 'trails', null, 96);
    }

    this.device.queue.submit([encoder.finish()]);
    this._readBank = 1 - this._readBank;
    this._commandCount = 0;
    this._requested = 0;
    this._step = (this._step + 1) >>> 0;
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
    this._writeFrame(0);
    const encoder = this.device.createCommandEncoder({ label: 'particle-population-clear' });

    this._dispatch(encoder, 'initialize', Math.ceil(this.capacity / workgroupSize));
    this.device.queue.submit([encoder.finish()]);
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

    this._destroyed = true;
    this._epoch++;

    for (const buffer of this._buffers) {
      buffer.destroy();
    }

    this._zeroField.destroy();
    this._buffers.length = 0;
    this._pipelines.clear();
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

  private _fieldGroup(velocity: GPUTextureView, scalars: GPUTextureView): GPUBindGroup {
    let byScalar = this._fieldGroups.get(velocity);

    if (byScalar === undefined) {
      byScalar = new WeakMap();
      this._fieldGroups.set(velocity, byScalar);
    }

    let group = byScalar.get(scalars);

    if (group === undefined) {
      group = this.device.createBindGroup({
        layout: this._fieldLayout,
        entries: [
          { binding: 0, resource: velocity },
          { binding: 1, resource: scalars },
        ],
      });
      byScalar.set(scalars, group);
    }

    return group;
  }

  // Created on first use: a program without events, trails or host emission never compiles those entry points.
  private _pipeline(entry: Entry): GPUComputePipeline {
    let pipeline = this._pipelines.get(entry);

    if (pipeline === undefined) {
      pipeline = this.device.createComputePipeline({
        label: `particle-${entry}`,
        layout: this._pipelineLayout,
        compute: { module: this._shader, entryPoint: entry },
      });
      this._pipelines.set(entry, pipeline);
    }

    return pipeline;
  }

  private _buffer(size: number, usage: GPUBufferUsageFlags, label: string): GPUBuffer {
    const buffer = this.device.createBuffer({ label: `particle-population-${label}`, size, usage });

    this._buffers.push(buffer);

    return buffer;
  }

  private _writeFrame(dt: number): void {
    this._words.set([this.capacity, this._readBank, this._requested, this._commandCount], 0);
    this._words.set([this.program.eventCapacity, this.program.maxDepth, this.program.maxCrossings, this._step], 4);
    this._floats[8] = dt;
    this.device.queue.writeBuffer(this._frame, 0, this._frameData);
    this.lastUploadCount = 1;
    this.lastUploadBytes = frameBytes;
  }

  private _dispatch(encoder: GPUCommandEncoder, entry: Entry, groups: number | null, offset = 0): void {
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
