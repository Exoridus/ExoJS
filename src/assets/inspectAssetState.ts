import type { LoadStateValue } from '#core/LoadState';

import type { AssetConstructor } from './AssetConstructor';
import type { AssetTypeRegistry } from './AssetTypeRegistry';
import type { AssetLocator, ResourceKey } from './canonicalKey';
import type { LoaderScopeKind } from './LoaderScope';
import { residentBytes } from './residentBytes';

/**
 * One row of {@link Loader.inspect}'s diagnostic snapshot: everything a
 * developer needs to reason about a single canonical asset without reaching
 * into `Loader`'s private residency bookkeeping - its lifecycle state, how many
 * independent claim scopes hold it, and whether its fetch is queued, in flight,
 * or settled. Every row is plain, frozen data: numbers, strings, booleans, and
 * the asset's constructor token - never a `Set`, a claim symbol, or a live
 * handle/ref object, so nothing returned here can be used to mutate residency
 * state.
 */
export interface AssetOwnerInspection {
  /** Stable, unique per loader run. */
  readonly id: number;
  /** The scope's human-readable label, when it was given one. Never an identity. */
  readonly name?: string;
  readonly kind: LoaderScopeKind;
}

export interface AssetInspection {
  /** The canonical key this row describes - the same key the claim, in-flight and resource maps use. */
  readonly canonicalKey: ResourceKey;
  /** The asset type constructor this key was resolved under. */
  readonly type: AssetConstructor;
  /** Stable format id, including when several formats produce the same class. */
  readonly typeId?: string;
  /** The canonicalized source this asset resolves to. */
  readonly locator: AssetLocator;
  /** Every source string seen for this key, sorted. Several spellings can name one canonical asset. */
  readonly aliases: readonly string[];
  /**
   * Where this key currently sits in the load lifecycle: `'idle'` (claimed
   * but its fetch has not started), `'queued'` (parked in the low-priority
   * background lane), `'loading'` (fetch in flight), `'ready'` (payload
   * resident and readable), or `'failed'` (the last fetch attempt errored).
   * A row reports exactly one of these five, chosen by priority: a `'failed'`
   * or `'ready'` outcome always wins over `'queued'`/`'loading'`, so a row can
   * never claim to be both settled and still pending.
   *
   * A key can have more than one live handle/ref sharing it - multiple
   * `Assets.from()` leaves or `get()` calls joined onto the same source, whose
   * individual outcomes CAN diverge (e.g. one ref's `parse()` throws while a
   * sibling ref's succeeds; `AssetRef._fill` fails only the ref whose `parse`
   * threw). `state` reports the REPRESENTATIVE handle/ref's outcome - the
   * first one registered for this key - not an aggregate across every
   * handle/ref sharing it; a divergent sibling's outcome is not visible here.
   */
  readonly state: 'idle' | 'queued' | 'loading' | 'ready' | 'failed';
  /**
   * The number of distinct claim scopes currently holding this key - the same
   * refcount a release decrements and that reaches zero to evict.
   * This is a scope count, not a count of consumer handles/refs or `get()`
   * calls: several handles sharing one scope, or several `get()` calls for
   * the same source, still report `1` here.
   */
  readonly claims: number;
  /** The scopes currently holding this key, sorted by id. Empty for a resident-but-unowned asset. */
  readonly owners: readonly AssetOwnerInspection[];
  /** `true` while a fetch for this key is actively in flight (network request or handler load). */
  readonly inFlight: boolean;
  /** Accepted generation within this residency: zero before loading, one initially, incremented after each successful reload. */
  readonly generation: number;
  /** Whether an explicit replacement is being prepared or its accepted source is being persisted. The existing resource remains usable. */
  readonly reloadPending: boolean;
  /** The latest rejected replacement's message. Cleared by a successful reload or eviction. */
  readonly reloadError?: string;
  /** Current dependency keys held by this resident resource, sorted and detached from the live scopes. */
  readonly dependencies: readonly ResourceKey[];
  /**
   * `true` only while this key is genuinely parked in the low-priority
   * background queue - always in lockstep with `state === 'queued'`, and
   * never `true` on a row whose `state` has already settled to `'ready'` or
   * `'failed'`.
   */
  readonly background: boolean;
}

/** One resident asset, sized, as reported by {@link AssetStats.largest}. */
export interface AssetSizeStats {
  readonly canonicalKey: ResourceKey;
  /** The asset type's id, or the dispatch token's name for a type not installed on this loader. */
  readonly type: string;
  /** Estimated resident bytes; see {@link AssetStats.bytes}. */
  readonly bytes: number;
}

/** Residency totals for one asset type, as reported by {@link AssetStats.byType}. */
export interface AssetTypeStats {
  /** The asset type's id, or the dispatch token's name for a type not installed on this loader. */
  readonly type: string;
  /** Assets of this type whose payload is resident and readable. */
  readonly ready: number;
  /** Assets of this type that are claimed but not settled - idle, queued in the background lane, or fetching. */
  readonly pending: number;
  /** Assets of this type whose last fetch attempt errored. */
  readonly failed: number;
  /** Estimated resident bytes across this type's ready assets; see {@link AssetStats.bytes}. */
  readonly bytes: number;
}

