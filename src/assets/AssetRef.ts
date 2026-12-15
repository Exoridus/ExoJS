import { LoadState, type LoadStateValue } from '#core/LoadState';
import { Signal } from '#core/Signal';

import { reportAssetObserverFailure } from './assetDiagnostics';
import { _stampMeta } from './assetMeta';
import { _instantiateAssetType, _isAssetTypeClass, type AnyAssetType, AssetType } from './AssetType';
import { parseAssetValue } from './parseAssetValue';

type TypedAssetType<T> = AnyAssetType & { readonly _resourceSink?: (resource: T) => void };

/**
 * What a path-backed {@link AssetRef} names: an {@link AssetType} producing
 * `T` or a supertype of it, such an {@link AssetType} class constructible
 * without arguments, or a class declaring such a type as its static
 * `assetType`.
 */
export type AssetRefType<T> =
  | TypedAssetType<T>
  | (new () => TypedAssetType<T>)
  | ((abstract new (...args: never[]) => unknown) & { readonly assetType: TypedAssetType<T> });

const ownStaticAssetType = (owner: { readonly assetType: AnyAssetType }): AnyAssetType => {
  const declared = Object.hasOwn(owner, 'assetType') ? owner.assetType : undefined;

  if (!(declared instanceof AssetType)) {
    throw new TypeError(
      `${(owner as { readonly name?: string }).name ?? 'This class'} declares no asset type of its own; name its AssetType instance instead.`,
    );
  }

  return declared;
};

/**
 * Deferred handle for value assets (parsed JSON, text, CSV rows, ...), returned
 * by `loader.get({ type: 'json', source: src })` / a bare value path and friends. Values cannot heal in place the way
 * resource handles do, so the REF is the stable identity: {@link value} throws
 * until `'ready'`, {@link loaded} resolves with the value itself, and a failed
 * ref retries (healing in place) on the next `get`.
 */
export class AssetRef<T> {
  /** @internal - load lifecycle, driven by the Loader. */
  public readonly _loadState = new LoadState<T>();
  private _value: T | undefined;
  private _hasValue = false;
  private _parse: ((raw: unknown) => T) | undefined;
  private _changed?: Signal<[value: T, previous: T | undefined]>;
  private _pendingRefs: Set<object> | undefined;

  /**
   * Without arguments, a ref a loader creates and fills. With a type and a
   * source, an idle path-backed ref: loading it through any application loads
   * `source` as that type, installing the type there on first use if the
   * application never listed it. The ref binds to the first loader that claims
   * it.
   *
   * The type may also be named by a class that declares it as its static
   * `assetType`, such as `new AssetRef(AsepriteSheet, 'hero.aseprite.json')`:
   * the reference form for a resource that has no valid unloaded state.
   *
   * `T` may narrow the type's resource to a schema-typed subtype, such as
   * `AssetRef<TileMap<WorldSchema>>` for a type producing `TileMap`; the
   * schema describes the authored file and changes nothing at runtime.
   *
   * @example
   * ```ts
   * const world = new AssetRef(TiledTileMapAssetType, 'maps/world.tmj');
   * const map = await scene.assets.load(world);
   * ```
   */
  public constructor(type?: AssetRefType<T>, source?: string, options?: object) {
    if (type === undefined || source === undefined) {
      this._loadState.begin();

      return;
    }

    const resource = typeof type === 'function' && !_isAssetTypeClass(type) ? type : undefined;

    if (_isAssetTypeClass(type)) {
      type = _instantiateAssetType(type);
    } else if (!(type instanceof AssetType)) {
      type = ownStaticAssetType(type);
    }

    this._loadState.markIdle();
    _stampMeta(this, {
      kind: type.id,
      src: source,
      type,
      ...(options !== undefined && { opts: options }),
      ...(resource !== undefined && resource === type._token && { byClass: true }),
    });
  }

