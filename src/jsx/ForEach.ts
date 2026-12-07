import { bindWith, prepareBindingSource, syncProperty } from '#core/bindProperty';
import { assertDefined } from '#core/dev';
import { addNodeTeardown } from '#core/nodeTeardown';
import { isObservable, Observable, type ReadonlyObservable } from '#core/Observable';
import { untrack } from '#core/reactivity';
import { requireSynchronousHook } from '#core/syncHooks';
import { NodeRange } from '#rendering/NodeRange';
import type { RenderNode } from '#rendering/RenderNode';

import { jsxTransaction } from './jsx';
import { createRangeContent, type RangeContent } from './rangeFactory';
import type { JsxChildren } from './types';

/** Options for a native keyed range. */
export interface ForEachOptions<T, K extends PropertyKey = PropertyKey> {
  /** A snapshot, reader, or observable containing an array. Replace ordinary arrays to notify. */
  readonly items: readonly T[] | (() => readonly T[]) | ReadonlyObservable<readonly T[]>;
  /** Stable unique string, finite number, or symbol identity for each item. */
  readonly keyBy: (item: T) => K;
  /** Called only for a new key. Both readers keep their identity across updates. */
  readonly render: (item: () => T, index: () => number) => JsxChildren;
}

interface Row<T> {
  readonly item: Observable<T>;
  readonly index: Observable<number>;
  readonly content: RangeContent;
  readonly retire: () => void;
}

const releaseRow = <T>(row: Row<T>): void => {
  try {
    row.retire();
  } finally {
    row.content.release();
  }
};

/**
 * A transparent native range retaining rows by `keyBy`. A new item with an
 * existing key updates that row's item reader; reordering updates its index
 * reader and moves the existing nodes. Reconciliation is local O(n).
 *
 * JSX-created row resources are destroyed on removal. Borrowed detached
 * caller nodes are detached and remain alive. Move or remove the range itself
 * instead of individual rows. Active readers demand the current list; retired
 * readers keep their last values without demanding the range.
 * Factories run synchronously outside tracking.
 */
export class ForEach<T, K extends PropertyKey = PropertyKey> extends NodeRange {
  private readonly _keyBy: (item: T) => K;
  private readonly _factory: (item: () => T, index: () => number) => JsxChildren;
  private _entries = new Map<K, Row<T>>();
  private _reconciling = false;

  public constructor(options: ForEachOptions<T, K>) {
    super();

    this._keyBy = options.keyBy;
    this._factory = options.render;
    addNodeTeardown(this, () => {
      Observable.batch(() => {
        let failure: { readonly error: unknown } | null = null;

        for (const row of this._entries.values()) {
          try {
            releaseRow(row);
          } catch (error) {
            failure ??= { error };
          }
        }

        this._entries.clear();

        if (failure !== null) {
          throw failure.error;
        }
      });
    });

    try {
      if (isObservable(options.items) || typeof options.items === 'function') {
        bindWith(this, prepareBindingSource(options.items), value => this._reconcile(value), undefined, 'items');
      } else {
        this._reconcile(options.items);
      }
    } catch (error) {
      this.destroy();

      throw error;
    }
  }

  private _reconcile(value: unknown): void {
    if (!Array.isArray(value)) {
      throw new TypeError('ForEach.items must produce an array.');
    }

    if (this.destroyed) {
      return;
    }

    if (this._reconciling) {
      throw new RangeError('ForEach cannot reconcile reentrantly.');
    }

    this._reconciling = true;

    try {
      Observable.batch(() => this._publish([...(value as T[])]));
    } finally {
      this._reconciling = false;
    }
  }

  private _createRow(item: T, index: number, staged: Set<RenderNode>): Row<T> {
    const itemValue = new Observable<T>(item);
    const indexValue = new Observable(index);
    const lifetime = new Observable(true);
    // eslint-disable-next-line unicorn/no-this-assignment, @typescript-eslint/no-this-alias -- Retired reader closures must release their captured owner.
    let owner: ForEach<T, K> | null = this;
    const factory = this._factory;

    const retire = (): void => {
      if (owner === null) {
        return;
      }

      owner = null;

      try {
        // This is the first dependency of either reader. Its revision change
        // must supersede a former list that may now throw during validation.
        lifetime._setNative(false);
      } finally {
        lifetime.destroy();
        itemValue.destroy();
        indexValue.destroy();
      }
    };

    try {
      const content = createRangeContent(
        () =>
          factory(
            () => {
              if (lifetime.value && owner !== null) {
                syncProperty(owner, 'items');
              }

              return itemValue.value;
            },
            () => {
              if (lifetime.value && owner !== null) {
                syncProperty(owner, 'items');
              }

              return indexValue.value;
            },
          ),
        staged,
      );

      return { item: itemValue, index: indexValue, content, retire };
    } catch (error) {
      retire();

      throw error;
    }
  }

  private _publish(items: readonly T[]): void {
    const keys: K[] = [];
    const unique = new Set<K>();
    const keyBy = this._keyBy;

    for (const item of items) {
      const key = untrack(() => keyBy(item));

      requireSynchronousHook(key, 'ForEach.keyBy', 'Return a stable key synchronously.');

      if (
        (typeof key !== 'string' && typeof key !== 'number' && typeof key !== 'symbol') ||
        (typeof key === 'number' && !Number.isFinite(key))
      ) {
        throw new TypeError('ForEach.keyBy must return a string, finite number, or symbol.');
      }

      if (unique.has(key)) {
        throw new TypeError(`ForEach.keyBy returned a duplicate key: ${String(key)}.`);
      }

      unique.add(key);
      keys.push(key);
    }

    const candidates: Array<Row<T>> = [];
    const next = new Map<K, Row<T>>();
    const nodes: RenderNode[] = [];
    const staged = new Set<RenderNode>();

    for (const row of this._entries.values()) {
      for (const node of row.content.nodes) {
        staged.add(node);
      }
    }

    try {
      jsxTransaction(() => {
        for (let index = 0; index < items.length; index++) {
          const key = assertDefined(keys[index]);
          let row = this._entries.get(key);

          if (row === undefined) {
            row = this._createRow(items[index] as T, index, staged);
            candidates.push(row);
          }

          next.set(key, row);
          nodes.push(...row.content.nodes);
        }
      });

      if (this.destroyed) {
        for (const row of candidates) {
          releaseRow(row);
        }

        return;
      }

      this._setRangeChildren(nodes);
    } catch (error) {
      for (const row of candidates) {
        releaseRow(row);
      }

      throw error;
    }

    const previous = this._entries;

    this._entries = next;

    Observable.batch(() => {
      for (let index = 0; index < keys.length; index++) {
        // Keys and items were validated together; every key has a staged row.
        const key = assertDefined(keys[index]);
        const row = assertDefined(next.get(key));
        const item = items[index] as T;

        if (
          previous.has(key) &&
          Object.is(row.item.value, item) &&
          ((typeof item === 'object' && item !== null) || typeof item === 'function')
        ) {
          // A list's explicit mutation signal also covers in-place changes to an item.
          row.item._setNative(item, true);
        } else {
          row.item._setNative(item);
        }

        row.index._setNative(index);
      }

      for (const [key, row] of previous) {
        if (!next.has(key)) {
          releaseRow(row);
        }
      }
    });
  }
}
