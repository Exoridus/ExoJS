import { observeTextureChanges, type TextureChangeObserver } from '#rendering/texture/deferredTexture';
import type { RenderTexture } from '#rendering/texture/RenderTexture';
import { Texture } from '#rendering/texture/Texture';

/** A borrowed sampler becomes unavailable before native destruction callbacks can render again. */
export interface SpatialTextureObservation {
  destroyed: boolean;
  release(): void;
}

/** Spatial consumers also invalidate on resource destruction; native texture updates remain SDK-owned. */
export const observeSpatialTexture = (owner: TextureChangeObserver, texture: Texture | RenderTexture): SpatialTextureObservation => {
  const reference = new WeakRef(owner);
  const releaseUpdates = texture instanceof Texture ? observeTextureChanges(owner, texture) : null;

  const destroyed = (): void => {
    observation.destroyed = true;
    const target = reference.deref();

    if (target !== undefined && !target.destroyed) {
      target.invalidateCache();
    }
  };

  const observation: SpatialTextureObservation = {
    destroyed: texture.destroyed,
    release: () => {
      releaseUpdates?.();
      texture.removeDestroyListener(destroyed);
    },
  };
  texture.addDestroyListener(destroyed);

  return observation;
};
