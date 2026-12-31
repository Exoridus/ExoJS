/// <reference types="@webgpu/types" />

import type { Rectangle } from '#math/Rectangle';
import type { ComputeBindGroupEntry } from '#rendering/webgpu/compute/WebGpuComputePipeline';
import { reflectComputeBindings } from '#rendering/webgpu/compute/reflectBindings';
import { WebGpuComputePipeline } from '#rendering/webgpu/compute/WebGpuComputePipeline';
import { WebGpuStorageBuffer } from '#rendering/webgpu/compute/WebGpuStorageBuffer';
import { WebGpuUniformBuffer } from '#rendering/webgpu/compute/WebGpuUniformBuffer';
import type { Texture } from '#rendering/texture/Texture';

import { lookupSize, uploadParticleLookup } from '#vfx/particles/modules/particleLookup';
import type { ParticleTextureBinding } from '#vfx/particles/modules/ParticleShaderContribution';
import type { ParticleUpdateModule } from '#vfx/particles/modules/ParticleUpdateModule';
import type { WgslContribution } from '#vfx/particles/modules/WgslContribution';
import { getWgslUniformByteSize } from '#vfx/particles/modules/WgslContribution';
import type { ParticleStorage } from '#vfx/particles/ParticleStorage';
import type { ParticleSystem } from '#vfx/particles/ParticleSystem';

import { ParticleModuleKeyCollisionError } from './ParticleModuleKeyCollisionError';
import { composeParticleWgslSource, particleWorkgroupSize as workgroupSize } from './particleWgslSource';
import particleExpireWgsl from '#vfx/particles/gpu/shaders/particle-expire.wgsl';

/**
 * GPU-side mirror of one {@link ParticleSystem}. Owns:
 *
 * - **Seven packed storage buffers** for the per-particle SoA data -
 *   positions/velocities/scales/timing as `vec2<f32>`, `rotInfo` as
 *   `vec4<f32>` (rotation, rotation speed, frame index, terminal marker),
 *   color as `u32`, plus the instance output buffer - and, while the system
 *   reports deaths, an eighth buffer for the death backlog. Sits at the
 *   default WebGPU `maxStorageBuffersPerShaderStage = 8` limit. Built on
 *   the shared {@link WebGpuStorageBuffer} SDK primitive.
 * - **Three uniform buffers** (sim state `dt`/`liveCount`, module configs -
 *   concatenated per-module structs with WGSL std140-ish alignment - and
 *   frame UVs, `array<vec4<f32>, N>` where N is the system's frame count or
 *   1 when no atlas is declared, each vec4 `(uvMinX, uvMinY, uvMaxX, uvMaxY)`
 *   already flipY-adjusted), built on the shared {@link WebGpuUniformBuffer}
 *   SDK primitive.
 * - **N 1D textures** for modules that use lookup tables (Curve / ColorGradient).
 * - **Composite compute pipeline** built once at construction by
 *   concatenating the integration step + every registered module body +
 *   the pack-instances step into a single shader, via the shared
 *   {@link WebGpuComputePipeline} SDK primitive (two bind groups: group 0
 *   holds uniforms + module lookup textures/samplers, group 1 holds the
 *   8 SoA storage buffers). The bind-group *layouts* are derived straight
 *   from the shader's own `@group`/`@binding` declarations via
 *   {@link reflectComputeBindings} - no hand-written binding list kept in
 *   sync with the WGSL text by hand.
 *
 * The compute shader's pack-instances step reads `textureIndex[i]`, looks
 * up the matching frame UV, and writes a 40-byte interleaved record into
 * the instance output buffer (`STORAGE | VERTEX`). The renderer binds that
 * buffer directly as instanced vertex source - no readback.
 */

const uploadBatchSize = 256;
const expiryBatchThreshold = 8;
const instanceBytes = 40; // 5 x f32 + 1 x u32 + 4 x f32 (uvMin.xy, uvMax.xy)
/** 8 x f32 (position, velocity, rotation, scale, elapsed) + 2 x u32 (color, slot). */
const deathRecordBytes = 40;
const deathStagingSlots = 3;
const minDeathStagingRecords = 32;
const deathRecordFloats = 10;

/** One readback slot of the death staging ring. */
interface DeathStagingSlot {
  buffer: GPUBuffer;
  records: number;
  busy: boolean;
}

/** A copy that has been submitted into a staging slot and not yet delivered. */
interface StagedDeathBatch {
  slot: DeathStagingSlot;
  count: number;
}

/**
 * One particle's state as the compute shader captured it at death, plus the
 * slot it occupied. The slot orders the records; it never leaves the package.
 * @internal
 */
export interface ParticleDeathRecord {
  readonly x: number;
  readonly y: number;
  readonly velocityX: number;
  readonly velocityY: number;
  readonly rotation: number;
  readonly scaleX: number;
  readonly scaleY: number;
  readonly elapsed: number;
  readonly color: number;
  readonly slot: number;
}

