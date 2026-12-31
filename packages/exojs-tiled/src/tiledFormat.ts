/** The runtime tile-map format: a Tiled map saved as JSON (`.tmj`), loaded as a format-independent `TileMap`. */
export const tileMapFormat = {
  id: 'tileMap',
  extensions: ['tmj'],
} as const;

/** Native Tiled maps. TSX tilesets and TX templates are dependencies, never map suffixes. */
export const tileMapXmlFormat = {
  id: 'tileMapXml',
  extensions: ['tmx'],
} as const;

/**
 * The raw Tiled source model. It claims no suffix: `.tmj` belongs to the
 * runtime tile-map format, which is what a bare Tiled path resolves to.
 */
export const tiledSourceFormat = {
  id: 'tiledSource',
  extensions: [],
} as const;

/** Ignore URL parameters when choosing a decoder, even if a parameter is itself a path. */
export const isJsonMap = (source: string): boolean => /\.(?:tmj|json)$/i.test(source.split(/[?#]/, 1)[0] ?? '');
export const isXmlTileset = (source: string): boolean => /\.tsx$/i.test(source.split(/[?#]/, 1)[0] ?? '');

/** Tiled 1.9 wrote the same field as "class". Either spelling replaces both inherited aliases. */
export const templateBase = (base: object, overridesType: boolean): Record<string, unknown> => {
  const merged: Record<string, unknown> = { ...base };

  if (overridesType) {
    merged.class = undefined;
    merged.type = '';
  }

  return merged;
};
