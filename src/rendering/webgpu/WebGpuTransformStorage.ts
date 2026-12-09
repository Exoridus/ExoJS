import type { Color } from '#core/Color';
import type { Matrix } from '#math/Matrix';
import type { Drawable } from '#rendering/Drawable';
import type { GpuResourceAccountant } from '#rendering/GpuResourceAccountant';
import { PixelSnapMode } from '#rendering/pixelSnap';
import type { DrawCommand } from '#rendering/plan/renderCommand';
import { TRANSFORM_FLOATS_PER_ROW, TRANSFORM_TINT_BYTES_PER_ROW, TransformBuffer } from '#rendering/TransformBuffer';

import { requireRepresentableStorageGrowth } from './storageLimits';

const slotFloatCount = TRANSFORM_FLOATS_PER_ROW;
const tintSlotBytes = TRANSFORM_TINT_BYTES_PER_ROW;

/** @internal */
export class WebGpuTransformStorage {
  private readonly _buffer = new TransformBuffer();
  private _storageBuffer: GPUBuffer | null = null;
  private _storageCapacity = 0;
  private _storageHash = 0;
  private _storageCount = -1;
  private _needsFullUpload = false;
  private _accountant: GpuResourceAccountant | null = null;
  /** GPU bytes currently booked for the storage buffer with the resource accountant. */
  private _accountedBytes = 0;
  // Tint's own storage buffer (see TransformBuffer's class doc): grown and
  // uploaded in lockstep with the transform buffer, one packed rgba8 `u32`
  // per instance.
  private _tintStorageBuffer: GPUBuffer | null = null;
  private _tintAccountedBytes = 0;
  /**
   * Reused result record for {@link getBuffer}. Every caller reads it inside
   * the statement that asks for it - it binds two buffers and a count and is
   * done - and `getBuffer` runs once per flush, so a fresh record per call was
   * ~16 KB/frame on a 300-flush effect frame.
   */
  private readonly _result = {
    buffer: undefined as unknown as GPUBuffer,
    tintBuffer: undefined as unknown as GPUBuffer,
    count: 0,
  };

  /**
   * The shared, frame-scoped CPU transform buffer this instance uploads from.
   * Production code reaches through it for the plan handles - `begin` (frame
   * reset), `rewindTo` / `frameHash` (nested-plan isolation) and `count` - and
   * the tests read its write, skip and upload counters. Not part of any public
   * surface.
   * @internal
   */
  public get buffer(): TransformBuffer {
    return this._buffer;
  }

  /** Reset the underlying frame-scoped buffer. Used directly by tests. @internal */
  public begin(nodeCount = 0): void {
    this._buffer.begin(nodeCount);
  }

  public writeCommand(command: DrawCommand, transform?: Matrix, snapMode: PixelSnapMode = PixelSnapMode.None): void {
    const drawable = command.drawable;

    this._buffer.write(command.nodeIndex, transform ?? drawable.getGlobalTransform(), drawable.getRenderTint(), snapMode);
  }

  /**
   * Record that a draw command's transform write was skipped because its
   * renderer opts out of the shared transform storage. Stats only.
   * @internal
   */
  public recordSkippedWrite(): void {
    this._buffer.recordSkippedWrite();
  }

  /**
   * Append a drawable's world transform (+ tint) to the shared buffer and return
   * the slot it was written to. Used for draws that arrive without a stable
   * `nodeIndex` - a direct `backend.draw(drawable)` outside the plan player -
   * so a batch of synthetic draws does not collide on a single row.
   */
  public push(drawable: Drawable, transform?: Matrix, snapMode: PixelSnapMode = PixelSnapMode.None): number {
    return this._buffer.push(transform ?? drawable.getGlobalTransform(), drawable.getRenderTint(), snapMode);
  }

  /**
   * Append a raw `(transform, tint)` pair to the shared buffer and return its
   * slot. Unlike {@link push} the values are supplied directly rather than read
   * from a drawable - used by explicit instanced batches.
   */
  public pushValues(transform: Matrix, tint: Color, snapMode: PixelSnapMode = PixelSnapMode.None): number {
    return this._buffer.push(transform, tint, snapMode);
  }

