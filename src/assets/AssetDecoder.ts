import type { AssetCache } from '#assets/cache/AssetCache';
import { AssetCacheError } from '#assets/cache/AssetCacheError';
import { AssetCacheMissError } from '#assets/cache/AssetCacheMissError';
import type { CacheLayout } from '#assets/cache/CacheLayout';
import { SingleEntryLayout } from '#assets/cache/SingleEntryLayout';
import type { Connectivity, NetworkSnapshot } from '#core/Connectivity';
import { unrestrictedNetwork } from '#core/Connectivity';
import { logger } from '#core/Logger';

import type { AssetConstructor } from './AssetConstructor';
import { AssetDecodeError } from './AssetDecodeError';
import type { AssetFactoryContext } from './AssetFactory';
import { AssetNetworkError } from './AssetNetworkError';
import type { AssetSourceCodec, SourceCodecContext } from './AssetSourceCodec';
import type { AnyAssetType, AssetRequest } from './AssetType';
import type { AssetTypeRegistry } from './AssetTypeRegistry';
import { type CanonicalAsset, canonicalizeSource, resolveAssetUrl, type SourceKey } from './canonicalKey';
import { TextureFactory } from './factories/TextureFactory';
import { fetchAsset } from './fetchAsset';
import type { Loader } from './Loader';
import type { LoaderScope } from './LoaderScope';
import { isAbortError } from './SharedAbort';
import { TextureAssetType } from './types/image';

const packedNetwork: NetworkSnapshot = Object.freeze({ allowsNetwork: false, state: 'unknown', mode: 'offline' });

interface PendingDownload {
  readonly resource: AssetConstructor;
  readonly controller: AbortController;
  readonly response: Promise<Response>;
  readers: number;
  remaining: number;
}

/**
 * Sink a decoded resource is handed to, returning the value callers should see for it.
 * @internal
 */
export type ResourceStore = (asset: CanonicalAsset, resource: unknown) => unknown;

/** A fully constructed replacement whose source has not yet been persisted. @internal */
export interface AssetCandidate {
  readonly resource: unknown;
  /** The successfully acquired replacement provider, retained for later reloads. */
  readonly asset?: CanonicalAsset;
  readonly persistSource?: () => Promise<void>;
  readonly discardSource?: () => void;
}

/** Construction options for {@link AssetDecoder}. Values are already resolved by `Loader` - see `Loader`'s constructor. */
export interface AssetDecoderOptions {
  basePath: string;
  fetchOptions: RequestInit;
  /** The application's caching configuration, or `null` when nothing is cached. */
  cache: AssetCache | null;
  /**
   * Whether tearing this decoder down also tears the cache down. True only for
   * a cache the loader built for itself out of the stores it was given.
   */
  ownsCache: boolean;
  /**
   * The application's connectivity, or `null` when nothing configured one - in
   * which case every acquisition runs unrestricted.
   */
  connectivity: Connectivity | null;
}

/** The cache namespace asset containers are acquired under. */
const CONTAINER_NAMESPACE = 'exoa';

/** A container is acquired whole, so one record holds it. */
const containerLayout = SingleEntryLayout.version<ArrayBuffer>(2);

interface ComposedSignal {
  readonly signal: AbortSignal;
  readonly release?: (() => void) | undefined;
}

interface AcquisitionRequest {
  readonly init: RequestInit;
  readonly release?: (() => void) | undefined;
}

/** A signal that aborts as soon as either input does, with that input's reason. */
const anySignal = (first: AbortSignal, second: AbortSignal): ComposedSignal => {
  if (typeof AbortSignal.any === 'function') {
    return { signal: AbortSignal.any([first, second]) };
  }

  if (first.aborted || second.aborted) {
    return { signal: first.aborted ? first : second };
  }

  const controller = new AbortController();
  let released = false;

  const release = (): void => {
    if (released) {
      return;
    }

    released = true;
    first.removeEventListener('abort', abortFirst);
    second.removeEventListener('abort', abortSecond);
  };

  const abortFirst = (): void => {
    release();
    controller.abort(first.reason);
  };

  const abortSecond = (): void => {
    release();
    controller.abort(second.reason);
  };

  first.addEventListener('abort', abortFirst, { once: true });
  second.addEventListener('abort', abortSecond, { once: true });

  return { signal: controller.signal, release };
};