interface ModuleSlot {
  module: ParticleUpdateModule;
  contribution: WgslContribution;
  uniformByteOffset: number;
  uniformByteSize: number;
}

export class ParticleGpuState {
  public readonly device: GPUDevice;
  public readonly capacity: number;
  /** Buffer transfer and compute submission counts for the last update, excluding program creation and readbacks. */
  public lastUploadBytes = 0;
  public lastUploadCount = 0;
  public lastDispatchCount = 0;
  private _pendingUploadBytes = 0;
  private _pendingUploadCount = 0;

  /** GPU buffer holding interleaved per-instance vertex data, written by compute, read as VERTEX by the renderer. */
  public readonly instanceBuffer: GPUBuffer;

  private readonly _positions: WebGpuStorageBuffer;
  private readonly _velocities: WebGpuStorageBuffer;
  private readonly _scales: WebGpuStorageBuffer;
  private readonly _rotInfo: WebGpuStorageBuffer;
  private readonly _timing: WebGpuStorageBuffer;
  private readonly _color: WebGpuStorageBuffer;
  private readonly _instanceStorageBuffer: WebGpuStorageBuffer;
  private readonly _uploadCapacity: number;
  private readonly _uploadPositions: Float32Array<ArrayBuffer>;
  private readonly _uploadVelocities: Float32Array<ArrayBuffer>;
  private readonly _uploadScales: Float32Array<ArrayBuffer>;
  private readonly _uploadRotations: Float32Array<ArrayBuffer>;
  private readonly _uploadTiming: Float32Array<ArrayBuffer>;
  private readonly _uploadSeeds: Float32Array<ArrayBuffer>;
  private readonly _uploadColors: Uint32Array<ArrayBuffer>;
  private _expiryData = new Uint32Array(0);
  private _expiryCount = 0;
  private _expiryBuffer: WebGpuStorageBuffer | null = null;
  private _expiryUniforms: WebGpuUniformBuffer | null = null;
  private _expiryPipeline: WebGpuComputePipeline | null = null;
  private _expiryBindGroup: GPUBindGroup | null = null;
  private readonly _expiryUniformData = new Uint32Array(4);

  /**
   * Death records the compute shader appended, plus the atomic append counter
   * in its first four bytes. Allocated only while the system has death modules,
   * so a system without them pays neither the memory nor the copy.
   *
   * Detecting a death and reporting one have separate lifetimes, and the path
   * between them has four stages: the shader appends here; records the copy has
   * not taken yet stay here as a device-side backlog; a copy moves a batch into
   * a staging slot; and the mapped batches are handed on in submission order.
   */
  private _deathBuffer: WebGpuStorageBuffer | null = null;
  private readonly _deathCounterReset = new Uint32Array(1);

  /**
   * Readback slots for the death buffer. A slot stays unavailable from the
   * submit that copies into it until its map resolves, so a single slot would
   * make every death that happens while a readback is in flight either a
   * validation error or a lost record. Three slots cover the queue depth a
   * frame loop runs at; a fourth death batch waits on the device instead.
   */
  private readonly _deathStaging: DeathStagingSlot[] = [];

  /** Copies submitted into a staging slot, oldest first, awaiting delivery. */
  private readonly _stagedDeaths: StagedDeathBatch[] = [];

  /**
   * Whether the death buffer holds records no readback has claimed yet. The
   * append counter is reset only once a copy has taken them, so a step that
   * finds no free staging slot leaves its records in place and the next step
   * appends behind them.
   */
  private _deathBufferDirty = false;

  /** Tail of the delivery chain, so batches are reported in submission order. */
  private _deathDelivery: Promise<void> = Promise.resolve();

  private readonly _simUniformBuffer: WebGpuUniformBuffer;
  private readonly _simUniformData: ArrayBuffer = new ArrayBuffer(16);
  private readonly _simUniformView: DataView;

  private _moduleUniformBuffer: WebGpuUniformBuffer | null = null;
  private _moduleUniformData: ArrayBuffer | null = null;
  private _moduleUniformView: DataView | null = null;
  private _moduleSlots: readonly ModuleSlot[] = [];

  private readonly _framesUniformBuffer: WebGpuUniformBuffer;
  private readonly _framesUniformData: ArrayBuffer;
  private readonly _framesUniformView: Float32Array;
  private readonly _frameCount: number;

  private readonly _moduleTextures = new Map<string, GPUTexture>();
  private readonly _samplerFiltering: GPUSampler;
  private readonly _samplerNonFiltering: GPUSampler;

  private _pipelineWrapper: WebGpuComputePipeline | null = null;
  private _bindGroup0: GPUBindGroup | null = null;
  private _bindGroup1: GPUBindGroup | null = null;
  private _reportsDeaths = false;
  private _destroyed = false;

