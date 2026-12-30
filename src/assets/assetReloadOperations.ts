import type { AssetCandidate, AssetDecoder } from './AssetDecoder';
import { reportAssetObserverFailure } from './assetDiagnostics';
import type { AssetRef } from './AssetRef';
import type { AssetReload, AssetReloadOptions, AssetReloadTransaction } from './AssetReload';
import type { AssetRequestLog } from './AssetRequestLog';
import type { AssetResidencyHooks, AssetResidencySignals } from './AssetResidency';
import type { ClaimEntry } from './AssetScopeLifecycle';
import type { AssetTypeRegistry, InstalledAssetType } from './AssetTypeRegistry';
import type { CanonicalAsset, ResourceKey } from './canonicalKey';
import type { LoaderScope } from './LoaderScope';
import { parseAssetValue } from './parseAssetValue';
import { isAbortError } from './SharedAbort';
import type { WeakHandleSet } from './WeakHandleSet';

/** One resident payload, kept together with the canonical identity it was stored under. */
export interface AssetResidentEntry {
  readonly asset: CanonicalAsset;
  readonly value: unknown;
  readonly generation?: number;
  reloadError?: string;
}

interface ReloadRequester {
  readonly scope: LoaderScope | undefined;
  readonly parse: ((raw: unknown) => unknown) | undefined;
  resolve(value: unknown): void;
  reject(error: unknown): void;
}

interface ReloadJob {
  readonly previous: AssetResidentEntry;
  readonly controller: AbortController;
  readonly dependencies: LoaderScope;
  readonly requesters: Set<ReloadRequester>;
  readonly waiters: Set<ReloadRequester>;
  acceptingRequests: boolean;
  accepted: boolean;
}

interface PreparedReload {
  readonly refs: ReadonlyArray<AssetRef<unknown>>;
  readonly handles: ReadonlySet<object>;
  readonly values: readonly unknown[];
  readonly results: ReadonlyMap<ReloadRequester, unknown>;
  transaction: AssetReloadTransaction | undefined;
}

const asReloadError = (reason: unknown): Error => {
  try {
    if (reason instanceof Error) {
      return reason;
    }
  } catch {
    // A caller-supplied proxy can refuse prototype inspection.
  }

  let message = 'Asset reload failed.';

  try {
    message = String(reason);
  } catch {
    // Rejection values need not support string conversion.
  }

  const error = new Error(message, { cause: reason });

  try {
    if (isAbortError(reason)) {
      error.name = 'AbortError';
    }
  } catch {
    // Reading a rejection value's name may invoke an arbitrary getter.
  }

  return error;
};

/** Existing residency indexes borrowed by explicit reload operations. No resource ownership is duplicated. @internal */
export interface AssetReloadContext {
  readonly typeRegistry: AssetTypeRegistry;
  readonly decoder: AssetDecoder;
  readonly signals: AssetResidencySignals;
  readonly hooks: AssetResidencyHooks;
  readonly resources: Map<ResourceKey, AssetResidentEntry>;
  readonly claims: ReadonlyMap<ResourceKey, ClaimEntry>;
  readonly dependenciesFor: (scope: LoaderScope | undefined) => readonly ResourceKey[];
  readonly dependencyScopes: Map<ResourceKey, LoaderScope>;
  readonly dependencyOwners: WeakMap<LoaderScope, ResourceKey>;
  readonly deferred: ReadonlyMap<ResourceKey, { readonly handles: WeakHandleSet }>;
  readonly refs: ReadonlyMap<ResourceKey, { readonly refs: WeakHandleSet<AssetRef<unknown>> }>;
  readonly requestLog: AssetRequestLog;
  readonly optionsFor: (key: ResourceKey, fallback: unknown) => unknown;
}

