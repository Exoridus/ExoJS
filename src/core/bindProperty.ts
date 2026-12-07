import { computed } from './computed';
import { cancelNodeDemand, DemandPhase, queueNodeDemand } from './nodeDemand';
import { addNodeTeardown, removeNodeTeardown } from './nodeTeardown';
import { isObservable, type ReadonlyObservable, sampleObservable, versionOf } from './Observable';
import {
  assertReactiveWrite,
  batchUpdates,
  observeSource,
  type ReactiveSource,
  sourceOf,
  trackRead,
  untrack,
  withNativeMutation,
} from './reactivity';
import { SceneNode } from './SceneNode';
import { requireSynchronousHook } from './syncHooks';

type IfEqual<X, Y, Then, Else> = (<T>() => T extends X ? 1 : 2) extends <T>() => T extends Y ? 1 : 2 ? Then : Else;

/** Writable value properties; methods and read-only accessors are excluded. */
export type WritableKeys<T> = {
  [K in keyof T]-?: T[K] extends (...args: never[]) => unknown ? never : IfEqual<Pick<T, K>, { -readonly [Q in K]: T[Q] }, K, never>;
}[keyof T];

/** An explicit observable handle or a synchronously tracked value reader. */
export type BindableSource<V> =
  | ReadonlyObservable<V>
  | (() => V)
  | (string extends V ? ([V] extends [string] ? ReadonlyObservable<number> | (() => number) : never) : never);

interface Binding {
  readonly source: ReactiveSource;
  sync(): void;
  reapply(): void;
  dispose(): void;
  acknowledge(): void;
}

/** A stable dependency across source replacement; source subscriptions remain owned by the binding. */
class PropertySlot implements ReactiveSource {
  public binding: Binding | null = null;
  public generation = 0;
  public writing = 0;
  public restore: (() => void) | null = null;
  private readonly _observers = new Set<() => void>();
  private _changes = 0;
  private _mutations = 0;
  private _sourceVersion = Number.NaN;
  private _sourceMutation = Number.NaN;
  private _tracked = false;
  private _ended = false;

  public _version(): number {
    // Disconnected memos still retain this dependency without active observers.
    // Only reactive tracking/validation reads the slot's version.
    this._tracked = true;
    const source = this.binding?.source;

    if (source !== undefined) {
      const version = source._version();
      const mutation = source._mutationVersion();

      if (version !== this._sourceVersion) {
        this._sourceVersion = version;
        this._changes++;
      }

      if (mutation !== this._sourceMutation) {
        if (!Number.isNaN(this._sourceMutation)) {
          this._mutations++;
        }

        this._sourceMutation = mutation;
      }

      if (Number.isNaN(version)) {
        return Number.NaN;
      }
    }

    return this._changes;
  }

  public _mutationVersion(): number {
    return this._mutations;
  }

  public _rank(): number {
    return this.binding?.source._rank?.() ?? 0;
  }

  public _observe(invalidate: () => void): () => void {
    if (this._ended) {
      return noop;
    }

    this._observers.add(invalidate);

    return (): void => {
      this._observers.delete(invalidate);
      this.releaseReadSync();
    };
  }

  public invalidate(): void {
    for (const invalidate of this._observers) {
      invalidate();
    }
  }

  public changed(): void {
    withNativeMutation(() => assertReactiveWrite(true));
    this._changes++;
    this.invalidate();
  }

  public ownershipChanged(): void {
    this.generation++;
    this._sourceVersion = Number.NaN;
    this._sourceMutation = Number.NaN;
    this.changed();
  }

  public releaseReadSync(): void {
    if (this._ended || (this.binding === null && !this._tracked)) {
      this.restore?.();
    }
  }

  public end(): void {
    this._ended = true;
    this.binding?.dispose();
    this.releaseReadSync();
    this._observers.clear();
  }
}

const slots = new WeakMap<object, Map<PropertyKey, PropertySlot>>();
const noop = (): void => undefined;

const slotOf = (target: object, key: PropertyKey): PropertySlot => {
  let properties = slots.get(target);

  if (properties === undefined) {
    properties = new Map();
    slots.set(target, properties);
  }

  let slot = properties.get(key);

  if (slot === undefined) {
    slot = new PropertySlot();
    properties.set(key, slot);
  }

  return slot;
};

/** @internal Creates the shared memo used by a reader binding, before its initial constructor sample. */
export const prepareBindingSource = (source: ReadonlyObservable<unknown> | (() => unknown)): ReadonlyObservable<unknown> => {
  if (typeof source === 'function') {
    return computed(source);
  }

  if (!isObservable(source)) {
    throw new TypeError('A property binding requires an observable handle or a synchronous value reader.');
  }

  return source;
};

