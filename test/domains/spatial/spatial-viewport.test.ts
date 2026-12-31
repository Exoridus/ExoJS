import { describe, expect, test } from 'vitest';

import { writeSpatialPixelViewport } from '#rendering/3d/rendering/spatialViewport';

describe('shared spatial pixel viewport conversion', () => {
  test.each([
    { width: 64, height: 64, x: 0.999, y: 0.999, extent: 0.001, expected: { x: 63, y: 63, width: 1, height: 1 } },
    { width: 1, height: 1, x: 0.999, y: 0.999, extent: 0.001, expected: { x: 0, y: 0, width: 1, height: 1 } },
    { width: 3, height: 5, x: 0.999, y: 0.999, extent: 0.001, expected: { x: 2, y: 4, width: 1, height: 1 } },
    { width: 64, height: 64, x: 0, y: 0, extent: Number.MIN_VALUE, expected: { x: 0, y: 0, width: 1, height: 1 } },
    { width: 64, height: 32, x: 0.5, y: 0.5, extent: Number.MIN_VALUE, expected: { x: 32, y: 16, width: 1, height: 1 } },
    { width: 64, height: 64, x: 0.8, y: 0.8, extent: 0.2, expected: { x: 51, y: 51, width: 13, height: 13 } },
  ])('keeps positive viewports within $width × $height target pixels', entry => {
    const out = { x: 0, y: 0, width: 0, height: 0 };
    writeSpatialPixelViewport(out, { x: entry.x, y: entry.y, width: entry.extent, height: entry.extent }, entry.width, entry.height);
    expect(out).toEqual(entry.expected);
    expect(out.x + out.width).toBeLessThanOrEqual(entry.width);
    expect(out.y + out.height).toBeLessThanOrEqual(entry.height);
  });

  test('retains existing rounded split-screen boundaries without gaps', () => {
    const left = { x: 0, y: 0, width: 0, height: 0 };
    const right = { ...left };
    writeSpatialPixelViewport(left, { x: 0, y: 0, width: 0.5, height: 1 }, 65, 33);
    writeSpatialPixelViewport(right, { x: 0.5, y: 0, width: 0.5, height: 1 }, 65, 33);
    expect(left).toEqual({ x: 0, y: 0, width: 33, height: 33 });
    expect(right).toEqual({ x: 33, y: 0, width: 32, height: 33 });
  });

  test('rejects invalid target extents and normalized bounds before changing the output', () => {
    const out = { x: 2, y: 3, width: 4, height: 5 };
    const original = { ...out };
    const full = { x: 0, y: 0, width: 1, height: 1 };

    for (const invalid of [0, -1, 0.5, Infinity, NaN, Number.MAX_SAFE_INTEGER + 1]) {
      expect(() => writeSpatialPixelViewport(out, full, invalid, 64)).toThrow('target dimensions');
      expect(() => writeSpatialPixelViewport(out, full, 64, invalid)).toThrow('target dimensions');
      expect(out).toEqual(original);
    }

    for (const viewport of [
      { ...full, x: -0.01 },
      { ...full, y: -0.01 },
      { ...full, x: 1, width: Number.MIN_VALUE },
      { ...full, y: 1, height: Number.MIN_VALUE },
      { ...full, width: 0 },
      { ...full, height: 0 },
      { ...full, width: 1.01 },
      { ...full, height: 1.01 },
      { ...full, x: NaN },
      { ...full, y: Infinity },
      { ...full, width: Infinity },
      { ...full, height: NaN },
    ]) {
      expect(() => writeSpatialPixelViewport(out, viewport, 64, 64)).toThrow('normalized bounds');
      expect(out).toEqual(original);
    }
  });
});
