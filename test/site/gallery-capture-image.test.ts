// @vitest-environment node
import { describe, expect, it } from 'vitest';

import { hasVisibleCanvasContent } from '../../site/scripts/gallery-capture-image';

type Rgba = readonly [number, number, number, number];

const image = (color: Rgba) => {
  const width = 701;
  const height = 394;
  const data = new Uint8ClampedArray(width * height * 4);

  for (let index = 0; index < data.length; index += 4) {
    data.set(color, index);
  }

  return { width, height, data };
};

const rectangle = (pixels: ReturnType<typeof image>, x: number, y: number, width: number, height: number, color: Rgba): void => {
  for (let row = y; row < y + height; row++) {
    for (let column = x; column < x + width; column++) {
      pixels.data.set(color, (row * pixels.width + column) * 4);
    }
  }
};

describe('gallery capture image validation', () => {
  it('accepts a sparse sprite occupying less than one percent of the canvas', () => {
    const pixels = image([18, 24, 29, 255]);
    rectangle(pixels, 335, 183, 30, 28, [255, 190, 55, 255]);
    expect(hasVisibleCanvasContent(pixels)).toBe(true);
  });

  it.each<Rgba>([
    [0, 0, 0, 255],
    [255, 255, 255, 255],
    [18, 24, 29, 255],
    [0, 0, 0, 0],
  ])('rejects a uniform canvas with RGBA %i,%i,%i,%i', (...color) => {
    expect(hasVisibleCanvasContent(image(color))).toBe(false);
  });

  it('does not mistake clipped frame edges for scene content', () => {
    const pixels = image([18, 24, 29, 255]);
    rectangle(pixels, 0, 0, pixels.width, 4, [255, 255, 255, 255]);
    rectangle(pixels, 0, pixels.height - 4, pixels.width, 4, [255, 255, 255, 255]);
    rectangle(pixels, 0, 0, 4, pixels.height, [255, 255, 255, 255]);
    rectangle(pixels, pixels.width - 4, 0, 4, pixels.height, [255, 255, 255, 255]);
    expect(hasVisibleCanvasContent(pixels)).toBe(false);
  });

  it('rejects isolated pixel noise', () => {
    const pixels = image([18, 24, 29, 255]);

    for (let index = 0; index < 16; index++) {
      rectangle(pixels, 20 + index * 25, 150, 1, 1, [255, 255, 255, 255]);
    }

    expect(hasVisibleCanvasContent(pixels)).toBe(false);
  });

  it('ignores hidden RGB values in transparent pixels', () => {
    const pixels = image([0, 0, 0, 0]);
    rectangle(pixels, 335, 183, 30, 28, [255, 190, 55, 0]);
    expect(hasVisibleCanvasContent(pixels)).toBe(false);
  });

  it('recognizes visible alpha contrast on a transparent canvas', () => {
    const pixels = image([0, 0, 0, 0]);
    rectangle(pixels, 335, 183, 30, 28, [0, 0, 0, 255]);
    expect(hasVisibleCanvasContent(pixels)).toBe(true);
  });
});