/** The shape an identity hook sees. Options are omitted entirely when the request carried none. */
const toRequest = (source: string, options: unknown): AssetRequest<unknown> =>
  options === undefined || options === null ? { source } : { source, options };

const codecContext = (asset: CanonicalAsset, type: AnyAssetType, signal?: AbortSignal, options = asset.options): SourceCodecContext => {
  const maxBytes = type.sourceByteLimit?.(toRequest(asset.source, options));

  return {
    locator: asset.locator,
    signal,
    ...(asset.format !== undefined && { format: asset.format }),
    ...(maxBytes === undefined ? {} : { maxBytes }),
  };
};

/**
 * Turns a canonical request into a built resource: URL resolution, acquisition
 * through the application's cache configuration, the type's codec, and its
 * factory - over the network or from container bytes.
 *
 * Deliberately does not know about claims, deferred handles, or the
 * resident-resource map: every method that resolves a resource hands it to the
 * `storeResource` callback its owner bound instead of storing it directly, so
 * this class stays "identity in, resource out."
 */
export class AssetDecoder {
  private readonly _loader: Loader;
  private readonly _downloads = new Map<SourceKey, PendingDownload>();
  private readonly _typeRegistry: AssetTypeRegistry;
  private readonly _cache: AssetCache | null;
  private readonly _ownsCache: boolean;
  private readonly _connectivity: Connectivity | null;
  private _basePath: string;
  private _fetchOptions: RequestInit;

  /**
   * Where decoded resources go. Bound by {@link _bindResourceStore} after the
   * owner has built the residency this forwards to, so it is deliberately not
   * a constructor parameter - see that method for why.
   */
  private _storeResource: ResourceStore = () => {
    throw new Error('AssetDecoder decoded a resource before its owner bound a resource store. Call _bindResourceStore() first.');
  };

  /**
   * Per-acquisition diagnostic sink handed to the cache. One stable closure
   * per decoder - a cache or policy shared between loaders reports each failure
   * only to the loader whose request caused it, and holds no reference to any
   * loader between calls.
   */
  private readonly _reportCacheError = (error: AssetCacheError): void => {
    // A throwing listener must not unwind the cache path it observes, which
    // would skip the remaining stores and the fallback read.
    this._loader.onCacheError.dispatchIsolated(listenerError => {
      logger.error('Loader.onCacheError listener failed.', {
        source: 'Loader',
        ...(listenerError instanceof Error && { error: listenerError }),
      });
    }, error);
  };

  public constructor(loader: Loader, typeRegistry: AssetTypeRegistry, options: AssetDecoderOptions) {
    this._loader = loader;
    this._typeRegistry = typeRegistry;
    this._cache = options.cache;
    this._ownsCache = options.ownsCache;
    this._connectivity = options.connectivity;
    this._basePath = options.basePath;
    this._fetchOptions = options.fetchOptions;
  }

  /**
   * Bind the sink decoded resources are handed to.
   *
   * Separate from construction because the two collaborators are mutually
   * dependent: the residency needs a decoder to dispatch fetches, and the
   * decoder needs the residency to store what it decodes. Passing the sink as a
   * constructor argument forced it to close over a field that was still
   * unassigned, which held only because nothing invoked it synchronously - a
   * guarantee no type could express and only a comment recorded. Binding it
   * afterwards makes the order structural, and the throwing default above turns
   * any future too-early call into an immediate, named failure.
   * @internal
   */
  public _bindResourceStore(storeResource: ResourceStore): void {
    this._storeResource = storeResource;
  }

  /** Base path prepended to relative asset URLs at fetch time. @see Loader.basePath for the full contract. */
  public get basePath(): string {
    return this._basePath;
  }

  public set basePath(value: string) {
    this._basePath = value;
  }

  /** Default `RequestInit` options merged into every `fetch` call. */
  public get fetchOptions(): RequestInit {
    return this._fetchOptions;
  }

  public set fetchOptions(value: RequestInit) {
    this._fetchOptions = value;
  }