  public constructor(
    device: GPUDevice,
    capacity: number,
    modules: readonly ParticleUpdateModule[],
    frames: readonly Rectangle[],
    texture: Texture,
    textureFrame: Rectangle,
    reportsDeaths = false,
  ) {
    this.device = device;
    this.capacity = capacity;
    this._uploadCapacity = Math.min(capacity, uploadBatchSize);
    this._uploadPositions = new Float32Array(this._uploadCapacity * 2);
    this._uploadVelocities = new Float32Array(this._uploadCapacity * 2);
    this._uploadScales = new Float32Array(this._uploadCapacity * 2);
    this._uploadRotations = new Float32Array(this._uploadCapacity * 4);
    this._uploadTiming = new Float32Array(this._uploadCapacity * 2);
    this._uploadSeeds = new Float32Array(this._uploadCapacity * 2);
    this._uploadColors = new Uint32Array(this._uploadCapacity);

    this._frameCount = Math.max(1, frames.length);
    this._framesUniformData = new ArrayBuffer(this._frameCount * 16);
    this._framesUniformView = new Float32Array(this._framesUniformData);
    this._framesUniformBuffer = new WebGpuUniformBuffer(device, this._framesUniformData.byteLength, 'particle-frames-uniforms');
    this._writeFrames(frames, texture, textureFrame);

    const vec2Bytes = capacity * 8;
    const vec4Bytes = capacity * 16;
    const u32Bytes = capacity * 4;

    this._positions = new WebGpuStorageBuffer(device, vec2Bytes, 'particle-positions');
    this._velocities = new WebGpuStorageBuffer(device, vec2Bytes, 'particle-velocities');
    this._scales = new WebGpuStorageBuffer(device, vec2Bytes, 'particle-scales');
    // Rotation carries the atlas frame in its third lane: the default WebGPU
    // limit is 8 storage buffers per stage, and the death buffer needs the slot
    // a separate frame-index buffer used to hold. Module bodies address
    // rotInfo[idx].x / .y exactly as before.
    this._rotInfo = new WebGpuStorageBuffer(device, vec4Bytes, 'particle-rotInfo');
    this._timing = new WebGpuStorageBuffer(device, vec4Bytes, 'particle-timing');
    this._color = new WebGpuStorageBuffer(device, u32Bytes, 'particle-color');

    this._instanceStorageBuffer = new WebGpuStorageBuffer(
      device,
      capacity * instanceBytes,
      'particle-instance-output',
      GPUBufferUsage.VERTEX,
    );
    this.instanceBuffer = this._instanceStorageBuffer.buffer;

    this._simUniformView = new DataView(this._simUniformData);
    this._simUniformBuffer = new WebGpuUniformBuffer(device, 16, 'particle-sim-uniforms');

    // r32float textures aren't filterable in core WebGPU (would require
    // the optional `float32-filterable` feature). Use `nearest` for
    // r32float curve LUTs (256 taps is fine without interpolation) and
    // `linear` for rgba8unorm gradients which support filtering natively.
    this._samplerFiltering = device.createSampler({
      label: 'particle-lookup-sampler-filtering',
      minFilter: 'linear',
      magFilter: 'linear',
      addressModeU: 'clamp-to-edge',
    });
    this._samplerNonFiltering = device.createSampler({
      label: 'particle-lookup-sampler-non-filtering',
      minFilter: 'nearest',
      magFilter: 'nearest',
      addressModeU: 'clamp-to-edge',
    });

    try {
      this.setProgram(modules, reportsDeaths);
    } catch (error) {
      // The simulation buffers above already exist on the device. A rejected
      // program must not strand them there, since nothing holds a reference to
      // this half-built state to destroy it later.
      this.destroy();

      throw error;
    }
  }

