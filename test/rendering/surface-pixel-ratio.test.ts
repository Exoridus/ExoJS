import { resolveSurfacePixelRatio } from '#rendering/RenderBackend';

describe('resolveSurfacePixelRatio', () => {
  test('keeps the pixel ratio while the backing store is logical x pixelRatio', () => {
    expect(resolveSurfacePixelRatio(1408, 1280, 1.1)).toBe(1.1);
    // Integer rounding of the backing store is not a density change, however small the canvas.
    expect(resolveSurfacePixelRatio(1280, 1280.4, 1)).toBe(1);
    expect(resolveSurfacePixelRatio(56, 37, 1.5)).toBe(1.5);
  });

  test('rounds a moved root resolution up to the next quarter', () => {
    expect(resolveSurfacePixelRatio(96, 64, 1)).toBe(1.5);
    expect(resolveSurfacePixelRatio(1664, 1280, 1)).toBe(1.5);
    expect(resolveSurfacePixelRatio(1040, 1280, 1)).toBe(1);
    expect(resolveSurfacePixelRatio(320, 640, 2)).toBe(0.5);
    expect(resolveSurfacePixelRatio(1921, 1280, 1)).toBe(1.5);
    expect(resolveSurfacePixelRatio(1933, 1280, 1)).toBe(1.75);
    expect(resolveSurfacePixelRatio(1, 1000, 1)).toBe(0.25);
  });

  test('falls back to the pixel ratio for an unusable geometry', () => {
    expect(resolveSurfacePixelRatio(Number.NaN, 64, 2)).toBe(2);
    expect(resolveSurfacePixelRatio(96, 0, 2)).toBe(2);
  });
});
