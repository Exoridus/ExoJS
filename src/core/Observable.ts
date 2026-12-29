import {
  assertReactiveWrite,
  batchUpdates,
  beginReactiveValidation,
  cancelReaction,
  endReactiveValidation,
  enqueueReaction,
  flushReactions,
  type ReactiveDependency,
  type ReactiveSource,
  releaseDependencies,
  runPureProjection,
  sourceOf,
  trackCalculation,
  trackRead,
  untrack,
} from './reactivity';
import { Signal } from './Signal';
import { requireSynchronousHook } from './syncHooks';
import type { Synchronous } from './types';

/** Receives the current value each time an observed value changes. */
export type ObservableListener<T> = (value: T) => void;

/**
 * A current value, public change notifications, and lazy read-only derivation.
 * Notifications can report an explicit in-place mutation with unchanged identity.
 * Native implementations register reads with the active reactive calculation.
 * Foreign implementations need an explicit handle adapter; their getters alone do not track.
 */
export interface ReadonlyObservable<T> {
  readonly value: T;
  /** Listeners run synchronously in subscription order after the outermost batch. */
  subscribe(listener: ObservableListener<T>): () => void;
  /** Derive a cached value. Upstream observation lasts only while this result is observed. */
  map<U>(project: (value: T) => U): ReadonlyObservable<U>;
}

/** The value type a {@link ReadonlyObservable} holds. */
export type ObservedValue<O> = O extends ReadonlyObservable<infer T> ? T : never;

/** Whether a value implements the explicit observable-handle contract. */
export const isObservable = (value: unknown): value is ReadonlyObservable<unknown> =>
  typeof value === 'object' &&
  value !== null &&
  'value' in value &&
  typeof (value as Partial<ReadonlyObservable<unknown>>).subscribe === 'function' &&
  typeof (value as Partial<ReadonlyObservable<unknown>>).map === 'function';

const structTag: unique symbol = Symbol('ObservableStruct');

/** Type-only marker for a fixed-shape accessor record. */
export interface ObservableStructTag {
  readonly [structTag]: true;
}

/** A struct property retains its initial value type, including explicitly supplied handles. */
export type ObservableStructMember<V> = V;

/** A shallow fixed-shape record with observable property replacement. */
export type ObservableStruct<T extends object> = { -readonly [K in keyof T]: T[K] } & ObservableStructTag;

const noop = (): void => undefined;

/** Shared observation and derivation machinery; exported subclasses expose the public contract. */
export abstract class ObservableBase<T> implements ReadonlyObservable<T> {
  private _listeners: Signal<[T]> | null = null;
  private _subscriptions: Map<ObservableListener<T>, () => void> | null = null;
  private _observers: Map<() => void, () => void> | null = null;
  private _connected = false;
  private _ended = false;
  private _notifying = false;

  public abstract get value(): T;

  public subscribe(listener: ObservableListener<T>): () => void {
    if (this._ended) {
      return noop;
    }

    const subscriptions = (this._subscriptions ??= new Map<ObservableListener<T>, () => void>());
    const existing = subscriptions.get(listener);

    if (existing !== undefined) {
      return existing;
    }

    const listeners = (this._listeners ??= new Signal<[T]>());

    const release = (): void => {
      if (subscriptions.get(listener) !== release) {
        return;
      }

      subscriptions.delete(listener);
      listeners.remove(listener);

      if (!this._notifying) {
        this._disconnectIfIdle();
      }
    };

    subscriptions.set(listener, release);
    listeners.add(listener);

    try {
      this._connectIfNeeded(false);
    } catch (error) {
      release();

      throw error;
    }

    return release;
  }

  /** @internal Immediate invalidation, including during a batch. Callbacks only mark pending work. */
  public _observe(invalidate: () => void): () => void {
    if (this._ended) {
      return noop;
    }

    const observers = (this._observers ??= new Map<() => void, () => void>());
    const existing = observers.get(invalidate);

    if (existing !== undefined) {
      return existing;
    }

    const release = (): void => {
      if (observers.get(invalidate) === release) {
        observers.delete(invalidate);
        this._disconnectIfIdle();
      }
    };

    observers.set(invalidate, release);

    try {
      this._connectIfNeeded(true);
    } catch (error) {
      release();

      throw error;
    }

    return release;
  }

  public map<U>(project: (value: T) => U): ReadonlyObservable<U> {
    return derive([this], () => {
      const value = this.value;

      return runPureProjection(() => project(value));
    });
  }