  /**
   * Compiles the pipeline for `modules` and binds it to the buffers this state
   * already owns.
   *
   * The simulation lives in those buffers, not in the program, so changing the
   * module list rebuilds the shader, its uniforms and its lookup textures while
   * every live particle keeps the position and velocity the GPU last integrated.
   */
  public setProgram(modules: readonly ParticleUpdateModule[], reportsDeaths: boolean): void {
    const contributions: WgslContribution[] = [];

    for (const m of modules) {
      if (!m.wgsl) {
        throw new Error(
          `ParticleGpuState: module ${m.constructor.name} has no wgsl() - all registered UpdateModules must be GPU-eligible.`,
        );
      }

      contributions.push(m.wgsl());
    }

    // Rejected before anything is torn down, so a system that hits this keeps
    // the program it was running. A key names one struct and one uniform-block
    // member, so a second contribution under it has nowhere to put its own
    // values - the device would either reject the duplicate declarations or,
    // worse, run both bodies against one instance's uniforms while the CPU path
    // ran the two modules independently.
    const firstByKey = new Map<string, string>();

    for (let i = 0; i < modules.length; i++) {
      const key = contributions[i]!.key;
      const first = firstByKey.get(key);

      if (first !== undefined) {
        throw new ParticleModuleKeyCollisionError(key, first, modules[i]!.constructor.name);
      }

      firstByKey.set(key, modules[i]!.constructor.name);

      this._validateTextures(key, contributions[i]!.textures ?? []);
    }

    this._destroyProgram();
    this._reportsDeaths = reportsDeaths;

    // Module uniform layout.
    const slots: ModuleSlot[] = [];
    let uniformOffset = 0;

    for (let i = 0; i < modules.length; i++) {
      const c = contributions[i]!;
      const fields = c.uniforms ?? [];
      const size = getWgslUniformByteSize(fields);

      uniformOffset = Math.ceil(uniformOffset / 16) * 16;

      slots.push({
        module: modules[i]!,
        contribution: c,
        uniformByteOffset: uniformOffset,
        uniformByteSize: size,
      });

      uniformOffset += size;
    }

    const totalUniformBytes = Math.max(16, Math.ceil(uniformOffset / 16) * 16);

    this._moduleSlots = slots;

    if (uniformOffset > 0) {
      this._moduleUniformData = new ArrayBuffer(totalUniformBytes);
      this._moduleUniformView = new DataView(this._moduleUniformData);
      this._moduleUniformBuffer = new WebGpuUniformBuffer(this.device, totalUniformBytes, 'particle-module-uniforms');
    }

    if (reportsDeaths && this._deathBuffer === null) {
      // Four bytes of atomic append counter, then one record per slot: a frame
      // can at most report every particle the system holds.
      this._deathBuffer = new WebGpuStorageBuffer(
        this.device,
        4 + this.capacity * deathRecordBytes,
        'particle-deaths',
        GPUBufferUsage.COPY_SRC,
      );
    }

    // Allocate textures for modules that need them.
    for (const slot of slots) {
      const c = slot.contribution;

      if (!c.textures) {
        continue;
      }

      for (const t of c.textures) {
        const tex = this.device.createTexture({
          label: `particle-tex-${c.key}-${t.name}`,
          size: { width: t.width ?? lookupSize, height: t.height ?? 1, depthOrArrayLayers: 1 },
          format: t.format,
          usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST,
          dimension: t.height === undefined ? '1d' : '2d',
        });

        this._moduleTextures.set(`${c.key}_${t.name}`, tex);
      }
    }

    const wgsl = composeParticleWgslSource(contributions, this._frameCount, this._reportsDeaths);

    this._pipelineWrapper = WebGpuComputePipeline.create(this.device, {
      wgsl,
      workgroupSize,
      bindingGroups: reflectComputeBindings(wgsl, { nonFilteringResources: this._nonFilteringResourceNames(slots) }),
      label: 'particle-compute',
    });

    this._bindGroup0 = this._pipelineWrapper.createBindGroup(0, this._buildBindGroup0Entries(slots), 'particle-uniforms-bg');
    this._bindGroup1 = this._pipelineWrapper.createBindGroup(1, this._buildSoaBindGroupEntries(), 'particle-soa-bg');

    this._uploadModuleTextures(slots);
  }

  private _uploadModuleTextures(slots: readonly ModuleSlot[]): void {
    for (const slot of slots) {
      if (slot.module.textureData) {
        const data = slot.module.textureData();

        for (const binding of slot.contribution.textures ?? []) {
          const bytes = data.get(binding.name);

          if (bytes === undefined) {
            throw new Error(`Missing particle lookup texture: ${slot.contribution.key}.${binding.name}`);
          }

          uploadParticleLookup(this.device, this._moduleTextures.get(`${slot.contribution.key}_${binding.name}`), bytes, binding);
        }

        continue;
      }

      if (!slot.module.uploadTextures) {
        continue;
      }

      const moduleTextures = new Map<string, GPUTexture>();

      for (const t of slot.contribution.textures ?? []) {
        const tex = this._moduleTextures.get(`${slot.contribution.key}_${t.name}`);

        if (tex !== undefined) {
          moduleTextures.set(t.name, tex);
        }
      }

      slot.module.uploadTextures(this.device, moduleTextures);
    }
  }

  private _validateTextures(key: string, textures: readonly ParticleTextureBinding[]): void {
    for (const texture of textures) {
      const width = texture.width ?? lookupSize;
      const height = texture.height ?? 1;
      const limit = this.device.limits?.[texture.height === undefined ? 'maxTextureDimension1D' : 'maxTextureDimension2D'] ?? 8192;

      if (!Number.isSafeInteger(width) || !Number.isSafeInteger(height) || width < 1 || height < 1 || width > limit || height > limit) {
        throw new RangeError(`Particle lookup exceeds the device's texture dimensions: ${key}.${texture.name}`);
      }
    }
  }

  /** Releases everything the current program owns, leaving the simulation buffers untouched. */
  private _destroyProgram(): void {
    this._moduleUniformBuffer?.destroy();
    this._moduleUniformBuffer = null;
    this._moduleUniformData = null;
    this._moduleUniformView = null;
    this._moduleSlots = [];

    for (const tex of this._moduleTextures.values()) {
      tex.destroy();
    }

    this._moduleTextures.clear();

    this._pipelineWrapper = null;
    this._bindGroup0 = null;
    this._bindGroup1 = null;
  }