  /** Load lifecycle of this ref: `'idle' | 'loading' | 'ready' | 'failed'`. */
  public get loadState(): LoadStateValue {
    return this._loadState.value;
  }

  /** Load lifecycle: `'idle' | 'loading' | 'ready' | 'failed'`. */
  public get state(): LoadStateValue {
    return this._loadState.value;
  }

  /** `true` exactly when {@link state} is `'ready'`. */
  public get ready(): boolean {
    return this._loadState.value === 'ready';
  }

  /** The error the last load failed with, or `null` outside `'failed'`. */
  public get error(): Error | null {
    return this._loadState.error;
  }

  /**
   * Promise settling with the parsed value. Re-materialized when a failed
   * load is retried - read it fresh from this getter across load cycles.
   */
  public get loaded(): Promise<T> {
    // The owner argument is only used to materialize an already-'ready'
    // promise, in which case _value is guaranteed to be set.
    const promise = this._loadState.loaded(this._value as T);
    this._pendingRefs?.add(this);

    return promise;
  }

  /** @internal - a native await can outlive the ref and the promise returned by its getter. */
  public _retainPendingLoad(refs: Set<object>): void {
    if (this.state === 'loading' || this.state === 'idle') {
      this._pendingRefs = refs;

      if (this._loadState.hasPendingPromise) {
        refs.add(this);
      }
    }
  }

  /** Observe accepted explicit reloads. A failed candidate leaves this ref unchanged. */
  public get onChanged(): Signal<[value: T, previous: T | undefined]> {
    return (this._changed ??= new Signal());
  }

  /** Validate without publishing so sibling refs can be checked atomically. @internal */
  public _prepareReload(raw: unknown): T {
    return parseAssetValue(raw, this._parse) as T;
  }

  /** Publish a prevalidated value without running application callbacks. @internal */
  public _commitReload(value: T): T | undefined {
    const previous = this._value;
    this._value = value;
    this._hasValue = true;
    this._loadState.begin();
    this._loadState.settle(value);
    this._releasePendingLoad();

    return previous;
  }

  /** Notify only after every ref and the resident resource have been published. @internal */
  public _notifyReload(previous: T | undefined): void {
    this._changed?.dispatchIsolated(reportAssetObserverFailure, this._value as T, previous);
  }

  /** The parsed value. Throws until `'ready'` - also while `'idle'` (a catalog leaf not yet adopted), `'loading'` or `'failed'`; check {@link loadState}. */
  public get value(): T {
    if (!this._hasValue || this._loadState.value !== 'ready') {
      throw new Error(`AssetRef.value accessed while '${this._loadState.value}'. Await 'loaded' or check 'loadState'.`);
    }

    return this._value as T;
  }

  /** @internal - set the SYNCHRONOUS post-load transform (a config's `parse`) applied to the raw value in {@link _fill}. */
  public _setParse(parse: (raw: unknown) => T): void {
    this._parse = parse;
  }

  /**
   * @internal - fill with the raw loaded value, applying `parse` if one was set.
   * A throwing `parse` fails ONLY this ref (it does not propagate), so a sibling
   * ref sharing the same raw source but a different `parse` is unaffected.
   */
  public _fill(raw: unknown): void {
    let value: T;

    try {
      value = parseAssetValue(raw, this._parse) as T;
    } catch (error) {
      this._fail(error instanceof Error ? error : new Error(String(error)));

      return;
    }

    this._value = value;
    this._hasValue = true;
    this._loadState.settle(value);
    this._releasePendingLoad();
  }

  /** @internal */
  public _fail(error: Error): void {
    this._loadState.fail(error);
    this._releasePendingLoad();
  }

  private _releasePendingLoad(): void {
    this._pendingRefs?.delete(this);
    this._pendingRefs = undefined;
  }

  /** @internal - re-arm for a retry. */
  public _begin(): void {
    this._value = undefined;
    this._hasValue = false;
    this._loadState.begin();
  }
}
