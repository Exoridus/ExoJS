import type { Frustum } from '#math/Frustum';
import type { WebGpuBackend } from '#rendering/webgpu/WebGpuBackend';

import type { InstancedMesh3D } from '#rendering/3d/InstancedMesh3D';
import type { SpatialOcclusion } from './SpatialOcclusion';

import visibilitySource from '#rendering/3d/rendering/shaders/spatialVisibility.wgsl';
import { type PreparedLayer, type SpatialFrameMetrics } from './spatialRendering';
import type { SpatialVisibilityExecutor, SpatialVisibilitySelection } from './spatialVisibility';
import { allocateGpuBuffers, supportsWebGpuSpatialVisibility, visibilityViewsBytes as viewsBytes } from './webGpuSpatialBuffers';

/** Four retained selections: main regular/reflected, then shadow regular/reflected. */
export interface GpuSpatialVisibilityState extends SpatialVisibilitySelection {
  readonly capacity: number;
  readonly bytes: number;
  readonly active: GPUBuffer;
  readonly parameters: GPUBuffer;
  readonly words: Uint32Array;
  readonly floats: Float32Array;
  readonly versions: Float64Array;
  instance: GPUBuffer;
  group: GPUBindGroup | null;
  membershipVersion: number;
  revision: number;
}

const frustumBytes = 192;
const parametersBytes = 80;
const indirectBytes = 80;
const maximumFloat = 3.402823466e38;

/** GPU-owned visibility and indirect counts. No readback participates in rendering. */
export class WebGpuSpatialVisibility implements SpatialVisibilityExecutor {
  private readonly _states = new Map<InstancedMesh3D, GpuSpatialVisibilityState>();
  private readonly _pending: GpuSpatialVisibilityState[] = [];
  private readonly _views = new Float32Array(viewsBytes / 4);
  private readonly _plane = new Float32Array(4);
  private readonly _viewVersions = new Float64Array(2);
  private _viewsDirty = false;
  private _occlusionVersion = 0;
  private readonly _viewBuffer: GPUBuffer;
  private readonly _layout: GPUBindGroupLayout;
  private readonly _resetPipeline: GPUComputePipeline;
  private readonly _cullPipeline: GPUComputePipeline;
  private _destroyed = false;

  public constructor(
    private readonly _backend: WebGpuBackend,
    private readonly _metrics: SpatialFrameMetrics,
  ) {
    const device = _backend.device;
    this._views.fill(NaN);
    let viewBuffer: GPUBuffer | null = null;

    try {
      viewBuffer = this._buffer(viewsBytes, GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST, 'spatial-visibility-views');
      this._viewBuffer = viewBuffer;
      this._layout = device.createBindGroupLayout({
        entries: [
          { binding: 0, visibility: GPUShaderStage.COMPUTE, buffer: { type: 'uniform', minBindingSize: viewsBytes } },
          { binding: 1, visibility: GPUShaderStage.COMPUTE, buffer: { type: 'uniform', minBindingSize: parametersBytes } },
          { binding: 2, visibility: GPUShaderStage.COMPUTE, buffer: { type: 'read-only-storage' } },
          { binding: 3, visibility: GPUShaderStage.COMPUTE, buffer: { type: 'read-only-storage' } },
          { binding: 4, visibility: GPUShaderStage.COMPUTE, buffer: { type: 'storage' } },
          { binding: 5, visibility: GPUShaderStage.COMPUTE, buffer: { type: 'storage' } },
        ],
      });
      const layout = device.createPipelineLayout({ bindGroupLayouts: [this._layout] });
      const module = device.createShaderModule({ code: visibilitySource, label: 'spatial-visibility' });
      this._resetPipeline = device.createComputePipeline({
        label: 'spatial-visibility-reset',
        layout,
        compute: { module, entryPoint: 'resetArguments' },
      });
      this._cullPipeline = device.createComputePipeline({
        label: 'spatial-visibility-compact',
        layout,
        compute: { module, entryPoint: 'compactVisibility' },
      });
    } catch (error) {
      if (viewBuffer !== null) {
        viewBuffer.destroy();
        this._free(viewsBytes);
      }

      this._destroyed = true;

      throw error;
    }
  }

  public get activeLayerCount(): number {
    return this._states.size;
  }

  public static supports(this: void, device: GPUDevice, source: InstancedMesh3D): boolean {
    return supportsWebGpuSpatialVisibility(device, source);
  }

