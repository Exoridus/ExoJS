import type { GpuResourceAccountant } from '#rendering/GpuResourceAccountant';
import type { RetainedGroupBundle } from '#rendering/plan/RetainedInstructionSet';
import type { View } from '#rendering/View';

import { DirtyRowTracker } from './DirtyRowTracker';
import type { WebGpuRetainedBatchReplayer, WebGpuRetainedRendererReplayState } from './retainedGroupResources';
import { retainedGroupUniformBytes, retainedTintSlotBytes, retainedTransformSlotBytes } from './retainedGroupResources';
import { requireRepresentableStorageGrowth } from './storageLimits';
import { WebGpuNativeRetainedReplay } from './WebGpuNativeRetainedReplay';
import type { WebGpuActiveRenderPass } from './WebGpuPassCoordinator';

/** Power-of-two growth from `current` to at least `min` (min 256 B). */
const growCapacity = (current: number, min: number): number => {
  let next = Math.max(current, 256);

  while (next < min) {
    next *= 2;
  }

  return next;
};

/** Floats one transform row occupies in the CPU mirror. */
const transformFloatsPerRow = retainedTransformSlotBytes / Float32Array.BYTES_PER_ELEMENT;

/** Rows one patch block covers: 2 KB of transform rows, 256 B of tints. */
const rowsPerPatchBlock = 64;

const flushRendererRowPatches = (state: WebGpuRetainedRendererReplayState): void => {
  state.flushRowPatches?.();
};

/**
 * Group-owned GPU resources for one retained group on the WebGPU backend:
 *
 * - an instance VERTEX buffer holding the recorded batch bytes (node indices
 *   rebased group-local),
 * - a STORAGE buffer holding the group's transform rows `[0, N)`,
 * - a STORAGE buffer holding the group's tint rows `[0, N)`, uploaded from the
 *   dirty-row runs after a re-tint,
 * - a 144-byte uniform buffer with the same leading layout as the shared
 *   sprite UBO (projection mat4 + group mat4 + snap-viewport vec4), so
 *   compatible renderers reuse the bind-group(0) layout at replay
 *   as-is,
 * - cached bind groups(0) pairing them with each renderer layout.
 *
 * Buffers are grow-only across recaptures - no realloc churn under
 * motion-stop/start. {@link generation} bumps whenever GPU resources are
 * recreated or dropped (growth, device loss, destroy); instruction sets
 * stamped with an older generation fail plan-level validation and fall back
 * to entry replay.
 */
export class WebGpuRetainedGroupBundle implements RetainedGroupBundle {
  public readonly nativeReplay = new WebGpuNativeRetainedReplay();

  private _generation = 1;
  private _instanceBuffer: GPUBuffer | null = null;
  private _instanceCapacity = 0;
  private _transformBuffer: GPUBuffer | null = null;
  private _transformCapacity = 0;
  private _tintBuffer: GPUBuffer | null = null;
  private _tintCapacity = 0;
  // In-place patch state: the shared-buffer row the stored rows were
  // rebased from, how many rows the store currently holds (bounds guard), and
  // the device whose queue the sub-range write goes through. All set at capture
  // finalize; cleared on device loss so a late patch cannot touch a dead buffer.
  private _transformRowBase = 0;
  private _transformRowCount = 0;
  private _patchDevice: GPUDevice | null = null;
  /**
   * CPU mirror of the rows currently in the GPU stores, and the blocks a patch
   * has touched since the last flush.
   *
   * A patch used to be one `writeBuffer` of its own 32 bytes, which made the
   * per-frame upload count scale with the number of moving nodes - 375 moved
   * sprites were 375 calls, against one on WebGL2, whose row store is a texture
   * whose dirty rect is unioned and uploaded once. The mirror is what lets a
   * span of rows be handed to `writeBuffer` in one piece; without it the only
   * contiguous source of a patched row is the row itself.
   */
  private _mirrorTransformRows = new Float32Array(0);
  private _mirrorTintRows = new Uint8Array(0);
  private readonly _dirtyTransforms = new DirtyRowTracker(rowsPerPatchBlock, retainedTransformSlotBytes);
  private readonly _dirtyTints = new DirtyRowTracker(rowsPerPatchBlock, retainedTintSlotBytes);
  private _uniformBuffer: GPUBuffer | null = null;
  private _bindGroup: GPUBindGroup | null = null;
  private _bindGroupLayout: GPUBindGroupLayout | null = null;
  private _bindGroupIncludesTint = false;
  private readonly _bindGroups = new Map<GPUBindGroupLayout, [GPUBindGroup | null, GPUBindGroup | null]>();
  private readonly _accountant: GpuResourceAccountant;
  private _accountedBytes = 0;
  private _onRelease: ((bundle: WebGpuRetainedGroupBundle) => void) | null;
  private _retire: ((resource: { destroy(): void }) => void) | undefined;
  private _destroyed = false;