  /** Number of active public listeners and internal dependent observations. */
  public get subscriberCount(): number {
    return (this._listeners?.count ?? 0) + (this._observers?.size ?? 0);
  }

  protected get _publicSubscriberCount(): number {
    return this._listeners?.count ?? 0;
  }

  protected _connect(_internal: boolean): void {}

  protected _disconnect(): void {}

  protected _current(): T {
    return this.value;
  }

  /** @internal Dependency depth used to order public notifications. */
  public _rank(): number {
    return 0;
  }

  /** @internal Semantic value revision, or NaN when the source cannot report one. */
  public _version(): number {
    return Number.NaN;
  }

  /** @internal Explicit in-place mutation revision, separate from ordinary replacement. */
  public _mutationVersion(): number {
    return 0;
  }

  protected _refresh(): boolean {
    return true;
  }

  /** Marks internal dependents before any public listener can run. */
  protected _invalidate(): void {
    if (!this._ended) {
      for (const invalidate of this._observers?.keys() ?? []) {
        invalidate();
      }
    }
  }

  protected _notify(): void {
    if (!this._ended && this._publicSubscriberCount > 0) {
      this._enqueue();
    }

    flushReactions();
  }

  protected _enqueue(): void {
    if (!this._ended && this._publicSubscriberCount > 0) {
      enqueueReaction(this);
    }
  }

  /** @internal Runs one public delivery after upstream validation. */
  public _flushQueued(): void {
    if (this._ended || this._publicSubscriberCount === 0 || !this._refresh()) {
      return;
    }

    this._notifying = true;

    try {
      const current = this._current();
      untrack(() => this._listeners?.dispatch(current));
    } finally {
      this._notifying = false;
      this._disconnectIfIdle();
    }
  }

  protected _end(): void {
    this._ended = true;
    cancelReaction(this);
    this._listeners?.destroy();
    this._listeners = null;
    this._subscriptions?.clear();
    this._subscriptions = null;
    this._observers?.clear();
    this._observers = null;
    this._disconnectIfIdle();
  }

  private _connectIfNeeded(internal: boolean): void {
    if (this._connected) {
      return;
    }

    this._connected = true;

    try {
      // Foreign subscriptions may synchronously emit while the graph is still connecting.
      batchUpdates(() => untrack(() => this._connect(internal)));
    } catch (error) {
      this._connected = false;
      this._disconnect();

      throw error;
    }
  }

  private _disconnectIfIdle(): void {
    if (this._connected && this.subscriberCount === 0) {
      this._connected = false;
      cancelReaction(this);
      untrack(() => this._disconnect());
    }
  }
}

/** @internal A source's current semantic revision; validates computed sources. */
export const versionOf = (source: ReadonlyObservable<unknown>): number => {
  const versioned = source as ReadonlyObservable<unknown> & Partial<VersionedSource>;

  return versioned._version?.() ?? Number.NaN;
};

/** @internal Coherent sample, without validating an unversioned memo twice. */
export const sampleObservable = <T>(source: ReadonlyObservable<T>): { value: T; version: number; mutation: number } => {
  if (source instanceof ComputedObservable) {
    return source._sample();
  }

  const value = source.value;
  const native = sourceOf(source);

  return { value, version: native._version(), mutation: native._mutationVersion() };
};

/** @internal */
export interface VersionedSource {
  _version(): number;
}

let changeStamp = 0;

/** @internal Fresh observation stamps never equal a previous observation's stamps. */
export const nextChangeStamp = (): number => ++changeStamp;

/** @internal The common memo implementation used by computed, map, combineObservables and live. */
export class ComputedObservable<T> extends ObservableBase<T> {
  private _dependencies: ReactiveDependency[] = [];
  private _active = false;
  private _dirty = true;
  private _valid = false;
  private _computing = false;
  private _failed = false;
  private _cached!: T;
  private _changes = 0;
  private _mutations = 0;
  private _delivered = 0;
  private _depth = 1;
  private _unknown = false;
  private _validatedAt = 0;

  public constructor(
    private readonly _compute: () => T,
    private readonly _explicitSources?: ReadonlyArray<ReadonlyObservable<unknown>>,
  ) {
    super();
  }

  public get value(): T {
    const reentrant = this._computing;

    try {
      this._validate();
    } catch (error) {
      // A failed read is still a dependency. Keep its recovery edge without
      // registering the reentrant self-read that diagnosed a cycle.
      if (!reentrant) {
        trackRead(this, this._changes, this._mutations);
      }

      throw error;
    }

    trackRead(this, this._unknown ? Number.NaN : this._changes, this._mutations);

    return this._cached;
  }

