import type { AssetImportFormat } from '#assets/formats/contract';

import { isJsonRecord, jsonNames } from './analysis';
import { spritesheetFormat } from './spritesheetFormat';

/**
 * Sprite sheets (`*.spritesheet.json`), typed with their frame and animation
 * names. Frames may be a hash keyed by name or an array of entries with a
 * `filename`; the image named by `meta.image` is loaded at runtime.
 */
export const spritesheetImport: AssetImportFormat = {
  ...spritesheetFormat,
  runtime: { module: '@codexo/exojs/rendering', name: 'Spritesheet' },
  resource: {
    imports: [{ module: '@codexo/exojs/rendering', name: 'Spritesheet' }],
    type: schema => `Spritesheet<${schema}['frames'], ${schema}['animations']>`,
  },
  analyze(context) {
    const data = context.json();

    if (!isJsonRecord(data) || !isJsonRecord(data.meta) || typeof data.meta.image !== 'string') {
      return context.fail('not a sprite sheet (expected "frames" and "meta.image")');
    }

    let frames: string[];

    if (Array.isArray(data.frames)) {
      frames = jsonNames(context, data.frames, 'frames', 'filename');
    } else if (isJsonRecord(data.frames)) {
      frames = Object.keys(data.frames);
    } else {
      return context.fail('"frames" is neither an object nor an array');
    }

    const animations = data.animations === undefined ? {} : data.animations;

    if (!isJsonRecord(animations)) {
      return context.fail('"animations" is not an object');
    }

    return {
      schema: {
        members: [
          { name: 'frames', type: { literals: frames } },
          { name: 'animations', type: { literals: Object.keys(animations) } },
        ],
      },
    };
  },
};
