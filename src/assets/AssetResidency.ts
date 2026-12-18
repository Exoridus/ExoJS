import type { LoadStateValue } from '#core/LoadState';
import type { Signal } from '#core/Signal';
import { Texture } from '#rendering/texture/Texture';

import type { AssetConstructor } from './AssetConstructor';
import type { AssetDecoder } from './AssetDecoder';
import { reportAssetObserverFailure, warnIgnoredAssetOptions, warnMissingAssetSource } from './assetDiagnostics';
import { hasFailedAssetHandle, retryAssetHandles } from './assetHandleRetry';
import { _readMeta } from './assetMeta';
import { AssetRef } from './AssetRef';
import type { AssetReloadOptions } from './AssetReload';
import {
  type AssetReloadState,
  type AssetResidentEntry,
  cancelAssetReload,
  createAssetReloadState,
  deferAssetRelease,
  deferAssetShutdown,
  releaseAssetReloadRequests,
  reloadAsset,
} from './assetReloadOperations';
import { type AssetReferenceLookup, AssetRequestLog } from './AssetRequestLog';
import { disposeAssetResource, prepareDirectTextureRetirement, retireAssetHandles } from './assetRetirement';
import { AssetScopeLifecycle, type ClaimEntry, type ClaimParticipation } from './AssetScopeLifecycle';
import type { AssetTypeRegistry } from './AssetTypeRegistry';
import type { CanonicalAsset, ResourceKey } from './canonicalKey';
import { _assertLeafOwner, _bindLeaves as bindCatalogLeaves, _foreignBindingRevision } from './catalogLeaf';
import { failPendingAssets } from './failPendingAssets';
import { type AssetInspection, type AssetStats, compareAssetKeys, inspectAssetStats, inspectState } from './inspectAssetState';
import type { LoaderScope } from './LoaderScope';
import type { SeamlessAdapter } from './seamless';
import { isAbortError, SharedAbort } from './SharedAbort';
import { ValueRefAcquisitions } from './ValueRefAcquisitions';
import { WeakHandleSet } from './WeakHandleSet';

interface QueueEntry {
  readonly asset: CanonicalAsset;
  readonly options?: unknown;
}

/** The `Loader` services `AssetResidency` needs but does not own. @internal */
export interface AssetResidencyHooks {
  /** Resolves a `(type, source, options)` triple to the one canonical identity every fetch and claim is keyed by. */
  readonly canonicalize: (type: AssetConstructor, source: string, options?: unknown, basePath?: string) => CanonicalAsset;
  /** Mints the claim scope that owns whatever sub-assets one asset's own load pulls in. */
  readonly createDependencyScope: (asset: CanonicalAsset) => LoaderScope;
  /** Accepted reload notification; the loader allocates its public signal only on demand. */
  readonly reloaded?: (asset: CanonicalAsset, resource: unknown, generation: number) => void;
}

/** The `Loader` signals `AssetResidency` dispatches on directly - owned by `Loader` (public API), referenced here for dispatch only. */
export interface AssetResidencySignals {
  readonly onProgress: Signal<[loaded: number, total: number]>;
  readonly onLoaded: Signal<[type: AssetConstructor, alias: string, resource: unknown]>;
  readonly onError: Signal<[type: AssetConstructor, alias: string, error: Error]>;
}

/** @internal */
export type { ClaimParticipation } from './AssetScopeLifecycle';
export type { AssetInspection, AssetOwnerInspection, AssetSizeStats, AssetStats, AssetTypeStats } from './inspectAssetState';

/**
 * Owns claim/refcount tracking, in-flight fetch dedup, the resident-resource
 * store, deferred-handle / value-ref healing, and the background-loading queue
 * for a `Loader` instance.
 *
 * Everything here is keyed by ONE identity: the {@link ResourceKey}
 * resolved before any fetch starts. Aliases and catalog keys are names that
 * resolve to such a key; they never create a second residency entry.
 */
export class AssetResidency {
  private readonly _typeRegistry: AssetTypeRegistry;
  private readonly _decoder: AssetDecoder;
  private readonly _signals: AssetResidencySignals;
  private readonly _hooks: AssetResidencyHooks;

  private readonly _resources = new Map<ResourceKey, AssetResidentEntry>();
  // Identity this residency binds catalog leaves to; see `_bindLeaves`.
  private readonly _leafOwner = {};
  private readonly _inFlight = new Map<ResourceKey, Promise<unknown>>();
  private readonly _acquisitionOptions = new Map<ResourceKey, unknown>();
  private readonly _preventStoreKeys = new Set<ResourceKey>();
  // Reloads allocate no jobs, requesters or signals until explicitly requested.
  private _reloadState?: AssetReloadState;

  // One {@link SharedAbort} per in-flight fetch. Holders are the consumers
  // waiting on it, so aborting is never a property of one consumer's cancel but
  // of the LAST holder leaving.
  private readonly _abort = new Map<ResourceKey, SharedAbort>();
  private readonly _requestLog: AssetRequestLog;

  // ── Seamless deferred handles ──────────────────────────────────────────────
  private readonly _deferred = new Map<
    ResourceKey,
    { readonly asset: CanonicalAsset; readonly handles: WeakHandleSet; readonly options: unknown }
  >();
  private readonly _deferredFinalization = new FinalizationRegistry<ResourceKey>((key: ResourceKey): void => {
    const entry = this._deferred.get(key);

    if (entry !== undefined && !entry.handles.prune()) {
      this._deferred.delete(key);

      if (this._evicted.delete(key)) {
        this._acquisitionOptions.delete(key);
      }
    }
  });

  private readonly _valueRefs = new ValueRefAcquisitions();
  private readonly _refs = this._valueRefs.entries;

  // ── Refcount / claims ───────────────────────────────────────────────────────
  private readonly _claims = new Map<ResourceKey, ClaimEntry>();
  // Keys a scope may hold, so releasing a scope never walks the whole claim map. May name keys the scope no longer holds; never omits one it does.
  private readonly _scopeKeys = new Map<LoaderScope, Set<ResourceKey>>();
  // The scope that owns whatever sub-assets a key's own load pulled in. Owned by
  // the PARENT KEY, never by whichever consumer happened to start the fetch: a
  // deduped load serves many consumers, and the first one to release must not
  // take a dependency the others still need with it.
  private readonly _dependencyScopes = new Map<ResourceKey, LoaderScope>();
  private readonly _dependencyOwners = new WeakMap<LoaderScope, ResourceKey>();
  private readonly _scopeLifecycle: AssetScopeLifecycle;
  private _destroyed = false;
  private readonly _evicted = new Set<ResourceKey>();
  private readonly _handleKeys = new WeakMap<object, ResourceKey>();
  // Every handle/ref residency has EVER registered under a key - a WeakSet, so
  // it never needs pruning and never retains a dead handle. Unlike `_handleKeys`,
  // this is never deleted from (not even by `_forgetKey`/`unloadAll`'s hard
  // reset), so a release's "was this ever a real handle" check stays
  // true regardless of unrelated unload/reset ordering that happened since.
  private readonly _everRegisteredHandles = new WeakSet();

  private _concurrency = 0;
  // Keyed for O(1) membership, boost and drop; a Map iterates in insertion order, so draining stays FIFO.
  private readonly _backgroundQueue = new Map<ResourceKey, QueueEntry>();
  private _backgroundActive = 0;
  private _backgroundTotal = 0;
  private _backgroundLoaded = 0;
  // Every outstanding awaitBackground() caller, not just the newest: a loading
  // screen and a scene preloader may wait on one drain, and both have to settle.
  private readonly _backgroundResolvers = new Set<() => void>();

  /** @internal */
  public constructor(
    typeRegistry: AssetTypeRegistry,
    decoder: AssetDecoder,
    signals: AssetResidencySignals,
    concurrency: number,
    hooks: AssetResidencyHooks,
  ) {
    this._typeRegistry = typeRegistry;
    this._requestLog = new AssetRequestLog(typeRegistry);
    this._decoder = decoder;
    this._signals = signals;
    this.setConcurrency(concurrency);
    this._hooks = hooks;
    this._scopeLifecycle = new AssetScopeLifecycle(
      this._claims,
      this._scopeKeys,
      this._dependencyScopes,
      this._dependencyOwners,
      (key, scope) => this._release(key, scope),
      asset => this._evictKey(asset),
    );
  }

