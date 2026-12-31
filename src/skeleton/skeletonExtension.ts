import type { Extension } from '#core/extensions/Extension';

import { skeletonType } from './SkeletonData';

/**
 * Skeleton extension descriptor, installing {@link skeletonType} at
 * construction.
 *
 * Not needed to load a skeleton by class: `load({ type: SkeletonData, source })`
 * installs the type on first use. List it when the application addresses the
 * type only by its id - `{ type: 'skeleton', source }`, or a saved document
 * reference - before any load has named the class.
 */
export const skeletonExtension: Extension = Object.freeze({
  id: '@codexo/exojs/skeleton',
  assets: [skeletonType],
});