/**
 * Aggregate view of what a loader currently holds, for HUDs and memory
 * dashboards that want counters rather than the per-asset rows
 * {@link Loader.inspect} returns.
 *
 * Counts follow the same five lifecycle states {@link AssetInspection} reports,
 * collapsed to ready / pending / failed.
 */
export interface AssetStats {
  /** Assets whose payload is resident and readable. */
  readonly ready: number;
  /** Assets that are claimed but not settled - idle, queued in the background lane, or fetching. */
  readonly pending: number;
  /** Assets whose last fetch attempt errored. */
  readonly failed: number;
  /**
   * Estimated resident bytes over every ready asset.
   *
   * The loader cannot see inside a type's resource, so payloads are sized by
   * shape: binary buffers and blobs by their length, strings by their UTF-16
   * length, decoded audio by its PCM footprint, and anything carrying pixel
   * dimensions at four bytes per texel. A structured payload (parsed JSON, an
   * XML document, a font face) contributes nothing, and GPU-side copies are not
   * counted at all - read `RenderStats.gpuMemoryBytes` for those. Treat this as
   * a floor on CPU-side asset memory, not an accounting of it.
   */
  readonly bytes: number;
  /** Per type, largest resident footprint first, ties broken by type id. */
  readonly byType: readonly AssetTypeStats[];
  /** The heaviest resident assets, largest first, as many as were asked for. */
  readonly largest: readonly AssetSizeStats[];
}

export const inspectState = (input: {
  stored: boolean;
  handleState: LoadStateValue | undefined;
  queuedInBackground: boolean;
  inFlight: boolean;
}): 'idle' | 'queued' | 'loading' | 'ready' | 'failed' => {
  const { stored, handleState, queuedInBackground, inFlight } = input;

  if (handleState === 'failed') {
    return 'failed';
  }

  if (stored) {
    return 'ready';
  }

  if (queuedInBackground) {
    return 'queued';
  }

  if (inFlight || handleState === 'loading') {
    return 'loading';
  }

  return handleState === 'ready' ? 'ready' : 'idle';
};

// Diagnostic ordering must not vary with ICU locale or runtime.
export const compareAssetKeys = (left: AssetInspection, right: AssetInspection): number => {
  if (left.canonicalKey === right.canonicalKey) {
    return 0;
  }

  return left.canonicalKey < right.canonicalKey ? -1 : 1;
};

/** Aggregate a detached inspection snapshot against the resident payloads. @internal */
export const inspectAssetStats = (
  rows: readonly AssetInspection[],
  resources: ReadonlyMap<ResourceKey, { readonly value: unknown }>,
  registry: AssetTypeRegistry,
  topCount: number,
): AssetStats => {
  const byType = new Map<string, { ready: number; pending: number; failed: number; bytes: number }>();
  const sized: AssetSizeStats[] = [];

  let ready = 0;
  let pending = 0;
  let failed = 0;
  let bytes = 0;

  for (const row of rows) {
    const type = row.typeId ?? registry.getInstalled(row.type)?.type.id ?? row.type.name;
    const totals = byType.get(type) ?? { ready: 0, pending: 0, failed: 0, bytes: 0 };

    if (row.state === 'ready') {
      // Sized from the store rather than from the row: a row reports the
      // representative handle's lifecycle, the store holds the payload.
      const size = residentBytes(resources.get(row.canonicalKey)?.value);

      ready++;
      bytes += size;
      totals.ready++;
      totals.bytes += size;

      if (size > 0) {
        sized.push(Object.freeze({ canonicalKey: row.canonicalKey, type, bytes: size }));
      }
    } else if (row.state === 'failed') {
      failed++;
      totals.failed++;
    } else {
      pending++;
      totals.pending++;
    }

    byType.set(type, totals);
  }

  // Descending by footprint, then by name - a plain codepoint comparison, so
  // the order of two equally sized entries does not vary by ICU locale.
  const compareByBytes = (leftBytes: number, rightBytes: number, leftName: string, rightName: string): number => {
    if (rightBytes !== leftBytes) {
      return rightBytes - leftBytes;
    }

    if (leftName < rightName) {
      return -1;
    }

    if (leftName > rightName) {
      return 1;
    }

    return 0;
  };

  sized.sort((left, right) => compareByBytes(left.bytes, right.bytes, left.canonicalKey, right.canonicalKey));

  return Object.freeze({
    ready,
    pending,
    failed,
    bytes,
    byType: Object.freeze(
      [...byType.entries()]
        .map(([type, totals]) => Object.freeze({ type, ...totals }))
        .sort((left, right) => compareByBytes(left.bytes, right.bytes, left.type, right.type)),
    ),
    largest: Object.freeze(sized.slice(0, Math.max(0, topCount))),
  });
};