  /**
   * Read-only, detached snapshot for diagnostics and support bundles.
   *
   * Walks the whole residency, not just the claim map: a payload that is
   * resident without an owner is exactly the kind of leak a snapshot has to
   * show, so it must not be the one thing a snapshot cannot see.
   * @internal
   */
  public _inspect(): readonly AssetInspection[] {
    const assets = new Map<ResourceKey, CanonicalAsset>();

    for (const entries of [this._resources, this._claims, this._deferred, this._refs, this._backgroundQueue]) {
      for (const [key, entry] of entries) {
        assets.set(key, entry.asset);
      }
    }

    const rows: AssetInspection[] = [];

    for (const [key, asset] of assets) {
      const resident = this._resources.get(key);
      const stored = resident !== undefined;
      const inFlight = this._inFlight.has(key);

      // A key that is neither resident, owned, fetching nor queued costs nothing
      // but a remembered handle identity kept for healing. Reporting those would
      // bury the rows that matter - including the one case this walk exists for,
      // a payload resident with no owner left.
      if (!stored && !inFlight && !this._claims.has(key) && !this._backgroundQueue.has(key)) {
        continue;
      }

      // Raw queue membership only - a settled row must never report `background: true`
      // (see below), so this is an INPUT to `state`, not the field's own value.
      const queuedInBackground = this._backgroundQueue.has(key);
      const handleState = this._inspectHandleState(key, asset.type);
      const state = inspectState({ stored, handleState, queuedInBackground, inFlight });
      const scopes = this._scopeLifecycle.holders(this._claims.get(key)).sort((left, right) => left.id - right.id);

      rows.push(
        Object.freeze({
          canonicalKey: key,
          ...this._typeRegistry.inspectionType(asset.type),
          locator: asset.locator,
          aliases: this._requestLog.aliases(key, asset.source),
          state,
          claims: scopes.length,
          owners: Object.freeze(
            scopes.map(scope => Object.freeze({ id: scope.id, ...(scope.name !== undefined && { name: scope.name }), kind: scope.kind })),
          ),
          inFlight,
          generation: resident?.generation ?? (stored ? 1 : 0),
          reloadPending: this._reloadState?.jobs.has(key) === true,
          ...(resident?.reloadError !== undefined && { reloadError: resident.reloadError }),
          dependencies: Object.freeze(this._scopeLifecycle.keysFor(this._dependencyScopes.get(key))),
          // Derived from `state`, not from raw queue membership: a producer that
          // stores a payload without draining the background queue first must
          // never leave a settled row also reporting `background: true`.
          background: state === 'queued',
        }),
      );
    }

    rows.sort(compareAssetKeys);

    return Object.freeze(rows);
  }

  /**
   * Aggregate counters over the same rows {@link _inspect} walks, sized against
   * the resident store.
   *
   * Built from the row snapshot rather than from the maps directly so the two
   * can never disagree on what counts as ready, pending or failed - the
   * lifecycle priority rules live in one place.
   * @internal
   */
  public _stats(topCount: number): AssetStats {
    return inspectAssetStats(this._inspect(), this._resources, this._typeRegistry, topCount);
  }

  /** The load-lifecycle state of whatever handle/ref is registered for `key`, or `undefined` if none is. Backs {@link _inspect}. */
  private _inspectHandleState(key: ResourceKey, type: AssetConstructor): LoadStateValue | undefined {
    const ref = this._refs.get(key)?.refs.first();

    if (ref !== undefined) {
      return ref.state;
    }

    const deferred = this._deferred.get(key)?.handles.first();
    const adapter = this._typeRegistry.getSeamlessAdapter(type);

    return deferred !== undefined && adapter !== undefined ? adapter.stateOf(deferred) : undefined;
  }

  // -----------------------------------------------------------------------
  // Claim / release
  // -----------------------------------------------------------------------

  /**
   * Register a claim on a canonical asset under a claim scope (idempotent per
   * scope). On an evicted key, kick a re-fetch into the existing, already
   * re-armed handle so every dangling consumer heals in place.
   * @internal
   */
  public _claim(asset: CanonicalAsset, claimer: LoaderScope): void {
    this._assertDependency(asset, claimer);
    this._claimEntry(asset).scopes.add(claimer);
    this._indexScopeKey(claimer, asset.key);
    this._refetchIfEvicted(asset);
  }

  /** @internal */
  public _retainResource(key: ResourceKey, resource: object, scope: LoaderScope): () => void {
    const stored = this._resources.get(key);

    if (this._destroyed || stored?.value !== resource) {
      throw new Error('Can only retain the current resident asset result.');
    }

    this._claim(stored.asset, scope);

    return () => scope.destroy();
  }

  /**
   * Register an open load operation's stake in a key under `claimer`. The
   * scope holds the key while the participation is open; {@link _settleParticipation}
   * turns it into the scope's settled claim and {@link _cancelParticipation}
   * withdraws only this operation's stake.
   * @internal
   */
  public _participate(asset: CanonicalAsset, claimer: LoaderScope): ClaimParticipation {
    this._assertDependency(asset, claimer);
    const entry = this._claimEntry(asset);
    const participation: ClaimParticipation = { key: asset.key, scope: claimer };
    let open = entry.pending.get(claimer);

    if (open === undefined) {
      open = new Set<ClaimParticipation>();
      entry.pending.set(claimer, open);
    }

    open.add(participation);
    this._indexScopeKey(claimer, asset.key);
    this._refetchIfEvicted(asset);

    return participation;
  }

  /**
   * Convert a settled load's participation into its scope's settled claim. A
   * participation already cancelled, or withdrawn by an explicit release of its
   * scope in the meantime, is a no-op: settling must never resurrect a claim
   * its owner gave up while the load was in flight.
   * @internal
   */
  public _settleParticipation(participation: ClaimParticipation): void {
    const entry = this._scopeLifecycle.takeParticipation(participation);

    entry?.scopes.add(participation.scope);
  }

  /**
   * Withdraw a cancelled load's participation. The key is released - and an
   * in-flight fetch aborted - only when no scope holds it any more.
   * @internal
   */
  public _cancelParticipation(participation: ClaimParticipation): void {
    const entry = this._scopeLifecycle.takeParticipation(participation);

    if (entry !== undefined && !this._scopeLifecycle.hasClaims(entry)) {
      this._claims.delete(participation.key);
      this._evictKey(entry.asset);
    }
  }

  /** Reject dependency cycles before starting another factory or acquiring a claim. @internal */
  public _assertDependency(asset: CanonicalAsset, claimer: LoaderScope): void {
    if ((this._reloadState?.publicationDepth ?? 0) > 0 && this._reloadState?.publicationKeys.has(asset.key) === true) {
      throw new Error(
        `Cannot acquire "${asset.source}" during its reload publication. Acquire references before reload or after it completes.`,
      );
    }

    this._scopeLifecycle.assertDependency(asset, claimer, this._reloadState?.jobs);
  }

  private _claimEntry(asset: CanonicalAsset): ClaimEntry {
    let entry = this._claims.get(asset.key);

    if (entry === undefined) {
      this._typeRegistry.markUsed(asset.type);
      entry = { asset, scopes: new Set<LoaderScope>(), pending: new Map<LoaderScope, Set<ClaimParticipation>>() };
      this._claims.set(asset.key, entry);
    }

    if (__DEV__) {
      const active = this._resources.get(asset.key)?.asset ?? (this._inFlight.has(asset.key) ? entry.asset : asset);

      warnIgnoredAssetOptions(asset, this._optionsFor(asset.key, active.options), asset.options);
    }

    this._requestLog.record(asset);

    return entry;
  }

  /** On an evicted key, kick a re-fetch into the existing, already re-armed handle so every dangling consumer heals in place. */
  private _refetchIfEvicted(asset: CanonicalAsset): void {
    if (this._evicted.delete(asset.key) && !this._resources.has(asset.key)) {
      // Cancellation settles old promises before a reclaim can re-arm them.
      const deferred = this._deferred.get(asset.key);
      const refs = this._refs.get(asset.key);
      const entry = deferred ?? refs;
      retryAssetHandles(deferred, this._typeRegistry.getSeamlessAdapter(asset.type));
      retryAssetHandles(refs);
      this._valueRefs.retain(asset.key);
      this._startFetch(asset, entry === undefined ? this._optionsFor(asset.key, asset.options) : entry.options);
    }
  }

  /**
   * Drop a claim scope from a key; when the last scope releases, evict the
   * payload immediately (refcount 0).
   * @internal
   */
  public _release(key: ResourceKey, claimer: LoaderScope): void {
    if ((this._reloadState?.publicationDepth ?? 0) > 0 && deferAssetRelease(this._reloadState, () => this._release(key, claimer))) {
      return;
    }

    releaseAssetReloadRequests(this._reloadState, key, claimer);

    this._scopeLifecycle.release(key, claimer);
  }

  /**
   * Release every claim held under a claim scope (a scene unloading its
   * scene-private assets). Collect the held keys first, then release -
   * {@link _release} mutates `_claims`, so we must not delete during iteration.
   * @internal
   */
  public _releaseScope(claimer: LoaderScope): void {
    this._scopeLifecycle.releaseScope(claimer);
  }

  private _indexScopeKey(scope: LoaderScope, key: ResourceKey): void {
    this._scopeKeys.set(scope, (this._scopeKeys.get(scope) ?? new Set<ResourceKey>()).add(key));
  }