  /**
   * The URL a source is fetched from. Shares its resolution with the canonical
   * locator, so what is fetched and what a load is keyed by can never diverge.
   */
  private _resolveUrl(path: string): string {
    return resolveAssetUrl(this._basePath, path);
  }

  /**
   * Acquire the representation of `source` through the application's cache
   * configuration, or straight from the network when there is none.
   *
   * `read` turns the raw response into the representation worth keeping. It
   * runs only on the network leg: a cache hit hands back what was persisted,
   * without a `Response` ever existing.
   *
   * `namespace` and `layout` decide where the representation is persisted;
   * `sourceKey` decides what identifies it. Keying by the source identity
   * rather than by the URL is what keeps two source variants negotiated on one
   * URL from overwriting each other.
   * @internal
   */
  public _acquire<T>(
    source: string,
    namespace: string,
    layout: CacheLayout<T>,
    sourceKey: SourceKey,
    read: (response: Response) => Promise<T>,
    signal?: AbortSignal,
    locator?: string,
    resource?: AssetConstructor,
  ): Promise<T> {
    const url = locator === undefined ? this._resolveUrl(source) : locator.slice(4);
    const fetchOptions = this._fetchOptions;

    const fetchRepresentation = async (): Promise<T> => {
      // Only default GETs are interchangeable. Custom headers or credentials may vary even at one locator.
      if (
        resource !== undefined &&
        this._typeRegistry.canShareDownload(resource) &&
        Object.getPrototypeOf(fetchOptions) === Object.prototype &&
        Reflect.ownKeys(fetchOptions).length === 0
      ) {
        return this._download(resource, sourceKey, url, read, signal);
      }

      const request = this._requestOptions(fetchOptions, signal);

      try {
        return await read(await fetchAsset(url, request.init));
      } finally {
        request.release?.();
      }
    };

    if (this._cache === null) {
      return fetchRepresentation();
    }

    return this._cache.resolve<T>({
      namespace,
      sourceKey,
      layout,
      network: this._network(),
      signal,
      fetch: fetchRepresentation,
      report: this._reportCacheError,
    });
  }

  /** Share the transport only. Each codec consumes its own body and keeps its own cache namespace. */
  private async _download<T>(
    resource: AssetConstructor,
    key: SourceKey,
    url: string,
    read: (response: Response) => Promise<T>,
    signal?: AbortSignal,
  ): Promise<T> {
    signal?.throwIfAborted();
    let pending = this._downloads.get(key);

    if (pending !== undefined && pending.resource !== resource) {
      return read(await fetchAsset(url, signal === undefined ? {} : { signal }));
    }

    if (pending === undefined) {
      const controller = new AbortController();
      const response = fetchAsset(url, { signal: controller.signal }).finally(() => {
        // After headers arrive a reader can lock the body. Late joiners need their own request.
        if (this._downloads.get(key)?.controller === controller) {
          this._downloads.delete(key);
        }
      });
      pending = { resource, controller, response, readers: 0, remaining: 0 };
      this._downloads.set(key, pending);
    }

    const download = pending;
    download.readers++;
    download.remaining++;
    let waiting = true;
    let rejectCancelled!: (reason: unknown) => void;
    const cancelled = new Promise<never>((_, reject) => {
      rejectCancelled = reject;
    });

    const cancel = (): void => {
      rejectCancelled(signal?.reason);

      if (waiting) {
        download.remaining--;
      }

      if (--download.readers === 0) {
        if (this._downloads.get(key) === download) {
          this._downloads.delete(key);
        }

        download.controller.abort();
      }
    };

    signal?.addEventListener('abort', cancel, { once: true });

    try {
      const response = await Promise.race([download.response, cancelled]);
      signal?.throwIfAborted();
      waiting = false;

      return await Promise.race([read(--download.remaining === 0 ? response : response.clone()), cancelled]);
    } finally {
      signal?.removeEventListener('abort', cancel);

      if (signal?.aborted !== true) {
        download.readers--;
      }
    }
  }