/** Validate and apply this native property's pending source, without painting. @internal */
export const syncProperty = (target: object, key: PropertyKey): void => {
  const slot = slots.get(target)?.get(key);

  if (slot !== undefined) {
    syncSlot(slot);
  }
};

const syncSlot = (slot: PropertySlot): void => {
  if (slot.writing === 0) {
    slot.binding?.sync();
  }

  trackRead(slot);
};

/** Reapply the cached source after native target constraints changed, without changing ownership. @internal */
export const reapplyProperty = (target: object, key: PropertyKey): void => {
  const slot = slots.get(target)?.get(key);

  if (slot !== undefined && slot.writing === 0) {
    slot.binding?.reapply();
  }
};

/** Changes whenever binding ownership changes, including bind/unbind during an input request. @internal */
export const bindingGeneration = (target: object, key: PropertyKey): number => slots.get(target)?.get(key)?.generation ?? 0;

/** Whether the slot currently belongs to a live source. @internal */
export const isPropertyBound = (target: object, key: PropertyKey): boolean => slots.get(target)?.get(key)?.binding != null;

/** Whether this setter is applying a silent model-to-view commit. @internal */
export const isBindingCommit = (target: object, key: PropertyKey): boolean => (slots.get(target)?.get(key)?.writing ?? 0) > 0;

/** Editable control value setters use this always-on ownership guard. @internal */
export const assertPropertyWritable = (target: object, key: PropertyKey): void => {
  const slot = slots.get(target)?.get(key);

  if (slot?.binding != null && slot.writing === 0) {
    throw new TypeError(`The live-bound property "${String(key)}" is owned by its source. Write the source or call unbindProperty first.`);
  }
};

/**
 * End a property binding, including one created by native JSX. Repeated calls
 * are safe. The current native value is retained and can be assigned locally.
 */
export const unbindProperty = (target: object, key: PropertyKey): void => {
  slots.get(target)?.get(key)?.binding?.dispose();
};

const descriptorOf = (target: object, key: PropertyKey): TypedPropertyDescriptor<unknown> | undefined => {
  for (let current: object | null = target; current !== null; current = Object.getPrototypeOf(current) as object | null) {
    const descriptor = Object.getOwnPropertyDescriptor(current, key);

    if (descriptor !== undefined) {
      return descriptor;
    }
  }

  return undefined;
};

const writeBoundProperty = (slot: PropertySlot, write: () => void): void => {
  batchUpdates(() => {
    write();

    // Ordinary one-way bindings retain explicit target assignments until a
    // later source change. Editable controls reject them in their setter.
    if (slot.writing === 0) {
      slot.binding?.acknowledge();
      slot.changed();
    }
  });
};

interface SharedAccessors {
  readonly read: NonNullable<TypedPropertyDescriptor<unknown>['get']>;
  readonly write: NonNullable<TypedPropertyDescriptor<unknown>['set']>;
  readonly get: (this: SceneNode) => unknown;
  readonly set: (this: SceneNode, value: unknown) => void;
}

const sharedAccessors = new WeakMap<object, Map<PropertyKey, SharedAccessors>>();
const sharedAccessorOwners = Symbol('sharedAccessorOwners');
type SharedAccessorReceiver = SceneNode & { readonly [sharedAccessorOwners]?: Map<PropertyKey, SceneNode> };

const inheritedAccessors = (
  prototype: object,
  key: PropertyKey,
  read: SharedAccessors['read'],
  write: SharedAccessors['write'],
): SharedAccessors => {
  let properties = sharedAccessors.get(prototype);

  if (properties === undefined) {
    properties = new Map();
    sharedAccessors.set(prototype, properties);
  }

  let accessors = properties.get(key);

  if (accessors?.read !== read || accessors.write !== write) {
    accessors = {
      read,
      write,
      get(this: SharedAccessorReceiver): unknown {
        const owner = this?.[sharedAccessorOwners]?.get(key);

        if (owner === undefined) {
          throw new TypeError('Native binding accessor requires its node receiver.');
        }

        syncProperty(owner, key);

        return read.call(owner);
      },
      set(this: SharedAccessorReceiver, value: unknown): void {
        const owner = this?.[sharedAccessorOwners]?.get(key);
        const slot = owner === undefined ? undefined : slots.get(owner)?.get(key);

        if (slot === undefined) {
          throw new TypeError('Native binding accessor requires its node receiver.');
        }

        writeBoundProperty(slot, () => write.call(owner, value));
      },
    };
    properties.set(key, accessors);
  }

  return accessors;
};

