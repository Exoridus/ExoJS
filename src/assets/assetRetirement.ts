import { logger } from '#core/Logger';
import { Texture } from '#rendering/texture/Texture';

import { reportAssetObserverFailure } from './assetDiagnostics';
import type { AssetTypeRegistry } from './AssetTypeRegistry';
import type { CanonicalAsset } from './canonicalKey';
import type { SeamlessAdapter } from './seamless';

/** Internal decoder capability; custom factories do not acquire ownership by returning a decoded texture. */
interface DecodedBitmapOwner {
  _ownsDecodedBitmap?(source: ImageBitmap): boolean;
}

/** Snapshot direct-source ownership before its factory disposes the resource. @internal */
export const prepareDirectTextureRetirement = (resource: unknown, factory: unknown): ((error: Error) => void) | undefined => {
  if (!(resource instanceof Texture)) {
    return undefined;
  }

  const decodedBitmap = resource._decodedAssetBitmap;
  const owner = factory as DecodedBitmapOwner | undefined;
  const ownsBitmap = decodedBitmap !== null && owner?._ownsDecodedBitmap?.(decodedBitmap) === true;
  const frames = resource._getFrameSource();

  if (!ownsBitmap && frames === null) {
    return undefined;
  }

  return error => {
    // Direct encoded inputs have no seamless leaf. Only retire storage the
    // installed factory owned or a frame provider it detached during disposal.
    if (ownsBitmap || resource._getFrameSource() === null) {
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

/** Dispose a payload, releasing surviving texture allocations first during final shutdown. @internal */
export const disposeAssetResource = (
  asset: CanonicalAsset,
  resource: unknown,
  typeRegistry: AssetTypeRegistry,
  destroyed: boolean,
  handles?: Iterable<object>,
): void => {
  if (destroyed) {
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
