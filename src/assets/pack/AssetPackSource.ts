/** Exact random-access reads of one immutable container version. */
export interface AssetPackSource {
  /** Total file length; individual reads may be much smaller than the file. */
  readonly byteLength: number;
  /**
   * Return exactly the requested bytes. Returned bytes must remain valid and
   * unchanged for the caller's lifetime; never reuse an exposed scratch buffer.
   * Callers must not mutate returned views. Mutable backing sources must return
   * a snapshot of the requested range before cryptographic verification starts.
   * Reject promptly when the signal aborts, including an already-aborted signal,
   * and cancel the underlying I/O. The reader relies on this source contract to
   * release acquisition slots and bound physical work; it cannot stop native or
   * network operations performed by an adapter that ignores cancellation.
   */
  read(offset: number, length: number, signal?: AbortSignal): Promise<Uint8Array<ArrayBuffer>>;
  /** Release source handles and cancel pending reads. Already acquired resources remain owned by their callers. */
  close?(): void | Promise<void>;
}
