/**
 * An insertion-ordered set of asset handles held **weakly** (via {@link WeakRef}).
 *
 * The {@link Loader} tracks the live consumer handles for one asset key - the
 * representative plus every co-handle adopted for the same source - so that a
 * refcount-0 eviction can re-arm them all and a later claim heals them in place.
 * Holding them strongly would keep evicted `Texture` /
 * `Sound` objects alive for the loader's lifetime, so a streaming open world
 * that claims/releases thousands of sources would grow the deferred bookkeeping
 * unbounded. Storing them weakly lets the GC reclaim a handle once
 * the game drops its last reference; a companion `FinalizationRegistry` in the
 * loader then prunes the emptied entry.
 *
 * Iteration and {@link first} transparently skip handles the GC has already
 * reclaimed; {@link prune} compacts the dead slots out.
 * @internal
 */
export class WeakHandleSet<T extends object = object> {
  private readonly _refs: Array<WeakRef<T>> = [];

  public constructor(handle?: T) {
    if (handle !== undefined) {
      this._refs.push(new WeakRef(handle));
    }
  }

  /** Add `handle`, returning whether the set gained a live member. */
  public add(handle: T): boolean {
    if (this.has(handle)) {
      return false;
    }

    this._refs.push(new WeakRef(handle));

    return true;
  }

  /** True if `handle` is currently a live member. */
  public has(handle: T): boolean {
    for (const ref of this._refs) {
      if (ref.deref() === handle) {
        return true;
      }
    }

    return false;
  }

  public delete(handle: T): void {
    const index = this._refs.findIndex(ref => ref.deref() === handle);

    if (index !== -1) {
      this._refs.splice(index, 1);
    }
  }

  /** The first still-live handle in insertion order, or `undefined` if none remain. */
  public first(): T | undefined {
    for (const ref of this._refs) {
      const handle = ref.deref();

      if (handle !== undefined) {
        return handle;
      }
    }

    return undefined;
  }

  /** Iterate the still-live handles in insertion order (dead slots are skipped). */
  public *[Symbol.iterator](): IterableIterator<T> {
    for (const ref of this._refs) {
      const handle = ref.deref();

      if (handle !== undefined) {
        yield handle;
      }
    }
  }

  /**
   * Drop the slots whose handle the GC has reclaimed. Returns `true` if at least
   * one live handle remains, `false` if the set is now empty.
   */
  public prune(): boolean {
    let write = 0;
    let alive = false;

    for (let read = 0; read < this._refs.length; read++) {
      const ref = this._refs[read];

      if (ref?.deref() !== undefined) {
        this._refs[write++] = ref;
        alive = true;
      }
    }

    this._refs.length = write;

    return alive;
  }

  /** Number of still-live handles. */
  public get size(): number {
    let size = 0;

    for (const ref of this._refs) {
      if (ref.deref() !== undefined) {
        size++;
      }
    }

    return size;
  }

  /** True when no live handle remains. */
  public get isEmpty(): boolean {
    return this.first() === undefined;
  }
}

/**
 * A finalization registry that drops an entry from `entries` once the GC has
 * reclaimed the last live handle of its weak set. Register each handle with
 * its entry key.
 * @internal
 */
export const pruneEmptiedHandleSets = <K, E>(entries: Map<K, E>, handlesOf: (entry: E) => WeakHandleSet): FinalizationRegistry<K> =>
  new FinalizationRegistry<K>((key: K): void => {
    const entry = entries.get(key);

    if (entry !== undefined && !handlesOf(entry).prune()) {
      entries.delete(key);
    }
  });
