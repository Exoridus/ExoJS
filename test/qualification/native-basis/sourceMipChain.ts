export interface SourceMip {
  width: number;
  height: number;
  data: Uint8Array<ArrayBuffer>;
}

/** Explicit box mips keep the uncompressed original identical across both backends. */
export const sourceMipChain = (data: Uint8Array<ArrayBuffer>, width: number, height: number, srgb: boolean): SourceMip[] => {
  if (!Number.isInteger(width) || !Number.isInteger(height) || width < 1 || height < 1 || data.length !== width * height * 4) {
    throw new Error('Original pixels must match positive integer dimensions.');
  }

  let previous: SourceMip = { width, height, data };
  const levels = [previous];
  const linear = Float64Array.from({ length: 256 }, (_, value) => {
    const sample = value / 255;

    return srgb ? (sample <= 0.04045 ? sample / 12.92 : ((sample + 0.055) / 1.055) ** 2.4) : sample;
  });

  while (previous.width > 1 || previous.height > 1) {
    const next = {
      width: Math.max(1, previous.width >> 1),
      height: Math.max(1, previous.height >> 1),
      data: new Uint8Array(Math.max(1, previous.width >> 1) * Math.max(1, previous.height >> 1) * 4),
    };

    for (let y = 0; y < next.height; y++) {
      for (let x = 0; x < next.width; x++) {
        const x0 = Math.floor((x * previous.width) / next.width);
        const x1 = Math.floor(((x + 1) * previous.width) / next.width);
        const y0 = Math.floor((y * previous.height) / next.height);
        const y1 = Math.floor(((y + 1) * previous.height) / next.height);

        for (let channel = 0; channel < 4; channel++) {
          let sum = 0;

          for (let sy = y0; sy < y1; sy++) {
            for (let sx = x0; sx < x1; sx++) {
              const sample = previous.data[(sy * previous.width + sx) * 4 + channel] ?? 0;
              sum += channel === 3 ? sample / 255 : (linear[sample] ?? 0);
            }
          }

          const value = sum / ((x1 - x0) * (y1 - y0));
          const encoded = channel < 3 && srgb ? (value <= 0.0031308 ? value * 12.92 : 1.055 * value ** (1 / 2.4) - 0.055) : value;
          next.data[(y * next.width + x) * 4 + channel] = Math.round(encoded * 255);
        }
      }
    }

    levels.push(next);
    previous = next;
  }

  return levels;
};
