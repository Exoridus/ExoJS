/** Options for a mounted source acquisition. */
export interface AssetMountRequest {
  readonly signal?: AbortSignal;
  readonly priority?: number;
}

/** Physical representation of a logical asset. */
export interface AssetMountEntry {
  readonly type: string;
  readonly format: string;
  readonly dependencies: readonly string[];
  readonly options?: unknown;
}

/**
 * Borrowed provider. Keep the index stable until outstanding acquisitions settle.
 * Each read transfers ownership of its byte range. Copy borrowed storage before returning.
 * The application owns the provider and closes it after all loaders and reads release it.
 */
export interface AssetMount {
  keys(): Iterable<string>;
  entry(key: string): AssetMountEntry | undefined;
  read(key: string, request?: AssetMountRequest): Promise<Uint8Array<ArrayBuffer>>;
  open?(request?: { readonly signal?: AbortSignal }): Promise<void>;
  prefetch?(keys: Iterable<string>, request?: AssetMountRequest): Promise<void>;
}