/** Allocated only when a caller first requests explicit reload. @internal */
export interface AssetReloadState {
  readonly context: AssetReloadContext;
  readonly jobs: Map<ResourceKey, ReloadJob>;
  readonly publicationKeys: Set<ResourceKey>;
  publicationDepth: number;
  publicationDraining: boolean;
  publicationReleases: Array<() => void> | undefined;
  publicationShutdowns: Array<() => void> | undefined;
}

export const createAssetReloadState = (context: AssetReloadContext): AssetReloadState => ({
  context,
  jobs: new Map(),
  publicationKeys: new Set(),
  publicationDepth: 0,
  publicationDraining: false,
  publicationReleases: undefined,
  publicationShutdowns: undefined,
});

/** Withdraw this scope's queued and active participation without touching another caller. @internal */
export const releaseAssetReloadRequests = (state: AssetReloadState | undefined, key: ResourceKey, scope: LoaderScope): void => {
  const job = state?.jobs.get(key);

  if (job !== undefined) {
    for (const requester of [...job.waiters, ...job.requesters]) {
      if (requester.scope === scope) {
        requester.reject(new DOMException('The asset owner released its reload request.', 'AbortError'));
      }
    }
  }
};

/** Delay destructive reentry until a synchronous replacement has committed or rolled back. @internal */
export const deferAssetRelease = (state: AssetReloadState | undefined, release: () => void): boolean => {
  if (state === undefined || state.publicationDepth === 0) {
    return false;
  }

  (state.publicationReleases ??= []).push(release);

  return true;
};

/** Close the loader only after publication cleanup and all pending claim releases. @internal */
export const deferAssetShutdown = (state: AssetReloadState | undefined, shutdown: () => void): boolean => {
  if (state === undefined || (state.publicationDepth === 0 && !state.publicationDraining)) {
    return false;
  }

  (state.publicationShutdowns ??= []).push(shutdown);

  return true;
};

const finishPublication = (state: AssetReloadState, key: ResourceKey): void => {
  state.publicationKeys.delete(key);
  state.publicationDepth--;

  if (state.publicationDepth > 0) {
    return;
  }

  const releases = state.publicationReleases;
  state.publicationReleases = undefined;
  state.publicationDraining = true;

  for (const release of releases ?? []) {
    try {
      release();
    } catch (error) {
      reportAssetObserverFailure(error);
    }
  }

  state.publicationDraining = false;
  const shutdowns = state.publicationShutdowns;
  state.publicationShutdowns = undefined;

  for (const shutdown of shutdowns ?? []) {
    try {
      shutdown();
    } catch (error) {
      reportAssetObserverFailure(error);
    }
  }
};

const reloadFactoryError = (registry: AssetTypeRegistry, asset: CanonicalAsset, parse: ReloadRequester['parse']): Error | undefined => {
  const installed = registry.getInstalled(asset.type);
  const factory = installed?.factory;

  if (factory?.reload === undefined) {
    return new Error(`Asset type "${installed?.type.id ?? asset.type.name}" does not support reload.`);
  }

  if (factory.reload === 'value' && factory.dispose !== undefined) {
    return new Error('Value reload requires a non-disposable resource. Use a transactional factory reload adapter.');
  }

  if (factory.reload !== 'value' && parse !== undefined) {
    return new Error('Parsed reload descriptors require a value factory. Reload the resource descriptor without parse.');
  }

  return undefined;
};

