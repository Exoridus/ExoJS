import { Bounds } from '#math/Bounds';
import { Matrix } from '#math/Matrix';
import { Rectangle } from '#math/Rectangle';

describe('Bounds accumulator', () => {
  test('distinguishes empty accumulation from a zero-area point', () => {
    const bounds = new Bounds();

    expect(bounds.isEmpty).toBe(true);
    bounds.addCoords(4, 9);
    expect(bounds.isEmpty).toBe(false);
    expect(bounds.getRect().equals({ x: 4, y: 9, width: 0, height: 0 })).toBe(true);
    bounds.reset();
    expect(bounds.isEmpty).toBe(true);
    expect(bounds.getRect().x).toBe(Infinity);
    expect(bounds.getRect().width).toBe(-Infinity);
    bounds.destroy();
  });

  test('reuses owned rectangle storage and updates it only after mutation', () => {
    const bounds = new Bounds();
    const writes = vi.spyOn(Rectangle.prototype, 'set');

    bounds.addCoords(-7, 13).addCoords(21, -19);
    expect(writes).not.toHaveBeenCalled();
    const rect = bounds.getRect();
    expect(rect.equals({ x: -7, y: -19, width: 28, height: 32 })).toBe(true);
    const calls = writes.mock.calls.length;
    expect(bounds.getRect()).toBe(rect);
    expect(writes).toHaveBeenCalledTimes(calls);
    bounds.addCoords(100, 100);
    expect(bounds.getRect()).toBe(rect);
    expect(rect.right).toBe(100);
    bounds.destroy();
    writes.mockRestore();
  });

  test('destroying an unqueried accumulator has no rectangle to dispose', () => {
    const bounds = new Bounds();
    const destroy = vi.spyOn(Rectangle.prototype, 'destroy');

    bounds.destroy();
    expect(destroy).not.toHaveBeenCalled();
    destroy.mockRestore();
  });

  test.each([
    [1, 0, 0, 0, 1, 0],
    [-2, 0, 17, 0, 3, -18],
    [0, 1, 30, -1, 0, 20],
    [1.5, -0.75, -100, 0.2, -2.5, 31],
    [0, 0, 9, 0, 0, 17],
  ])('matches an independent four-corner affine envelope %j', (a, b, x, c, d, y) => {
    const input = new Rectangle(-7, 9, 23, 18);
    const snapshot = input.clone();
    const matrix = new Matrix(a, b, x, c, d, y);
    const bounds = new Bounds();
    const corners = [
      [-7, 9],
      [16, 9],
      [16, 27],
      [-7, 27],
    ];
    const xs = corners.map(([cx, cy]) => a! * cx! + b! * cy! + x!);
    const ys = corners.map(([cx, cy]) => c! * cx! + d! * cy! + y!);
    bounds.addRect(input, matrix);
    const result = bounds.getRect();

    expect(result.left).toBe(Math.min(...xs));
    expect(result.right).toBeCloseTo(Math.max(...xs), 12);
    expect(result.top).toBe(Math.min(...ys));
    expect(result.bottom).toBeCloseTo(Math.max(...ys), 12);
    expect(input.equals(snapshot)).toBe(true);
    bounds.destroy();
  });
});
