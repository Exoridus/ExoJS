import type { AssetImportFormat } from '@codexo/exojs/formats';

import { normalizeEffectDocument } from '#composition/effectValidation';

import { visualEffectFormat } from './visualEffectFormat';

export { visualEffectFormat } from './visualEffectFormat';

/** Parameter declarations become typed values on loaded VisualEffect instances. */
export const visualEffectImport: AssetImportFormat = {
  ...visualEffectFormat,
  runtime: { module: '@codexo/exojs/vfx', name: 'VisualEffect' },
  resource: {
    imports: [{ module: '@codexo/exojs/vfx', name: 'VisualEffect' }],
    type: schema => `VisualEffect<{ readonly [K in keyof ${schema}]: ${schema}[K] }>`,
    // A mapped record preserves closed names while satisfying the declaration record
    // constraint; a generated interface has no implicit string index signature.
  },
  analyze(context) {
    try {
      const document = normalizeEffectDocument(context.json());
      const names = { number: 'NumberEffectParameter', boolean: 'BooleanEffectParameter', color: 'ColorEffectParameter' } as const;

      return {
        schema: {
          members: Object.entries(document.parameters).map(([name, parameter]) => ({
            name,
            type: { ref: names[parameter.type], from: '@codexo/exojs/vfx' },
          })),
        },
      };
    } catch (error) {
      return context.fail(error instanceof Error ? error.message : String(error));
    }
  },
};
