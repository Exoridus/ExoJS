/// <reference types="@webgpu/types" />

import { shaderRandom, withShaderHelpers } from '@codexo/exojs';
import type { WebGpuBackend } from '@codexo/exojs/renderer-sdk';

import { particleCollisionShader3D } from '#spatial/collision/particleCollisionShader3D';
import type { ParticleSimulation3D } from '#spatial/CpuParticlePopulation3D';
import type { MorphToShape3D } from '#spatial/MorphToShape3D';
import type { ParticleShape3D } from '#spatial/ParticleShape3D';
import type { ParticleDiagnostics3D } from '#spatial/particleTypes3D';
import { requireSpatialValue } from '#spatial/requireSpatialValue';
import type { ShapeCorrespondence3D } from '#spatial/ShapeCorrespondence3D';
import { readSpatialNumber } from '#spatial/spatialSampling';

import source from './particlePopulation3D.wgsl';

const entries = [
  'initialize3D',
  'begin3D',
  'simulate3D',
  'reserveEvents3D',
  'spawnEvents3D',
  'reserveHost3D',
  'spawnHost3D',
  'finalize3D',
] as const;
type Entry = (typeof entries)[number];
interface SharedProgram {
  readonly layout: GPUBindGroupLayout;
  readonly pipelines: ReadonlyMap<Entry, GPUComputePipeline>;
  references: number;
}
const programs = new WeakMap<GPUDevice, SharedProgram>();
const nonemptyMorph = (morph: MorphToShape3D | null): MorphToShape3D | null =>
  morph !== null && morph.correspondence.count > 0 ? morph : null;
// Match MorphToShape3D's public finite-f32 contract before writing GPU uniforms.
const finiteMorph = (value: number, fallback: number): number => (Number.isFinite(Math.fround(value)) ? value : fallback);

/** Authored source is also used by the independent WGSL validator and browser qualification. */
export const spatialParticleSimulationSource = (): string =>
  withShaderHelpers('wgsl', `${particleCollisionShader3D}\n${source}`, shaderRandom);

const acquireProgram = (device: GPUDevice): SharedProgram => {
  let program = programs.get(device);

  if (program !== undefined) {
    program.references++;

    return program;
  }

  const shader = device.createShaderModule({ label: 'spatial-particle-simulation', code: spatialParticleSimulationSource() });
  const bindingTypes: readonly GPUBufferBindingType[] = [
    'uniform',
    'storage',
    'storage',
    'read-only-storage',
    'storage',
    'read-only-storage',
    'read-only-storage',
  ];
  const layout = device.createBindGroupLayout({
    entries: bindingTypes.map((type, binding) => ({ binding, visibility: GPUShaderStage.COMPUTE, buffer: { type } })),
  });
  const pipelineLayout = device.createPipelineLayout({ bindGroupLayouts: [layout] });
  const pipelines = new Map<Entry, GPUComputePipeline>();

  for (const entryPoint of entries) {
    pipelines.set(
      entryPoint,
      device.createComputePipeline({
        label: `spatial-particles-${entryPoint}`,
        layout: pipelineLayout,
        compute: { module: shader, entryPoint },
      }),
    );
  }

  program = { layout, pipelines, references: 1 };
  programs.set(device, program);

  return program;
};

/** Device-owned SoA population. Shares native device/programs, never reads counts during update or draw. @internal */
export class GpuParticlePopulation3D {
  public readonly device: GPUDevice;
  public readonly state: GPUBuffer;
  public readonly arena: GPUBuffer;
  public readonly eventData: GPUBuffer;
  public bank = 0;
  public lastUploadBytes = 0;
  public lastDispatchCount = 0;
  public byteLength = 0;

  private readonly _backend: WebGpuBackend;
  private readonly _program: SharedProgram;
  private readonly _frame: GPUBuffer;
  private readonly _commands: GPUBuffer;
  private readonly _dispatchArguments: GPUBuffer;
  private readonly _colliders: GPUBuffer;
  private _shape: GPUBuffer;
  private _shapeBytes = 32;
  private _shapeOwner: ParticleShape3D | ShapeCorrespondence3D | null = null;
  private _shapeCount = 0;
  private _colliderOwner: ParticleSimulation3D['colliders'] = null;
  private _colliderVersion = -1;
  private _group: GPUBindGroup;
  private readonly _data = new ArrayBuffer(160);
  private readonly _floats = new Float32Array(this._data);
  private readonly _words = new Uint32Array(this._data);
  private _destroyed = false;