/** Only bound native instances are instrumented; foreign objects keep their own descriptors. */
const installReadSync = (target: SceneNode, key: PropertyKey, slot: PropertySlot): void => {
  if (slot.restore !== null) {
    return;
  }

  const own = Object.getOwnPropertyDescriptor(target, key);
  const descriptor = descriptorOf(target, key);

  if (descriptor === undefined || own?.configurable === false) {
    return;
  }

  let value: unknown = descriptor.value;
  const read = descriptor.get === undefined ? (): unknown => value : (): unknown => descriptor.get!.call(target);

  const write =
    descriptor.set === undefined
      ? (next: unknown): void => {
          if (descriptor.writable !== true) {
            throw new TypeError(`The property "${String(key)}" is not writable.`);
          }

          value = next;
        }
      : (next: unknown): void => {
          descriptor.set!.call(target, next);
        };

  // Distinct own accessor functions can move otherwise identical nodes to
  // dictionary properties and slow down unrelated hot reads on those nodes.
  const inherited =
    own === undefined && descriptor.get !== undefined && descriptor.set !== undefined
      ? inheritedAccessors(Object.getPrototypeOf(target) as object, key, descriptor.get, descriptor.set)
      : undefined;

  let owners: Map<PropertyKey, SceneNode> | undefined;

  if (inherited !== undefined) {
    // A transparent wrapper must still synchronize and write to the node that owns this binding.
    owners = (target as SharedAccessorReceiver)[sharedAccessorOwners];

    if (!Object.hasOwn(target, sharedAccessorOwners) || owners === undefined) {
      owners = new Map();
      Object.defineProperty(target, sharedAccessorOwners, { value: owners });
    }
  }

  Object.defineProperty(target, key, {
    configurable: true,
    enumerable: descriptor.enumerable ?? false,
    get:
      inherited?.get ??
      (() => {
        syncSlot(slot);

        return read();
      }),
    set: inherited?.set ?? ((next: unknown) => writeBoundProperty(slot, () => write(next))),
  });
  owners?.set(key, target);

  const end = (): void => slot.end();

  slot.restore = (): void => {
    if (own === undefined) {
      if (Reflect.deleteProperty(target, key)) {
        owners?.delete(key);
      }
    } else if ('value' in own) {
      Object.defineProperty(target, key, { ...own, value });
    } else {
      Object.defineProperty(target, key, own);
    }

    slot.restore = null;
    removeNodeTeardown(target, end);
  };

  addNodeTeardown(target, end);
};

/**
 * Bind a native value property to a tracked reader or explicit observable.
 * The initial value is applied synchronously. Later native updates coalesce
 * until a property, geometry, input or render demand. Foreign target objects
 * retain synchronous public-subscription updates and require explicit disposal.
 *
 * An ordinary target assignment stays until the next source change. Editable
 * control value properties instead belong exclusively to their live source;
 * assigning them throws until unbound. Native bindings end on destruction,
 * while detach and reparent preserve them. Consumers of a previously bound
 * native property keep observing local assignments and replacement bindings.
 * Once tracked, its local read instrumentation lasts until node destruction;
 * unbinding still releases the source subscription immediately. Never-tracked
 * slots restore their original descriptor when unbound.
 */
export const bindProperty = <T extends object, K extends WritableKeys<T>>(
  target: T,
  key: K,
  source: BindableSource<T[K]>,
): (() => void) => {
  const record = target as Record<PropertyKey, unknown>;
  const currentSlot = slots.get(target)?.get(key);

  if (currentSlot !== undefined) {
    currentSlot.writing++;
  }

  let toText: boolean;

  try {
    toText = typeof record[key] === 'string';
  } finally {
    if (currentSlot !== undefined) {
      currentSlot.writing--;
    }
  }

  return bindWith(
    target,
    prepareBindingSource(source),
    value => {
      record[key] = toText && typeof value === 'number' ? String(value) : value;
    },
    undefined,
    key,
  );
};

/**
 * Shared keyed binding installation for constructors, JSX and native nodes.
 * `applied` is a constructor sample taken while the prepared source was
 * observed. It prevents a duplicate initial setter call without losing a
 * source mutation made by that constructor. @internal
 */
