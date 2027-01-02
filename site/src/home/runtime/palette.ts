/** The brand colours the scene is painted with. The first six are the ones of `styles/tokens.scss`. */
export const PALETTE = {
  sun: '#ffc21c',
  ink: '#241a3d',
  ground: '#e4dfe9',
  dusk: '#2b1c42',
  night: '#161026',
  pale: '#f8f6fa',
} as const;

export const BLOCK_COLOURS = [
  '#e2502b',
  '#ff8659',
  '#ffc28a',
  PALETTE.sun,
  '#e6dc79',
  '#9cdb95',
  '#4cc5aa',
  '#8fd6e0',
  '#529bdd',
  '#6675ce',
  '#a28ae0',
  '#dbacec',
  '#ef88ac',
  '#d34868',
  PALETTE.ink,
  '#ffffff',
] as const;
