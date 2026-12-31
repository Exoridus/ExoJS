import { AnimationController, type AnimationControllerOptions, type AnimationLayerOptions, type AnimationMask, type AnimationParameters, type AnimationParameterShape, type AnimationStateOptions } from '#animation/AnimationController';
import type { AnimationEvent, AnimationSource } from '#animation/AnimationClip';

import { SpatialAnimationClip } from './SpatialAnimationClip';
import type { SpatialModelAnimationTarget } from './SpatialModelAnimationTarget';

export interface SpatialAnimationControllerOptions<
  P extends AnimationParameterShape<P> = AnimationParameters,
  S extends string = string,
  E extends AnimationEvent = AnimationEvent,
> extends AnimationControllerOptions<P, S, E> {
  readonly target: SpatialModelAnimationTarget;
}

const resolveMask = (mask: AnimationMask | undefined, path: string): number => {
  if (mask === undefined) {
    return 1;
  }

  if (typeof mask === 'function') {
    const result = mask(path);

    if (typeof result === 'boolean') {
      return result ? 1 : 0;
    }

    if (!Number.isFinite(result)) {
      throw new RangeError('Spatial animation masks must return finite weights.');
    }

    return Math.max(0, Math.min(1, result));
  }

  return mask.some(prefix => path === prefix || path.startsWith(prefix.endsWith('/') ? prefix : `${prefix}/`)) ? 1 : 0;
};

const validateLayer = <P extends AnimationParameterShape<P>, S extends string, E extends AnimationEvent>(
  layer: AnimationLayerOptions<P, S, E>,
): void => {
  const states: Readonly<Record<string, AnimationSource<E> | AnimationStateOptions<P, S, E> | undefined>> = layer.states;

  for (const state of Object.values(states)) {
    if (state === undefined) {
      continue;
    }

    const source = 'bind' in state ? state : state.clip;

    if (!(source instanceof SpatialAnimationClip)) {
      continue;
    }

    for (const path of source.paths) {
      if (!path.endsWith('/rotation/x')) {
        continue;
      }

      const prefix = path.slice(0, -1);
      const weight = resolveMask(layer.mask, path);

      for (const component of ['y', 'z', 'w']) {
        if (resolveMask(layer.mask, prefix + component) !== weight) {
          throw new RangeError('Spatial quaternion masks must assign the same weight to all four rotation components.');
        }
      }

      if (weight > 0 && layer.blend === 'additive') {
        throw new RangeError(
          'Additive quaternion composition is unsupported; use an override rotation layer or exclude rotation from its mask.',
        );
      }
    }
  }
};

/**
 * Validate imported quaternion layer/mask contracts and construct the ordinary native controller.
 * Override rotation blends are normalized linear blends; translation, scale, and morph channels
 * retain the existing controller's numeric override/additive semantics. Mask callbacks must be pure.
 */
export const createSpatialAnimationController = <
  P extends AnimationParameterShape<P> = AnimationParameters,
  const S extends string = string,
  E extends AnimationEvent = AnimationEvent,
>(
  options: SpatialAnimationControllerOptions<P, S, E>,
): AnimationController<P, S, E> => {
  validateLayer(options);

  for (const layer of Object.values(options.layers ?? {})) {
    validateLayer(layer);
  }

  return new AnimationController<P, S, E>(options);
};
