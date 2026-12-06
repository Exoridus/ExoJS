/** Original deterministic texture sources, dedicated to the public domain under CC0-1.0. */
export const basisCorpusPatterns = ['gradient', 'detail', 'pixel-art', 'atlas', 'normal', 'transparent'] as const;
export type BasisCorpusPattern = (typeof basisCorpusPatterns)[number];

export const basisPatternHasAlpha = (pattern: BasisCorpusPattern): boolean =>
  pattern === 'pixel-art' || pattern === 'atlas' || pattern === 'transparent';

export const createBasisCorpusPixels = (pattern: BasisCorpusPattern, width: number, height: number): Uint8Array<ArrayBuffer> => {
  const data = new Uint8Array(width * height * 4);
  let state = 0x71e4a927;

  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const offset = (y * width + x) * 4;
      const u = x / Math.max(1, width - 1);
      const v = y / Math.max(1, height - 1);
      state ^= state << 13;
      state ^= state >>> 17;
      state ^= state << 5;
      const noise = (state >>> 24) / 255;
      let r = u * 255;
      let g = v * 255;
      let b = (u + v) * 127.5;
      let a = 255;

      if (pattern === 'detail') {
        const rings = Math.sin((u * u + v * v) * 150);
        const weave = Math.cos(u * 47) * Math.sin(v * 53);
        r = 127.5 + rings * 83 + (noise - 0.5) * 60;
        g = 127.5 + weave * 100;
        b = 127.5 + Math.sin(u * 83 + v * 39) * 100;
      } else if (pattern === 'pixel-art') {
        const px = Math.floor(u * 16);
        const py = Math.floor(v * 16);
        const tile = ((px >> 1) + (py >> 1)) % 4;
        r = [242, 35, 231, 53][tile];
        g = [197, 66, 75, 186][tile];
        b = [71, 123, 102, 143][tile];
        a = px === 0 || py === 0 || px === 15 || py === 15 ? 0 : (px + py) % 7 === 0 ? 128 : 255;
      } else if (pattern === 'atlas') {
        const cellX = Math.floor(u * 4);
        const cellY = Math.floor(v * 4);
        const dx = ((u * 4) % 1) - 0.5;
        const dy = ((v * 4) % 1) - 0.5;
        const distance = Math.sqrt(dx * dx + dy * dy);
        r = 40 + ((cellX * 53 + cellY * 31) % 210);
        g = 40 + ((cellX * 37 + cellY * 73) % 210);
        b = 40 + ((cellX * 83 + cellY * 47) % 210);
        a = Math.max(0, Math.min(1, (0.42 - distance) * 40)) * 255;
      } else if (pattern === 'normal') {
        const nx = Math.sin(u * Math.PI * 8) * 0.65;
        const ny = Math.cos(v * Math.PI * 8) * 0.65;
        r = (nx * 0.5 + 0.5) * 255;
        g = (ny * 0.5 + 0.5) * 255;
        b = (Math.sqrt(Math.max(0, 1 - nx * nx - ny * ny)) * 0.5 + 0.5) * 255;
      } else if (pattern === 'transparent') {
        r = 255 - v * 200;
        g = 35 + u * 175;
        b = 225 - u * 170;
        a = Math.max(0, Math.min(1, (0.46 - Math.hypot(u - 0.5, v - 0.5)) * 9)) * 255;
      }

      data[offset] = Math.round(r);
      data[offset + 1] = Math.round(g);
      data[offset + 2] = Math.round(b);
      data[offset + 3] = Math.round(a);
    }
  }

  return data;
};
