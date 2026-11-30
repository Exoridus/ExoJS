import type { Extension } from '@codexo/exojs/extensions';

import { skeletonType } from './skeletonType';

/**
 * Immutable skeleton extension descriptor. Installs {@link skeletonType}:
 * `loader.load({ type: skeletonType, source: 'titan.skeleton.json' })` loads a
 * native skeleton file with its images and returns a {@link SkeletonData}.
 *
 * The runtime itself ({@link Skeleton}, {@link SkeletonData}) needs no
 * extension; install this only to load skeleton files through the loader.
 */
export const skeletonExtension: Extension = Object.freeze({
  id: '@codexo/exojs-skeleton',
  assets: [skeletonType],
});