  /**
   * The `RequestInit` one acquisition runs under.
   *
   * An application-wide `fetchOptions.signal` and this load's own cancellation
   * are composed rather than one replacing the other: the application's signal
   * is the only cancellation an application-level abort has, and the load's is
   * what a release or a scope teardown fires. Without a load signal the very
   * `fetchOptions` object is handed on unchanged. Release fallback listeners
   * after reading the response body; releasing never aborts either input signal.
   */
  private _requestOptions(fetchOptions: RequestInit, signal?: AbortSignal): AcquisitionRequest {
    const configured = fetchOptions.signal;

    if (signal === undefined) {
      return { init: fetchOptions };
    }

    if (configured === undefined || configured === null) {
      return { init: { ...fetchOptions, signal } };
    }

    const composed = anySignal(configured, signal);

    return { init: { ...fetchOptions, signal: composed.signal }, release: composed.release };
  }

  /**
   * The connectivity facts this moment would run under.
   *
   * Read once per acquisition and passed on as a value, so nothing downstream
   * can observe a change that happened after the decision it was asked to make.
   * @internal
   */
  public _network(): NetworkSnapshot {
    return this._connectivity?.snapshot() ?? unrestrictedNetwork;
  }

  /**
   * Acquires the bytes of an asset container.
   *
   * A container is not an asset of any type - it is a transport that yields
   * several - so it caches under its own namespace rather than borrowing one
   * from whatever happens to be inside it.
   *
   * `verify` runs on the network leg, before the bytes reach the cache: what it
   * rejects is never persisted, so a later load cannot be served the same bad
   * bytes from a store. A cache hit skips it, having passed it when it was
   * written.
   * @internal
   */
  public _acquireContainer(url: string, verify?: (bytes: ArrayBuffer) => Promise<void>): Promise<ArrayBuffer> {
    return this._acquire(url, CONTAINER_NAMESPACE, containerLayout, canonicalizeSource(this._basePath, url), async response => {
      const bytes = await response.arrayBuffer();

      await verify?.(bytes);

      return bytes;
    });
  }

  /**
   * The absolute URL and request options a container read runs under.
   *
   * The block-wise container path does its own fetching - that is the point of
   * it - but must still resolve the source against the loader's base path and
   * carry the application's `fetchOptions`, exactly as every other acquisition
   * does. A caller supplying a signal releases its request after the body is read.
   * @internal
   */
  public _containerRequest(url: string, signal?: AbortSignal): AcquisitionRequest & { url: string } {
    return { url: this._resolveUrl(url), ...this._requestOptions(this._fetchOptions, signal) };
  }

  /** The context a factory sees for one request. */
  private _factoryContext(asset: CanonicalAsset, scope: LoaderScope, options: unknown, signal?: AbortSignal): AssetFactoryContext<unknown> {
    const loader = this._loader;
    const { key } = asset;

    return {
      ...(options !== undefined && options !== null && { options }),
      signal,
      // A direct source has no locator for a factory to resolve references against.
      source: Object.hasOwn(asset, 'directSource') ? '' : asset.source,
      ...(asset.format !== undefined && { format: asset.format }),
      textureFormats: this._loader.variants.profile.textureFormats,
      supportsBasisKtx2: () => {
        const factory = this._typeRegistry._resolveReference(TextureAssetType)?.factory;

        return factory instanceof TextureFactory ? factory._supportsBasisKtx2(signal) : Promise.resolve(false);
      },
      locator: asset.locator,
      resourceKey: asset.key,
      sourceKey: asset.sourceKey,
      // A `LoaderScope` is structurally wider than the dependency seam; the
      // narrowing is what keeps release and teardown of the parent's scope out
      // of a factory's reach.
      dependencies: scope,
      retain: resource => loader._retainResource(key, resource),
    };
  }