  /**
   * Free a key's payload while keeping its handle identity: adapter-evict EVERY
   * live consumer handle for the key (drops payload + re-arms each to 'loading'),
   * remove the stored resource, and leave the handles registered in `_deferred`
   * so the next claim heals them all in place. Also drops a not-yet-started
   * background-queue entry. A value key (no seamless adapter for the type) takes
   * the twin path in {@link _evictValueKey} instead.
   *
   * Only a payload that has already converged into `_resources` is dropped here.
   * A fetch still in flight (nothing stored yet) has nothing to evict - it is
   * CANCELLED instead: reaching refcount 0 means no claim scope is waiting for
   * its result any more, which is exactly the condition the key's
   * {@link SharedAbort} arms on. The value path is gated identically.
   */
  private _evictKey(asset: CanonicalAsset): void {
    const reloadState = this._reloadState;

    if (reloadState !== undefined) {
      if (reloadState.publicationDepth > 0) {
        deferAssetRelease(reloadState, () => this._evictKey(asset));

        return;
      }

      const reload = reloadState.jobs.get(asset.key);

      if (reload !== undefined) {
        cancelAssetReload(reloadState, reload, true);
      }
    }

    const { key, type } = asset;
    const adapter = Object.hasOwn(asset, 'directSource') ? undefined : this._typeRegistry.getSeamlessAdapter(type);
    const stored = this._resources.get(key)?.value;

    if (adapter !== undefined && stored !== undefined) {
      const entry = this._deferred.get(key);
      const handles = new Set(entry?.handles);
      const dependencies = this._dependencyScopes.get(key);

      handles.add(stored as object);
      this._resources.delete(key);
      this._dependencyScopes.delete(key);

      // Keep the handles registered (weakly) so the next claim heals them in
      // place; the entry persists from store time, carrying the original options.
      if (entry === undefined) {
        this._createDeferredEntry(asset, stored as object, this._optionsFor(key, asset.options));
      }

      this._evicted.add(key);
      // A load that just settled may leave a resolved-but-not-yet-cleaned
      // in-flight entry (its `.finally` cleanup is a pending microtask). Drop it
      // so the reclaim's re-fetch starts fresh instead of deduping onto that
      // stale resolved promise, which would never re-fill the re-armed handle.
      // The reclaim's fresh entry is protected from this stale `.finally` by the
      // self-entry identity guard in `_trackInFlight`.
      this._inFlight.delete(key);

      // Publish the new load cycle before calling user code, but keep the old
      // payload available to its disposer. A synchronous reclaim must observe
      // a fresh `.loaded`, and the subsequent evict must preserve that promise.
      if (!this._destroyed) {
        for (const handle of handles) {
          adapter.begin(handle);
        }
      }

      this._dropQueuedBackground(key);
      this._disposeResource(asset, stored, handles);

      // Snapshot membership above: handles adopted during disposal already
      // belong to the replacement and must not be torn down by this eviction.
      const errors = this._destroyed ? retireAssetHandles(handles, adapter) : [];

      if (!this._destroyed) {
        for (const handle of handles) {
          adapter.evict(handle);
        }
      }

      // Reentry may have installed a new dependency scope and in-flight fetch.
      // Release only the old scope, without touching the replacement's maps.
      try {
        dependencies?.destroy();
      } catch (error) {
        errors.push(error);
      }

      if (errors.length > 0) {
        throw errors[0];
      }

      return;
    } else if (adapter === undefined && this._resources.has(key)) {
      // A value payload may legitimately BE `null`/`undefined` (a JSON `null`, a
      // nullish payload from a `bindAsset`-bound custom type), so this asks the
      // resource map where the seamless branch above can read the value itself -
      // for a seamless type the stored resource is always the handle object.
      this._evictValueKey(asset, stored);
    } else {
      this._abortInFlight(asset);
    }

    this._dropQueuedBackground(key);
  }

  /**
   * Value twin of the seamless eviction in {@link _evictKey}: hand the stored
   * payload to its type's `AssetFactory.dispose`, drop it from the resource
   * map, and re-arm every live ref for the key in place - `AssetRef._begin()`
   * is exactly what `adapter.evict(handle)` is for a seamless handle: payload
   * dropped, state back to `'loading'`, identity kept, so the next claim heals
   * every consumer that already holds the ref.
   *
   * Re-arming is not cosmetic bookkeeping. A ref left holding its `_value`
   * would keep handing out the payload this method just disposed, and would pin
   * it for as long as any consumer holds the ref - the eviction would free
   * nothing at all.
   *
   * `dispose` is optional on a factory: most value types (parsed JSON, text,
   * a compiled `WebAssembly.Module`) own nothing the garbage collector cannot
   * reclaim once the last reference drops, so the delete below IS the whole
   * teardown for them.
   */
  private _evictValueKey(asset: CanonicalAsset, stored: unknown): void {
    const dependencies = this._dependencyScopes.get(asset.key);
    const retireTexture = prepareDirectTextureRetirement(stored, this._typeRegistry.getInstalled(asset.type)?.factory);

    this._resources.delete(asset.key);
    this._dependencyScopes.delete(asset.key);

    for (const ref of this._refs.get(asset.key)?.refs ?? []) {
      ref._begin();
    }

    if (!Object.hasOwn(asset, 'directSource')) {
      this._evicted.add(asset.key);
    }

    // Drop a resolved-but-not-yet-cleaned in-flight entry so the reclaim's
    // re-fetch starts fresh instead of deduping onto it - see the seamless
    // branch above for the full reasoning; it applies verbatim here.
    this._inFlight.delete(asset.key);

    this._disposeResource(asset, stored);

    if (this._destroyed) {
      const error = new DOMException('Asset loader was destroyed.', 'AbortError');

      retireTexture?.(error);

      for (const ref of this._refs.get(asset.key)?.refs ?? []) {
        ref._fail(error);
      }
    }

    // A disposer may reclaim the key; release only the previous resource's dependencies.
    if (dependencies !== undefined) {
      dependencies.destroy();
    }
  }

  /** Dispose a payload; final shutdown first releases GPU storage for every surviving texture handle. */
  private _disposeResource(asset: CanonicalAsset, resource: unknown, handles?: Iterable<object>): void {
    disposeAssetResource(asset, resource, this._typeRegistry, this._destroyed, handles);
  }

  /** Delay destructive reentry until a synchronous replacement has committed or rolled back. @internal */
  public _deferPublicationShutdown(shutdown: () => void): boolean {
    return deferAssetShutdown(this._reloadState, shutdown);
  }

  /** Reload a resident key without acquiring a new ownership claim. @internal */
  public _reload(
    asset: CanonicalAsset,
    scope: LoaderScope | undefined,
    options?: AssetReloadOptions,
    parse?: (raw: unknown) => unknown,
  ): Promise<unknown> {
    this._reloadState ??= createAssetReloadState({
      typeRegistry: this._typeRegistry,
      decoder: this._decoder,
      signals: this._signals,
      hooks: this._hooks,
      resources: this._resources,
      claims: this._claims,
      dependenciesFor: dependencyScope => this._scopeLifecycle.keysFor(dependencyScope),
      dependencyScopes: this._dependencyScopes,
      dependencyOwners: this._dependencyOwners,
      deferred: this._deferred,
      refs: this._refs,
      requestLog: this._requestLog,
      optionsFor: (key, fallback) => this._optionsFor(key, fallback),
    });

    return reloadAsset(this._reloadState, asset, scope, options, parse);
  }

  // -----------------------------------------------------------------------
  // Adopt / seamless / ref resolution
  // -----------------------------------------------------------------------

  /**
   * Bind catalog leaves to this residency before any of them is adopted, so a
   * catalog another application's loader already serves is rejected as a whole
   * instead of being partially taken over. See {@link _bindLeaves}.
   * @internal
   */
  public _bindLeaves(leaves: Iterable<object>): void {
    bindCatalogLeaves(leaves, this._leafOwner);
  }

  /** Validate a prospective claim without changing the handle or its owner. @internal */
  public _assertLeafOwner(leaf: object): void {
    _assertLeafOwner(leaf, this._leafOwner);
  }

  /** First bindings outside this residency invalidate ownership preflights. @internal */
  public get _ownershipRevision(): number {
    return _foreignBindingRevision(this._leafOwner);
  }

