/**
 * Format definitions for build tooling. Free of browser APIs, so this entry
 * loads in Node without an application or a renderer.
 *
 * @module
 */
import type { AssetAnalysis, AssetAnalysisContext, AssetImportFormat } from '@codexo/exojs/assets/formats';
import { isJsonRecord, jsonNames } from '@codexo/exojs/assets/formats';

import { asepriteBinaryFormat, asepriteSheetFormat } from './asepriteFormat';
import { readAsepriteDocument } from './readAsepriteDocument';

export { asepriteBinaryFormat, asepriteSheetFormat } from './asepriteFormat';

const resource: NonNullable<AssetImportFormat['resource']> = {
  imports: [{ module: '@codexo/exojs-aseprite', name: 'AsepriteSheet' }],
  type: schema => `AsepriteSheet<${schema}>`,
};

const analyzeNames = (context: AssetAnalysisContext, meta: { frameTags?: unknown; layers?: unknown; slices?: unknown }): AssetAnalysis => ({
  schema: {
    members: [
      { name: 'tags', type: { literals: jsonNames(context, meta.frameTags, 'meta.frameTags') } },
      { name: 'layers', type: { literals: jsonNames(context, meta.layers, 'meta.layers') } },
      { name: 'slices', type: { literals: jsonNames(context, meta.slices, 'meta.slices') } },
    ],
  },
});

/**
 * Aseprite JSON exports (`*.aseprite.json`), typed with their frame tags,
 * layers and slices; {@link AsepriteSheet.createAnimatedSprite} carries the
 * tags as clip names. The referenced sheet image is loaded at runtime.
 */
export const asepriteSheetImport: AssetImportFormat = {
  ...asepriteSheetFormat,
  runtime: { module: '@codexo/exojs-aseprite', name: 'AsepriteSheet' },
  resource,
  analyze(context) {
    const data = context.json();

    if (!isJsonRecord(data) || !isJsonRecord(data.meta) || (!Array.isArray(data.frames) && !isJsonRecord(data.frames))) {
      return context.fail('not an Aseprite JSON export (expected "frames" and "meta")');
    }

    return analyzeNames(context, data.meta);
  },
};

/** Native Aseprite documents, typed from their metadata without inflating cel images. */
export const asepriteBinaryImport: AssetImportFormat = {
  ...asepriteBinaryFormat,
  runtime: { module: '@codexo/exojs-aseprite/binary', name: 'AsepriteBinaryAssetType' },
  resource,
  analyze(context) {
    const bytes = context.bytes();

    try {
      return analyzeNames(context, readAsepriteDocument(bytes, context.path).meta);
    } catch (error) {
      return context.fail(error instanceof Error ? error.message : String(error));
    }
  },
};