export const bindWith = (
  target: object,
  source: ReadonlyObservable<unknown>,
  write: (value: unknown) => void,
  applied?: { readonly value: unknown; readonly version: number },
  key: PropertyKey = Symbol('binding'),
): (() => void) =>
  batchUpdates(() => {
    const node = target instanceof SceneNode ? target : null;
    const slot = slotOf(target, key);
    let active = true;
    let syncing = false;
    let dirty = true;
    let forced = false;
    let initialized = applied !== undefined;
    let written = applied?.value;
    let version = applied?.version ?? Number.NaN;
    let unsubscribe: () => void = noop;

    const sample = (): { value: unknown; version: number } =>
      untrack(() => {
        const sampled = sampleObservable(source);
        requireSynchronousHook(sampled.value, 'Property binding', 'Return a synchronous value from a binding reader.');

        return sampled;
      });

    const cancel = (): void => {
      if (node !== null) {
        cancelNodeDemand(node, DemandPhase.Binding, sync);
      }
    };

    const currentVersion = (): number => versionOf(source);

    const sync = (): void => {
      if (!active || syncing || node?.destroyed) {
        return;
      }

      if (!dirty && !forced && untrack(currentVersion) === version) {
        return;
      }

      syncing = true;
      let forceWrite = false;

      try {
        let rounds = 0;

        do {
          if (++rounds > 100) {
            throw new Error('[ExoJS] Property binding did not stabilize after 100 writes.');
          }

          dirty = false;
          forceWrite = forced;
          forced = false;
          const next = sample();

          // A demanded structural dependency may destroy this owner while sampling.
          if (!active || node?.destroyed) {
            break;
          }

          const mutable = (typeof next.value === 'object' && next.value !== null) || typeof next.value === 'function';
          const changed = forceWrite || !initialized || !Object.is(next.value, written) || (mutable && next.version !== version);

          if (changed) {
            slot.writing++;

            try {
              withNativeMutation(() => write(next.value));
            } finally {
              slot.writing--;
            }
          }

          written = next.value;
          version = next.version;
          initialized = true;

          if (!active || node?.destroyed) {
            break;
          }
        } while (dirty || forced);

        cancel();
      } catch (error) {
        dirty = true;
        forced ||= forceWrite;

        if (node !== null && active) {
          queueNodeDemand(node, DemandPhase.Binding, sync);
        }

        throw error;
      } finally {
        syncing = false;
      }
    };

    const invalidate = (): void => {
      if (!active || node?.destroyed) {
        return;
      }

      dirty = true;

      if (slot.binding === binding) {
        slot.invalidate();
      }

      if (node !== null) {
        queueNodeDemand(node, DemandPhase.Binding, sync);
      } else {
        sync();
      }
    };

    const dispose = (): void =>
      batchUpdates(() => {
        if (!active) {
          return;
        }

        active = false;
        cancel();

        try {
          unsubscribe();
        } finally {
          if (node !== null) {
            removeNodeTeardown(node, dispose);
          }

          if (slot.binding === binding) {
            slot.binding = null;
            slot.ownershipChanged();
            slot.releaseReadSync();
          }
        }
      });

    const binding: Binding = {
      source: sourceOf(source),
      sync,
      reapply(): void {
        if (!active || node?.destroyed) {
          return;
        }

        batchUpdates(() => {
          forced = true;
          dirty = true;
          slot.changed();
          sync();
        });
      },
      dispose,
      acknowledge(): void {
        if (!active || syncing) {
          return;
        }

        const next = sample();
        written = next.value;
        version = next.version;
        initialized = true;
        dirty = false;
        forced = false;
        cancel();
      },
    };

    try {
      // Subscribe before sampling or invoking a user constructor/setter.
      unsubscribe = node === null ? source.subscribe(invalidate) : observeSource(source, invalidate);
      const next = sample();

      // Validate and apply the candidate before surrendering existing ownership.
      // A rejecting native setter must leave the previous source live.
      const previous = slot.binding;
      const generation = slot.generation;

      if (
        applied !== undefined &&
        Object.is(next.value, applied.value) &&
        (!Number.isNaN(next.version) ? next.version === applied.version : typeof next.value !== 'object')
      ) {
        written = next.value;
        version = next.version;
        dirty = false;
        cancel();
      } else {
        sync();
      }

      if (slot.generation !== generation || node?.destroyed) {
        dispose();

        return dispose;
      }

      previous?.dispose();
      slot.binding = binding;
      slot.ownershipChanged();

      if (node !== null) {
        installReadSync(node, key, slot);
        addNodeTeardown(node, dispose);
      }
    } catch (error) {
      dispose();

      throw error;
    }

    return dispose;
  });