  public constructor(
    backend: WebGpuBackend,
    public readonly capacity: number,
    public readonly eventCapacity: number,
    commandCapacity: number,
    public drawVertices = 6,
  ) {
    this._backend = backend;

    if (backend.deviceLost) {
      throw new Error('Cannot allocate spatial particles on a lost WebGPU device.');
    }

    this.device = backend.device;
    const limits = this.device.limits;

    if (
      capacity * 64 > limits.maxStorageBufferBindingSize ||
      (32 + capacity * 3) * 4 > limits.maxStorageBufferBindingSize ||
      Math.ceil(capacity / 64) > limits.maxComputeWorkgroupsPerDimension ||
      Math.max(1, eventCapacity) * 64 > limits.maxStorageBufferBindingSize ||
      commandCapacity * 80 > limits.maxStorageBufferBindingSize ||
      limits.maxStorageBuffersPerShaderStage < 6
    ) {
      throw new RangeError('Spatial particle capacity exceeds this WebGPU device storage limits.');
    }

    this._program = acquireProgram(this.device);
    this.state = this._buffer(capacity * 64, GPUBufferUsage.STORAGE, 'state');
    this.arena = this._buffer((32 + capacity * 3) * 4, GPUBufferUsage.STORAGE | GPUBufferUsage.INDIRECT, 'arena');
    this.eventData = this._buffer(Math.max(1, eventCapacity) * 64, GPUBufferUsage.STORAGE, 'events');
    this._frame = this._buffer(160, GPUBufferUsage.UNIFORM, 'frame');
    this._commands = this._buffer(commandCapacity * 80, GPUBufferUsage.STORAGE, 'commands');
    this._dispatchArguments = this._buffer(12, GPUBufferUsage.INDIRECT, 'dispatch');
    this._colliders = this._buffer(64 * 48, GPUBufferUsage.STORAGE, 'colliders');
    this._shape = this._buffer(32, GPUBufferUsage.STORAGE, 'shape');
    this._group = this._bindGroup();
    this.clear();
  }

  public get destroyed(): boolean {
    return this._destroyed;
  }

  public step(dt: number, commands: Uint32Array, commandCount: number, settings: ParticleSimulation3D): void {
    this._assertAlive();
    this._backend.flushPending();
    this.lastUploadBytes = this.lastDispatchCount = 0;
    this._syncShape(settings);
    this._syncColliders(settings);
    this._writeFrame(dt, commandCount, settings);
    this._upload(this._frame, this._data);

    if (commandCount > 0) {
      this._upload(this._commands, commands.buffer, commands.byteOffset, commandCount * 80);
    }

    const encoder = this.device.createCommandEncoder({ label: 'spatial-particle-step' });
    this._dispatch(encoder, 'begin3D', 1);
    this._dispatch(encoder, 'simulate3D', null, 96);

    if (settings.subEmission !== null) {
      this._dispatch(encoder, 'reserveEvents3D', 1);
      this._dispatch(encoder, 'spawnEvents3D', null, 112);
    }

    if (commandCount > 0) {
      this._dispatch(encoder, 'reserveHost3D', 1);
      this._dispatch(encoder, 'spawnHost3D', null, 112);
    }

    this._dispatch(encoder, 'finalize3D', 1);
    this._backend.submit(encoder.finish());
    this.bank = 1 - this.bank;
  }

  /** Changes borrowed mesh topology without reading or regenerating the resident instance count. */
  public setDrawVertices(count: number): void {
    this._assertAlive();

    if (count === this.drawVertices) {
      return;
    }

    this._backend.flushPending();
    this.drawVertices = count;
    this.device.queue.writeBuffer(this.arena, 64, new Uint32Array([count]));
    this._backend.resourceAccounting.recordBufferUpload(4);
    this.lastUploadBytes += 4;
  }

  public clear(): void {
    this._assertAlive();
    this._backend.flushPending();
    this.bank = 0;
    this._words.fill(0);
    this._words[0] = this.capacity;
    this._words[3] = this.eventCapacity;
    this._words[35] = this.drawVertices;
    this._upload(this._frame, this._data);
    const encoder = this.device.createCommandEncoder({ label: 'spatial-particle-reset' });
    this._dispatch(encoder, 'initialize3D', Math.ceil(this.capacity / 64));
    this._backend.submit(encoder.finish());
  }