  // ── Replay-time uniform tracking ─────────────────────────────────────────
  // The 144-byte mirror of the group UBO (projection at [0,16), group matrix
  // at [16,32), snap viewport at [32,36)) plus the (view, updateId) it was
  // written for. Replays skip the writeBuffer while the content is unchanged;
  // a content change while the OPEN pass already holds this bundle's replayed
  // draws is the same-frame double-replay hazard and ends the pass first.
  public readonly uboData = new Float32Array(retainedGroupUniformBytes / Float32Array.BYTES_PER_ELEMENT);
  public uboWritten = false;
  public uboView: View | null = null;
  public uboViewUpdateId = -1;
  /** The open pass this bundle's replayed draws were last recorded into. */
  public drawsInPass: WebGpuActiveRenderPass | null = null;
  /** Renderer-specific state remains owned until the bundle releases its GPU resources. */
  public readonly rendererReplayStates = new Map<WebGpuRetainedBatchReplayer, WebGpuRetainedRendererReplayState>();

  /** @internal */
  public constructor(
    accountant: GpuResourceAccountant,
    onRelease: (bundle: WebGpuRetainedGroupBundle) => void,
    retire?: (resource: { destroy(): void }) => void,
  ) {
    this._accountant = accountant;
    this._onRelease = onRelease;
    this._retire = retire;
  }

  /** Monotonic resource generation (see {@link RetainedGroupBundle}). */
  public get generation(): number {
    return this._generation;
  }

  public get instanceBuffer(): GPUBuffer | null {
    return this._instanceBuffer;
  }

  public get transformBuffer(): GPUBuffer | null {
    return this._transformBuffer;
  }

  public get tintBuffer(): GPUBuffer | null {
    return this._tintBuffer;
  }

  /**
   * The shared frame-buffer row the stored transform rows were rebased from at
   * CAPTURE finalize - informational, and the marker that this bundle supports
   * in-place transform patching. The reconciler does NOT map a moved node
   * through this value; it uses the fragment's own capture-frame base (see
   * `RetainedGroupFragment.recordedRowBase`).
   */
  public get transformRowBase(): number {
    return this._transformRowBase;
  }

  public get uniformBuffer(): GPUBuffer | null {
    return this._uniformBuffer;
  }

  /** Whether all GPU resources exist (false before the first finalized capture / after device loss). */
  public get isReady(): boolean {
    return this._instanceBuffer !== null && this._transformBuffer !== null && this._tintBuffer !== null && this._uniformBuffer !== null;
  }