  /**
   * Runs one simulation step over `[0, dispatchCount)`.
   *
   * `pendingDeaths` is how many expired particles the caller is still holding,
   * including the ones it marked for this step. The shader appends exactly one
   * record per marked particle, so the readback copies the used prefix of the
   * death buffer without first having to read its counter back - the count is
   * already known on this side.
   *
   * Returns whether a death batch was staged for readback. Deaths stay on the
   * device while every staging slot is in flight, so a step can report deaths
   * without staging any, and a later step can stage a batch spanning several
   * steps. A caller keeping per-death state has to hold it, and keep counting it
   * into `pendingDeaths`, until a step stages - then hand over all of it.
   */
  public dispatch(dt: number, dispatchCount: number, pendingDeaths = 0): boolean {
    const pipeline = this._pipelineWrapper;
    const bindGroup0 = this._bindGroup0;
    const bindGroup1 = this._bindGroup1;

    if (pipeline === null || bindGroup0 === null || bindGroup1 === null) {
      return false;
    }

    this.lastUploadBytes = this._pendingUploadBytes;
    this.lastUploadCount = this._pendingUploadCount;
    this.lastDispatchCount = 0;
    this._pendingUploadBytes = 0;
    this._pendingUploadCount = 0;
    const simulating = dispatchCount > 0;
    const reporting = pendingDeaths > 0 && this._reportsDeaths && this._deathBuffer !== null;
    // Stateful module clocks advance on empty CPU steps too.
    this._writeModuleUniforms(dt);

    // A system whose last particles just expired has nothing left to simulate,
    // but its records still have to reach a staging slot - otherwise the last
    // deaths of a system are never delivered.
    if (!simulating && !reporting) {
      return false;
    }

    if (simulating) {
      this._writeSimUniforms(dt, dispatchCount);
    }

    if (reporting && !this._deathBufferDirty) {
      this._deathCounterReset[0] = 0;
      this._deathBuffer!.write(this._deathCounterReset, 0);
      this.lastUploadBytes += 4;
      this.lastUploadCount++;
    }

    const encoder = this.device.createCommandEncoder({ label: 'particle-compute' });

    this._flushExpiries(encoder);

    if (simulating) {
      const pass = encoder.beginComputePass({ label: 'particle-compute-pass' });

      pipeline.dispatch(pass, dispatchCount, [bindGroup0, bindGroup1]);
      this.lastDispatchCount++;

      pass.end();
    }

    let staged = false;

    if (reporting) {
      this._deathBufferDirty = true;

      // The death buffer holds one record per slot. Records left over several
      // steps can exceed that when slots are recycled and die again, and appends
      // past the end are dropped by the device - so the copy must never claim
      // more than the buffer can hold.
      const count = Math.min(pendingDeaths, this.capacity);
      const slot = this._acquireDeathStaging(count);

      if (slot !== null) {
        encoder.copyBufferToBuffer(this._deathBuffer!.buffer, 4, slot.buffer, 0, count * deathRecordBytes);
        slot.busy = true;
        this._stagedDeaths.push({ slot, count });
        this._deathBufferDirty = false;
        staged = true;
      }
    }

    this.device.queue.submit([encoder.finish()]);

    return staged;
  }

  /**
   * Resolves the oldest staged death batch and hands its records to `receive`
   * once the copy has landed.
   *
   * The mapping is asynchronous by nature, so a death is delivered no earlier
   * than the frame after it happened. Batches are delivered in the order they
   * were submitted, and nothing blocks on a map: further steps keep staging
   * into other slots while one is in flight. A device that goes away mid-map
   * resolves to nothing rather than throwing: the deaths are lost with the
   * simulation that produced them.
   * @internal
   */
  public readDeaths(receive: (records: readonly ParticleDeathRecord[]) => void): Promise<void> {
    const batch = this._stagedDeaths.shift();

    if (batch === undefined || this._destroyed) {
      return Promise.resolve();
    }

    const previous = this._deathDelivery;
    let settled: () => void;

    // The chain only orders the batches. A death callback that throws must
    // reach its caller, but it must not leave the batches behind it waiting on
    // a rejected promise, so the successor waits on this separate handle.
    this._deathDelivery = new Promise<void>(resolve => {
      settled = resolve;
    });

    return this._deliverDeaths(batch, previous, receive).finally(() => settled());
  }