  /** Explicit asynchronous diagnostics. Never invoked by normal simulation or rendering. */
  public async readDiagnostics(): Promise<ParticleDiagnostics3D> {
    const [bytes] = await this._read([this.arena], [128]);
    const words = new Uint32Array(requireSpatialValue(bytes));

    return {
      execution: 'gpu',
      capacity: this.capacity,
      alive: readSpatialNumber(words, 0),
      free: readSpatialNumber(words, 2),
      born: readSpatialNumber(words, 4),
      died: readSpatialNumber(words, 5),
      collisions: readSpatialNumber(words, 6),
      droppedAllocations: readSpatialNumber(words, 3),
      events: readSpatialNumber(words, 7),
      droppedEvents: readSpatialNumber(words, 8),
      step: readSpatialNumber(words, 10),
      counterOverflowed: readSpatialNumber(words, 9) !== 0,
      stateBytes: this.byteLength,
      lastUploadBytes: this.lastUploadBytes,
      lastDispatchCount: this.lastDispatchCount,
    };
  }

  public async readState(): Promise<{ state: Uint32Array; arena: Uint32Array; bank: number }> {
    const bank = this.bank;
    const [state, arena] = await this._read([this.state, this.arena], [this.capacity * 64, (32 + this.capacity * 3) * 4]);

    return { state: new Uint32Array(requireSpatialValue(state)), arena: new Uint32Array(requireSpatialValue(arena)), bank };
  }

  /** Copy only persistent execution state; lookup geometry/colliders remain borrowed configuration. */
  public checkpoint(): {
    readonly device: GPUDevice;
    readonly buffers: readonly GPUBuffer[];
    readonly bank: number;
    readonly bytes: number;
    destroy(): void;
  } {
    this._assertAlive();
    this._backend.flushPending();
    const state = this.device.createBuffer({ size: this.state.size, usage: GPUBufferUsage.COPY_SRC | GPUBufferUsage.COPY_DST });
    const arena = this.device.createBuffer({ size: this.arena.size, usage: GPUBufferUsage.COPY_SRC | GPUBufferUsage.COPY_DST });
    const buffers = [state, arena] as const;
    const bytes = buffers.reduce((sum, buffer) => sum + buffer.size, 0);
    this._backend.resourceAccounting.allocate(bytes);
    const encoder = this.device.createCommandEncoder();
    encoder.copyBufferToBuffer(this.state, 0, buffers[0], 0, this.state.size);
    encoder.copyBufferToBuffer(this.arena, 0, buffers[1], 0, this.arena.size);
    this._backend.submit(encoder.finish());
    let destroyed = false;

    return {
      device: this.device,
      buffers,
      bank: this.bank,
      bytes,
      destroy: () => {
        if (destroyed) {
          return;
        }

        destroyed = true;

        for (const buffer of buffers) {
          buffer.destroy();
        }

        this._backend.resourceAccounting.free(bytes);
      },
    };
  }

  public restore(checkpoint: { readonly device: GPUDevice; readonly buffers: readonly GPUBuffer[]; readonly bank: number }): void {
    this._assertAlive();

    if (
      checkpoint.device !== this.device ||
      checkpoint.buffers[0]?.size !== this.state.size ||
      checkpoint.buffers[1]?.size !== this.arena.size
    ) {
      throw new Error('Spatial particle checkpoint belongs to a different device or layout.');
    }

    this._backend.flushPending();
    const encoder = this.device.createCommandEncoder();
    encoder.copyBufferToBuffer(checkpoint.buffers[0], 0, this.state, 0, this.state.size);
    encoder.copyBufferToBuffer(checkpoint.buffers[1], 0, this.arena, 0, this.arena.size);
    this._backend.submit(encoder.finish());
    this.bank = checkpoint.bank;
    // A borrowed mesh may have changed topology since the checkpoint.
    this.device.queue.writeBuffer(this.arena, 64, new Uint32Array([this.drawVertices]));
    this._backend.resourceAccounting.recordBufferUpload(4);
  }

