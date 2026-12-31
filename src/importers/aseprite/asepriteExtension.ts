import type { Extension } from '#core/extensions/Extension';

import { asepriteType } from './AsepriteSheet';

/**
 * Aseprite extension descriptor, installing {@link asepriteType} at
 * construction.
 *
 * Not needed to load a sheet by class: `load({ type: AsepriteSheet, source })`
 * installs the type on first use. List it when the application addresses the
 * type only by its id - `{ type: 'asepriteSheet', source }`, or a saved
 * document reference - before any load has named the class.
 */
export const asepriteExtension: Extension = Object.freeze({
  id: '@codexo/exojs/aseprite',
  assets: [asepriteType],
});