  /**
   * Adopt an externally-created handle-hybrid leaf (from `Assets.from()`) into
   * residency: register it as the deferred/ref handle under its canonical key,
   * claim it under `claimer`, and drive the fetch. The existing fill site
   * ({@link _storeResource}) transplants the fetched payload into this exact
   * object, so every consumer that already holds the leaf pops in. Idempotent
   * for a handle already adopted under the same key (no duplicate fetch).
   *
   * With `participations`, the claim is opened as a load operation's
   * participation (see {@link _participate}) and appended there instead of
   * being settled right away.
   *
   * With `background`, the leaf is still registered + claimed + healed in place,
   * but its fetch is diverted into the low-priority background queue instead of
   * started immediately.
   * A lazy reservation registers and claims the leaf without starting or
   * retrying the fetch.
   * @internal
   */
  // Claim tracking, multi-handle fill and options equivalence are one branchy
  // state machine; splitting the branches apart would hide the transitions.
  // eslint-disable-next-line complexity
  public _adopt(handle: object, claimer: LoaderScope, background = false, participations?: ClaimParticipation[], lazy = false): void {
    const meta = _readMeta(handle);

    if (meta === undefined) {
      throw new Error('Loader._adopt: value is not an Assets.from() leaf (no assetMeta).');
    }

    const ctor = this._typeRegistry._resolveMeta(meta);

    if (ctor === undefined) {
      throw new Error(`Loader._adopt: no constructor registered for type "${meta.kind}".`);
    }

    this._bindLeaves([handle]);

    // A freshly-created catalog leaf is 'idle' until adopted. A failed leaf
    // is a retry request and must be re-armed before the shared fetch restarts.
    const leafState = (handle as { _loadState?: { value: string; begin(): void } })._loadState;
    const retryingFailedLeaf = leafState?.value === 'failed';

    if (!lazy && (leafState?.value === 'idle' || retryingFailedLeaf)) {
      leafState.begin();
    }

    const asset = this._hooks.canonicalize(ctor, meta.src, meta.opts, claimer._sourceBasePath);
    const options = asset.options;
    const key = asset.key;

    this._assertDependency(asset, claimer);

    if (meta.live === true && handle instanceof Texture) {
      const density = asset.variantResolution ?? 1;
      handle._assetResolution = Number.isFinite(density) && density > 0 ? density : 1;
    }

    if (handle instanceof AssetRef) {
      // The generic re-arm above only re-enters 'loading' on the shared
      // `_loadState` - it does not clear a value ref's OWN `_value`/`_hasValue`
      // (only `AssetRef._begin()` does). `_fail()` never clears them either, so a
      // ref that was 'ready' before a LATER failure (`_onTrackedFailure` fails
      // every ref of a key regardless of its prior state) carries a stale value
      // behind the `'loading'` gate until this fuller reset runs.
      if (!lazy && retryingFailedLeaf) {
        handle._begin();
      }

      const existingRef = this._valueRefs.getLive(key);
      const stored = this._resources.get(key)?.value;
      const hasStored = this._resources.has(key);

      if (existingRef === undefined) {
        this._registerRef(asset, handle, options);

        // Mirrors _getRef's stored-fast-path: a value already sitting in the
        // resource map (stored elsewhere before this leaf was adopted) fills
        // this ref immediately instead of leaving it 'loading' forever.
        if (hasStored) {
          handle._fill(stored);
        } else if (background && !lazy) {
          this._enqueueBackgroundFetch(asset, options);
        } else if (!lazy) {
          this._startFetch(asset, options);
        }
      } else if (!existingRef.refs.has(handle)) {
        // A distinct ref for a key already in flight (or already stored): join
        // the key's ref set so the single fetch fills it too (multi-handle
        // fill). If the value already converged, fill immediately.
        this._registerRef(asset, handle, options);

        // A retry re-fills the key's whole ref set (this one included) below.
        if (hasStored && !retryingFailedLeaf) {
          handle._fill(stored);
        }
      }
      // else: the SAME ref re-adopted - Set membership makes this a no-op.

      // Retry of a leaf whose key already has a ref entry. The
      // `existingRef === undefined` branch above already fetched (or filled)
      // for a brand-new entry, and its guard makes it mutually exclusive with
      // this block, so no key is ever fetched twice in one adopt.
      //
      // Like the seamless path below, the retry is decided from the KEY, not
      // from the adopted ref: a brand-new ref is 'idle' (re-armed to 'loading'
      // above), never 'failed', yet joining a key whose earlier load failed is
      // every bit as much a retry request. Without the sibling check such a ref
      // would join the set, find no stored payload, and sit in 'loading'
      // forever - its fetch already settled into failure, so `_storeResource`
      // never runs for the key and nothing else would ever restart it.
      // Reading the siblings after the join above is equivalent to reading them
      // before it: the adopted ref is 'loading' by now either way, so its own
      // failure only ever surfaces through `retryingFailedLeaf`.
      //
      // Gated on `stored === undefined` so this only ever ADDS the missing
      // refetch. A key whose payload is resident takes the re-fill branch below
      // solely on the adopted ref's own retry, unchanged: a ref's `parse()` can
      // reject a payload that fetched fine, and re-running it for every joining
      // ref would turn an unrelated adopt into a silent re-parse of the set.
      if (!lazy && existingRef !== undefined && (retryingFailedLeaf || (!hasStored && hasFailedAssetHandle(existingRef)))) {
        if (!hasStored) {
          retryAssetHandles(existingRef);

          if (background) {
            this._enqueueBackgroundFetch(asset, existingRef.options);
          } else {
            this._startFetch(asset, existingRef.options);
          }
        } else {
          // The payload is already resident, so there is nothing to refetch:
          // re-filling IS the retry here. The resource map and `_refs`
          // legitimately diverge - a ref's own `parse()` can reject a payload
          // that fetched fine - so re-running `parse()` against the stored
          // payload yields an honest re-failure or a success, where handling
          // this case by refetch alone would leave every re-armed ref in
          // 'loading' with no fetch in flight, forever. Mirrors
          // _storeResource's fill loop: an already-'ready' ref is left untouched.
          for (const ref of existingRef.refs) {
            if (ref.state === 'ready') {
              continue;
            }

            if (ref.state === 'failed') {
              ref._begin();
            }

            ref._fill(stored);
          }
        }
      }

      this._claimFor(asset, claimer, participations, lazy, background);

      return;
    }

    const deferredEntry = this._deferred.get(key);
    const stored = this._resources.get(key)?.value;
    const adapter = this._typeRegistry.getSeamlessAdapter(ctor);

    if (deferredEntry === undefined && stored === undefined) {
      this._createDeferredEntry(asset, handle, options);
      this._claimFor(asset, claimer, participations, lazy, background);

      if (background && !lazy) {
        this._enqueueBackgroundFetch(asset, options);
      } else if (!lazy) {
        this._startFetch(asset, options);
      }

      return;
    }

    if (stored !== undefined && this._handleKeys.get(handle) !== key) {
      // Already stored for this key (e.g. loaded elsewhere before this leaf was
      // adopted - the core catalog scenario) and this exact handle has not been
      // filled/registered yet: transplant the stored donor into THIS handle in
      // place (per-catalog identity - do NOT swap to the stored object; the
      // caller already holds this leaf) and register it so a release can
      // resolve its key.
      //
      // Enter the co-handle into the key's (persistent) deferred set so a LATER
      // evict+heal of this key re-arms and re-fills it too. The stored
      // donor was itself registered here at store time, so the entry already
      // exists (its representative stays canonical); the co-handle only ever
      // joins, never displaces it.
      adapter?.fill(handle, stored);

      const entry = deferredEntry ?? this._createDeferredEntry(asset, stored as object, options);

      this._addDeferredHandle(key, entry, handle);
    } else if (deferredEntry !== undefined && stored === undefined && !deferredEntry.handles.has(handle)) {
      // Another handle already holds this key and nothing is stored yet: join
      // the key's handle set so `_storeResource` fills THIS handle too
      // (multi-handle fill). The key's fetch may be in flight or may have ended
      // in failure - the retry below covers the latter.
      this._addDeferredHandle(key, deferredEntry, handle);
    }
    // else: the SAME handle re-adopted, or already filled - a no-op.

    // Retry of a key that already failed. Being a retry is a property of the
    // KEY, not of the adopted handle: a brand-new leaf is 'idle' (re-armed to
    // 'loading' at the top of this method), never 'failed', yet joining a key
    // whose earlier load failed - a second scene claiming the same catalog does
    // exactly this - is every bit as much a retry request. Nothing else would
    // restart such a key: its fetch already settled into failure, so
    // `_storeResource` never runs for it and the joining handle would sit in
    // 'loading' forever.
    // Reading the SIBLINGS after the join above is equivalent to reading them
    // before it: by this point the adopted handle is 'loading' either way, so
    // its own failure only ever surfaces through `retryingFailedLeaf`.
    //
    // Only reached when the key already has a deferred entry: the
    // `deferredEntry === undefined && stored === undefined` branch above
    // returns after starting its own fetch, so no key is ever fetched twice in
    // one adopt. Two handles joining a failed key in the same tick fetch once
    // too - the first adopt re-arms every failed sibling, so the second finds
    // none.
    //
    // A key whose payload is already stored needs no retry, unlike a value key:
    // `_storeResource` re-arms and fills EVERY non-'ready' handle of the key
    // before storing, and the `stored !== undefined` branch above fills a
    // newly-adopted handle in place from the stored donor. A seamless adapter's
    // `fill()` is a plain in-place transplant with no per-handle `parse()` that
    // could reject a payload the fetch delivered, so handle state and the
    // resource map cannot diverge the way a ref's can.
    if (
      !lazy &&
      stored === undefined &&
      deferredEntry !== undefined &&
      adapter !== undefined &&
      (retryingFailedLeaf || hasFailedAssetHandle(deferredEntry, adapter))
    ) {
      retryAssetHandles(deferredEntry, adapter);

      if (background) {
        this._enqueueBackgroundFetch(asset, deferredEntry.options);
      } else {
        this._startFetch(asset, deferredEntry.options);
      }
    }

    this._claimFor(asset, claimer, participations, lazy, background);
  }