  public destroy(): void {
    if (this._destroyed) {
      return;
    }

    this._destroyed = true;

    for (const buffer of [
      this.state,
      this.arena,
      this.eventData,
      this._frame,
      this._commands,
      this._dispatchArguments,
      this._colliders,
      this._shape,
    ]) {
      buffer.destroy();
    }

    this._backend.resourceAccounting.free(this.byteLength);
    this.byteLength = 0;
    this._program.references--;

    if (this._program.references === 0) {
      programs.delete(this.device);
    }
  }

  private _writeFrame(dt: number, commands: number, settings: ParticleSimulation3D): void {
    const f = this._floats;
    const w = this._words;
    w.fill(0);
    w.set([this.capacity, this.bank, commands, this.eventCapacity]);
    f.set([dt, settings.drag, settings.collisionRadius, 0], 4);
    f.set([settings.acceleration.x, settings.acceleration.y, settings.acceleration.z, 0], 8);
    f.set([0.1, this._shapeCount, 0, 0], 20);
    w.set([settings.colliders?.count ?? 0, 0xffffffff, 0, this.drawVertices], 32);
    f[36] = 1;
    this._writeSubEmission(settings.subEmission);
    this._writeMorph(settings.morph);
  }

  private _writeSubEmission(sub: ParticleSimulation3D['subEmission']): void {
    if (sub === null) {
      return;
    }

    const triggers = { death: 1, collision: 2, periodic: 3 } as const;
    this._words.set([triggers[sub.trigger], sub.count, sub.maxDepth, sub.inheritColor ? 1 : 0], 12);
    this._floats.set([sub.lifetime, sub.size, sub.speed, sub.inheritVelocity], 16);
    this._floats[20] = sub.interval;
    this._words[33] = sub.packedColor;
  }

  private _writeMorph(morph: MorphToShape3D | null): void {
    if (morph === null || morph.correspondence.count === 0) {
      return;
    }

    const f = this._floats;
    f[7] = morph.progressAt(0, 0, morph.progress ?? 0);
    f[21] = 0;
    f[22] = this._shapeCount;
    f[23] = finiteMorph(morph.dispersion, 0);
    f.set(
      [
        finiteMorph(morph.sourceOffset.x, 0),
        finiteMorph(morph.sourceOffset.y, 0),
        finiteMorph(morph.sourceOffset.z, 0),
        Math.max(0, finiteMorph(morph.stagger, 0)),
      ],
      24,
    );
    f.set(
      [
        finiteMorph(morph.targetOffset.x, 0),
        finiteMorph(morph.targetOffset.y, 0),
        finiteMorph(morph.targetOffset.z, 0),
        morph.blendColors ? 1 : 0,
      ],
      28,
    );
    this._words[34] = morph.seed;
    f[36] = Math.max(0.000001, finiteMorph(morph.duration, 2));
    f[37] = morph.progress === null ? 0 : 1;
  }

  private _syncShape(settings: ParticleSimulation3D): void {
    const morph = nonemptyMorph(settings.morph);
    const owner = morph?.correspondence ?? settings.shape;

    if (owner === this._shapeOwner) {
      return;
    }

    const lookup = morph?.copyLookup();
    const positions = lookup?.sourcePositions ?? settings.shape?.copyPositions();
    const colors = lookup?.sourceColors ?? settings.shape?.copyColors();
    const count = positions === undefined ? 0 : positions.length / 3;
    const data = new Uint32Array(Math.max(1, count) * 8);
    const floats = new Float32Array(data.buffer, data.byteOffset, data.length);

    for (let index = 0; index < count; index++) {
      const offset = index * 8;

      for (let axis = 0; axis < 3; axis++) {
        floats[offset + axis] = readSpatialNumber(requireSpatialValue(positions), index * 3 + axis);
        floats[offset + 4 + axis] = lookup?.targetPositions[index * 3 + axis] ?? readSpatialNumber(floats, offset + axis);
      }

      data[offset + 3] = readSpatialNumber(requireSpatialValue(colors), index);
      data[offset + 7] = lookup?.targetColors[index] ?? readSpatialNumber(data, offset + 3);
    }

    if (data.byteLength > this.device.limits.maxStorageBufferBindingSize) {
      throw new RangeError('Spatial particle lookup exceeds the device storage limit.');
    }

    const previous = this._shape;
    const previousBytes = this._shapeBytes;
    const replacement = this._buffer(data.byteLength, GPUBufferUsage.STORAGE, 'shape');
    this._upload(replacement, data.buffer, data.byteOffset, data.byteLength);
    this._shape = replacement;
    this._shapeBytes = data.byteLength;
    this._group = this._bindGroup();
    this._shapeOwner = owner;
    this._shapeCount = count;
    previous.destroy();
    this._backend.resourceAccounting.free(previousBytes);
    this.byteLength -= previousBytes;
  }

