import type { AssetImportFormat } from '#assets/formats/contract';

import { normalizeEffectDocument } from '#vfx/composition/effectValidation';
import { normalizeEffectDocument3D } from '#vfx/3d/composition/effectValidation3D';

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

/**
 * Spatial asset generation using the same suffix and data format. Select this instead of
 * visualEffectImport for the spatial input set; native descriptors carry the explicit 3D token.
 */
export const spatialVisualEffectImport: AssetImportFormat = {
  id: 'exojs.vfx.3d',
  extensions: visualEffectFormat.extensions,
  runtime: { module: '@codexo/exojs/vfx/3d', name: 'VisualEffect3D' },
  resource: {
    imports: [{ module: '@codexo/exojs/vfx/3d', name: 'VisualEffect3D' }],
    type: schema => `VisualEffect3D<{ readonly [K in keyof ${schema}]: ${schema}[K] }>`,
  },
  analyze(context) {
    try {
      const document = normalizeEffectDocument3D(context.json());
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