  /** Claim for `claimer`, or - when the caller collects participations - open one for the load in progress. */
  private _claimFor(
    asset: CanonicalAsset,
    claimer: LoaderScope,
    participations: ClaimParticipation[] | undefined,
    lazy: boolean,
    background: boolean,
  ): void {
    if (lazy) {
      // A later explicit claim follows the same fetch path as an evicted handle.
      if (!this._resources.has(asset.key) && !this._inFlight.has(asset.key) && !this._backgroundQueue.has(asset.key)) {
        this._evicted.add(asset.key);
      }

      this._claimEntry(asset).scopes.add(claimer);
      this._indexScopeKey(claimer, asset.key);

      return;
    }

    const demandInBackground = background && this._evicted.delete(asset.key);

    if (participations === undefined) {
      this._claim(asset, claimer);
    } else {
      participations.push(this._participate(asset, claimer));
    }

    if (demandInBackground) {
      this._enqueueBackgroundFetch(asset, this._optionsFor(asset.key, asset.options));
    } else if (!background) {
      this._boostFromQueue(asset.key);
    }
  }

  /**
   * Seamless single-source resolution: an already-stored asset, an existing
   * deferred handle (retried in place when `'failed'`), or a fresh
   * placeholder whose fetch starts now.
   * @internal
   */
  public _getSeamless(asset: CanonicalAsset, adapter: SeamlessAdapter<unknown>, options?: unknown): unknown {
    this._typeRegistry.markUsed(asset.type);

    const stored = this._resources.get(asset.key)?.value;
    const entry = this._deferred.get(asset.key);

    if (stored !== undefined) {
      return stored;
    }

    if (entry !== undefined) {
      const representative = entry.handles.first();

      if (representative !== undefined) {
        if (adapter.stateOf(representative) === 'failed') {
          adapter.begin(representative);
          this._startFetch(asset, entry.options);
        } else {
          this._boostFromQueue(asset.key);
        }

        return representative;
      }
    }

    options = this._optionsFor(asset.key, asset.options ?? options);
    const handle = adapter.createPlaceholder(options);

    this._createDeferredEntry(asset, handle as object, options);
    this._startFetch(asset, options);

    return handle;
  }

  private _optionsFor(key: ResourceKey, fallback: unknown): unknown {
    if (this._acquisitionOptions.has(key)) {
      return this._acquisitionOptions.get(key);
    }

    const queued = this._backgroundQueue.get(key);

    return queued === undefined ? fallback : queued.options;
  }

  /**
   * Start (or on retry, restart) the fetch backing a deferred handle or value
   * ref. Failure handling lives centrally in {@link _onTrackedFailure}; the
   * catch here only silences the void'd rejection.
   */
  private _startFetch(asset: CanonicalAsset, options: unknown): void {
    void this._loadSingle(asset, options).catch(() => {
      /* Failure handled centrally in _onTrackedFailure. */
    });
  }

  /** Value-asset twin of {@link _getSeamless}: stable ref, retry-on-failed. @internal */
  public _getRef(asset: CanonicalAsset, options?: unknown): AssetRef<unknown> {
    this._typeRegistry.markUsed(asset.type);

    const entry = this._valueRefs.getLive(asset.key);
    let ref = entry?.refs.first();

    if (ref === undefined) {
      options = this._optionsFor(asset.key, asset.options ?? options);
      ref = new AssetRef<unknown>();
      this._registerRef(asset, ref, options);
    } else if (ref.loadState === 'failed') {
      ref._begin();
      options = entry?.options;
    } else {
      this._boostFromQueue(asset.key);

      return ref;
    }

    const stored = this._resources.get(asset.key);

    if (stored === undefined) {
      this._startFetch(asset, options);
    } else {
      ref._fill(stored.value);
    }

    return ref;
  }

  // -----------------------------------------------------------------------
  // Deferred / ref handle bookkeeping
  // -----------------------------------------------------------------------

  private _registerRef(asset: CanonicalAsset, ref: AssetRef<unknown>, options: unknown): void {
    const { key } = asset;
    const abort = this._abort.get(key);
    const active = this._backgroundQueue.has(key) || (abort?.cancelled !== true && (abort !== undefined || this._inFlight.has(key)));

    this._registerHandle(ref, key);
    this._valueRefs.register(asset, ref, options, active);
  }

  /**
   * Wire the reverse `handle -> key` lookup and mark `handle` as a real,
   * residency-issued handle/ref for the lifetime of the object - the latter
   * (`_everRegisteredHandles`) is never cleared, unlike `_handleKeys`, which
   * {@link _forgetKey} (via {@link unloadAll}) deletes for a settled key. The
   * single choke point for every site that used to call `_handleKeys.set(...)`
   * directly.
   */
  private _registerHandle(handle: object, key: ResourceKey): void {
    this._handleKeys.set(handle, key);
    this._everRegisteredHandles.add(handle);
  }

  /**
   * Register a fresh deferred entry for `key` holding `handle` weakly, wire the
   * reverse `handle -> key` lookup, and arm GC pruning. Returns the entry so the
   * caller can add further co-handles.
   */
  private _createDeferredEntry(
    asset: CanonicalAsset,
    handle: object,
    options?: unknown,
  ): { readonly asset: CanonicalAsset; readonly handles: WeakHandleSet; readonly options: unknown } {
    const entry = { asset, handles: new WeakHandleSet(handle), options };

    this._deferred.set(asset.key, entry);
    this._registerHandle(handle, asset.key);
    this._deferredFinalization.register(handle, asset.key);

    return entry;
  }

  /**
   * Add `handle` to an existing deferred entry's weak handle set (idempotent for
   * an already-tracked handle), wire the reverse lookup, and arm GC pruning.
   * @internal
   */
  public _addDeferredHandle(key: ResourceKey, entry: { readonly handles: WeakHandleSet }, handle: object): void {
    this._registerHandle(handle, key);

    if (entry.handles.add(handle)) {
      this._deferredFinalization.register(handle, key);
    }
  }

  /** Release a disposable co-handle without unregistering the resident donor. @internal */
  public _forgetDeferredHandle(key: ResourceKey, handle: object): void {
    this._deferred.get(key)?.handles.delete(handle);
    this._handleKeys.delete(handle);
  }

  // -----------------------------------------------------------------------
  // In-flight tracking / fetch dispatch
  // -----------------------------------------------------------------------

  /**
   * The single fetch entry point. Every caller has already resolved the one
   * canonical identity, so an in-flight request is shared no matter which verb
   * (`get`, `load`, a catalog adopt, or the background queue) asked for it.
   * @internal
   */
  public async _loadSingle(asset: CanonicalAsset, options?: unknown): Promise<unknown> {
    this._requestLog.record(asset);

    const resident = this._resources.get(asset.key);

    if (resident !== undefined) {
      return resident.value;
    }

    const inFlight = this._inFlight.get(asset.key);

    if (inFlight !== undefined) {
      const abort = this._abort.get(asset.key);

      if (abort?.cancelled === true) {
        // Finish the cancelled attempt's cleanup before sharing a replacement.
        this._valueRefs.startRetry(asset.key, inFlight);
        await inFlight.catch(() => undefined);
        this._valueRefs.finishRetry(asset.key, inFlight);

        if (!this._claims.has(asset.key)) {
          throw abort.reason;
        }

        return this._loadSingle(asset, options);
      }

      return inFlight;
    }

    this._boostFromQueue(asset.key);

    const boosted = this._inFlight.get(asset.key);

    if (boosted !== undefined) {
      return boosted;
    }

    return this._dispatchTracked(asset, options);
  }

  /**
   * Dispatch a fetch and place it under in-flight tracking.
   *
   * `_dispatchFetch` can fail *synchronously* - it copies the caller's fetch
   * options into the handler config, so an option object with a throwing getter
   * fails before any promise exists. Every real 404 or decode error fails
   * asynchronously instead, which is why this path stayed unnoticed.
   *
   * Turning that throw into a rejection keeps every failure on the single path
   * {@link _onTrackedFailure} observes. Letting it escape strands deferred
   * handles and value refs in `'loading'` with no later `get()` able to heal
   * them, and from the background queue it is worse still: the throw escapes
   * before the caller attaches its `.finally()`, so the concurrency slot is
   * never released and the queue wedges.
   */
  private _dispatchTracked(asset: CanonicalAsset, options: unknown): Promise<unknown> {
    options = asset.options ?? options;

    // Only locator-backed handles can reuse acquisition options after eviction.
    if (!Object.hasOwn(asset, 'directSource') && !this._acquisitionOptions.has(asset.key)) {
      this._acquisitionOptions.set(asset.key, options);
    }

    options = this._optionsFor(asset.key, options);
    const abort = new SharedAbort(asset.key);

    this._abort.set(asset.key, abort);
    this._valueRefs.retain(asset.key);

    let fetch: Promise<unknown>;

    try {
      fetch = this._decoder._dispatchFetch(asset, options, abort.signal, this._dependencyScopeFor(asset));
    } catch (error: unknown) {
      fetch = Promise.reject(this._normalizeError(error));
    }

    return this._trackInFlight(asset, fetch, abort);
  }