  /**
   * Acquires this request's representation, through the application's cache
   * configuration and the type's own codec.
   *
   * What the codec reads off the response is what a cache gets to keep, so it is
   * acquired in that form rather than decoded first and handed over afterwards.
   * @internal
   */
  public _acquireStored(asset: CanonicalAsset, type: AnyAssetType, signal?: AbortSignal): Promise<unknown> {
    const codec = type.codec as AssetSourceCodec<unknown, unknown> | undefined;

    if (codec === undefined) {
      throw new Error(`Asset type "${type.id}" declares no source codec, so "${asset.source}" cannot be acquired.`);
    }

    const context = codecContext(asset, type, signal);

    if (asset.pack !== undefined) {
      const packKey = asset.packKey;

      if (codec.fromBytes === undefined || packKey === undefined) {
        throw new Error(`Asset type "${type.id}" cannot read packed content: its source codec does not accept bytes.`);
      }

      const readBytes = codec.fromBytes.bind(codec);

      return asset.pack.read(packKey, signal === undefined ? undefined : { signal }).then(bytes => {
        signal?.throwIfAborted();
        // Existing codecs accept ArrayBuffer. Retain the common owned-buffer
        // path, while a subview must not disclose neighboring packed assets.
        const buffer = bytes.byteOffset === 0 && bytes.byteLength === bytes.buffer.byteLength ? bytes.buffer : new Uint8Array(bytes).buffer;

        return readBytes(buffer, context);
      });
    }

    return this._acquire(
      asset.source,
      type.id,
      type.layout as CacheLayout<unknown>,
      asset.sourceKey,
      response => codec.fromResponse(response, context),
      signal,
      asset.locator,
      type._token,
    );
  }

  /** Acquires this request's representation and reads it back as the source its factory consumes. */
  private async _acquireSource(asset: CanonicalAsset, type: AnyAssetType, signal?: AbortSignal): Promise<unknown> {
    const stored = await this._acquireStored(asset, type, signal);
    const codec = type.codec as AssetSourceCodec<unknown, unknown>;

    return codec.decode(stored, codecContext(asset, type, signal));
  }

  /** A fresh acquisition preserves both logical keys and the previous validated cache records. */
  private async _refreshSource(
    asset: CanonicalAsset,
    type: AnyAssetType,
    signal?: AbortSignal,
  ): Promise<{ source: unknown; persistSource?: () => Promise<void>; discardSource?: () => void }> {
    const codec = type.codec as AssetSourceCodec<unknown, unknown> | undefined;

    if (codec === undefined) {
      throw new Error(`Asset type "${type.id}" declares no source codec, so "${asset.source}" cannot be reloaded.`);
    }

    if (asset.pack !== undefined) {
      // The pack validates and caches its immutable blocks. Refresh must never
      // consult an unrelated loose-file cache or fall back to its URL.
      return { source: await this._acquireSource(asset, type, signal) };
    }

    const network = this._network();
    const context = codecContext(asset, type, signal);

    const fetch = async (): Promise<unknown> => {
      if (!network.allowsNetwork) {
        throw new AssetCacheMissError(type.id, asset.sourceKey);
      }

      const request = this._requestOptions({ ...this._fetchOptions, cache: 'reload' }, signal);

      try {
        return await codec.fromResponse(await fetchAsset(asset.locator.slice(4), request.init), context);
      } finally {
        request.release?.();
      }
    };

    if (this._cache === null) {
      return { source: await codec.decode(await fetch(), context) };
    }

    const refreshed = await this._cache._refresh({
      namespace: type.id,
      sourceKey: asset.sourceKey,
      layout: type.layout as CacheLayout<unknown>,
      network,
      signal,
      fetch,
      report: this._reportCacheError,
    });

    try {
      return { source: await codec.decode(refreshed.value, context), persistSource: refreshed.persist, discardSource: refreshed.discard };
    } catch (error) {
      refreshed.discard();

      throw error;
    }
  }