  private _syncColliders(settings: ParticleSimulation3D): void {
    const colliders = settings.colliders;

    if (colliders === this._colliderOwner && (colliders?.version ?? -1) === this._colliderVersion) {
      return;
    }

    this._colliderOwner = colliders;
    this._colliderVersion = colliders?.version ?? -1;

    if (colliders !== null && colliders.count > 0) {
      this._upload(this._colliders, colliders.data.buffer, colliders.data.byteOffset, colliders.count * 48);
    }
  }

  private _dispatch(encoder: GPUCommandEncoder, entry: Entry, groups: number | null, offset = 0): void {
    if (groups === null) {
      encoder.copyBufferToBuffer(this.arena, offset, this._dispatchArguments, 0, 12);
    }

    const timestampWrites = this._backend.passCoordinator.gpuTimer?.acquirePassWrites();
    const pass = encoder.beginComputePass({ label: entry, ...(timestampWrites === undefined ? {} : { timestampWrites }) });
    pass.setPipeline(requireSpatialValue(this._program.pipelines.get(entry)));
    pass.setBindGroup(0, this._group);

    if (groups === null) {
      pass.dispatchWorkgroupsIndirect(this._dispatchArguments, 0);
    } else {
      pass.dispatchWorkgroups(groups);
    }

    pass.end();
    this.lastDispatchCount++;
  }

  private _bindGroup(): GPUBindGroup {
    return this.device.createBindGroup({
      layout: this._program.layout,
      entries: [this._frame, this.state, this.arena, this._commands, this.eventData, this._shape, this._colliders].map(
        (buffer, binding) => ({ binding, resource: { buffer } }),
      ),
    });
  }

  private _buffer(size: number, usage: number, label: string): GPUBuffer {
    const buffer = this.device.createBuffer({
      label: `spatial-particle-${label}`,
      size,
      usage: usage | GPUBufferUsage.COPY_SRC | GPUBufferUsage.COPY_DST,
    });
    this._backend.resourceAccounting.allocate(size);
    this.byteLength += size;

    return buffer;
  }

  private _upload(buffer: GPUBuffer, data: ArrayBufferLike, offset = 0, size?: number): void {
    this.device.queue.writeBuffer(buffer, 0, data, offset, size);
    const bytes = size ?? data.byteLength;
    this._backend.resourceAccounting.recordBufferUpload(bytes);
    this.lastUploadBytes += bytes;
  }

  private async _read(buffers: readonly GPUBuffer[], sizes: readonly number[]): Promise<ArrayBuffer[]> {
    this._assertAlive();
    this._backend.flushPending();
    const copies = sizes.map(size => this.device.createBuffer({ size, usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ }));
    const stagingBytes = sizes.reduce((sum, size) => sum + size, 0);
    this._backend.stats.downloadBytes += stagingBytes;
    this._backend.stats.downloadCount += copies.length;
    this._backend.resourceAccounting.allocate(stagingBytes);
    const encoder = this.device.createCommandEncoder();

    for (let index = 0; index < buffers.length; index++) {
      encoder.copyBufferToBuffer(requireSpatialValue(buffers[index]), 0, requireSpatialValue(copies[index]), 0, sizes[index]);
    }

    this._backend.submit(encoder.finish());

    try {
      await Promise.all(copies.map(buffer => buffer.mapAsync(GPUMapMode.READ)));
      this._assertAlive();

      return copies.map(buffer => new Uint8Array(new Uint8Array(buffer.getMappedRange())).buffer);
    } finally {
      for (const buffer of copies) {
        buffer.destroy();
      }

      this._backend.resourceAccounting.free(stagingBytes);
    }
  }

  private _assertAlive(): void {
    if (this._destroyed || this._backend.deviceLost || this.device !== this._backend.device) {
      throw new Error('Spatial particle device population is unavailable.');
    }
  }
}