/** Reload a resident key without acquiring a new ownership claim. @internal */
export const reloadAsset = (
  state: AssetReloadState,
  asset: CanonicalAsset,
  scope: LoaderScope | undefined,
  options?: AssetReloadOptions,
  parse?: (raw: unknown) => unknown,
): Promise<unknown> => {
  const previous = state.context.resources.get(asset.key);
  const claims = state.context.claims.get(asset.key);

  if (previous === undefined || claims === undefined) {
    return Promise.reject(new Error(`Asset "${asset.source}" must be loaded and owned before it can be reloaded.`));
  }

  if (scope !== undefined && !claims.scopes.has(scope)) {
    return Promise.reject(new Error(`This scope does not own a settled claim on "${asset.source}".`));
  }

  if (options?.signal?.aborted === true) {
    return Promise.reject(asReloadError(options.signal.reason));
  }

  const factoryError = reloadFactoryError(state.context.typeRegistry, asset, parse);

  if (factoryError !== undefined) {
    return Promise.reject(factoryError);
  }

  let job = state.jobs.get(asset.key);

  // Only acquisition accepts coalesced requests. Validation and terminal
  // observers queue a fresh revision after this job has finished.
  if (job?.acceptingRequests === false) {
    return waitForReload(state, job, asset, scope, options, parse);
  }

  if (job === undefined) {
    const dependencies = state.context.hooks.createDependencyScope(previous.asset);
    state.context.dependencyOwners.set(dependencies, asset.key);
    job = {
      previous,
      controller: new AbortController(),
      dependencies,
      requesters: new Set(),
      waiters: new Set(),
      acceptingRequests: true,
      accepted: false,
    };
    state.jobs.set(asset.key, job);
    const current = job;

    // Start only after the first requester is attached and the job is visible
    // to factories, cancellation and another synchronous reload call.
    void Promise.resolve().then(() => runReload(state, current));
  }

  const current = job;

  return new Promise((resolve, reject) => {
    const signal = options?.signal;

    const complete = (failed: boolean, value: unknown): void => {
      if (!current.requesters.delete(requester)) {
        return;
      }

      signal?.removeEventListener('abort', abort);

      if (failed) {
        reject(asReloadError(value));
      } else {
        resolve(value);
      }

      if (current.requesters.size === 0 && !current.accepted) {
        cancelAssetReload(state, current);
      }
    };

    const requester: ReloadRequester = {
      scope,
      parse,
      resolve: value => complete(false, value),
      reject: error => complete(true, error),
    };
    const abort = (): void => requester.reject(signal?.reason ?? new DOMException('Reload cancelled.', 'AbortError'));

    current.requesters.add(requester);
    signal?.addEventListener('abort', abort, { once: true });
  });
};

const waitForReload = (
  state: AssetReloadState,
  job: ReloadJob,
  asset: CanonicalAsset,
  scope: LoaderScope | undefined,
  options?: AssetReloadOptions,
  parse?: (raw: unknown) => unknown,
): Promise<unknown> =>
  new Promise((resolve, reject) => {
    const signal = options?.signal;

    const detach = (): boolean => {
      if (!job.waiters.delete(waiter)) {
        return false;
      }

      signal?.removeEventListener('abort', abort);

      return true;
    };

    const waiter: ReloadRequester = {
      scope,
      parse,
      resolve: () => {
        if (detach()) {
          reloadAsset(state, asset, scope, options, parse).then(resolve, reject);
        }
      },
      reject: error => {
        if (detach()) {
          reject(asReloadError(error));
        }
      },
    };
    const abort = (): void => waiter.reject(signal?.reason ?? new DOMException('Reload cancelled.', 'AbortError'));
    job.waiters.add(waiter);
    signal?.addEventListener('abort', abort, { once: true });
  });

const assertCurrentReload = (state: AssetReloadState, job: ReloadJob): void => {
  job.controller.signal.throwIfAborted();
  const key = job.previous.asset.key;

  if (state.context.resources.get(key) !== job.previous || !state.context.claims.has(key) || state.jobs.get(key) !== job) {
    throw new DOMException('The asset was released or superseded during reload.', 'AbortError');
  }
};

export const cancelAssetReload = (state: AssetReloadState, job: ReloadJob, cancelWaiters = false): void => {
  job.acceptingRequests = false;

  if (cancelWaiters) {
    for (const waiter of [...job.waiters]) {
      waiter.reject(new DOMException('The asset owner released its reload request.', 'AbortError'));
    }
  }

  if (job.controller.signal.aborted) {
    return;
  }

  job.controller.abort(new DOMException('The asset reload was cancelled.', 'AbortError'));

  for (const requester of [...job.requesters]) {
    requester.reject(job.controller.signal.reason);
  }

  if (!job.accepted) {
    job.dependencies._closeAcquisitions();
    finishReload(state, job);
  }
};