  /**
   * Wraps a construction failure in the "which asset, from where" envelope
   * callers see.
   *
   * Failures that are already named are rethrown unwrapped, because the
   * envelope would cost more than it adds. A cancellation would lose the
   * `AbortError` name the residency dispatches on to tell a deliberate cancel
   * from a genuine failure. A cache miss, a store failure and a transport
   * failure carry the namespace, source or URL they concern and are the errors
   * an offline-capable caller dispatches on - `instanceof AssetCacheMissError`
   * is how "not cached" is told from "could not load", and wrapping it takes
   * that away.
   *
   * A decode failure is the one case that gains from the envelope and must
   * still survive as its own type, so it is rebuilt rather than replaced:
   * "these bytes are broken" is only actionable together with which asset they
   * belonged to.
   */
  private _describeFailure(asset: CanonicalAsset, error: unknown): unknown {
    if (
      isAbortError(error) ||
      error instanceof AssetCacheMissError ||
      error instanceof AssetCacheError ||
      error instanceof AssetNetworkError
    ) {
      return error;
    }

    const message = error instanceof Error ? error.message : String(error);
    const location = asset.locator.startsWith('url:') ? asset.locator.slice(4) : asset.source;
    const envelope = `Failed to load "${asset.source}" from "${location}": ${message}`;

    if (error instanceof AssetDecodeError) {
      return new AssetDecodeError({ message: envelope, assetType: error.assetType ?? undefined, cause: error });
    }

    return new Error(envelope, { cause: error });
  }

  /**
   * Builds one asset: acquire a representation, read it back as source, hand it
   * to the factory.
   *
   * A type that supplies its own source skips the first two steps - see
   * {@link AssetType.unacquiredSource} - and never touches the cache.
   *
   * `signal` cancels the dispatched work and reaches the network through the
   * acquisition.
   * @internal
   */
  public async _dispatchFetch(
    asset: CanonicalAsset,
    options: unknown,
    signal: AbortSignal | undefined,
    scope: LoaderScope,
  ): Promise<unknown> {
    const installed = this._typeRegistry.getInstalled(asset.type);
    const candidate = await this._createCandidate(asset, options, signal, scope);

    if (signal?.aborted === true) {
      try {
        installed?.factory.dispose?.(candidate.resource);
      } finally {
        signal.throwIfAborted();
      }
    }

    try {
      return this._storeResource(asset, candidate.resource);
    } catch (error) {
      throw this._describeFailure(asset, error);
    }
  }

  private _unacquiredSource(asset: CanonicalAsset, type: AnyAssetType, options: unknown): { readonly source: unknown } | undefined {
    const packed = asset.pack !== undefined;

    // A mounted codec must receive verified bytes. A derived map has no codec:
    // its factory loads the document as a dependency under its own identity.
    if (type.unacquiredSource === undefined || (packed && type.codec !== undefined)) {
      return undefined;
    }

    const result = type.unacquiredSource(
      toRequest(asset.source, options),
      asset.locator.slice(4),
      packed ? packedNetwork : this._network(),
    );

    if (!packed || result === undefined) {
      return result;
    }

    // Only a void source can delegate this way, never a streaming URL.
    if (result.source !== undefined) {
      return undefined;
    }

    if (!this._loader._hasCurrentPack(asset)) {
      throw new Error(`The captured pack for "${asset.source}" would not supply the derived document.`);
    }

    return result;
  }

  /** Build a candidate without publishing it or persisting unvalidated replacement bytes. @internal */
  public async _createCandidate(
    asset: CanonicalAsset,
    options: unknown,
    signal: AbortSignal | undefined,
    scope: LoaderScope,
    refresh = false,
  ): Promise<AssetCandidate> {
    const installed = this._typeRegistry.getInstalled(asset.type);

    if (installed === undefined) {
      throw this._typeRegistry._missingTypeError(asset.type);
    }

    const { type, factory } = installed;
    let discardSource: (() => void) | undefined;

    try {
      if (refresh) {
        asset = this._loader._reloadRepresentation(asset);
      }

      // Direct object requests are already decoded input. Never fetch, inspect
      // cache policy or ask a URL-based hook to reinterpret their value.
      const direct = Object.hasOwn(asset, 'directSource');
      const unacquired = direct ? undefined : this._unacquiredSource(asset, type, options);
      let source: unknown;
      let persistSource: (() => Promise<void>) | undefined;

      if (direct) {
        source = asset.directSource;
      } else if (unacquired !== undefined) {
        source = unacquired.source;
      } else if (refresh) {
        const fresh = await this._refreshSource(asset, type, signal);
        source = fresh.source;
        persistSource = fresh.persistSource;
        discardSource = fresh.discardSource;
      } else {
        source = await this._acquireSource(asset, type, signal);
      }

      const resource = await factory.create(source, this._factoryContext(asset, scope, options, signal));

      if (signal?.aborted === true) {
        try {
          factory.dispose?.(resource);
        } finally {
          signal.throwIfAborted();
        }
      }

      return {
        resource,
        ...(refresh && { asset }),
        ...(persistSource !== undefined && { persistSource }),
        ...(discardSource !== undefined && { discardSource }),
      };
    } catch (error: unknown) {
      discardSource?.();

      throw this._describeFailure(asset, error);
    }
  }

