/**
 * Format definitions for build tooling. Free of browser APIs, so this entry
 * loads in Node without an application or a renderer.
 *
 * @module
 */
import type { AssetImportFormat } from '@codexo/exojs/formats';
import { isJsonRecord, jsonNames } from '@codexo/exojs/formats';

import { asepriteSheetFormat } from './asepriteFormat';

export { asepriteSheetFormat } from './asepriteFormat';

/**
 * Aseprite JSON exports (`*.aseprite.json`), typed with their frame tags,
 * layers and slices; {@link AsepriteSheet.createAnimatedSprite} carries the
 * tags as clip names. The referenced sheet image is loaded at runtime.
 */
export const asepriteSheetImport: AssetImportFormat = {
  ...asepriteSheetFormat,
  runtime: { module: '@codexo/exojs-aseprite', name: 'AsepriteSheet' },
  resource: { imports: [{ module: '@codexo/exojs-aseprite', name: 'AsepriteSheet' }], type: schema => `AsepriteSheet<${schema}>` },
  analyze(context) {
    const data = context.json();

    if (!isJsonRecord(data) || !isJsonRecord(data.meta) || (!Array.isArray(data.frames) && !isJsonRecord(data.frames))) {
      return context.fail('not an Aseprite JSON export (expected "frames" and "meta")');
    }

    return {
      schema: {
        members: [
          { name: 'tags', type: { literals: jsonNames(context, data.meta.frameTags, 'meta.frameTags') } },
          { name: 'layers', type: { literals: jsonNames(context, data.meta.layers, 'meta.layers') } },
          { name: 'slices', type: { literals: jsonNames(context, data.meta.slices, 'meta.slices') } },
        ],
      },
    };
  },
};
