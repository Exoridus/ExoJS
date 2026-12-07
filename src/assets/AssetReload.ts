/**
 * An in-place replacement prepared without changing any live resource.
 * All methods are synchronous. The loader calls rollback if publication fails,
 * including a partially completed commit, then always calls dispose.
 */
export interface AssetReloadTransaction {
  /** Publish the prepared payload into every resource supplied to prepare. */
  commit(): void;
  /** Restore every previous payload after an attempted commit. Must tolerate a partial commit. */
  rollback(): void;
  /** Release retired payloads after success, or the candidate after rollback. Never destroy the stable resource objects. */
  dispose(): void;
}

/**
 * Optional factory contract for transactional replacement of stable resources.
 * A failed preparation must leave all live resources untouched; the loader
 * disposes the rejected candidate. A returned transaction owns candidate cleanup.
 */
export interface AssetReload<Resource> {
  /** Validate all shared resources and capture the data needed for rollback before making any change. */
  prepare(resources: readonly Resource[], candidate: Resource): AssetReloadTransaction;
}

/** Options for an explicit reload; ordinary resource claims remain unchanged. */
export interface AssetReloadOptions {
  /** Cancel this caller's participation. Other callers sharing the reload continue. */
  readonly signal?: AbortSignal;
}