  /**
   * Ensure the grow-only buffers cover `instanceBytes` + `transformBytes` +
   * `tintBytes`. Recreating any buffer bumps {@link generation} (draws
   * recorded against the old buffer must never replay) and drops the cached
   * bind group.
   */
  public ensureCapacity(device: GPUDevice, instanceBytes: number, transformBytes: number, tintBytes: number): void {
    let recreated = false;

    // Both storage bindings are measured against the connected device BEFORE any
    // buffer here is destroyed or created - including the instance buffer, which
    // is a vertex binding and representable on its own. Past the ceiling
    // `createBuffer` still succeeds and `createBindGroup` does not, so allocating
    // first would leave the bundle holding a set the device cannot bind, with the
    // failure surfacing as an uncaptured validation error a frame later. The two
    // grow independently, so each is measured on its own row width rather than
    // inferred from the wider one.
    if (this._transformBuffer === null || this._transformCapacity < transformBytes) {
      const capacity = growCapacity(this._transformCapacity, transformBytes);

      requireRepresentableStorageGrowth(device, {
        store: 'retained group transform storage',
        resource: 'sprite:retained-transform-buffer',
        requestedRows: Math.ceil(transformBytes / retainedTransformSlotBytes),
        capacityRows: capacity / retainedTransformSlotBytes,
        capacityBytes: capacity,
      });
    }

    if (this._tintBuffer === null || this._tintCapacity < tintBytes) {
      const capacity = growCapacity(this._tintCapacity, tintBytes);

      requireRepresentableStorageGrowth(device, {
        store: 'retained group tint storage',
        resource: 'sprite:retained-tint-buffer',
        requestedRows: Math.ceil(tintBytes / retainedTintSlotBytes),
        capacityRows: capacity / retainedTintSlotBytes,
        capacityBytes: capacity,
      });
    }

    if (this._instanceBuffer === null || this._instanceCapacity < instanceBytes) {
      const capacity = growCapacity(this._instanceCapacity, instanceBytes);

      this._instanceBuffer?.destroy();
      this._instanceBuffer = device.createBuffer({
        label: 'sprite:retained-instance-buffer',
        size: capacity,
        usage: GPUBufferUsage.VERTEX | GPUBufferUsage.COPY_DST,
      });
      this._instanceCapacity = capacity;
      recreated = true;
    }

    if (this._transformBuffer === null || this._transformCapacity < transformBytes) {
      const capacity = growCapacity(this._transformCapacity, transformBytes);

      this._transformBuffer?.destroy();
      this._transformBuffer = device.createBuffer({
        label: 'sprite:retained-transform-buffer',
        size: capacity,
        usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST,
      });
      this._transformCapacity = capacity;
      recreated = true;
    }

    if (this._tintBuffer === null || this._tintCapacity < tintBytes) {
      const capacity = growCapacity(this._tintCapacity, tintBytes);

      this._tintBuffer?.destroy();
      this._tintBuffer = device.createBuffer({
        label: 'sprite:retained-tint-buffer',
        size: capacity,
        usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST,
      });
      this._tintCapacity = capacity;
      recreated = true;
    }

    if (this._uniformBuffer === null) {
      this._uniformBuffer = device.createBuffer({
        label: 'sprite:retained-uniform-buffer',
        size: retainedGroupUniformBytes,
        usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
      });
      this.uboWritten = false;
      recreated = true;
    }

    if (recreated) {
      this.nativeReplay.invalidate();
      this._generation++;
      this._bindGroup = null;
      this._bindGroups.clear();
      this._accountedBytes = this._accountant.reallocate(
        this._accountedBytes,
        this._instanceCapacity + this._transformCapacity + this._tintCapacity + retainedGroupUniformBytes,
      );
    }
  }

  /**
   * Record the group-local transform range this capture just uploaded: the
   * shared-buffer rebase `base`, the `rowCount` now living in the storage
   * buffer, and the `device` whose queue a later in-place patch writes through.
   * Called by the backend right after it copies the rows into the group-owned
   * storage buffer.
   * @internal
   */
  public _recordTransformRowRange(device: GPUDevice, base: number, rowCount: number): void {
    this._patchDevice = device;
    this._transformRowBase = base;
    this._transformRowCount = rowCount;

    if (this._mirrorTransformRows.length < rowCount * transformFloatsPerRow) {
      this._mirrorTransformRows = new Float32Array(rowCount * transformFloatsPerRow);
      this._mirrorTintRows = new Uint8Array(rowCount * retainedTintSlotBytes);
    }

    this._dirtyTransforms.reset(rowCount);
    this._dirtyTints.reset(rowCount);
  }