const closeReloadDependencies = (job: ReloadJob): void => {
  if (!job.accepted) {
    try {
      job.dependencies.destroy();
    } catch (error) {
      reportAssetObserverFailure(error);
    }
  }
};

const finishReload = (state: AssetReloadState, job: ReloadJob): void => {
  const key = job.previous.asset.key;

  if (state.jobs.get(key) === job) {
    state.jobs.delete(key);
  }

  for (const waiter of [...job.waiters]) {
    waiter.resolve(undefined);
  }
};

const prepareReload = (
  state: AssetReloadState,
  job: ReloadJob,
  candidate: AssetCandidate,
  reload: 'value' | AssetReload<unknown>,
): PreparedReload => {
  const { asset } = job.previous;
  const oldScope = state.context.dependencyScopes.get(asset.key);

  if (
    reload === 'value' &&
    (state.context.dependenciesFor(job.dependencies).length > 0 || state.context.dependenciesFor(oldScope).length > 0)
  ) {
    throw new Error('Value reload cannot retain dependencies for old snapshots. Use a transactional factory reload adapter.');
  }

  const refs = [...(state.context.refs.get(asset.key)?.refs ?? [])];
  const handles = new Set(state.context.deferred.get(asset.key)?.handles);

  if (reload !== 'value' && refs.length > 0) {
    throw new Error('In-place reload requires resource handles. Value references require a value reload factory.');
  }

  const values = refs.map(ref => ref._prepareReload(candidate.resource));
  const results = new Map<ReloadRequester, unknown>();

  for (const requester of job.requesters) {
    results.set(requester, requester.parse === undefined ? candidate.resource : parseAssetValue(candidate.resource, requester.parse));
  }

  let transaction: AssetReloadTransaction | undefined;

  if (reload !== 'value') {
    const resources = new Set<unknown>(handles);
    resources.add(job.previous.value);
    transaction = reload.prepare([...resources], candidate.resource);
  }

  return { refs, handles, values, results, transaction };
};

const assertReloadConsumers = (state: AssetReloadState, job: ReloadJob, prepared: PreparedReload): void => {
  const key = job.previous.asset.key;
  const currentRefs = state.context.refs.get(key)?.refs;
  const currentHandles = new Set(state.context.deferred.get(key)?.handles);

  if (
    (currentRefs?.size ?? 0) !== prepared.refs.length ||
    prepared.refs.some(ref => currentRefs?.has(ref) !== true) ||
    currentHandles.size !== prepared.handles.size ||
    [...prepared.handles].some(handle => !currentHandles.has(handle))
  ) {
    throw new Error('Asset consumers changed during reload validation or publication. Retry after acquiring the new references.');
  }
};

const publishReload = (
  state: AssetReloadState,
  job: ReloadJob,
  prepared: PreparedReload,
  candidate: AssetCandidate,
  reload: 'value' | AssetReload<unknown>,
): void => {
  const asset = candidate.asset ?? job.previous.asset;
  prepared.transaction?.commit();
  assertCurrentReload(state, job);
  assertReloadConsumers(state, job, prepared);
  const value = reload === 'value' ? candidate.resource : job.previous.value;
  const generation = (job.previous.generation ?? 1) + 1;
  const oldDependencies = state.context.dependencyScopes.get(asset.key);
  const previousValues = prepared.refs.map((ref, index) => ref._commitReload(prepared.values[index]));

  state.context.resources.set(asset.key, { asset, value, generation });
  state.context.dependencyScopes.set(asset.key, job.dependencies);
  job.accepted = true;
  state.publicationKeys.delete(asset.key);

  if ((typeof value === 'object' && value !== null) || typeof value === 'function') {
    state.context.requestLog.recordResource(asset, value, Object.hasOwn(asset, 'directSource'));
  }

  // Cleanup errors report separately: the accepted resource stays valid.
  try {
    prepared.transaction?.dispose();
  } catch (error) {
    reportAssetObserverFailure(error);
  }

  prepared.transaction = undefined;

  try {
    oldDependencies?.destroy();
  } catch (error) {
    reportAssetObserverFailure(error);
  }

  for (const [index, ref] of prepared.refs.entries()) {
    ref._notifyReload(previousValues[index]);
  }

  state.context.hooks.reloaded?.(asset, value, generation);
};