  /** One packed upload covers the two views, independent of the population count. */
  public beginFrame(main: Frustum, shadow: Frustum, occlusion: SpatialOcclusion | null = null): void {
    this._pending.length = 0;

    for (let view = 0; view < 2; view++) {
      const frustum = view === 0 ? main : shadow;
      let viewChanged = false;

      for (let index = 0; index < 6; index++) {
        const plane = frustum.planes[index]!;
        const offset = (view * 6 + index) * 4;
        // Infinite far planes have zero normals. A constant that cannot fit a
        // native float is conservatively disabled instead of uploading Infinity.
        const enabled = Number.isFinite(plane.constant) && Math.abs(plane.constant) <= maximumFloat;

        if (enabled) {
          plane.normal.toArray(this._plane);
          this._plane[3] = plane.constant;
        } else {
          this._plane.fill(0);
        }

        for (let component = 0; component < 4; component++) {
          const value = this._plane[component]!;

          if (this._views[offset + component] !== value) {
            this._views[offset + component] = value;
            viewChanged = true;
          }
        }
      }

      if (viewChanged) {
        this._viewVersions[view]!++;
        this._viewsDirty = true;
      }
    }

    const version = occlusion?._version ?? 0;

    if (version !== this._occlusionVersion) {
      this._occlusionVersion = version;
      this._viewVersions[0]!++;

      if (occlusion !== null) {
        this._views.set(occlusion._planes, frustumBytes / 4);
        this._viewsDirty = true;
      }
    }

    if (this._viewsDirty) {
      this._upload(this._viewBuffer, this._views, occlusion === null ? frustumBytes : viewsBytes);
      this._viewsDirty = false;
    }
  }

  public prepare(prepared: PreparedLayer, instance: GPUBuffer, renderShadow: boolean): GpuSpatialVisibilityState {
    const source = prepared.source;
    let state = this._states.get(source);

    if (state !== undefined && state.capacity < source.capacity) {
      this.disposeLayer(source);
      state = undefined;
    }

    if (state === undefined) {
      state = this._createState(source, instance);
      this._states.set(source, state);
    }

    if (state.instance !== instance) {
      state.instance = instance;
      state.group = null;
      state.revision++;
    }

    const membershipVersion = source.membershipVersion;

    if (state.membershipVersion !== membershipVersion) {
      const bytes = Math.ceil(source.count / 4) * 4;

      if (bytes > 0) {
        this._upload(state.active, source.activeData, bytes);
      }

      state.membershipVersion = membershipVersion;
    }

    const words = state.words;
    const radius = Math.fround(source.geometry.boundingRadius);
    const cull = source.frustumCulling ? 1 : 0;

    if (words[0] !== source.count || words[2] !== source.geometry.indexCount || state.floats[4] !== radius || words[5] !== cull) {
      words[0] = source.count;
      words[2] = source.geometry.indexCount;
      state.floats[4] = radius;
      words[5] = cull;
      state.revision++;
    }

    // Coverage affects only the main order. Invalidate before preparing so
    // switching the contributing layer cannot reuse an old compacted result.
    if (words[7] !== prepared.occluderCount) {
      words[7] = prepared.occluderCount;
      state.versions[0] = -1;
    }

    const mask = this._updateViews(state, prepared, renderShadow);

    if (mask !== 0) {
      words[3] = mask;
      const population = source._population;
      words[6] = population === null ? 0 : 1;

      if (population !== null) {
        state.floats.set(population, 8);
      }

      this._upload(state.parameters, words, parametersBytes);

      if (state.group === null) {
        state.group = this._backend.device.createBindGroup({
          layout: this._layout,
          entries: [
            { binding: 0, resource: { buffer: this._viewBuffer } },
            { binding: 1, resource: { buffer: state.parameters } },
            { binding: 2, resource: { buffer: state.instance } },
            { binding: 3, resource: { buffer: state.active } },
            { binding: 4, resource: { buffer: state.order } },
            { binding: 5, resource: { buffer: state.indirect } },
          ],
        });
      }

      this._pending.push(state);
    }

    return state;
  }

  /** All reset/compact dispatches share one command buffer and queue submission. */
  public dispatch(): void {
    if (this._pending.length === 0) {
      return;
    }

    try {
      const encoder = this._backend.device.createCommandEncoder({ label: 'spatial-visibility' });
      const pass = encoder.beginComputePass({ label: 'spatial-visibility' });

      for (const state of this._pending) {
        pass.setBindGroup(0, state.group);
        pass.setPipeline(this._resetPipeline);
        pass.dispatchWorkgroups(4);
        pass.setPipeline(this._cullPipeline);
        pass.dispatchWorkgroups(Math.ceil(state.words[0]! / 64), (state.words[3]! & 2) !== 0 ? 2 : 1);
      }

      pass.end();
      this._backend.submit(encoder.finish(), false);
      this._metrics.gpuVisibilityDispatches += this._pending.length * 2;

      for (const state of this._pending) {
        for (let view = 0; view < 2; view++) {
          if ((state.words[3]! & (1 << view)) !== 0) {
            const offset = view * 4;
            state.versions.copyWithin(offset, offset + 8, offset + 12);
            this._metrics.gpuVisibilityInstances += state.words[0]!;
          }
        }
      }
    } finally {
      this._pending.length = 0;
    }
  }

