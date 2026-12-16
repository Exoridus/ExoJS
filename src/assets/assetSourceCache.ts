import type { AssetDecoder } from './AssetDecoder';
import type { AssetPackMountState } from './assetPackMounts';
import { bareAssetPathOptions, canonicalizeAssetRequest, resolveAssetPath } from './assetSourceRequest';
import type { AssetTypeRegistry } from './AssetTypeRegistry';
import type { AssetVariantSet } from './AssetVariantSet';
import type { CanonicalAsset } from './canonicalKey';

/** Source prefetch options. No resources are decoded or claimed. */
export interface CacheAssetSourceOptions {
  readonly signal?: AbortSignal;
  /** Follow authenticated pack dependency metadata, including other mounted packs. Defaults to false. */
  readonly dependencies?: boolean;
}

/** Existing source caching with optional, bounded traversal of mounted content dependencies. @internal */
export const cacheAssetSource = (
  decoder: AssetDecoder,
  registry: AssetTypeRegistry,
  variants: AssetVariantSet,
  mounts: AssetPackMountState | undefined,
  asset: CanonicalAsset,
  options?: CacheAssetSourceOptions,
): Promise<void> => {
  if (options?.dependencies !== true || asset.pack === undefined) {
    return decoder._acquireOnly(asset, asset.options, options?.signal);
  }

  return cacheDependencies(decoder, registry, variants, mounts, asset, options.signal);
};

const cacheDependencies = async (
  decoder: AssetDecoder,
  registry: AssetTypeRegistry,
  variants: AssetVariantSet,
  mounts: AssetPackMountState | undefined,
  initial: CanonicalAsset,
  signal?: AbortSignal,
): Promise<void> => {
  signal?.throwIfAborted();
  const controller = new AbortController();
  const cancel = (): void => controller.abort(signal?.reason);
  signal?.addEventListener('abort', cancel, { once: true });
  const queue = [initial];
  const seen = new Set([initial.key]);
  let cursor = 0;

  const run = async (): Promise<void> => {
    while (cursor < queue.length) {
      controller.signal.throwIfAborted();
      const current = queue[cursor++];

      if (current === undefined) {
        continue;
      }

      if (current.pack !== undefined && current.packKey !== undefined) {
        const basePath = mounts?.packs.get(current.pack)?.basePath ?? current.basePath ?? '';
        const dependencies = current.pack.entry(current.packKey)?.dependencies ?? [];

        for (const dependency of dependencies) {
          const resolved = resolveAssetPath(registry, variants, mounts, dependency, basePath);
          const defaults = bareAssetPathOptions(mounts, resolved.type, resolved.source, basePath);
          const next = canonicalizeAssetRequest(registry, variants, mounts, resolved.ctor, dependency, defaults, basePath);

          if (!seen.has(next.key)) {
            seen.add(next.key);
            queue.push(next);
          }
        }
      }

      await decoder._acquireOnly(current, current.options, controller.signal);
    }
  };

  try {
    // Each pack independently bounds block I/O. Bound cross-pack traversal too,
    // and leave normal loads at a higher storage priority than cache warming.
    await Promise.all(Array.from({ length: 4 }, run));
  } catch (error) {
    controller.abort(error);

    throw error;
  } finally {
    signal?.removeEventListener('abort', cancel);
  }
};
