/** Multiply authored RGBA8 tints without allocating or premultiplying twice. */
export const multiplyTrailColor = (first: number, second: number, opacity = 1): number => {
  const r = Math.round(((first & 255) * (second & 255)) / 255);
  const g = Math.round((((first >>> 8) & 255) * ((second >>> 8) & 255)) / 255);
  const b = Math.round((((first >>> 16) & 255) * ((second >>> 16) & 255)) / 255);
  const a = Math.round(((first >>> 24) * (second >>> 24) * Math.max(0, Math.min(1, opacity))) / 255);

  return (r | (g << 8) | (b << 16) | (a << 24)) >>> 0;
};