  public disposeLayer(source: InstancedMesh3D): void {
    const state = this._states.get(source);

    if (state === undefined) {
      return;
    }

    if (!this._backend.deviceLost) {
      this._backend.flushPending();
    }

    state.active.destroy();
    state.order.destroy();
    state.indirect.destroy();
    state.parameters.destroy();
    this._free(state.bytes);
    this._states.delete(source);
  }

  public destroy(): void {
    if (this._destroyed) {
      return;
    }

    this._destroyed = true;

    for (const source of this._states.keys()) {
      this.disposeLayer(source);
    }

    this._pending.length = 0;
    this._viewBuffer.destroy();
    this._free(viewsBytes);
  }

  private _createState(source: InstancedMesh3D, instance: GPUBuffer): GpuSpatialVisibilityState {
    const alignment = Math.max(64, this._backend.device.limits.minStorageBufferOffsetAlignment / 4);
    const capacity = Math.max(alignment, Math.ceil(source.capacity / alignment) * alignment);
    const words = new Uint32Array(parametersBytes / 4);
    words[1] = capacity;
    const { buffers, bytes } = allocateGpuBuffers(this._backend.device, [
      { size: capacity, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST, label: 'spatial-active-slots' },
      { size: capacity * 16, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_SRC, label: 'spatial-compacted-visibility' },
      {
        size: indirectBytes,
        usage: GPUBufferUsage.STORAGE | GPUBufferUsage.INDIRECT | GPUBufferUsage.COPY_SRC,
        label: 'spatial-indirect',
      },
      { size: parametersBytes, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST, label: 'spatial-visibility-parameters' },
    ]);
    this._allocate(bytes);

    return {
      active: buffers[0]!,
      order: buffers[1]!,
      indirect: buffers[2]!,
      parameters: buffers[3]!,
      instance,
      words,
      floats: new Float32Array(words.buffer, words.byteOffset, words.length),
      versions: new Float64Array(16).fill(-1),
      stride: capacity * 4,
      capacity,
      bytes,
      group: null,
      membershipVersion: -1,
      revision: 0,
    };
  }

  private _updateViews(state: GpuSpatialVisibilityState, prepared: PreparedLayer, renderShadow: boolean): number {
    const source = prepared.source;
    const dataVersion = source.dataVersion;
    const membershipVersion = source.membershipVersion;
    const requested = (prepared.gpuMain ? 1 : 0) | (prepared.gpuShadow && renderShadow ? 2 : 0);
    let mask = 0;

    for (let view = 0; view < 2; view++) {
      if ((requested & (1 << view)) === 0) {
        continue;
      }

      const offset = view * 4;
      const viewVersion = source.frustumCulling ? this._viewVersions[view]! : 0;
      const versions = state.versions;

      if (
        versions[offset] !== dataVersion ||
        versions[offset + 1] !== membershipVersion ||
        versions[offset + 2] !== viewVersion ||
        versions[offset + 3] !== state.revision
      ) {
        // Selection keys become valid only after the cull command submits. A
        // failed later preparation must not make a retry reuse stale output.
        versions[offset + 8] = dataVersion;
        versions[offset + 9] = membershipVersion;
        versions[offset + 10] = viewVersion;
        versions[offset + 11] = state.revision;
        mask |= 1 << view;
      }
    }

    return mask;
  }

  private _buffer(bytes: number, usage: GPUBufferUsageFlags, label: string): GPUBuffer {
    const buffer = this._backend.device.createBuffer({ label, size: bytes, usage });
    this._allocate(bytes);

    return buffer;
  }

  private _allocate(bytes: number): void {
    this._backend.resourceAccounting.allocate(bytes);
    this._metrics.gpuMemoryBytes += bytes;
  }

  private _upload(buffer: GPUBuffer, values: Float32Array | Uint32Array | Uint8Array, bytes: number): void {
    this._backend.device.queue.writeBuffer(buffer, 0, values.buffer, values.byteOffset, bytes);
    this._backend.resourceAccounting.recordBufferUpload(bytes);
    this._metrics.gpuVisibilityUploadedBytes += bytes;
  }

  private _free(bytes: number): void {
    this._backend.resourceAccounting.free(bytes);
    this._metrics.gpuMemoryBytes -= bytes;
  }
}