  private async _deliverDeaths(
    batch: StagedDeathBatch,
    previous: Promise<void>,
    receive: (records: readonly ParticleDeathRecord[]) => void,
  ): Promise<void> {
    const { slot, count } = batch;
    const bytes = count * deathRecordBytes;

    try {
      await slot.buffer.mapAsync(GPUMapMode.READ, 0, bytes);
    } catch {
      slot.busy = false;

      return;
    }

    if (this._destroyed) {
      slot.busy = false;

      return;
    }

    const records: ParticleDeathRecord[] = [];
    const mapped = slot.buffer.getMappedRange(0, bytes);
    const floats = new Float32Array(mapped);
    const uints = new Uint32Array(mapped);

    for (let i = 0; i < count; i++) {
      const base = i * deathRecordFloats;

      records.push({
        x: floats[base + 0]!,
        y: floats[base + 1]!,
        velocityX: floats[base + 2]!,
        velocityY: floats[base + 3]!,
        rotation: floats[base + 4]!,
        scaleX: floats[base + 5]!,
        scaleY: floats[base + 6]!,
        elapsed: floats[base + 7]!,
        color: uints[base + 8]!,
        slot: uints[base + 9]!,
      });
    }

    slot.buffer.unmap();
    // Released before waiting on the batch ahead: a slot held across that wait
    // would shrink the ring for no reason.
    slot.busy = false;

    // The shader appends through an atomic, so records arrive in whatever order
    // the workgroups finished. Slot order is reproducible and matches what the
    // CPU compaction pass would have reported.
    records.sort((a, b) => a.slot - b.slot);

    await previous;

    if (this._destroyed) {
      return;
    }

    receive(records);
  }

  /**
   * Claims a staging slot able to hold `records`, or null while every slot of
   * the ring is still in flight.
   */
  private _acquireDeathStaging(records: number): DeathStagingSlot | null {
    let reusable: DeathStagingSlot | null = null;

    for (const slot of this._deathStaging) {
      if (slot.busy) {
        continue;
      }

      if (slot.records >= records) {
        return slot;
      }

      reusable = slot;
    }

    if (reusable === null && this._deathStaging.length >= deathStagingSlots) {
      return null;
    }

    const size = Math.max(records, (reusable?.records ?? 0) * 2, minDeathStagingRecords);
    const buffer = this.device.createBuffer({
      label: 'particle-deaths-staging',
      size: size * deathRecordBytes,
      usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ,
    });

    if (reusable !== null) {
      reusable.buffer.destroy();
      reusable.buffer = buffer;
      reusable.records = size;

      return reusable;
    }

    const slot: DeathStagingSlot = { buffer, records: size, busy: false };

    this._deathStaging.push(slot);

    return slot;
  }

  private _releaseDeathStaging(): void {
    for (const slot of this._deathStaging) {
      slot.buffer.destroy();
    }

    this._deathStaging.length = 0;
    this._stagedDeaths.length = 0;
    this._deathBufferDirty = false;
  }

  /** Discards the device backlog while submitted readbacks finish independently. */
  public discardDeaths(): void {
    this._deathBufferDirty = false;
    this._expiryCount = 0;
  }

  public destroy(): void {
    this._destroyed = true;
    this._destroyProgram();

    this._positions.destroy();
    this._velocities.destroy();
    this._scales.destroy();
    this._rotInfo.destroy();
    this._timing.destroy();
    this._color.destroy();
    this._instanceStorageBuffer.destroy();
    this._simUniformBuffer.destroy();
    this._framesUniformBuffer.destroy();
    this._deathBuffer?.destroy();
    this._deathBuffer = null;
    this._expiryBuffer?.destroy();
    this._expiryUniforms?.destroy();
    this._expiryBuffer = null;
    this._expiryUniforms = null;
    this._expiryPipeline = null;
    this._expiryBindGroup = null;
    this._expiryCount = 0;
    this._expiryData = new Uint32Array(0);
    this._releaseDeathStaging();
  }

  /**
   * Recomputes the frame UVs against the texture's current dimensions and
   * `textureFrame`.
   *
   * The UVs are divided by the texture size and uploaded once at construction,
   * so nothing else rewrites them: a texture swap, a frame chosen after the
   * state was built, and a deferred handle that reported 0x0 back then all
   * leave the device sampling the wrong rect until this runs.
   */
  public refreshFrames(frames: readonly Rectangle[], texture: Texture, textureFrame: Rectangle): void {
    if (this._destroyed) {
      return;
    }

    this._writeFrames(frames, texture, textureFrame);
  }

  private _writeFrames(frames: readonly Rectangle[], texture: Texture, textureFrame: Rectangle): void {
    const view = this._framesUniformView;
    const w = texture.width;
    const h = texture.height;
    const flipY = texture.flipY;

    if (frames.length === 0) {
      // No atlas: the whole quad samples the system's own texture frame, which
      // is what the CPU path writes into `a_uvMin`/`a_uvMax` too. Assuming the
      // full texture here made the two backends sample different rects.
      const minU = textureFrame.left / w;
      const maxU = textureFrame.right / w;
      const topV = textureFrame.top / h;
      const bottomV = textureFrame.bottom / h;

      view[0] = minU;
      view[1] = flipY ? bottomV : topV;
      view[2] = maxU;
      view[3] = flipY ? topV : bottomV;
    } else {
      for (let i = 0; i < frames.length; i++) {
        const f = frames[i]!;
        const o = i * 4;
        const minU = f.left / w;
        const maxU = f.right / w;
        const topV = f.top / h;
        const bottomV = f.bottom / h;

        view[o + 0] = minU;
        view[o + 1] = flipY ? bottomV : topV;
        view[o + 2] = maxU;
        view[o + 3] = flipY ? topV : bottomV;
      }
    }

    this._framesUniformBuffer.write(this._framesUniformView);
  }

