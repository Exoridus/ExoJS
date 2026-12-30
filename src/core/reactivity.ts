import type { ReadonlyObservable } from './Observable';
import { requireSynchronousHook } from './syncHooks';

/** @internal The invalidation side of an observable, independent of public notification. */
export interface ReactiveSource {
  _version(): number;
  _mutationVersion(): number;
  _observe(invalidate: () => void): () => void;
  _rank?(): number;
}

/** @internal One successfully read dependency and the revisions that produced its value. */
export interface ReactiveDependency {
  readonly source: ReactiveSource;
  version: number;
  mutation: number;
  unsubscribe: (() => void) | null;
}

/** @internal Release every dependency even if a foreign unsubscribe throws. */
export const releaseDependencies = (dependencies: Iterable<ReactiveDependency>): void => {
  let errors: unknown[] | null = null;

  for (const dependency of dependencies) {
    const unsubscribe = dependency.unsubscribe;
    dependency.unsubscribe = null;

    try {
      unsubscribe?.();
    } catch (error) {
      (errors ??= []).push(error);
    }
  }

  if (errors !== null) {
    throw new AggregateError(errors, 'Reactive dependency cleanup failed.');
  }
};

interface TrackingContext {
  readonly dependencies: Map<ReactiveSource, ReactiveDependency>;
}

let tracking: TrackingContext | null = null;
let pureDepth = 0;
let nativePreparationDepth = 0;
let validationDepth = 0;
let validationGeneration = 0;

/** @internal Share successful memo validation only within one synchronous demand. */
export const beginReactiveValidation = (): number => {
  if (validationDepth++ === 0) {
    validationGeneration++;
  }

  return validationGeneration;
};

/** @internal Every entered validation demand must leave in a finally block. */
export const endReactiveValidation = (): void => {
  validationDepth--;
};

const invalidateReactiveValidation = (): void => {
  if (validationDepth > 0) {
    validationGeneration++;
  }
};

/** @internal Registers a read only with the innermost active calculation. */
export const trackRead = (source: ReactiveSource, version?: number, mutation?: number): void => {
  if (tracking === null || tracking.dependencies.has(source)) {
    return;
  }

  tracking.dependencies.set(source, {
    source,
    version: version ?? source._version(),
    mutation: mutation ?? source._mutationVersion(),
    unsubscribe: null,
  });
};

/** Run a synchronous callback without registering its reads with the surrounding consumer. */
export const untrack = <T>(read: () => T): T => {
  const previous = tracking;
  tracking = null;

  try {
    return read();
  } finally {
    tracking = previous;
  }
};

/** @internal Explicit projections are pure; source getters may synchronize before this boundary. */
export const runPureProjection = <T>(read: () => T): T => {
  const previous = nativePreparationDepth;
  nativePreparationDepth = 0;
  pureDepth++;

  try {
    return untrack(read);
  } finally {
    pureDepth--;
    nativePreparationDepth = previous;
  }
};

/** @internal Collects reads into the supplied map, including the reads preceding a failure. */
export const trackCalculation = <T>(read: () => T, dependencies: Map<ReactiveSource, ReactiveDependency>, pure: boolean): T => {
  const previous = tracking;
  const previousPreparation = nativePreparationDepth;
  tracking = { dependencies };

  if (pure) {
    pureDepth++;
    nativePreparationDepth = 0;
  }

  try {
    return read();
  } finally {
    if (pure) {
      pureDepth--;
      nativePreparationDepth = previousPreparation;
    }

    tracking = previous;
  }
};

/** @internal State writes in a pure calculation corrupt the dependency snapshot. */
export const assertReactiveWrite = (native = false): void => {
  if (pureDepth !== 0 && !(native && nativePreparationDepth > 0)) {
    throw new TypeError('Reactive computations and binding readers must not write observable state.');
  }

  // An allowed source getter/native preparation may write during a validation
  // walk, even to an unobserved vector. Do not reuse a memo validated before it.
  // A no-op write conservatively ends that reuse too; it does not change a source version.
  invalidateReactiveValidation();
};

/** @internal Native preparation may update geometry, but may not write application model cells. */
export const withNativePreparation = <T>(prepare: () => T): T => {
  pureDepth++;
  nativePreparationDepth++;

  try {
    return untrack(prepare);
  } finally {
    nativePreparationDepth--;
    pureDepth--;
  }
};

/** @internal Apply native target/row updates without weakening any surrounding model-write guard. */
export const withNativeMutation = <T>(write: () => T): T => {
  nativePreparationDepth++;

  try {
    return untrack(write);
  } finally {
    nativePreparationDepth--;
  }
};

const isReactiveSource = (source: object): source is ReactiveSource => {
  const candidate = source as Partial<ReactiveSource>;

  return (
    typeof candidate._observe === 'function' && typeof candidate._version === 'function' && typeof candidate._mutationVersion === 'function'
  );
};

class ForeignSource implements ReactiveSource {
  private readonly _listeners = new Set<() => void>();
  private _unsubscribe: (() => void) | null = null;
  private _changes = 0;

  public constructor(private readonly _source: ReadonlyObservable<unknown>) {}

  public _version(): number {
    const source = this._source as ReadonlyObservable<unknown> & { _version?: () => number };

    // Unknown sources can change without a synchronous invalidation, including inside their own batch.
    return source._version?.() ?? Number.NaN;
  }

  public _mutationVersion(): number {
    return this._changes;
  }

