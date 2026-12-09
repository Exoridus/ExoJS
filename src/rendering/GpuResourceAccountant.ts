import { compressedLevelByteLength, type CompressedTextureFormat } from '#rendering/texture/CompressedTextureFormat';
import type { DataTextureFormat } from '#rendering/texture/DataTexture';
import { TextureFormat } from '#rendering/types';

import type { RenderStats } from './RenderStats';

/**
 * Per-backend GPU resource accountant.
 *
 * The GPU exposes no way to query VRAM usage (neither WebGL2 nor WebGPU report
 * it - a deliberate security boundary), so the engine keeps its own running
 * tally by booking every allocation (`+`) and every free (`−`) at the points
 * where the backend creates or destroys a GPU texture / buffer. The same
 * bookkeeping runs against the Node fake-context, so it is fully deterministic
 * and CI-testable.
 *
 * The accountant owns the authoritative running total ({@link liveBytes}) and
 * mirrors it into {@link RenderStats.gpuMemoryBytes}. Unlike the per-frame
 * counters, that total is **not** zeroed by {@link resetRenderStats} - live
 * resources outlive frames. The per-frame upload / download accumulators are
 * written straight into the stats object and reset each tick.
 *
 * One accountant per backend instance (never module-global) so that multiple
 * concurrent {@link Application}s keep independent tallies.
 */
export class GpuResourceAccountant {
  private readonly _stats: RenderStats;
  private _liveBytes = 0;

  public constructor(stats: RenderStats) {
    this._stats = stats;
    this._stats.gpuMemoryBytes = 0;
  }

  /** Current running total of live GPU resource bytes (textures + buffers). */
  public get liveBytes(): number {
    return this._liveBytes;
  }

  /**
   * Record an allocation of `bytes` GPU memory (texture storage or buffer).
   * Pass a non-negative value; the running total and the mirrored
   * `stats.gpuMemoryBytes` both increase.
   */
  public allocate(bytes: number): void {
    if (bytes <= 0) {
      return;
    }

    this._liveBytes += bytes;
    this._stats.gpuMemoryBytes = this._liveBytes;
  }

  /**
   * Record a free of `bytes` GPU memory. Clamped at zero so a double-free or a
   * missed allocation can never drive the tally negative. To avoid transient
   * spikes on resize, book the free **before** the matching re-allocation.
   */
  public free(bytes: number): void {
    if (bytes <= 0) {
      return;
    }

    this._liveBytes = Math.max(0, this._liveBytes - bytes);
    this._stats.gpuMemoryBytes = this._liveBytes;
  }

  /**
   * Re-book a resource whose byte size changed in place (e.g. a texture resize):
   * frees the previous size and allocates the next, never dipping below zero.
   * Returns the new size so callers can stash it for the next free.
   */
  public reallocate(previousBytes: number, nextBytes: number): number {
    this.free(previousBytes);
    this.allocate(nextBytes);

    return nextBytes;
  }

  /**
   * Drop the running total straight to zero, bypassing the normal
   * allocate/free pairing.
   *
   * For the one case an explicit per-resource `free` cannot cover: a lost
   * GPU device invalidates every live resource's handle at once, so nothing
   * can be individually destroyed or booked out - the dead device silently
   * reclaims all of it. A backend's device-loss recovery calls this once
   * after clearing its own resource caches, so the tally does not carry
   * stale bytes for resources that no longer exist into the recovered
   * device's fresh accounting.
   */
  public resetLiveBytes(): void {
    this._liveBytes = 0;
    this._stats.gpuMemoryBytes = 0;
  }

  /** Record `bytes` of content-texture pixel data uploaded this frame (CPU → GPU). */
  public recordTextureUpload(bytes: number): void {
    if (bytes <= 0) {
      return;
    }

    this._stats.textureUploadBytes += bytes;
  }

  /** Record `bytes` of buffer data uploaded this frame (CPU → GPU). */
  public recordBufferUpload(bytes: number): void {
    if (bytes <= 0) {
      return;
    }

    this._stats.bufferUploadBytes += bytes;
  }

  /** Record an actual renderer-owned encoder render pass, including auxiliary texture work. */
  public recordEncoderRenderPass(): void {
    if (typeof this._stats.encoderRenderPasses === 'number') {
      this._stats.encoderRenderPasses++;
    }
  }

  /** Record one renderer-owned queue submission, including copy-only command buffers. */
  public recordQueueSubmission(): void {
    if (typeof this._stats.queueSubmissions === 'number') {
      this._stats.queueSubmissions++;
    }
  }

  /** Record a GPU → CPU readback of `bytes` this frame (e.g. `mapAsync`, `readPixels`). */
  public recordDownload(bytes: number): void {
    if (bytes <= 0) {
      return;
    }

    this._stats.downloadBytes += bytes;
    this._stats.downloadCount++;
  }
}

/**
 * Estimated bytes for a 2D texture of `width × height` at `bytesPerPixel`,
 * including the mip chain when `mipLevelCount > 1`. A full mip chain adds
 * roughly ¹⁄₃ over the base level; this sums the exact per-level footprint
 * (each level a quarter of the previous, floored at 1×1).
 *
 * @internal
 */
export const estimateTextureBytes = (width: number, height: number, bytesPerPixel: number, mipLevelCount = 1): number => {
  const baseWidth = Math.max(1, Math.floor(width));
  const baseHeight = Math.max(1, Math.floor(height));
  const levels = Math.max(1, Math.floor(mipLevelCount));

  let total = 0;
  let levelWidth = baseWidth;
  let levelHeight = baseHeight;

  for (let level = 0; level < levels; level++) {
    total += levelWidth * levelHeight * bytesPerPixel;

    if (levelWidth === 1 && levelHeight === 1) {
      break;
    }

    levelWidth = Math.max(1, levelWidth >> 1);
    levelHeight = Math.max(1, levelHeight >> 1);
  }

  return total;
};

/**
 * Exact GPU storage bytes for a compressed texture, summing each mip level's
 * own block-padded footprint ({@link compressedLevelByteLength}) rather than
 * treating `bytesPerBlock / (blockWidth * blockHeight)` as a uniform
 * bytes-per-pixel figure and multiplying it by `width * height`. That
 * shortcut is only correct for a level whose extent is an exact multiple of
 * the block size; a mip tail smaller than one block - or any level not
 * block-aligned - is padded up to whole blocks on the GPU, so the shortcut
 * silently undercounts it (a 1x1 BC1 mip tail is one full 8-byte block, not
 * 0.5 bytes). `validateCompressedPayload` guarantees each level's `data`
 * already has this exact length, so this stays byte-identical to what a
 * backend actually uploads.
 *
 * @internal
 */
export const estimateCompressedTextureBytes = (
  format: CompressedTextureFormat,
  levels: ReadonlyArray<{ readonly width: number; readonly height: number }>,
): number => levels.reduce((total, level) => total + compressedLevelByteLength(format, level.width, level.height), 0);

/** Bytes per pixel for the {@link DataTexture} formats (shared by both backends). @internal */
export const dataTextureBytesPerPixel = (format: DataTextureFormat): number => {
  switch (format) {
    case TextureFormat.R8:
      return 1;
    case TextureFormat.R32F:
      return 4;
    case TextureFormat.Rgba8:
      return 4;
    case TextureFormat.Rgba32F:
      return 16;
  }
};