  /**
   * Uploads only newly initialized slots. Adjacent runs share seven transfers;
   * gaps are never filled from stale CPU copies of device-integrated state.
   * The staging capacity is bounded independently of the particle capacity.
   */
  public uploadDirty(system: ParticleSystem, slots: Iterable<number>): void {
    let first = -1;
    let last = -1;

    for (const slot of slots) {
      if (first < 0) {
        first = slot;
        last = slot;
      } else if (last - first + 1 < this._uploadCapacity && (slot === last + 1 || slot === first - 1)) {
        first = Math.min(first, slot);
        last = Math.max(last, slot);
      } else {
        this._uploadRange(system._storage, first, last - first + 1);
        first = slot;
        last = slot;
      }
    }

    if (first >= 0) {
      this._uploadRange(system._storage, first, last - first + 1);
    }
  }

  private _uploadRange(storage: ParticleStorage, first: number, count: number): void {
    const positions = this._uploadPositions;
    const velocities = this._uploadVelocities;
    const scales = this._uploadScales;
    const rotations = this._uploadRotations;
    const timing = this._uploadTiming;
    const seeds = this._uploadSeeds;
    const colors = this._uploadColors;

    for (let i = 0; i < count; i++) {
      const slot = first + i;
      const pair = i * 2;
      const quad = i * 4;

      positions[pair] = storage.posX[slot]!;
      positions[pair + 1] = storage.posY[slot]!;
      velocities[pair] = storage.velX[slot]!;
      velocities[pair + 1] = storage.velY[slot]!;
      scales[pair] = storage.scaleX[slot]!;
      scales[pair + 1] = storage.scaleY[slot]!;
      rotations[quad] = storage.rotations[slot]!;
      rotations[quad + 1] = storage.rotationSpeeds[slot]!;
      rotations[quad + 2] = storage.frame[slot]!;
      rotations[quad + 3] = 0;
      timing[pair] = storage.elapsed[slot]!;
      timing[pair + 1] = storage.lifetime[slot]!;
      const seed = storage.seed[slot]!;

      // Two exactly representable numeric halves avoid NaN payload conversion,
      // and the appended region preserves the public vec2 timing shader ABI.
      seeds[pair] = seed & 0xffff;
      seeds[pair + 1] = seed >>> 16;
      colors[i] = storage.color[slot]!;
    }

    this._positions.write(positions, first * 8, count * 8);
    this._velocities.write(velocities, first * 8, count * 8);
    this._scales.write(scales, first * 8, count * 8);
    this._rotInfo.write(rotations, first * 16, count * 16);
    this._timing.write(timing, first * 8, count * 8);
    this._timing.write(seeds, (this.capacity + first) * 8, count * 8);
    this._color.write(colors, first * 4, count * 4);
    this._pendingUploadBytes += count * 60;
    this._pendingUploadCount += 7;
  }

  /** Queues a terminal step while retaining the device-integrated state and lifetime. */
  public uploadExpiry(slot: number, report = true): void {
    if (this._expiryCount * 2 === this._expiryData.length) {
      const next = new Uint32Array(Math.min(this.capacity, Math.max(16, this._expiryCount * 2)) * 2);

      next.set(this._expiryData);
      this._expiryData = next;
    }

    this._expiryData[this._expiryCount * 2] = slot;
    // WGSL receives integer command data: no float/NaN payload conversion.
    this._expiryData[this._expiryCount * 2 + 1] = report ? 1 : 0;
    this._expiryCount++;
  }

  private _flushExpiries(encoder: GPUCommandEncoder): void {
    const count = this._expiryCount;

    if (count === 0) {
      return;
    }

    if (count < expiryBatchThreshold) {
      for (let i = 0; i < count; i++) {
        this._expiryScratch[0] = this._expiryData[i * 2 + 1] === 1 ? -1 : -3;
        this._rotInfo.write(this._expiryScratch, this._expiryData[i * 2]! * 16 + 12);
        this.lastUploadBytes += 4;
        this.lastUploadCount++;
      }
    } else {
      this._prepareExpiryPipeline();
      this._expiryBuffer!.write(this._expiryData, 0, count * 8);
      this._expiryUniformData[0] = count;
      this._expiryUniforms!.write(this._expiryUniformData);
      this.lastUploadBytes += count * 8 + 16;
      this.lastUploadCount += 2;
      const pass = encoder.beginComputePass({ label: 'particle-expiry-pass' });

      this._expiryPipeline!.dispatch(pass, count, [this._expiryBindGroup!]);
      this.lastDispatchCount++;
      pass.end();
    }

    this._expiryCount = 0;
  }