  public _observe(invalidate: () => void): () => void {
    this._listeners.add(invalidate);

    try {
      this._unsubscribe ??= this._source.subscribe(() => {
        this._changes++;
        invalidateReactiveValidation();

        for (const listener of this._listeners) {
          listener();
        }

        flushReactions();
      });
    } catch (error) {
      this._listeners.delete(invalidate);

      throw error;
    }

    let active = true;

    return (): void => {
      if (!active) {
        return;
      }

      active = false;
      this._listeners.delete(invalidate);

      if (this._listeners.size === 0) {
        const unsubscribe = this._unsubscribe;
        this._unsubscribe = null;
        unsubscribe?.();
      }
    };
  }
}

const foreignSources = new WeakMap<object, ForeignSource>();

/** @internal Adapts an explicit foreign handle; merely reading its getter cannot register dependencies. */
export const sourceOf = (source: ReadonlyObservable<unknown>): ReactiveSource => {
  if (isReactiveSource(source)) {
    return source;
  }

  let adapter = foreignSources.get(source);

  if (adapter === undefined) {
    adapter = new ForeignSource(source);
    foreignSources.set(source, adapter);
  }

  return adapter;
};

/** @internal Reads an explicit handle, including a structurally compatible foreign implementation. */
export const readObservable = <T>(source: ReadonlyObservable<T>): T => {
  if (isReactiveSource(source)) {
    return source.value;
  }

  const value = untrack(() => source.value);
  trackRead(sourceOf(source));

  return value;
};

/** @internal Subscribes to invalidation rather than public, batched value delivery. */
export const observeSource = (source: ReadonlyObservable<unknown>, invalidate: () => void): (() => void) =>
  sourceOf(source)._observe(invalidate);

/** @internal Jobs for both public observable notifications and owned effects. */
export interface ReactiveJob {
  _rank(): number;
  _flushQueued(): void;
}

let batchDepth = 0;
let flushing = false;
let flushIndex = -1;
// Only slot numbers move during insertion. Cancellation can release the owner
// directly without reindexing displaced jobs or allocating per-job wrappers.
const jobs: Array<ReactiveJob | null> = [];
const order: number[] = [];
let orderLength = 0;
const pending = new Map<ReactiveJob, number>();
const maxReactionRounds = 100;

/** @internal Enqueue without delivering until all synchronous invalidation edges have been visited. */
export const enqueueReaction = (job: ReactiveJob): void => {
  if (pending.has(job)) {
    return;
  }

  let index = orderLength;
  const rank = job._rank();

  while (index > flushIndex + 1) {
    const previous = jobs[order[index - 1]!];

    if (previous && previous._rank() <= rank) {
      break;
    }

    index--;
  }

  let slot = jobs.length;

  if (index < orderLength && jobs[order[index]!] === null) {
    // Reuse a cancelled position when a job is repeatedly replaced between peers.
    slot = order[index]!;
  } else {
    for (let i = orderLength; i > index; i--) {
      order[i] = order[i - 1]!;
    }

    order[index] = slot;
    orderLength++;
  }

  jobs[slot] = job;
  pending.set(job, slot);
};

/** @internal Drops queued work and its owner reference, including while another job is delivering. */
export const cancelReaction = (job: ReactiveJob): void => {
  const slot = pending.get(job);

  if (slot === undefined) {
    return;
  }

  pending.delete(job);
  jobs[slot] = null;

  // Retire each cancelled tail once, including repeated enqueue/cancel pairs.
  while (orderLength > flushIndex + 1 && jobs[order[orderLength - 1]!] === null) {
    orderLength--;
  }
};

/** @internal Delivers synchronous public reactions once the current batch and invalidation complete. */
export const flushReactions = (): void => {
  if (batchDepth > 0 || flushing || jobs.length === 0) {
    return;
  }

  flushing = true;

  const rounds = new Map<ReactiveJob, number>();
  let failure: { readonly error: unknown } | null = null;

  try {
    for (flushIndex = 0; flushIndex < orderLength; flushIndex++) {
      const slot = order[flushIndex]!;
      const job = jobs[slot];
      jobs[slot] = null;

      if (job === null || job === undefined || !pending.delete(job)) {
        continue;
      }

      const count = (rounds.get(job) ?? 0) + 1;
      rounds.set(job, count);

      try {
        if (count > maxReactionRounds) {
          throw new RangeError(`Observable: reactions kept changing a value for ${maxReactionRounds} rounds without settling.`);
        }

        untrack(() => job._flushQueued());
      } catch (error) {
        failure ??= { error };

        if (count > maxReactionRounds) {
          break;
        }
      }
    }
  } finally {
    jobs.length = 0;
    // Reuse only numeric scratch space, shrinking it after a smaller batch.
    order.length = orderLength;
    orderLength = 0;

    if (pending.size > 0) {
      pending.clear();
    }

    flushIndex = -1;
    flushing = false;
  }

  if (failure !== null) {
    throw failure.error;
  }
};

/** @internal Synchronous batching shared by Observable.batch, @batch, effects and native events. */
export const batchUpdates = <T>(update: () => T): T => {
  batchDepth++;

  let result!: T;
  let failure: { readonly error: unknown } | null = null;

  try {
    result = update();
    requireSynchronousHook(result, 'Observable.batch() callback', 'Batch each synchronous step separately.');
  } catch (error) {
    failure = { error };
  } finally {
    batchDepth--;
  }

  try {
    flushReactions();
  } catch (error) {
    failure ??= { error };
  }

  if (failure !== null) {
    throw failure.error;
  }

  return result;
};
