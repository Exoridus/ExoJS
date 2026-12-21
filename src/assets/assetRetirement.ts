import { logger } from '#core/Logger';
import { Texture } from '#rendering/texture/Texture';

import { reportAssetObserverFailure } from './assetDiagnostics';
import type { AssetTypeRegistry } from './AssetTypeRegistry';
import type { CanonicalAsset } from './canonicalKey';
import type { SeamlessAdapter } from './seamless';

/** Internal decoder capability; custom factories do not acquire ownership by returning a decoded texture. */
interface TexturePayloadOwner {
  _ownsDecodedBitmap?(source: ImageBitmap): boolean;
  _ownsTexture?(resource: Texture): boolean;
}

/** Snapshot direct-source ownership before its factory disposes the resource. @internal */
const prepareDirectTextureRetirement = (
  resource: unknown,
  factory: unknown,
  shuttingDown: boolean,
): ((error: Error) => void) | undefined => {
  if (!(resource instanceof Texture)) {
    return undefined;
  }

  const decodedBitmap = resource._decodedAssetBitmap;
  const owner = factory as TexturePayloadOwner | undefined;
  const ownsTexture = owner?._ownsTexture?.(resource) === true;
  const ownsBitmap = decodedBitmap !== null && owner?._ownsDecodedBitmap?.(decodedBitmap) === true;
  const frames = resource._getFrameSource();

  if (!ownsTexture && !ownsBitmap && (!shuttingDown || frames === null)) {
    return undefined;
  }

  return error => {
    // A custom factory may have borrowed the texture from another owner.
    if (ownsTexture || ownsBitmap || resource._getFrameSource() === null) {
      try {
        resource._retireAssetPayload(error);
      } catch (observerError) {
        reportAssetObserverFailure(observerError);
      }
    }
  };
};

/** Release every texture allocation before its factory disposes the shared payload. */
const releaseAssetTextureStorage = (handles: Iterable<unknown>): void => {
  for (const handle of handles) {
    if (handle instanceof Texture) {
      try {
        handle.releaseGpu();
      } catch (error) {
        reportAssetObserverFailure(error);
      }
    }
  }
};

/** Dispose a payload, releasing texture allocations first at their lifetime boundary. @internal */
export const disposeAssetResource = (
  asset: CanonicalAsset,
  resource: unknown,
  typeRegistry: AssetTypeRegistry,
  releaseGpu: boolean,
  handles?: Iterable<object>,
): void => {
  if (releaseGpu) {
    releaseAssetTextureStorage(handles ?? [resource]);
  }

  try {
    typeRegistry.getInstalled(asset.type)?.factory.dispose?.(resource);
  } catch (error) {
    logger.error(`Asset disposer failed for "${asset.source}".`, {
      source: 'assets',
      error: error instanceof Error ? error : new Error(String(error)),
    });
  }
};

/** Dispose a direct result and retire its owned texture payload because no leaf adapter will. @internal */
export const disposeDirectAssetResource = (
  asset: CanonicalAsset,
  resource: unknown,
  typeRegistry: AssetTypeRegistry,
  shuttingDown: boolean,
): void => {
  const retire = prepareDirectTextureRetirement(resource, typeRegistry.getInstalled(asset.type)?.factory, shuttingDown);
  disposeAssetResource(asset, resource, typeRegistry, shuttingDown || retire !== undefined);
  retire?.(new DOMException(shuttingDown ? 'Asset loader was destroyed.' : 'Asset was released.', 'AbortError'));
};

/** Retire every surviving managed handle before releasing the payload's dependencies. @internal */
export const retireAssetHandles = (handles: Iterable<object>, adapter: SeamlessAdapter<unknown>): unknown[] => {
  const errors: unknown[] = [];
  const error = new DOMException('Asset loader was destroyed.', 'AbortError');

  for (const handle of handles) {
    if (handle instanceof Texture) {
      try {
        handle._retireAssetPayload(error);
      } catch (observerError) {
        reportAssetObserverFailure(observerError);
      }

      continue;
    }

    // A custom adapter may throw in any step. Still attempt the remaining
    // steps and sibling handles, and report cleanup failures after teardown.
    for (const retire of [() => adapter.begin(handle), () => adapter.evict(handle), () => adapter.fail(handle, error)]) {
      try {
        retire();
      } catch (adapterError) {
        errors.push(adapterError);
      }
    }
  }

  return errors;
};