  /**
   * Place work that materializes `asset` without a fetch - a container unpack -
   * under the same in-flight identity a network load takes.
   *
   * Until the resource is stored, an untracked injection leaves the key looking
   * completely unknown, so a `get()`/`load()` of the same source starts a
   * competing acquisition whose payload overwrites the container's. Tracking it
   * makes that caller join this work instead, which is what the container's
   * "one identity, one payload" contract requires.
   * @internal
   */
  public _trackInjection(asset: CanonicalAsset, injection: Promise<unknown>): Promise<unknown> {
    if (!this._acquisitionOptions.has(asset.key)) {
      this._acquisitionOptions.set(asset.key, asset.options);
    }

    this._valueRefs.retain(asset.key);

    return this._trackInFlight(asset, injection);
  }

  /**
   * The scope a key's sub-asset loads claim under. One per key, reused across
   * retries so a second attempt does not strand the first attempt's claims, and
   * destroyed with the key itself.
   * @internal
   */
  public _dependencyScopeFor(asset: CanonicalAsset): LoaderScope {
    let scope = this._dependencyScopes.get(asset.key);

    if (scope === undefined) {
      scope = this._hooks.createDependencyScope(asset);
      this._dependencyScopes.set(asset.key, scope);
      this._dependencyOwners.set(scope, asset.key);
    }

    return scope;
  }

  /** Drop a key's dependency claims. Sub-assets other owners still hold stay resident. */
  private _releaseDependencies(key: ResourceKey): void {
    const scope = this._dependencyScopes.get(key);

    if (scope === undefined) {
      return;
    }

    this._dependencyScopes.delete(key);
    scope.destroy();
  }

  /**
   * Cancel unclaimed work while retaining its tracking through settlement.
   */
  private _abortInFlight(asset: CanonicalAsset): void {
    const abort = this._abort.get(asset.key);

    if (abort === undefined) {
      // An unpack cannot be aborted, but its last owner can still release its waiters.
      if (!this._destroyed && this._inFlight.has(asset.key)) {
        this._evicted.add(asset.key);
        this._valueRefs.cancelUnclaimedInjection(asset.key);
      }

      return;
    }

    if (abort.cancelled) {
      this._onFetchAborted(asset, abort.reason);
    } else {
      abort.release(asset.key, reason => this._onFetchAborted(asset, reason));
    }
  }

  private _onFetchAborted(asset: CanonicalAsset, reason: unknown): void {
    this._valueRefs.forgetRetry(asset.key);

    if (!Object.hasOwn(asset, 'directSource')) {
      this._evicted.add(asset.key);
    }

    // Final teardown retires pending handles together after releasing scopes.
    // Do not invoke adapters here first: a throwing texture-release observer
    // must not interrupt that retirement or cause the same release twice.
    if (!this._destroyed) {
      this._onTrackedFailure(asset, reason);
    }

    this._releaseDependencies(asset.key);
  }

  private _trackInFlight(asset: CanonicalAsset, promise: Promise<unknown>, abort?: SharedAbort): Promise<unknown> {
    const key = asset.key;
    const trackedPromise = promise.finally(() => {
      // Clear only our OWN entry: a superseding load (e.g. a reclaim re-fetch
      // after an eviction dropped and re-added this key) may already own the
      // slot. Deleting it unconditionally would un-dedup a concurrent load and
      // let a second fetch overwrite the healed handle with its raw donor.
      if (this._inFlight.get(key) === trackedPromise) {
        this._inFlight.delete(key);
      }

      this._preventStoreKeys.delete(key);

      // Disarm cancellation in the same tick the fetch settles: a release
      // arriving afterwards must not abort a request whose result already
      // landed. Same self-entry identity guard as the in-flight slot above.
      abort?.settle();

      if (abort !== undefined && this._abort.get(key) === abort) {
        this._abort.delete(key);
      }
    });

    // Non-swallowing observer: fails deferred handles / value refs (fresh
    // error each attempt) and dispatches onError exactly once for the failed
    // fetch, regardless of which verb (get/load/background) started it. An
    // aborted attempt already failed its handles before they could be re-armed.
    trackedPromise.catch((error: unknown) => {
      if (abort?.signal.aborted !== true) {
        this._onTrackedFailure(asset, error);
      }
    });
    this._inFlight.set(key, trackedPromise);

    return trackedPromise;
  }

  /**
   * Central failure sink for a tracked fetch.
   *
   * A CANCELLED fetch takes the same handle bookkeeping but none of the
   * reporting: every handle/ref still has to settle - leaving them `'loading'`
   * would strand `.loaded` and the load queues awaiting it forever - while
   * `onError` and the missing-source diagnostic stay silent, because nothing
   * failed. A cancel only ever happens once the key's last claim is gone, so
   * there is no consumer left to surprise with someone else's cancellation, and
   * the `'failed'` state it leaves behind is the same retry request a later
   * `get()`/`_adopt`/claim already knows how to heal.
   */
  private _onTrackedFailure(asset: CanonicalAsset, error: unknown): void {
    if (!this._resources.has(asset.key) && !this._deferred.has(asset.key) && !this._refs.has(asset.key) && !this._inFlight.has(asset.key)) {
      this._acquisitionOptions.delete(asset.key);
    }

    const cancelled = isAbortError(error);
    const err = cancelled ? (error as Error) : this._normalizeError(error);
    const deferredEntry = this._deferred.get(asset.key);

    this._valueRefs.fail(asset.key, err);

    if (deferredEntry !== undefined) {
      const adapter = this._typeRegistry.getSeamlessAdapter(asset.type);

      for (const handle of deferredEntry.handles) {
        adapter?.fail(handle, err);
      }
    }

    if (!cancelled) {
      if (deferredEntry !== undefined || this._refs.has(asset.key)) {
        warnMissingAssetSource(asset, err);
      }

      // The asset never materialized, so nothing owns whatever its handler
      // managed to pull in before failing. A cancel is left alone: the key's own
      // eviction path already released them.
      this._releaseDependencies(asset.key);
      this._signals.onError.dispatchIsolated(reportAssetObserverFailure, this._typeRegistry.classOf(asset.type), asset.source, err);
    }
  }

  private _normalizeError(error: unknown): Error {
    return error instanceof Error ? error : new Error(String(error));
  }

  // -----------------------------------------------------------------------
  // Store
  // -----------------------------------------------------------------------

  /**
   * Store a resolved resource under its canonical key: fills every deferred
   * handle / value-ref waiting on the key (multi-handle fill), respects
   * "free on arrival" for a key whose last claim was released mid-fetch, and
   * registers the canonical reverse (resource -> key) lookup. An explicit
   * unload during fetch instead fails waiting handles and disposes the result
   * without storing it. Called from
   * `AssetDecoder`
   * via the `storeResource` callback `Loader`'s constructor wires to this
   * method.
   * @internal
   */
  // Same state machine as _adopt, seen from the store side.
  // eslint-disable-next-line complexity
  public _storeResource(asset: CanonicalAsset, resource: unknown): unknown {
    const key = asset.key;
    const direct = Object.hasOwn(asset, 'directSource');
    // Marked evicted while unclaimed: every holder left while this payload was
    // still being produced, and the abort could not stop a factory that ignores
    // its signal.
    const abandoned = this._evicted.has(key) && !this._claims.has(key);

    this._requestLog.record(asset);

    if (!direct && !this._acquisitionOptions.has(key)) {
      this._acquisitionOptions.set(key, asset.options);
    }

    if (this._preventStoreKeys.delete(key)) {
      // The asset was unloaded while its fetch was in flight. A deferred handle
      // waiting on this key must not stay 'loading' forever: fail it so
      // `.loaded` rejects. The entry stays (like any failed fetch) so a later
      // get() retries and heals the SAME handle in place.
      const preventedEntry = this._deferred.get(key);
      const unloadError = new Error(`Asset "${asset.source}" was unloaded while its fetch was in flight.`);

      this._valueRefs.failPending(key, unloadError);

      if (preventedEntry !== undefined) {
        const adapter = this._typeRegistry.getSeamlessAdapter(asset.type);

        for (const handle of preventedEntry.handles) {
          adapter?.fail(handle, unloadError);
        }
      }

      // The factory already built the resource before the unload could stop it,
      // and nothing becomes resident here - so this is the only chance to free
      // whatever it owns (a media element, a GPU upload).
      this._typeRegistry.getInstalled(asset.type)?.factory.dispose?.(resource);

      return resource;
    }

    // Seamless intercept: a deferred handle registered for this key absorbs the
    // fetched payload in place and becomes the stored resource, so every
    // consumer - get() before or after load(), and load()'s own promise - sees
    // exactly ONE instance per canonical asset.
    const deferredEntry = this._deferred.get(key);
    let filledDeferredHandle = false;

    if (deferredEntry !== undefined) {
      const adapter = this._typeRegistry.getSeamlessAdapter(asset.type);
      let representative: object | undefined;

      // Fill EVERY in-flight handle for the key from the single decoded donor
      // (multi-handle fill). The first handle is the representative - it
      // becomes the canonical resource entry, mirroring the old single-handle
      // contract (which object is canonical for eviction).
      for (const handle of deferredEntry.handles) {
        representative ??= handle;

        if (handle === resource || adapter === undefined) {
          continue;
        }

        // A non-get producer (load(), container, background) may store into a
        // key whose handle is 'failed' (e.g. an earlier get() 404'd). fill() ->
        // settle() must run from a re-armed state so `.loaded` re-materializes a
        // resolved promise; without begin() the handle would read 'ready' while
        // its cached `.loaded` stayed permanently rejected. Skip a handle
        // already 'ready' (filled by an earlier producer) - filling twice is a
        // no-op at best.
        const state = adapter.stateOf(handle);

        if (state === 'ready') {
          continue;
        }

        if (state === 'failed') {
          adapter.begin(handle);
        }

        adapter.fill(handle, resource);
      }

      // The entry is NOT dropped here: it persists as the key's live-handle
      // registry so a co-handle adopt joins it and a refcount-0
      // eviction re-arms every consumer. The representative stays canonical.
      if (representative !== undefined && representative !== resource) {
        resource = representative;
        filledDeferredHandle = true;
      }
    }

    // Value-asset refs fill from whatever producer stores the value; the raw
    // value stays the stored resource (load() keeps resolving it). Fill every
    // in-flight ref for the key (multi-handle fill).
    const refEntry = this._refs.get(key);

    if (refEntry !== undefined) {
      for (const ref of refEntry.refs) {
        if (ref.loadState !== 'ready') {
          ref._fill(resource);
        }
      }
    }

    this._resources.set(key, { asset, value: resource });

    const handle = (typeof resource === 'object' && resource !== null) || (direct && typeof resource === 'function') ? resource : undefined;

    if (handle !== undefined) {
      this._requestLog.recordResource(asset, handle, direct);
    }

    // Register the stored seamless resource as its key's representative so a
    // later eviction re-arms it and a co-handle adopt joins the same
    // set. A resource that already came from a deferred handle is a member
    // already; a plain `load()` donor (no prior get()) is added here. Held
    // weakly, so a fully-released source does not pin its evicted payload.
    if (!direct && handle !== undefined && this._typeRegistry.hasSeamlessAdapter(asset.type) && !this._deferred.has(key)) {
      this._createDeferredEntry(asset, handle, this._optionsFor(key, asset.options));
    }

    this._signals.onLoaded.dispatchIsolated(reportAssetObserverFailure, this._typeRegistry.classOf(asset.type), asset.source, resource);

    // Free-on-arrival: a deferred handle whose every claimer released
    // during the in-flight fetch has now converged into the resource map at
    // refcount 0. `.loaded` was already settled by the fill above, so an
    // awaiter holding that promise still resolves (the asset WAS complete);
    // evicting here drops the payload in place (re-arming `.loaded` to
    // 'loading') so it does not linger unclaimed. Gated on an actual deferred
    // fill or an abandoned load: a never-claimed container store (no
    // `_deferred` entry) must persist, not be freed on arrival.
    if ((filledDeferredHandle || abandoned) && !this._claims.has(key)) {
      this._evictKey(asset);
    }

    return resource;
  }

