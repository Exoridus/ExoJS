import type { CompressedTextureFormat } from '#rendering/texture/CompressedTextureFormat';

import type { AssetReload } from './AssetReload';
import type { AssetLocator, ResourceKey, SourceKey } from './canonicalKey';
import type { LoaderScope } from './LoaderScope';

/**
 * The seam through which a factory acquires the assets its resource depends on.
 *
 * Everything loaded through it is owned by the resource being built and is
 * released with it, unless another owner holds it independently - so a font's
 * page textures survive exactly as long as the font, however many consumers the
 * deduplicated font itself has.
 *
 * It is deliberately narrower than the scope backing it: a factory may acquire
 * dependencies, but not release them, tear the scope down, open a child scope,
 * or unpack a container into it. Those decisions belong to whoever owns the
 * resource.
 * @advanced
 */
export type AssetDependencyScope = Pick<LoaderScope, 'get' | 'load'>;

/**
 * What a factory is told about the one resource it is building.
 *
 * There is deliberately no network, cache store or cache policy here. A factory
 * receives acquired source data and may acquire other assets through
 * {@link dependencies}. Acquisition and caching remain Loader decisions.
 * @advanced
 */
export interface AssetFactoryContext<Options = undefined> {
  /** Backend-supported compressed formats, most preferred first. Absent before device initialization. */
  readonly textureFormats?: readonly CompressedTextureFormat[];
  /** Checks the Loader's Basis KTX2 module worker. Unexpected startup failures reject. */
  readonly supportsBasisKtx2?: () => Promise<boolean>;
  /** The options this request carried, as declared by the asset type. */
  readonly options?: Options;
  /**
   * Cancellation signal of this load. It aborts once no claim scope needs the
   * result any more; `undefined` means the caller started the load without a
   * cancellation channel.
   */
  readonly signal?: AbortSignal | undefined;
  /**
   * The source as the request named it, before base-path resolution.
   *
   * A reference the asset itself carries - a font's page image, an atlas's
   * sheet - is relative to this, not to the resolved URL: resolving it here and
   * loading the result would apply the loader's base path to it a second time.
   * Empty for a descriptor whose source is not a string: such a source is the
   * factory's first argument, and there is no locator to resolve against.
   */
  readonly source: string;
  /** Actual stored format suffix, without a dot. The logical source remains unchanged by cooking. */
  readonly format?: string;
  /** The canonical locator the source data was acquired from. */
  readonly locator: AssetLocator;
  /** The identity of the resource being built. */
  readonly resourceKey: ResourceKey;
  /** The identity of the source data it is built from. */
  readonly sourceKey: SourceKey;
  /** Acquires assets this resource depends on, for as long as this resource lives. */
  readonly dependencies: AssetDependencyScope;
  /**
   * Claims this factory's resident result and its dependencies for a runtime
   * consumer. Call after publication with that exact result. The returned
   * release function is idempotent. Loader destruction ends all claims.
   * @throws If the result is no longer resident or has not been published.
   */
  readonly retain: (resource: object) => () => void;
}

/**
 * Builds one kind of runtime resource from normalized source data.
 *
 * A factory owns construction and teardown, and nothing else: it does not fetch,
 * does not decide what a stored representation looks like, and never sees a
 * cache. Acquisition is the loader's, representation is the
 * {@link AssetSourceCodec}'s, and caching is a policy neither of them knows
 * about.
 *
 * One instance exists per {@link Loader}, created by
 * {@link AssetType.createFactory}, so loader-local state - a worker, a compiled
 * module, a parsed lookup shared by every resource of this type - belongs on the
 * instance and is torn down with the loader that owns it.
 * @advanced
 */
export interface AssetFactory<Source, Resource, Options = undefined> {
  /**
   * Opt in to explicit reload. 'value' replaces dependency-free, nondisposable
   * snapshots and updates their AssetRefs; raw values remain snapshots.
   * An adapter updates stable resource objects transactionally. Omit for
   * resources whose live replacement requires consumer reconstruction.
   */
  readonly reload?: 'value' | AssetReload<Resource>;
  /** Builds the runtime resource. Failures here are construction failures, not source failures. */
  create(source: Source, context: AssetFactoryContext<Options>): Promise<Resource>;
  /**
   * Releases ONE resource this factory produced, when the loader evicts it at
   * refcount 0. The factory stays alive and keeps serving every other resource
   * it created.
   *
   * Implement it only when a resource owns something the garbage collector
   * cannot reclaim on its own - a media element, a `FontFace` registered on
   * `document.fonts`, a GPU buffer, a worker. A decoded `AudioBuffer`, a parsed
   * object or a compiled `WebAssembly.Module` needs nothing.
   *
   * For a locator-backed asset with a seamless leaf, eviction passes the handle
   * consumers hold while it still carries its payload. Its load state is already
   * re-armed, so a synchronous claim observes a fresh load cycle; the leaf's
   * `evict` runs right after and preserves that cycle's pending promise.
   * The handle outlives the eviction and is filled again by the next
   * claim, so free only what it holds - never destroy the handle itself. A direct
   * request passes the original factory result and has no handle to refill. A
   * result that never reached a consumer (its load was cancelled or unloaded
   * while in flight) is passed here as well, so the same code has to be safe
   * for both.
   *
   * Must be synchronous, and must tolerate a resource that was already released.
   * A disposer that throws during an eviction is logged, and the eviction
   * completes regardless.
   */
  dispose?(resource: Resource): void;
  /**
   * Releases what the factory itself owns, once, when its loader is destroyed.
   * Use {@link dispose} for a single evicted resource.
   */
  destroy?(): void;
}