  /** @internal */
  public _sample(): { value: T; version: number; mutation: number } {
    const value = this.value;

    return { value, version: this._unknown ? Number.NaN : this._changes, mutation: this._mutations };
  }

  public override _version(): number {
    this._validate();

    return this._unknown ? Number.NaN : this._changes;
  }

  public override _mutationVersion(): number {
    return this._mutations;
  }

  public override _rank(): number {
    return this._depth;
  }

  protected override _connect(internal: boolean): void {
    this._active = true;

    try {
      if (!internal || !this._failed) {
        this._validate();
      }
    } catch (error) {
      if (!internal) {
        throw error;
      }
    }

    this._connectDependencies(this._dependencies);
    this._delivered = this._changes;
  }

  protected override _disconnect(): void {
    this._active = false;
    releaseDependencies(this._dependencies);
  }

  protected override _current(): T {
    return this._cached;
  }

  protected override _refresh(): boolean {
    this._validate();

    if (this._changes === this._delivered) {
      return false;
    }

    this._delivered = this._changes;

    return true;
  }

  private _validate(): void {
    batchUpdates(this._validateNow);
  }

  private readonly _validateNow = (): void => {
    const demand = beginReactiveValidation();

    try {
      this._validateAt(demand);
    } finally {
      endReactiveValidation();
    }
  };

  private _validateAt(demand: number): void {
    if (this._computing) {
      throw new RangeError('Computed dependency cycle: a computation read itself before finishing.');
    }

    if (this._valid && !this._dirty && !this._failed && this._validatedAt === demand) {
      return;
    }

    this._computing = true;

    try {
      let changed = !this._valid || this._failed;

      if (!changed) {
        for (const dependency of this._dependencies) {
          if (dependency.version !== dependency.source._version()) {
            changed = true;

            break;
          }
        }
      }

      if (!changed) {
        this._dirty = false;
        this._failed = false;
        this._validatedAt = demand;

        return;
      }

      this._valid = false;
      const collected = new Map<ReactiveSource, ReactiveDependency>();
      let next!: T;

      try {
        next = trackCalculation(
          () => {
            if (this._explicitSources !== undefined) {
              for (const source of this._explicitSources) {
                trackRead(sourceOf(source));
              }

              // Explicit map/live projections retain their existing contract, including foreign getter synchronization.
              return untrack(this._compute);
            }

            const compute = this._compute;

            return compute();
          },
          collected,
          this._explicitSources === undefined,
        );
        requireSynchronousHook(next, 'computed() reader', 'Return the synchronous value and perform asynchronous work separately.');
      } catch (error) {
        this._dirty = true;
        this._replaceDependencies([...collected.values()]);

        throw error;
      }

      const mutated = this._replaceDependencies([...collected.values()]);
      // Only explicit mutable signals preserve an unchanged object identity as a new result.
      const mutableResult = (typeof next === 'object' && next !== null) || typeof next === 'function';
      const identityChanged = this._changes === 0 || !Object.is(this._cached, next);
      const forced = mutableResult && mutated;

      if (identityChanged || forced) {
        this._changes++;

        if (!identityChanged && forced) {
          this._mutations++;
        }
      }

      this._cached = next;
      this._valid = true;
      this._dirty = false;
      this._failed = false;
      this._unknown = this._dependencies.some(dependency => Number.isNaN(dependency.version));
      this._validatedAt = demand;
    } catch (error) {
      this._failed = true;

      throw error;
    } finally {
      this._computing = false;
    }
  }

  private _replaceDependencies(next: ReactiveDependency[]): boolean {
    const previous = new Map(this._dependencies.map(dependency => [dependency.source, dependency]));
    let depth = 0;
    let mutated = false;

    for (const dependency of next) {
      const old = previous.get(dependency.source);

      if (old !== undefined) {
        dependency.unsubscribe = old.unsubscribe;
        mutated ||= old.mutation !== dependency.mutation;
        previous.delete(dependency.source);
      }

      mutated ||= Number.isNaN(dependency.version);
      depth = Math.max(depth, dependency.source._rank?.() ?? 0);
    }

    this._dependencies = next;
    this._depth = depth + 1;

    releaseDependencies(previous.values());

    if (this._active) {
      this._connectDependencies(next);
    }

    return mutated;
  }