  // -----------------------------------------------------------------------
  // Background queue
  // -----------------------------------------------------------------------

  /**
   * Divert an adopted leaf's fetch into the low-priority background queue.
   * The leaf is already registered in `_deferred`/`_refs` and claimed, so the
   * fetch - whenever the queue drains it, or a `get()` boosts it - fills that
   * same handle in place via {@link _storeResource}.
   * @internal
   */
  public _enqueueBackgroundFetch(asset: CanonicalAsset, options: unknown): void {
    if (this._resources.has(asset.key) || this._inFlight.has(asset.key) || this._backgroundQueue.has(asset.key)) {
      return;
    }

    if (this._backgroundQueue.size === 0 && this._backgroundActive === 0) {
      this._backgroundLoaded = 0;
      this._backgroundTotal = 0;
    }

    this._backgroundQueue.set(asset.key, { asset, options });
    this._valueRefs.retain(asset.key);
    this._backgroundTotal++;
    this._drainBackground();
  }

  private _drainBackground(): void {
    for (const [key, entry] of this._backgroundQueue) {
      if (this._backgroundActive >= this._concurrency) {
        return;
      }

      this._backgroundQueue.delete(key);
      this._startBackgroundEntry(entry);
    }
  }

  private _boostFromQueue(key: ResourceKey): void {
    const entry = this._backgroundQueue.get(key);

    if (entry !== undefined) {
      this._backgroundQueue.delete(key);
      this._startBackgroundEntry(entry);
    }
  }

  private _dropQueuedBackground(key: ResourceKey): void {
    if (this._backgroundQueue.delete(key)) {
      this._valueRefs.cancelQueued(key);

      // Dropped work cannot complete, so remove it from the total and settle waiters if the queue drained.
      this._backgroundTotal--;
      this._onBackgroundItemDone();
    }
  }

  private _onBackgroundItemDone(): void {
    this._signals.onProgress.dispatchIsolated(reportAssetObserverFailure, this._backgroundLoaded, this._backgroundTotal);

    if (this._backgroundQueue.size === 0 && this._backgroundActive === 0) {
      this._settleBackgroundWaiters();
    }
  }

  /** Settle every outstanding {@link awaitBackground} promise. A caller arriving afterwards starts a fresh wait. */
  private _settleBackgroundWaiters(): void {
    if (this._backgroundResolvers.size === 0) {
      return;
    }

    // Snapshot and clear first: a resolver may enqueue new background work
    // synchronously, and that work belongs to the next wait, not to this one.
    const waiters = [...this._backgroundResolvers];

    this._backgroundResolvers.clear();

    for (const resolve of waiters) {
      resolve();
    }
  }

  private _startBackgroundEntry(entry: QueueEntry): void {
    if (this._resources.has(entry.asset.key)) {
      this._backgroundLoaded++;
      this._onBackgroundItemDone();

      return;
    }

    this._backgroundActive++;

    // An acquisition already in flight is joined, not restarted, and the queue
    // stays busy until it settles: draining must not report a decode that is
    // still running as finished.
    (this._inFlight.get(entry.asset.key) ?? this._dispatchTracked(entry.asset, entry.options))
      .catch(() => {
        /* Failure handled centrally in _onTrackedFailure. */
      })
      .finally(() => {
        this._backgroundActive--;
        this._backgroundLoaded++;
        this._onBackgroundItemDone();
        this._drainBackground();
      });
  }

  /**
   * Resolves when the low-priority background queue has fully drained. Kicks
   * the queue first, so a concurrency change that left pending entries
   * unstarted still makes progress.
   */
  public awaitBackground(): Promise<void> {
    return new Promise<void>(resolve => {
      this._drainBackground();

      if (this._backgroundQueue.size === 0 && this._backgroundActive === 0) {
        resolve();

        return;
      }

      this._backgroundResolvers.add(resolve);
    });
  }

  /** Sets a nonnegative integer limit; zero pauses queued background fetches. */
  public setConcurrency(n: number): void {
    if (!Number.isInteger(n) || n < 0) {
      throw new RangeError('Background concurrency must be a nonnegative integer.');
    }

    this._concurrency = n;
  }

  // -----------------------------------------------------------------------
  // Unload
  // -----------------------------------------------------------------------

  /** Hard-remove one canonical asset from the resident store and forget its claim bookkeeping. @internal */
  public _unloadOne(asset: CanonicalAsset): void {
    const key = asset.key;

    // Snapshot BEFORE the delete: a key whose resource is already stored has a
    // SETTLED fetch - any lingering `_inFlight` entry for it is stale (its
    // `.finally` cleanup microtask has not yet run), not a live fetch. This is
    // the signal that separates a genuine in-flight unload (fail-in-place, keep
    // the handle) from a settled one (forget it, drop the stale entry).
    const hadResource = this._resources.has(key);

    this._resources.delete(key);

    // A genuine in-flight fetch (not yet stored) is prevented from writing its
    // result once it arrives, so a deferred handle fails in place instead of
    // silently resurrecting the asset.
    const liveFetch = !hadResource && this._inFlight.has(key);

    if (liveFetch) {
      this._preventStoreKeys.add(key);
    }

    this._valueRefs.cancelUnloaded(key, this._backgroundQueue.has(key));
    this._forgetKey(key, liveFetch);
    this._dropQueuedBackground(key);
  }

