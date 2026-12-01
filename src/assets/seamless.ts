import type { SoundAssetOptions } from '#assets/factories/SoundFactory';
import { Sound } from '#audio/Sound';
import type { LoadStateValue } from '#core/LoadState';
import { logger } from '#core/Logger';
import { Texture } from '#rendering/texture/Texture';
import type { TextureOptions } from '#rendering/texture/TextureOptions';

/** Pre-sizing options for deferred texture handles - reserves placeholder dimensions to avoid a layout jump when the payload arrives. */
export interface PreSizeOptions {
  /** Width to reserve on the placeholder until the payload arrives. */
  width?: number;
  /** Height to reserve on the placeholder until the payload arrives. */
  height?: number;
}

/**
 * Options honoured by {@link textureSeamlessAdapter.createPlaceholder}: pre-size
 * reservation plus the handle's OWN sampler state. Texture options are per-handle
 * - applied to the placeholder here and NOT overwritten by {@link fill} - so two
 * handles for one source can carry independent samplers off a single shared decode.
 * @internal
 */
export interface DeferredTextureOptions extends PreSizeOptions {
  /** Per-handle sampler/upload state for the placeholder; independent of the shared decode. */
  textureOptions?: Partial<TextureOptions>;
}

/**
 * Per-type strategy for seamless deferred asset handles (asset-system v2).
 *
 * A seamless type hands out a stable placeholder handle synchronously from
 * `loader.get(source)`; when the payload arrives, {@link fill}
 * transplants it into the handle **in place** so every existing consumer
 * "pops up" without re-wiring. {@link fail} swaps in a visible error payload
 * instead. The handle's identity never changes across the whole lifecycle.
 * @advanced
 */
export interface SeamlessAdapter<T> {
  /** Create a fresh deferred handle, already in the `'loading'` state. */
  createPlaceholder(options?: unknown): T;
  /**
   * Enter `'loading'` without dropping the payload. A settled handle gets a
   * fresh `.loaded`; an already-loading handle keeps its pending promise.
   * Used before disposal as well as when retrying a failed load.
   */
  begin(handle: T): void;
  /** Transplant the donor's payload into the handle in place and settle `'ready'`. */
  fill(handle: T, donor: T): void;
  /** Show the error payload on the handle and settle `'failed'`. */
  fail(handle: T, error: Error): void;
  /**
   * Drop the payload back to a loading placeholder in place (refcount-0
   * eviction). Preserve an already-loading handle's pending `.loaded` promise
   * so a claim made during disposal still settles when the handle heals.
   */
  evict(handle: T): void;
  /** Current load state of the handle. */
  stateOf(handle: T): LoadStateValue;
}

/**
 * Seamless adapter for {@link Texture}: placeholder is an empty (0×0) texture
 * carrying its OWN per-handle sampler state (applied at
 * {@link textureSeamlessAdapter.createPlaceholder} from `textureOptions`); fill
 * transplants ONLY the decoded source, so two handles for one source share a
 * single decode yet keep independent samplers; fail shows the shared
 * {@link Texture.missing} checker - visible in production too.
 * @internal
 */
// Pre-size reservations per handle; consumed on the first fill or fail so a
// later heal is never misreported as a mismatch.
const presizes = new WeakMap<Texture, { width: number; height: number }>();

export const textureSeamlessAdapter: SeamlessAdapter<Texture> = {
  createPlaceholder(options?: unknown): Texture {
    const { width, height, textureOptions } = (options ?? {}) as DeferredTextureOptions;
    // Bake the handle's own sampler state in now; fill() transplants only the
    // decoded source, so a shared decode never overwrites it.
    const handle = new Texture(null, textureOptions);

    if (typeof width === 'number' && typeof height === 'number') {
      handle.setSize(width, height);
      presizes.set(handle, { width, height });
    }

    handle._loadState.begin();

    return handle;
  },

  begin(handle: Texture): void {
    handle._loadState.begin();
  },

  fill(handle: Texture, donor: Texture): void {
    const expected = presizes.get(handle);

    presizes.delete(handle);
    // Transplant ONLY the decoded payload - the handle keeps the per-handle
    // sampler state applied at createPlaceholder (do NOT copy the donor's).
    handle._copyPayloadFrom(donor);

    if (expected !== undefined && (handle.width !== expected.width || handle.height !== expected.height)) {
      logger.warn(
        `Texture pre-size (${expected.width}×${expected.height}) does not match the loaded payload (${handle.width}×${handle.height}).`,
        {
          source: 'Loader',
        },
      );
    }

    handle._loadState.settle(handle);
  },

  fail(handle: Texture, error: Error): void {
    presizes.delete(handle);
    // Promise continuations run after this synchronous payload update; source
    // observers must already see the completed failure when it is published.
    handle._loadState.fail(error);
    handle._setFailureSource(Texture.missing.source);
  },

  evict(handle: Texture): void {
    presizes.delete(handle);
    // setSource(null) alone only bumps the version - a backend only notices
    // on its next bind, which may never come for a handle nothing is
    // currently drawing. releaseGpu() frees the backend's GPU texture now.
    handle.setSource(null);
    // `setSource(null)` is a no-op on a handle whose payload was compressed -
    // its source was already null - so the payload has to be dropped explicitly
    // or an evicted handle would keep reporting the content it just released.
    handle.setCompressed(null);
    handle.releaseGpu();
    handle._loadState.begin();
  },

  stateOf(handle: Texture): LoadStateValue {
    return handle.loadState;
  },
};

/**
 * Seamless adapter for {@link Sound}: a bufferless placeholder carries its own
 * playback defaults; fill transfers the decoded buffer and sprite definitions
 * without overwriting playback settings changed on the handle.
 * Failure leaves the handle bufferless (play() renders silence + warns);
 * evict drops the buffer back to placeholder for a later heal.
 * @internal
 */
export const soundSeamlessAdapter: SeamlessAdapter<Sound> = {
  createPlaceholder(options?: unknown): Sound {
    const { playbackOptions, poolSize } = (options ?? {}) as SoundAssetOptions;
    const handle = new Sound(null, { ...playbackOptions, ...(poolSize !== undefined && { poolSize }) });
    handle._loadState.begin();

    return handle;
  },

  begin(handle: Sound): void {
    handle._loadState.begin();
  },

  fill(handle: Sound, donor: Sound): void {
    handle._fillFrom(donor);
    handle._loadState.settle(handle);
  },

  fail(handle: Sound, error: Error): void {
    handle._evictBuffer();
    handle._loadState.fail(error);
  },

  evict(handle: Sound): void {
    handle._evictBuffer();
    handle._loadState.begin();
  },

  stateOf(handle: Sound): LoadStateValue {
    return handle.loadState;
  },
};
