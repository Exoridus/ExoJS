/**
 * Format definitions for build tooling. Free of browser APIs, so this entry
 * loads in Node without an application or a renderer.
 *
 * @module
 */
import type { AssetImportFormat } from '@codexo/exojs/assets/formats';
import { isJsonRecord, jsonNames, jsonRecord } from '@codexo/exojs/assets/formats';

import { skeletonFormat } from './skeletonFormat';

export { skeletonFormat } from './skeletonFormat';

/**
 * Skeleton definitions (`*.skeleton.json`), typed with their bones, slots,
 * skins, attachments, constraints and animations as {@link SkeletonData} names
 * them.
 */
export const skeletonImport: AssetImportFormat = {
  ...skeletonFormat,
  runtime: { module: '@codexo/exojs/skeleton', name: 'SkeletonData' },
  resource: {
    imports: [
      { module: '@codexo/exojs/animation', name: 'AnimationEvent' },
      { module: '@codexo/exojs/skeleton', name: 'SkeletonData' },
    ],
    type: schema => `SkeletonData<AnimationEvent, ${schema}>`,
  },
  analyze(context) {
    const data = context.json();

    if (!isJsonRecord(data) || !Array.isArray(data.bones) || data.bones.length === 0) {
      return context.fail('not a skeleton definition (expected a non-empty "bones" array)');
    }

    const keys = (value: unknown, what: string): string[] => Object.keys(jsonRecord(context, value, what));
    const skins = jsonRecord(context, data.skins, 'skins');
    const attachments = Object.entries(skins).flatMap(([skin, slots]) =>
      Object.entries(jsonRecord(context, slots, `skins.${skin}`)).flatMap(([slot, byName]) => keys(byName, `skins.${skin}.${slot}`)),
    );

    return {
      schema: {
        members: [
          { name: 'bones', type: { literals: jsonNames(context, data.bones, 'bones') } },
          { name: 'slots', type: { literals: jsonNames(context, data.slots, 'slots') } },
          { name: 'skins', type: { literals: Object.keys(skins) } },
          { name: 'attachments', type: { literals: attachments } },
          { name: 'constraints', type: { literals: jsonNames(context, data.constraints, 'constraints') } },
          { name: 'animations', type: { literals: keys(data.animations, 'animations') } },
        ],
      },
    };
  },
};
