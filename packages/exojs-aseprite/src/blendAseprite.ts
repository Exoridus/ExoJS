const multiply = (a: number, b: number): number => Math.round((a * b) / 255);
const divide = (a: number, b: number): number => (a === 0 ? 0 : Math.min(255, Math.round((a * 255) / b)));
const hardLight = (a: number, b: number): number => (b < 128 ? multiply(a, 2 * b) : 255 - multiply(255 - a, 2 * (255 - b)));

const channel = (mode: number, a: number, b: number): number => {
  switch (mode) {
    case 1:
      return multiply(a, b);
    case 2:
      return a + b - multiply(a, b);
    case 3:
      return hardLight(b, a);
    case 4:
      return Math.min(a, b);
    case 5:
      return Math.max(a, b);
    case 6:
      return divide(a, 255 - b);
    case 7:
      return 255 - divide(255 - a, b);
    case 8:
      return hardLight(a, b);
    case 9: {
      const t = a / 255;
      const curve = t <= 0.25 ? ((16 * t - 12) * t + 4) * t : Math.sqrt(t);

      return Math.round(a + (2 * b - 255) * (b < 128 ? t * (1 - t) : curve - t));
    }
    case 10:
      return Math.abs(a - b);
    case 11:
      return a + b - 2 * multiply(a, b);
    case 16:
      return Math.min(255, a + b);
    case 17:
      return Math.max(0, a - b);
    case 18:
      return divide(a, b);
    default:
      return b;
  }
};

const luminance = (r: number, g: number, b: number): number => 0.3 * r + 0.59 * g + 0.11 * b;

// Hue, saturation, color and luminosity all replace luminance after choosing a hue and chroma.
const hsl = (mode: number, target: Uint8Array, offset: number, br: number, bg: number, bb: number): number => {
  const ar = target[offset] ?? 0;
  const ag = target[offset + 1] ?? 0;
  const ab = target[offset + 2] ?? 0;
  const useSource = mode === 12 || mode === 14;
  let r = useSource ? br : ar;
  let g = useSource ? bg : ag;
  let b = useSource ? bb : ab;

  if (mode === 12 || mode === 13) {
    const min = Math.min(r, g, b);
    const range = Math.max(r, g, b) - min;
    const saturation = useSource ? Math.max(ar, ag, ab) - Math.min(ar, ag, ab) : Math.max(br, bg, bb) - Math.min(br, bg, bb);
    const scale = range ? saturation / range : 0;
    r = (r - min) * scale;
    g = (g - min) * scale;
    b = (b - min) * scale;
  }

  const light = mode === 15 ? luminance(br, bg, bb) : luminance(ar, ag, ab);
  const old = luminance(r, g, b);
  const min = Math.min(r, g, b) - old;
  const max = Math.max(r, g, b) - old;
  let scale = 1;

  if (light + min < 0) {
    scale = -light / min;
  } else if (light + max > 255) {
    scale = (255 - light) / max;
  }

  return (light + (r - old) * scale) | ((light + (g - old) * scale) << 8) | ((light + (b - old) * scale) << 16);
};

export const blendAseprite = (
  target: Uint8Array,
  offset: number,
  mode: number,
  opacity: number,
  pixels: Uint8Array,
  pos: number,
  grayscale = false,
): void => {
  const source = multiply(opacity, pixels[pos + (grayscale ? 1 : 3)] ?? 0);

  if (!source) {
    return;
  }

  const r = pixels[pos] ?? 0;
  const g = grayscale ? r : (pixels[pos + 1] ?? 0);
  const b = grayscale ? r : (pixels[pos + 2] ?? 0);
  const backdrop = target[offset + 3] ?? 0;

  if (!backdrop || (!mode && source === 255)) {
    target[offset] = r;
    target[offset + 1] = g;
    target[offset + 2] = b;
    target[offset + 3] = source;

    return;
  }

  const overlap = multiply(source, backdrop);
  const combined = source + backdrop - overlap;
  const nonSeparable = mode >= 12 && mode <= 15;
  const color = nonSeparable ? hsl(mode, target, offset, r, g, b) : 0;

  const rgb = r | (g << 8) | (b << 16);

  for (let i = 0; i < 3; i++) {
    const a = target[offset + i] ?? 0;
    const src = (rgb >>> (8 * i)) & 255;
    const normal = a + Math.trunc(((src - a) * source) / combined);

    if (!mode) {
      target[offset + i] = normal;
      continue;
    }

    const value = nonSeparable ? (color >>> (8 * i)) & 255 : channel(mode, a, src);
    const blended = a + Math.trunc(((value - a) * source) / combined);
    // Aseprite merges twice at eight-bit precision when the backdrop is translucent.
    const partial = normal + multiply(blended - normal, backdrop);
    target[offset + i] = partial + multiply(blended - partial, overlap);
  }

  target[offset + 3] = combined;
};
