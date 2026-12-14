/** The Aseprite sheet format: an Aseprite JSON export saved as `<name>.aseprite.json`. */
export const asepriteSheetFormat = {
  id: 'asepriteSheet',
  extensions: ['aseprite.json'],
} as const;

/** Native Aseprite documents with embedded cel images. */
export const asepriteBinaryFormat = {
  id: 'asepriteBinary',
  extensions: ['ase', 'aseprite'],
} as const;
