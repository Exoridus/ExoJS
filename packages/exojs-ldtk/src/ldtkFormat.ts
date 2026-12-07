/** The eager LDtk format: a whole `.ldtk` project loaded with every level. */
export const ldtkMapFormat = {
  id: 'ldtkMap',
  extensions: ['ldtk'],
} as const;

/**
 * The streaming LDtk format: a `.ldtk` project whose levels load one at a
 * time. It claims no suffix, because a bare `.ldtk` path resolves to the eager
 * map.
 */
export const ldtkProjectFormat = {
  id: 'ldtkProject',
  extensions: [],
} as const;
