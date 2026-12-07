/** The runtime tile-map format: a Tiled map saved as JSON (`.tmj`), loaded as a format-independent `TileMap`. */
export const tileMapFormat = {
  id: 'tileMap',
  extensions: ['tmj'],
} as const;

/**
 * The raw Tiled source model. It claims no suffix: `.tmj` belongs to the
 * runtime tile-map format, which is what a bare Tiled path resolves to.
 */
export const tiledSourceFormat = {
  id: 'tiledSource',
  extensions: [],
} as const;