const rejectReload = (state: AssetReloadState, job: ReloadJob, reason: unknown): void => {
  job.acceptingRequests = false;
  const { asset } = job.previous;
  const error = asReloadError(reason);

  if (state.context.resources.get(asset.key) === job.previous && !isAbortError(error)) {
    job.previous.reloadError = error.message;
    state.context.signals.onError.dispatchIsolated(
      reportAssetObserverFailure,
      state.context.typeRegistry.classOf(asset.type),
      asset.source,
      error,
    );
  }

  for (const requester of [...job.requesters]) {
    requester.reject(error);
  }
};

const disposeReloadCandidate = (
  job: ReloadJob,
  candidate: AssetCandidate | undefined,
  transaction: AssetReloadTransaction | undefined,
  installed: InstalledAssetType | undefined,
): void => {
  try {
    if (transaction !== undefined) {
      transaction.dispose();
    } else if (candidate !== undefined && !job.accepted) {
      installed?.factory.dispose?.(candidate.resource);
    }
  } catch (error) {
    reportAssetObserverFailure(error);
  }

  try {
    candidate?.discardSource?.();
  } catch (error) {
    reportAssetObserverFailure(error);
  }
};

const runReload = async (state: AssetReloadState, job: ReloadJob): Promise<void> => {
  const { asset } = job.previous;
  const installed = state.context.typeRegistry.getInstalled(asset.type);
  let candidate: AssetCandidate | undefined;
  let prepared: PreparedReload | undefined;
  let publicationOpen = false;

  try {
    assertCurrentReload(state, job);
    const reload = installed?.factory.reload;

    if (reload === undefined) {
      throw new Error('The asset type no longer supports reload.');
    }

    candidate = await state.context.decoder._createCandidate(
      asset,
      state.context.optionsFor(asset.key, asset.options),
      job.controller.signal,
      job.dependencies,
      true,
    );
    assertCurrentReload(state, job);
    job.acceptingRequests = false;
    prepared = prepareReload(state, job, candidate, reload);
    assertCurrentReload(state, job);
    assertReloadConsumers(state, job, prepared);
    state.publicationKeys.add(asset.key);
    state.publicationDepth++;
    publicationOpen = true;

    try {
      publishReload(state, job, prepared, candidate, reload);
    } catch (error) {
      try {
        prepared.transaction?.rollback();
      } catch (rollbackError) {
        reportAssetObserverFailure(rollbackError);
      }

      throw error;
    }

    // On success every retired payload is already disposed. On failure the
    // outer finally keeps the guard until rejected candidate cleanup finishes.
    publicationOpen = false;
    finishPublication(state, asset.key);

    try {
      await candidate.persistSource?.();
    } catch (error) {
      // Store failures already reach onCacheError. They cannot undo an
      // accepted synchronous publication or invalidate current consumers.
      if (!(error instanceof Error && error.name === 'AssetCacheError')) {
        reportAssetObserverFailure(error);
      }
    }

    for (const requester of [...job.requesters]) {
      requester.resolve(reload === 'value' ? prepared.results.get(requester) : job.previous.value);
    }
  } catch (error) {
    rejectReload(state, job, error);
  } finally {
    disposeReloadCandidate(job, candidate, prepared?.transaction, installed);
    closeReloadDependencies(job);

    if (publicationOpen) {
      finishPublication(state, asset.key);
    }

    finishReload(state, job);
  }
};
