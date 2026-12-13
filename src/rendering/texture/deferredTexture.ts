import type { RenderNode } from '#rendering/RenderNode';

import { DataTexture } from './DataTexture';
import { RenderTexture } from './RenderTexture';
import type { Texture } from './Texture';

/**
 * Dimension-neutral consumer of a borrowed texture's readiness and updates.
 * The observer owns its invalidation policy; observing never takes ownership of the texture.
 * @advanced
 */
export interface TextureChangeObserver {
  readonly destroyed: boolean;
  invalidateCache(): unknown;
  _invalidateTexturePixels(): void;
}

const afterTextureLoad = (texture: Texture, ready: () => void): void => {
  if (texture.ready) {
    return;
  }

  // Fixed-dimension stand-ins need not carry a readiness promise.
  const loaded = texture._loadState?.whenReady(texture) ?? texture.loaded;

  if (typeof loaded?.then === 'function') {
    void loaded.then(ready, () => {
      // Failed attempts keep the missing texture; a successful retry heals it.
    });
  }
};

/**
 * Invalidate `node` once `texture` finishes loading.
 *
 * For a drawable whose geometry is derived from the texture's dimensions - a
 * nine-slice's insets, a repeat's tile grid - a loader handle that reports 0x0
 * at construction produces geometry that is correct for nothing. Rebuilding it
 * when the dimensions arrive is not enough on its own: a retained product
 * decides whether to replay from the node's revisions alone and never visits a
 * node it skipped, so a subtree recorded around the empty geometry would go on
 * replaying it. The invalidation is what makes the rebuild reachable.
 *
 * A texture that is already loaded does nothing here; a failed attempt waits for a successful retry.
 */
export const invalidateOnTextureLoad = (node: RenderNode, texture: Texture): void => {
  if (texture.ready) {
    return;
  }

  const nodeRef = new WeakRef(node);

  afterTextureLoad(texture, () => {
    const target = nodeRef.deref();

    if (target !== undefined && !target.destroyed && !texture.destroyed) {
      target.invalidateCache();
    }
  });
};

/**
 * Invalidate a drawable when its borrowed texture becomes ready or changes.
 *
 * Call the returned disposer on texture reassignment or node destruction. It
 * also cancels a pending readiness notification, without owning the texture.
 * `beforeInvalidate` can discard geometry derived from changed dimensions.
 * @advanced Renderer SDK helper for texture-backed extension drawables.
 */
export const observeTextureChanges = (node: TextureChangeObserver, texture: Texture, beforeInvalidate?: () => void): (() => void) => {
  const nodeRef = new WeakRef(node);
  let active = true;

  const invalidate = (): void => {
    const target = nodeRef.deref();

    if (active && target !== undefined && !target.destroyed && !texture.destroyed) {
      beforeInvalidate?.();
      target.invalidateCache();
    }
  };

  const onUpdate = (updated: Texture, pixelsOnly: boolean): void => {
    // Static loading handles become visible through their readiness promise.
    // Dynamic frame sources already have an independent delivery contract.
    if (updated.ready || updated.loadState === 'failed' || updated._getFrameSource() !== null) {
      if (pixelsOnly) {
        const target = nodeRef.deref();

        if (active && target !== undefined && !target.destroyed && !updated.destroyed) {
          target._invalidateTexturePixels();
        }
      } else {
        invalidate();
      }
    }
  };

  // Render textures and fixed-dimension renderer stand-ins do not publish
  // Texture payload updates. They may still expose a readiness promise.
  const updates: Partial<Pick<Texture, '_addUpdateListener' | '_removeUpdateListener'>> = texture;

  updates._addUpdateListener?.(onUpdate);
  afterTextureLoad(texture, invalidate);

  return () => {
    active = false;
    beforeInvalidate = undefined;
    updates._removeUpdateListener?.(onUpdate);
  };
};

/**
 * Whether `texture` can be sampled right now.
 *
 * A loader handle reports no source and no dimensions until its payload
 * arrives. Binding one is not merely pointless - there is nothing for a backend
 * to upload, and what it puts in the descriptor instead becomes a difference
 * between backends and between drivers. Callers pick a stand-in
 * ({@link Texture.white}) or skip the draw.
 */
export const isSampleableTexture = (texture: Texture | RenderTexture): boolean => {
  if (texture instanceof RenderTexture || texture instanceof DataTexture) {
    return true;
  }

  return texture.compressed !== null || texture.pixels !== null || (texture.source !== null && texture.width > 0 && texture.height > 0);
};