  /**
   * Acquires and persists this request's representation, and stops there.
   *
   * No factory runs, no resource is built and nothing becomes resident: the
   * point is to fill the cache, not to hold anything in memory. The
   * representation is discarded once the route's policy has had its chance to
   * write it.
   *
   * Deliberately does not ask {@link AssetType.unacquiredSource} first. That
   * hook answers whether an ordinary load may skip the acquisition - streaming
   * media says yes while the network is available - and this operation is the
   * caller asking for the acquisition by name. A type with no source of its own
   * to acquire has no codec either, and says so.
   * @internal
   */
  public async _acquireOnly(asset: CanonicalAsset, _options: unknown, signal?: AbortSignal): Promise<void> {
    const installed = this._typeRegistry.getInstalled(asset.type);

    if (installed === undefined) {
      throw this._typeRegistry._missingTypeError(asset.type);
    }

    this._typeRegistry.markUsed(asset.type);
    const { type } = installed;

    if (asset.pack !== undefined) {
      if (type.codec?.fromBytes === undefined || asset.packKey === undefined) {
        throw new Error(`Asset type "${type.id}" cannot read packed content: its source codec does not accept bytes.`);
      }

      await asset.pack.prefetch([asset.packKey], { ...(signal !== undefined && { signal }), priority: -1 });

      return;
    }

    // Deliberately unwrapped. The "Failed to load X from Y" envelope belongs to
    // construction, and nothing is being built here: an acquisition failure is
    // already a typed `AssetNetworkError`, `AssetCacheError`,
    // `AssetCacheMissError` or `AbortError`, and hiding which one behind a
    // load-shaped message would cost the caller the only thing it can act on.
    await this._acquireStored(asset, type, signal);
  }

  /**
   * Builds one asset from bytes the application already holds - a container
   * slice - with no fetch and no cache in the path.
   *
   * The bytes go through the same codec and factory as a network load, so a
   * container entry is the same resource, built the same way, as the asset it
   * stands in for. A type whose codec cannot read bytes alone cannot be packed
   * into a container, and says so specifically rather than failing inside a
   * decode.
   *
   * `scope` owns whatever the construction loads, exactly as on the network
   * path: an entry unpacked from a container must not own its dependencies
   * differently from the same entry fetched over the network.
   * @internal
   */
  public async _injectSource(asset: CanonicalAsset, bytes: ArrayBuffer, scope: LoaderScope, options?: unknown): Promise<unknown> {
    const installed = this._typeRegistry.getInstalled(asset.type);

    if (installed === undefined) {
      throw this._typeRegistry._missingTypeError(asset.type);
    }

    const { type, factory } = installed;
    const codec = type.codec as AssetSourceCodec<unknown, unknown> | undefined;

    if (codec?.fromBytes === undefined) {
      throw new Error(`Asset type "${type.id}" cannot be built from container bytes: its source codec reads a response, not bytes.`);
    }

    const context = codecContext(asset, type, undefined, options);
    const source = await codec.decode(await codec.fromBytes(bytes, context), context);

    // Returns what the store hands back, exactly as the network path does: a
    // concurrent get()/load() joins this work through the in-flight entry its
    // caller registers, and must see the resource, not the injection's void.
    return this._storeResource(asset, await factory.create(source, this._factoryContext(asset, scope, options)));
  }

  /**
   * Destroys the cache, but only one this decoder's loader built for itself.
   *
   * An {@link AssetCache} handed in is an application-level object, and
   * sharing one between loaders is what routes and tiers are for - so tearing
   * down one loader must not close stores another is still reading.
   */
  public destroy(): void {
    if (this._ownsCache) {
      this._cache?.destroy();
    }
  }
}