  /**
   * Copy the capture's rows `[transformRowBase, +rowCount)` out of the shared
   * frame stores into the group-owned buffers, mirroring them CPU-side so a
   * later in-place patch can be uploaded as part of a span.
   *
   * Call after {@link _recordTransformRowRange}, which settles the range this
   * reads.
   * @internal
   */
  public _uploadTransformRows(transformSource: Float32Array, tintSource: Uint8Array): void {
    const device = this._patchDevice;
    const rowCount = this._transformRowCount;

    if (device === null || rowCount === 0 || this._transformBuffer === null || this._tintBuffer === null) {
      return;
    }

    const base = this._transformRowBase;

    this._mirrorTransformRows.set(transformSource.subarray(base * transformFloatsPerRow, (base + rowCount) * transformFloatsPerRow), 0);
    this._mirrorTintRows.set(tintSource.subarray(base * retainedTintSlotBytes, (base + rowCount) * retainedTintSlotBytes), 0);

    device.queue.writeBuffer(
      this._transformBuffer,
      0,
      this._mirrorTransformRows.buffer,
      this._mirrorTransformRows.byteOffset,
      rowCount * retainedTransformSlotBytes,
    );
    this._accountant.recordBufferUpload(rowCount * retainedTransformSlotBytes);
    device.queue.writeBuffer(
      this._tintBuffer,
      0,
      this._mirrorTintRows.buffer,
      this._mirrorTintRows.byteOffset,
      rowCount * retainedTintSlotBytes,
    );
    this._accountant.recordBufferUpload(rowCount * retainedTintSlotBytes);
  }

  /**
   * Fast patch: overwrite one group-local transform row in place with `floats`
   * (8 = one `TransformSlot`, the {@link TransformBuffer} row layout) and mark
   * its block for upload. Mirrors
   * {@link WebGl2RetainedGroupResources.patchTransformRow}, including that the
   * write reaches the GPU only at {@link flushRowPatches}: deliberately does NOT
   * bump the generation - the recorded instance bytes reference this row by
   * index and stay valid; only the transform behind the index moved. Tint is
   * not touched (a moved node's tint doesn't change).
   *
   * Out-of-range rows are ignored (a stale queue entry after a recapture shrank
   * the store), as is any patch before a range is recorded or after device loss
   * (`_transformBuffer`/`_patchDevice` null).
   */
  public patchTransformRow(localRow: number, floats: Float32Array): void {
    if (this._transformBuffer === null || this._patchDevice === null || localRow < 0 || localRow >= this._transformRowCount) {
      return;
    }

    this._mirrorTransformRows.set(floats, localRow * transformFloatsPerRow);
    this._dirtyTransforms.mark(localRow);
  }

  /**
   * Fast patch: overwrite one group-local tint slot in place. Same contract as
   * {@link patchTransformRow} on the parallel store - no generation bump,
   * out-of-range slots and a lost device ignored, uploaded at
   * {@link flushRowPatches} - and the reason the two stores are separate: a tint
   * change and a move touch different bytes, so neither pays for the other's
   * upload.
   */
  public patchTintRow(localRow: number, bytes: Uint8Array): void {
    if (this._tintBuffer === null || this._patchDevice === null || localRow < 0 || localRow >= this._transformRowCount) {
      return;
    }

    this._mirrorTintRows.set(bytes, localRow * retainedTintSlotBytes);
    this._dirtyTints.mark(localRow);
  }

  /**
   * Push every row patched since the last flush.
   *
   * Must run before the frame's submit, which is what the reconciler guarantees
   * by flushing at the end of its patch pass - `queue.writeBuffer` is ordered
   * against the submit, never against the individual draws inside it, so a patch
   * left unflushed would replay the previous frame's transform.
   */
  public flushRowPatches(): void {
    const device = this._patchDevice;

    if (device === null) {
      return;
    }

    if (this._transformBuffer !== null) {
      this._accountant.recordBufferUpload(this._dirtyTransforms.flush(device, this._transformBuffer, this._mirrorTransformRows));
    }

    if (this._tintBuffer !== null) {
      this._accountant.recordBufferUpload(this._dirtyTints.flush(device, this._tintBuffer, this._mirrorTintRows));
    }

    // A renderer that keeps its own per-node store off this bundle (Text) stages
    // its patches the same way and has no other point to flush them at.
    this.rendererReplayStates.forEach(flushRendererRowPatches);
  }

