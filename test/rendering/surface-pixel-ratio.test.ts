import { resolveSurfacePixelRatio } from '#rendering/RenderBackend';

describe('resolveSurfacePixelRatio', () => {
  test('keeps the pixel ratio while the backing store is logical x pixelRatio', () => {
    expect(resolveSurfacePixelRatio(1.1, 1.1)).toBe(1.1);
    // 1281 / 1280: the backing store's integer rounding is not a density change.
    expect(resolveSurfacePixelRatio(1281 / 1280, 1)).toBe(1);
  });

  test('rounds a moved root resolution up to the next quarter', () => {
    expect(resolveSurfacePixelRatio(1.5, 1)).toBe(1.5);
    expect(resolveSurfacePixelRatio(1.3, 1)).toBe(1.5);
    expect(resolveSurfacePixelRatio(0.8125, 1)).toBe(1);
    expect(resolveSurfacePixelRatio(0.5, 2)).toBe(0.5);
    expect(resolveSurfacePixelRatio(1921 / 1280, 1)).toBe(1.5);
    expect(resolveSurfacePixelRatio(0.01, 1)).toBe(0.25);
  });

  test('falls back to the pixel ratio for an unusable root resolution', () => {
    expect(resolveSurfacePixelRatio(Number.NaN, 2)).toBe(2);
    expect(resolveSurfacePixelRatio(0, 2)).toBe(2);
  });
});