  private _prepareExpiryPipeline(): void {
    if (this._expiryPipeline === null) {
      this._expiryUniforms = new WebGpuUniformBuffer(this.device, 16, 'particle-expiry-uniforms');
      this._expiryPipeline = WebGpuComputePipeline.create(this.device, {
        wgsl: particleExpireWgsl,
        workgroupSize,
        bindingGroups: reflectComputeBindings(particleExpireWgsl),
        label: 'particle-expiry',
      });
    }

    if (this._expiryBuffer !== null && this._expiryBuffer.byteLength >= this._expiryData.byteLength) {
      return;
    }

    this._expiryBuffer?.destroy();
    this._expiryBuffer = new WebGpuStorageBuffer(this.device, this._expiryData.byteLength, 'particle-expiry-commands');
    this._expiryBindGroup = this._expiryPipeline.createBindGroup(
      0,
      [
        { binding: 0, buffer: this._expiryUniforms!.buffer },
        { binding: 1, buffer: this._expiryBuffer.buffer },
        { binding: 2, buffer: this._rotInfo.buffer },
      ],
      'particle-expiry-bg',
    );
  }

  private readonly _expiryScratch = new Float32Array(1);

  private _writeSimUniforms(dt: number, liveCount: number): void {
    this._simUniformView.setFloat32(0, dt, true);
    this._simUniformView.setUint32(4, liveCount, true);
    this._simUniformView.setUint32(8, this.capacity, true);
    this._simUniformBuffer.write(this._simUniformView);
    this.lastUploadBytes += 16;
    this.lastUploadCount++;
  }

  private _writeModuleUniforms(dt: number): void {
    if (this._moduleUniformView === null || this._moduleUniformBuffer === null || this._moduleUniformData === null) {
      return;
    }

    for (const slot of this._moduleSlots) {
      slot.module.writeUniforms?.(this._moduleUniformView, slot.uniformByteOffset, dt);
    }

    this._moduleUniformBuffer.write(this._moduleUniformView);
    this.lastUploadBytes += this._moduleUniformData.byteLength;
    this.lastUploadCount++;
  }

  /**
   * WGSL variable names of module lookup textures/samplers whose format isn't natively
   * filterable (`r32float` Curve LUTs) - fed to {@link reflectComputeBindings} so it declares
   * `'unfilterable-float'`/`'non-filtering'` for those specific bindings instead of the default
   * `'float'`/`'filtering'`, an ambiguity the WGSL text itself can't resolve (see that
   * function's doc comment).
   */
  private _nonFilteringResourceNames(slots: readonly ModuleSlot[]): Set<string> {
    const names = new Set<string>();

    for (const slot of slots) {
      for (const t of slot.contribution.textures ?? []) {
        if (t.format !== 'rgba8unorm') {
          names.add(`u_${slot.contribution.key}_${t.name}`);
          names.add(`u_${slot.contribution.key}_${t.name}_sampler`);
        }
      }
    }

    return names;
  }

  /** Group-0 bind-group entries, matching group 0's bindings (reflected from the shader text) one-to-one. */
  private _buildBindGroup0Entries(slots: readonly ModuleSlot[]): ComputeBindGroupEntry[] {
    const entries: ComputeBindGroupEntry[] = [
      { binding: 0, buffer: this._simUniformBuffer.buffer },
      { binding: 1, buffer: this._framesUniformBuffer.buffer },
    ];

    if (this._moduleUniformBuffer !== null) {
      entries.push({ binding: 2, buffer: this._moduleUniformBuffer.buffer });
    }

    let textureBindingIndex = this._moduleUniformBuffer !== null ? 3 : 2;

    for (const slot of slots) {
      for (const t of slot.contribution.textures ?? []) {
        const tex = this._moduleTextures.get(`${slot.contribution.key}_${t.name}`)!;
        const filterable = t.format === 'rgba8unorm';
        const sampler = filterable ? this._samplerFiltering : this._samplerNonFiltering;

        entries.push({ binding: textureBindingIndex++, textureView: tex.createView({ dimension: t.height === undefined ? '1d' : '2d' }) });
        entries.push({ binding: textureBindingIndex++, sampler });
      }
    }

    return entries;
  }

  /** Group-1 bind-group entries: the 8 SoA storage buffers, matching group 1's bindings (reflected from the shader text) one-to-one. */
  private _buildSoaBindGroupEntries(): ComputeBindGroupEntry[] {
    const entries: ComputeBindGroupEntry[] = [
      { binding: 0, buffer: this._positions.buffer },
      { binding: 1, buffer: this._velocities.buffer },
      { binding: 2, buffer: this._scales.buffer },
      { binding: 3, buffer: this._rotInfo.buffer },
      { binding: 4, buffer: this._timing.buffer },
      { binding: 5, buffer: this._color.buffer },
      { binding: 6, buffer: this._instanceStorageBuffer.buffer },
    ];

    if (this._reportsDeaths && this._deathBuffer !== null) {
      entries.push({ binding: 7, buffer: this._deathBuffer.buffer });
    }

    return entries;
  }
}