  /**
   * The bind group(0) pairing the group UBO with the group transform storage
   * (and, for a renderer that reads per-instance tint - sprite - the tint
   * storage too), cached per renderer layout until buffers are recreated.
   * `includeTint` MUST match what `layout` actually declares
   * (binding 2 present or not) - the entries list below is built to fit
   * exactly, since WebGPU bind group creation requires an exact match against
   * the layout's binding set (nine-slice/repeating's layout has no binding 2).
   */
  public getBindGroup(device: GPUDevice, layout: GPUBindGroupLayout, includeTint: boolean): GPUBindGroup {
    if (this._bindGroup !== null && this._bindGroupLayout === layout && this._bindGroupIncludesTint === includeTint) {
      return this._bindGroup;
    }

    this._bindGroupLayout = layout;
    this._bindGroupIncludesTint = includeTint;
    let cached = this._bindGroups.get(layout);
    const slot = includeTint ? 1 : 0;

    if (cached !== undefined && cached[slot] !== null) {
      this._bindGroup = cached[slot];

      return this._bindGroup;
    }

    if (cached === undefined) {
      cached = [null, null];
      this._bindGroups.set(layout, cached);
    }

    this._bindGroup = device.createBindGroup({
      label: 'sprite:retained-bind-group',
      layout,
      entries: includeTint
        ? [
            { binding: 0, resource: { buffer: this._uniformBuffer! } },
            { binding: 1, resource: { buffer: this._transformBuffer! } },
            { binding: 2, resource: { buffer: this._tintBuffer! } },
          ]
        : [
            { binding: 0, resource: { buffer: this._uniformBuffer! } },
            { binding: 1, resource: { buffer: this._transformBuffer! } },
          ],
    });

    cached[slot] = this._bindGroup;

    return this._bindGroup;
  }

  /**
   * Drop all GPU state. With `destroyBuffers` the buffers are explicitly
   * destroyed (live device); without, they belonged to a lost device and are
   * simply released. Either way the generation bumps, so every instruction
   * set recorded against the old resources fails validation and re-records.
   */
  public invalidateDeviceState(destroyBuffers: boolean): void {
    this.nativeReplay.invalidate();

    if (destroyBuffers) {
      this._instanceBuffer?.destroy();
      this._transformBuffer?.destroy();
      this._tintBuffer?.destroy();
      this._uniformBuffer?.destroy();
    }

    this._instanceBuffer = null;
    this._transformBuffer = null;
    this._tintBuffer = null;
    this._uniformBuffer = null;
    this._instanceCapacity = 0;
    this._transformCapacity = 0;
    this._tintCapacity = 0;
    this._transformRowCount = 0;
    this._patchDevice = null;
    this._dirtyTransforms.reset(0);
    this._dirtyTints.reset(0);
    this._bindGroup = null;
    this._bindGroups.clear();
    this._bindGroupLayout = null;
    this._generation++;
    this.uboWritten = false;
    this.uboView = null;
    this.uboViewUpdateId = -1;
    this.drawsInPass = null;

    for (const state of this.rendererReplayStates.values()) {
      state.destroy();
    }

    this.rendererReplayStates.clear();

    if (this._accountedBytes > 0) {
      this._accountant.free(this._accountedBytes);
      this._accountedBytes = 0;
    }
  }

  /** Detach the backend-registry callback after the owning backend tears down. @internal */
  public detachOwner(): void {
    this._onRelease = null;
    this._retire = undefined;
  }

  /** Release the bundle (container destroy / disengage / backend switch). */
  public destroy(): void {
    if (this._destroyed) {
      return;
    }

    this._destroyed = true;
    const release = this._onRelease;
    const retire = this._retire;
    this.detachOwner();
    release?.(this);

    if (retire === undefined) {
      this.invalidateDeviceState(true);
    } else {
      // Reject future replay immediately while an encoded pass can still use the buffers.
      this._generation++;
      retire({ destroy: () => this.invalidateDeviceState(true) });
    }
  }
}