  /**
   * Pre-allocate (or grow) the GPU storage buffer to hold at least
   * `recordCount` transform slots. Called once before render-plan playback so
   * that later per-group flushes never trigger a mid-frame reallocation.
   *
   * If the buffer already covers `recordCount` this is a no-op - no GPU
   * objects are destroyed or re-created. Capacity only grows, never shrinks.
   * @internal
   */
  public reserve(device: GPUDevice, recordCount: number, accountant?: GpuResourceAccountant): void {
    this._accountant = accountant ?? this._accountant;

    const minCount = Math.max(1, recordCount);
    const requiredBytes = minCount * slotFloatCount * Float32Array.BYTES_PER_ELEMENT;

    if (this._storageBuffer !== null && requiredBytes <= this._storageCapacity) {
      return;
    }

    this._growBuffers(device, minCount);
  }

  /**
   * Whether {@link getBuffer}/{@link reserve} for `minCount` slots would grow -
   * i.e. destroy the current GPU buffer and allocate a larger one. Lets callers
   * that keep live references to the current buffer (open render passes) split
   * before the reallocation frees it. @internal
   */
  public wouldGrow(minCount: number): boolean {
    const requiredBytes = Math.max(1, minCount) * slotFloatCount * Float32Array.BYTES_PER_ELEMENT;

    return this._storageBuffer === null || requiredBytes > this._storageCapacity;
  }

  public getBuffer(
    device: GPUDevice,
    minCount: number,
    accountant?: GpuResourceAccountant,
  ): { readonly buffer: GPUBuffer; readonly tintBuffer: GPUBuffer; readonly count: number } {
    this._accountant = accountant ?? this._accountant;

    const requiredCount = Math.max(1, minCount);
    const requiredBytes = requiredCount * slotFloatCount * Float32Array.BYTES_PER_ELEMENT;
    const snapshot = this._buffer.commitSnapshot(requiredCount);

    if (this._storageBuffer === null || requiredBytes > this._storageCapacity) {
      this._growBuffers(device, requiredCount);
    }

    // A skipped flush (all three guards false) leaves the dirty range uncleared
    // until the next begin(). Safe: every write() mixes its slot into _frameHash,
    // so a non-empty dirty range always coincides with snapshot.changed = true -
    // the upload branch is always taken before any dirty rows could be stale.
    if (snapshot.changed || snapshot.hash !== this._storageHash || snapshot.count !== this._storageCount) {
      // Always consume the dirty range first to clear it - regardless of whether
      // the full-upload path (post-grow) or the delta path runs below. Both paths
      // are inside this if-branch; the skip case (snapshot unchanged) never reaches
      // here, so the dirty range is only consumed when an upload is actually issued.
      // Single consumption feeds BOTH buffers (transform + tint) - consumeDirtyRange
      // clears the range as a side effect, so it must only be called once per flush.
      const { firstRow, rowCount } = this._buffer.consumeDirtyRange(snapshot.count);

      const slotBytes = slotFloatCount * Float32Array.BYTES_PER_ELEMENT;

      if (this._needsFullUpload) {
        // Post-grow: the new GPUBuffers are empty; upload the full [0, snapshot.count)
        // range so rows already consumed by earlier flushes this frame are present.
        device.queue.writeBuffer(
          this._storageBuffer!,
          0,
          this._buffer.data.buffer,
          this._buffer.data.byteOffset,
          snapshot.count * slotBytes,
        );
        device.queue.writeBuffer(
          this._tintStorageBuffer!,
          0,
          this._buffer.tintData.buffer,
          this._buffer.tintData.byteOffset,
          snapshot.count * tintSlotBytes,
        );
        this._buffer.recordUpload(snapshot.count);
        this._accountant?.recordBufferUpload(snapshot.count * slotBytes + snapshot.count * tintSlotBytes);
        this._needsFullUpload = false;
      } else if (rowCount > 0) {
        // Normal delta path: upload only the rows written since the last upload.
        // A reused slot below the high-water mark is in the dirty range, so it re-uploads.
        device.queue.writeBuffer(
          this._storageBuffer!,
          firstRow * slotBytes,
          this._buffer.data.buffer,
          this._buffer.data.byteOffset + firstRow * slotBytes,
          rowCount * slotBytes,
        );
        device.queue.writeBuffer(
          this._tintStorageBuffer!,
          firstRow * tintSlotBytes,
          this._buffer.tintData.buffer,
          this._buffer.tintData.byteOffset + firstRow * tintSlotBytes,
          rowCount * tintSlotBytes,
        );
        this._buffer.recordUpload(rowCount);
        this._accountant?.recordBufferUpload(rowCount * slotBytes + rowCount * tintSlotBytes);
      }

      this._storageHash = snapshot.hash;
      this._storageCount = snapshot.count;
    }

    const result = this._result;

    result.buffer = this._storageBuffer!;
    result.tintBuffer = this._tintStorageBuffer!;
    result.count = snapshot.count;

    return result;
  }