  /**
   * Hard, claim-forgetting reset of the resident store. If `type` is provided,
   * only that type's assets are cleared; otherwise all types are flushed.
   * Does not cancel in-flight fetches - but forgets each key's claim/handle
   * bookkeeping so repeated load->reset cycles cannot accumulate stale entries.
   *
   * Deliberately NOT public on {@link Loader}: it discards every scope's claim,
   * so a caller could free assets another scope still owns. Scope-aware release
   * goes through `LoaderScope.release` / `_releaseScope` instead.
   * @internal
   */
  public unloadAll(type?: AssetConstructor): void {
    if (type) {
      // Route every resident asset - and any claim-tracked key of this type
      // that never reached the resource map (in-flight / deferred-only) -
      // through _unloadOne so the claim/handle maps are cleared, not just the
      // resource map.
      const assets = new Map<ResourceKey, CanonicalAsset>();

      for (const [key, entry] of this._resources) {
        if (this._typeRegistry.classOf(entry.asset.type) === type) {
          assets.set(key, entry.asset);
        }
      }

      for (const [key, entry] of this._claims) {
        if (this._typeRegistry.classOf(entry.asset.type) === type) {
          assets.set(key, entry.asset);
        }
      }

      for (const asset of assets.values()) {
        this._unloadOne(asset);
      }

      return;
    }

    // Global reset. Snapshot the keys with a stored resource first: their
    // in-flight entries (if any) are stale (resolved-but-uncleaned), so they can
    // be dropped, while a not-yet-stored key with a live `_inFlight` entry is a
    // genuine fetch that must be preserved (its handle fills or fails in place) -
    // honoring "does not cancel in-flight fetches".
    const settledKeys = new Set<ResourceKey>(this._resources.keys());

    this._valueRefs.cancelAllUnloaded(this._backgroundQueue.keys());

    this._resources.clear();

    for (const [key, entry] of this._deferred) {
      if (this._inFlight.has(key) && !settledKeys.has(key)) {
        this._preventStoreKeys.add(key); // genuine in-flight: fail/heal in place on arrival
        continue;
      }

      for (const handle of entry.handles) {
        this._handleKeys.delete(handle);
      }

      this._deferred.delete(key);
      this._inFlight.delete(key);
    }

    for (const [key, entry] of this._refs) {
      if (this._inFlight.has(key) && !settledKeys.has(key)) {
        this._preventStoreKeys.add(key);
        continue;
      }

      for (const ref of entry.refs) {
        this._handleKeys.delete(ref);
      }

      this._refs.delete(key);
      this._inFlight.delete(key);
    }

    for (const key of settledKeys) {
      this._inFlight.delete(key);
    }

    for (const key of this._acquisitionOptions.keys()) {
      if (!this._inFlight.has(key)) {
        this._acquisitionOptions.delete(key);
      }
    }

    this._claims.clear();
    this._scopeKeys.clear();
    this._evicted.clear();
    this._requestLog.clear();
    this._dependencyScopes.clear();

    for (const key of [...this._backgroundQueue.keys()]) {
      this._dropQueuedBackground(key);
    }
  }

  /**
   * Drop a key's claim/handle bookkeeping for the hard `unloadAll` verb - a
   * global removal, unlike scope-aware {@link _release}: it forgets the claim
   * entirely (across every scope) so a stale claim can no longer hold
   * refcount > 0 and keep a key from ever evicting.
   *
   * A key with a genuine `liveFetch` keeps its deferred handle / value-ref so
   * the prevented store can fail it (and a later `get()` heals the SAME
   * handle) - only a SETTLED key's handles are forgotten here.
   */
  private _forgetKey(key: ResourceKey, liveFetch: boolean): void {
    for (const scope of this._scopeLifecycle.holders(this._claims.get(key))) {
      this._scopeKeys.get(scope)?.delete(key);
    }

    this._claims.delete(key);
    this._evicted.delete(key);
    this._releaseDependencies(key);

    if (liveFetch) {
      return;
    }

    this._inFlight.delete(key);
    this._preventStoreKeys.delete(key);
    this._requestLog.delete(key);
    this._acquisitionOptions.delete(key);

    const deferred = this._deferred.get(key);

    if (deferred !== undefined) {
      for (const handle of deferred.handles) {
        this._handleKeys.delete(handle);
      }

      this._deferred.delete(key);
    }

    const refEntry = this._refs.get(key);

    if (refEntry !== undefined) {
      for (const ref of refEntry.refs) {
        this._handleKeys.delete(ref);
      }

      this._refs.delete(key);
    }
  }

  // -----------------------------------------------------------------------
  // Read accessors
  // -----------------------------------------------------------------------

  /**
   * Non-throwing in-memory lookup: the resource stored under `key`, or `null`
   * if none is held. Backs `Loader._peekResource` (scene deserialization).
   * A legitimately stored nullish value is returned as-is. Use {@link _hasStored}
   * to distinguish it from absence.
   * @internal
   */
  public _peekResource(key: ResourceKey): unknown {
    const stored = this._resources.get(key);

    return stored === undefined ? null : stored.value;
  }

  /**
   * True if a resource is stored under `key`, regardless of what the value is
   * (including a legitimately-stored `null`/`undefined` from a `bindAsset`-bound
   * custom type). Unlike {@link _peekResource}, this distinguishes "no entry"
   * from "entry present with a nullish value". @internal
   */
  public _hasStored(key: ResourceKey): boolean {
    return this._resources.has(key);
  }

  /**
   * True if `key` already has a payload or has one on the way, so a second
   * producer for the same canonical asset (a container unpacking an entry that
   * was also loaded over the network) must not build a competing one.
   * @internal
   */
  public _isMaterializing(key: ResourceKey): boolean {
    return this._resources.has(key) || this._inFlight.has(key);
  }

  /**
   * Reverse lookup: given a loaded resource object, the asset type and source
   * key it was first loaded under, or `null`. Backs `Loader.keyFor`.
   * @internal
   */
  public _keyFor(resource: object): { readonly type: AssetConstructor; readonly source: string } | null {
    const entry = this._requestLog.origin(resource);

    return entry === undefined || entry.direct ? null : { type: this._typeRegistry.classOf(entry.type), source: entry.source };
  }

  /**
   * The portable reference for a loaded resource, or `null` when it was never
   * loaded through this residency.
   *
   * It names the logical source (the one a variant rule was declared for, not
   * the file this device happened to select) and the identity-relevant
   * options plus the handle's persistable presentation. When several
   * distinct logical requests resolved to the same resource - two variant
   * rules selecting one file, or two names for one payload - the answer is
   * an error naming them.
   * @internal
   */
  public _referenceFor(resource: object): AssetReferenceLookup | null {
    const loaded = this._requestLog.origin(resource);
    const key = loaded?.key ?? this._handleKeys.get(resource);
    const meta = _readMeta(resource);

    if (key === undefined) {
      return meta?.live === true ? this._requestLog.declared(meta, resource) : null;
    }

    return this._requestLog.lookup(key, loaded, resource, this._resources.get(key)?.value, meta?.live === true ? meta.src : undefined);
  }

  /** A bare-path handle carries no catalog stamp. Reuse its original key even if the base path changed. @internal */
  public _handleAsset(handle: unknown): CanonicalAsset | undefined {
    const key = this._handleKeys.get(handle as object);

    return key === undefined ? undefined : (this._refs.get(key) ?? this._deferred.get(key))?.asset;
  }

  /** The key a deferred handle or value ref is held under. @internal */
  public _getHandleKey(handle: object): ResourceKey | undefined {
    return this._handleKeys.get(handle);
  }

  /** Owner-scoped claim keys for a direct resource, or undefined for an object never directly loaded. @internal */
  public _getDirectKeys(resource: object, scope: LoaderScope): ResourceKey[] | undefined {
    return this._requestLog.directKeys(resource, this._scopeKeys.get(scope), this._resources);
  }

  /**
   * Whether `handle` was ever registered as a live deferred handle / value-ref
   * by this residency - regardless of whether its key has since been forgotten
   * by {@link _forgetKey} (which deletes from `_handleKeys` but never from this
   * WeakSet). Backs a release's fail-loud check: a handle `get()` once handed
   * out must stay a releasable no-op even after an unrelated internal hard
   * reset, so the throw only fires for an object residency never saw at all.
   * @internal
   */
  public _wasEverRegisteredHandle(handle: object): boolean {
    return this._everRegisteredHandles.has(handle);
  }

  // -----------------------------------------------------------------------
  // Lifecycle
  // -----------------------------------------------------------------------

  /**
   * Clears all resident-resource, in-flight, claim, and background-queue state,
   * cancelling every fetch still running and retiring managed handles/refs.
   * Previously settled promises keep their result; fresh readiness rejects
   * after the payload is disposed. Completes cleanup before rethrowing the
   * first adapter failure, if any.
   */
  public destroy(): void {
    if (this._destroyed) {
      return;
    }

    if (this._deferPublicationShutdown(() => this.destroy())) {
      return;
    }

    // Close admission before running disposers or observers. Retired managed
    // handles cannot be reclaimed through this residency during shutdown.
    this._destroyed = true;

    if (this._reloadState !== undefined) {
      for (const job of this._reloadState.jobs.values()) {
        cancelAssetReload(this._reloadState, job, true);
      }
    }

    const errors = this._scopeLifecycle.destroyScopes(this._resources);

    for (const abort of this._abort.values()) {
      abort.abort();
    }

    errors.push(...failPendingAssets(this._typeRegistry, this._deferred.values(), this._refs.values()));

    this._abort.clear();
    this._resources.clear();
    this._inFlight.clear();
    this._acquisitionOptions.clear();
    this._preventStoreKeys.clear();
    this._requestLog.clear();
    this._deferred.clear();
    this._valueRefs.clear();
    this._claims.clear();
    this._scopeKeys.clear();
    this._evicted.clear();
    this._dependencyScopes.clear();

    this._backgroundQueue.clear();
    this._backgroundActive = 0;
    this._backgroundLoaded = 0;
    this._backgroundTotal = 0;

    // A pending awaitBackground() caller must not hang forever past destroy().
    this._settleBackgroundWaiters();

    if (errors.length > 0) {
      throw errors[0];
    }
  }
}
