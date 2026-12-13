/**
 * Renderer-owned resource accounting shared with the native backend.
 *
 * Book only storage and transfers issued by the extension itself: managed
 * textures and backend buffers are already counted. Pair allocations with frees
 * on resize and disposal. Values are byte estimates, not physical VRAM queries.
 * @advanced
 */
export interface GpuResourceAccounting {
  readonly liveBytes: number;
  allocate(bytes: number): void;
  free(bytes: number): void;
  reallocate(previousBytes: number, nextBytes: number): number;
  recordBufferUpload(bytes: number): void;
  recordTextureUpload(bytes: number): void;
}