  public destroy(): void {
    this._storageBuffer?.destroy();
    this._storageBuffer = null;
    this._storageCapacity = 0;
    this._storageHash = 0;
    this._storageCount = -1;

    if (this._accountedBytes > 0) {
      this._accountant?.free(this._accountedBytes);
      this._accountedBytes = 0;
    }

    this._tintStorageBuffer?.destroy();
    this._tintStorageBuffer = null;

    if (this._tintAccountedBytes > 0) {
      this._accountant?.free(this._tintAccountedBytes);
      this._tintAccountedBytes = 0;
    }
  }

  private _growBuffers(device: GPUDevice, requiredCount: number): void {
    const requiredBytes = requiredCount * slotFloatCount * Float32Array.BYTES_PER_ELEMENT;
    let nextCapacity = Math.max(this._storageCapacity, slotFloatCount * Float32Array.BYTES_PER_ELEMENT);

    while (nextCapacity < requiredBytes) {
      nextCapacity *= 2;
    }

    // Tint's own capacity, grown to cover the SAME slot count as the transform
    // buffer (nextCapacity / slotBytes), so the two buffers never diverge on
    // how many rows they cover.
    const nextSlotCount = nextCapacity / (slotFloatCount * Float32Array.BYTES_PER_ELEMENT);
    const nextTintCapacity = nextSlotCount * tintSlotBytes;

    // Both bindings are measured before EITHER buffer is touched: the storage is
    // the path a persistent store's refusal falls back onto, and there is nothing
    // below it to fall back to in turn, so an unrepresentable growth has to leave
    // the current buffers intact and say why rather than allocate half of a set
    // the device cannot bind. Measured on the capacity the doubling above settled
    // on, which is the size that actually reaches `createBindGroup`.
    requireRepresentableStorageGrowth(device, {
      store: 'shared transform storage',
      resource: 'transform:storage-buffer',
      requestedRows: requiredCount,
      capacityRows: nextSlotCount,
      capacityBytes: nextCapacity,
    });
    requireRepresentableStorageGrowth(device, {
      store: 'shared tint storage',
      resource: 'transform:tint-storage-buffer',
      requestedRows: requiredCount,
      capacityRows: nextSlotCount,
      capacityBytes: nextTintCapacity,
    });

    this._storageBuffer?.destroy();
    this._storageBuffer = device.createBuffer({
      label: 'transform:storage-buffer',
      size: nextCapacity,
      usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST,
    });
    this._storageCapacity = nextCapacity;

    this._tintStorageBuffer?.destroy();
    this._tintStorageBuffer = device.createBuffer({
      label: 'transform:tint-storage-buffer',
      size: nextTintCapacity,
      usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST,
    });

    this._storageHash = 0;
    this._storageCount = -1;
    this._needsFullUpload = true;
    // Re-book the storage footprint (free the prior buffers' bytes, allocate the new).
    this._accountedBytes = this._accountant?.reallocate(this._accountedBytes, nextCapacity) ?? this._accountedBytes;
    this._tintAccountedBytes = this._accountant?.reallocate(this._tintAccountedBytes, nextTintCapacity) ?? this._tintAccountedBytes;
  }
}
