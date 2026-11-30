import { describe, expect, it } from 'vitest';

import { fitFloatingPreview, snapFloatingPreview } from '../../site/src/lib/preview-presentation';

describe('floating preview viewport bounds', () => {
  it('fits above a keyboard and open tools drawer within safe areas', () => {
    const viewport = { left: 0, top: 32, width: 390, height: 400, bottomInset: 160 };
    const rect = fitFloatingPreview({ x: 300, y: 700 }, viewport);
    expect(rect.x).toBeGreaterThanOrEqual(8);
    expect(rect.x + rect.width).toBeLessThanOrEqual(382);
    expect(rect.y).toBeGreaterThanOrEqual(40);
    expect(rect.y + rect.height).toBeLessThanOrEqual(264);
    expect(rect.width / rect.height).toBeCloseTo(16 / 9);
  });

  it('keeps all four corners outside physical display cutouts', () => {
    const viewport = { left: 0, top: 0, width: 844, height: 390, bottomInset: 34, safeLeft: 44, safeRight: 44, safeTop: 6, safeBottom: 21 };
    const topLeft = snapFloatingPreview({ x: 0, y: 0 }, viewport);
    const bottomRight = snapFloatingPreview({ x: 900, y: 400 }, viewport);
    expect(topLeft.x).toBe(52);
    expect(topLeft.y).toBe(14);
    expect(bottomRight.x + bottomRight.width).toBe(792);
    expect(bottomRight.y + bottomRight.height).toBe(327);
  });

  it('snaps to a nearby corner without changing the viewport or source aspect ratio', () => {
    const viewport = { left: 10, top: 20, width: 430, height: 720, bottomInset: 36 };
    const rect = snapFloatingPreview({ x: 0, y: 600 }, viewport);
    expect(rect.x).toBe(18);
    expect(rect.y + rect.height).toBe(696);
  });
});