  private _connectDependencies(dependencies: ReactiveDependency[]): void {
    try {
      for (const dependency of dependencies) {
        if (dependency.unsubscribe === null) {
          dependency.unsubscribe = dependency.source._observe(this._onDependencyChange);

          // A native mutable source starts counting when observation begins; it has not changed merely by connecting.
          if (Number.isNaN(dependency.version) && !(dependency.source instanceof ComputedObservable)) {
            dependency.version = dependency.source._version();
            dependency.mutation = dependency.source._mutationVersion();
          }
        }
      }
    } catch (error) {
      releaseDependencies(dependencies);

      throw error;
    }
  }

  private readonly _onDependencyChange = (): void => {
    if (!this._dirty || this._failed) {
      this._dirty = true;
      this._invalidate();
    }

    this._enqueue();
  };
}

/** @internal Creates a lazy explicit-source projection using the common memo graph. */
export const derive = <T>(sources: ReadonlyArray<ReadonlyObservable<unknown>>, compute: () => T): ReadonlyObservable<T> =>
  new ComputedObservable(compute, sources);

/**
 * A mutable tracked cell. Replacements use Object.is; in-place mutation needs
 * markChanged() or mutate(). Writes and internal invalidation are immediate;
 * public subscriptions run after the outermost synchronous batch.
 */
export class Observable<T> extends ObservableBase<T> {
  private _value: T;
  private _changes = 0;
  private _mutations = 0;

  public constructor(value: T) {
    super();
    this._value = value;
  }

  public get value(): T {
    trackRead(this, this._changes, this._mutations);

    return this._value;
  }

  public set value(value: T) {
    assertReactiveWrite();
    this._replace(value);
  }

  /** @internal Engine-owned row cells may update during native structural preparation. */
  public _setNative(value: T, changed = false): void {
    assertReactiveWrite(true);
    this._replace(value, changed);
  }

  private _replace(value: T, changed = false): void {
    const equal = Object.is(this._value, value);

    if (!equal || changed) {
      this._value = value;
      this._changes++;

      if (equal && changed) {
        this._mutations++;
      }

      this._invalidate();
      this._notify();
    }
  }

  public override _version(): number {
    return this._changes;
  }

  public override _mutationVersion(): number {
    return this._mutations;
  }

  /** Report a deliberate in-place mutation, including unchanged object identity. */
  public markChanged(): void {
    assertReactiveWrite();
    this._changes++;
    this._mutations++;
    this._invalidate();
    this._notify();
  }

  /**
   * Mutate and notify once. If the callback throws, the version and internal
   * invalidation still advance, but no public notification is delivered.
   */
  public mutate(mutate: (value: T) => void): void {
    assertReactiveWrite();

    try {
      untrack(() => mutate(this._value));
    } finally {
      this._changes++;
      this._mutations++;
      this._invalidate();
    }

    this._notify();
  }

  /** End observation; the value remains readable and writable. */
  public destroy(): void {
    this._end();
  }

  /**
   * Create a shallow, fixed-shape accessor object. Each enumerable own key
   * reads and writes its value directly: `stats.health -= 10`. Ordinary nested
   * objects and arrays are not deeply observed. Destructuring is a snapshot.
   * Explicit handles stay handle-valued data; use them explicitly to share cells.
   * Spreading or serializing a struct reads its current values.
   */
  public static struct<T extends object>(members: T): ObservableStruct<T> {
    if (typeof members !== 'object' || members === null || Array.isArray(members)) {
      throw new TypeError('Observable.struct(): the members must be a plain object.');
    }

    const prototype: unknown = Object.getPrototypeOf(members);

    if (prototype !== Object.prototype && prototype !== null) {
      throw new TypeError('Observable.struct(): the members must be a plain object.');
    }

    const struct = {};

    for (const key of Reflect.ownKeys(members)) {
      if (key === structTag || !Object.prototype.propertyIsEnumerable.call(members, key)) {
        continue;
      }

      const cell = new Observable((members as Record<PropertyKey, unknown>)[key]);
      Object.defineProperty(struct, key, {
        get: () => cell.value,
        set: (value: unknown) => {
          cell.value = value;
        },
        enumerable: true,
        configurable: false,
      });
    }

    Object.defineProperty(struct, structTag, { value: true });

    return Object.preventExtensions(struct) as ObservableStruct<T>;
  }

  /**
   * Batch public notifications synchronously. Reads and invalidation see each
   * write immediately. Nested batches flush at the outer boundary, including
   * on error; there is no rollback or asynchronous batch lifetime.
   */
  public static batch(update: () => Synchronous): void {
    batchUpdates(update);
  }
}
