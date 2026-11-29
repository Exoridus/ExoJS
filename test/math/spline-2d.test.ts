import { Spline2D } from '#math/Spline2D';
import { Vector } from '#math/Vector';

describe('Spline2D', () => {
  test('gives each linear segment equal parameter span and measures its exact distance', () => {
    const path = Spline2D.linear([
      { x: 0, y: 0 },
      { x: 3, y: 0 },
      { x: 3, y: 4 },
    ]);

    expect(path.length).toBe(7);
    expect(path.positionAt(0.25)).toMatchObject({ x: 1.5, y: 0 });
    expect(path.positionAt(0.5)).toMatchObject({ x: 3, y: 0 });
    expect(path.tangentAt(0.5)).toMatchObject({ x: 0, y: 1 });
    expect(path.positionAtDistance(3.5)).toMatchObject({ x: 3, y: 0.5 });
    expect(path.tangentAtDistance(3)).toMatchObject({ x: 0, y: 1 });
    expect(path.positionAt(-1)).toMatchObject({ x: 0, y: 0 });
    expect(path.positionAtDistance(20)).toMatchObject({ x: 3, y: 4 });
  });

  test('includes the closing segment of a closed linear path', () => {
    const path = Spline2D.linear(
      [
        { x: 0, y: 0 },
        { x: 3, y: 0 },
        { x: 3, y: 4 },
      ],
      { closed: true },
    );

    expect(path.length).toBe(12);
    expect(path.positionAt(1)).toMatchObject({ x: 0, y: 0 });
    expect(path.positionAtDistance(9.5)).toMatchObject({ x: 1.5, y: 2 });
    expect(path.tangentAt(1)).toMatchObject({ x: -0.6, y: -0.8 });
  });

  test('uses the outgoing tangent at a normalized waypoint despite floating-point rounding', () => {
    const points = Array.from({ length: 23 }, (_, index) => ({ x: Math.min(index, 15), y: Math.max(index - 15, 0) }));
    const path = Spline2D.linear(points);

    expect(path.positionAt(15 / 22)).toMatchObject({ x: 15, y: 0 });
    expect(path.tangentAt(15 / 22)).toMatchObject({ x: 0, y: 1 });
  });

  test('evaluates quadratic Bezier positions and unit tangents', () => {
    const path = Spline2D.quadratic({ x: 0, y: 0 }, { x: 1, y: 2 }, { x: 2, y: 0 });

    expect(path.positionAt(0.5)).toMatchObject({ x: 1, y: 1 });
    expect(path.tangentAt(0.5)).toMatchObject({ x: 1, y: 0 });
    expect(path.positionAt(1)).toMatchObject({ x: 2, y: 0 });
  });

  test('approximates a cubic Bezier length and preserves its endpoints', () => {
    const path = Spline2D.cubic({ x: 0, y: 0 }, { x: 0, y: 2 }, { x: 2, y: 2 }, { x: 2, y: 0 });

    expect(path.length).toBeCloseTo(4, 3);
    expect(path.positionAt(0.5)).toMatchObject({ x: 1, y: 1.5 });
    expect(path.positionAtDistance(path.length / 2).x).toBeCloseTo(1, 10);
    expect(path.tangentAtDistance(path.length)).toMatchObject({ x: 0, y: -1 });
  });

  test('inverts distance on a curve with uneven parameter speed', () => {
    const path = Spline2D.cubic({ x: 0, y: 0 }, { x: 0, y: 0 }, { x: 0, y: 0 }, { x: 8, y: 0 });

    expect(path.positionAt(0.5).x).toBe(1);
    expect(path.positionAtDistance(2.5).x).toBeCloseTo(2.5, 2);
    expect(path.tangentAt(0)).toMatchObject({ x: 0, y: 0 });
  });

  test('interpolates uneven Catmull-Rom waypoints with a continuous tangent direction', () => {
    const path = Spline2D.catmullRom([
      { x: 0, y: 0 },
      { x: 1, y: 0 },
      { x: 1, y: 9 },
    ]);

    expect(path.positionAt(0.25)).toMatchObject({ x: 0.53125, y: -0.09375 });
    expect(path.positionAt(0.5)).toMatchObject({ x: 1, y: 0 });
    expect(path.positionAt(1)).toMatchObject({ x: 1, y: 9 });
    expect(path.tangentAt(0.5).x).toBeCloseTo(Math.SQRT1_2, 10);
    expect(path.tangentAt(0.5 - 1e-7).y).toBeCloseTo(Math.SQRT1_2, 5);
  });

  test('closes Catmull-Rom paths with the same position and tangent at the seam', () => {
    const path = Spline2D.catmullRom(
      [
        { x: 0, y: 0 },
        { x: 2, y: 0 },
        { x: 2, y: 2 },
        { x: 0, y: 2 },
      ],
      {
        closed: true,
      },
    );

    expect(path.positionAt(0.75)).toMatchObject({ x: 0, y: 2 });
    expect(path.positionAtDistance(path.length)).toMatchObject({ x: 0, y: 0 });
    expect(path.tangentAt(0).x).toBeCloseTo(Math.SQRT1_2, 10);
    expect(path.tangentAt(1).y).toBeCloseTo(-Math.SQRT1_2, 10);
    expect(path.tangentAt(1)).toEqual(path.tangentAt(0));
  });

  test('skips coincident linear segments when locating an interior distance', () => {
    const path = Spline2D.linear([
      { x: 0, y: 0 },
      { x: 3, y: 0 },
      { x: 3, y: 0 },
      { x: 3, y: 4 },
    ]);

    expect(path.tangentAt(0.5)).toMatchObject({ x: 0, y: 0 });
    expect(path.positionAtDistance(3)).toMatchObject({ x: 3, y: 0 });
    expect(path.tangentAtDistance(3)).toMatchObject({ x: 0, y: 1 });
  });

  test('keeps coincident Catmull-Rom waypoints stationary', () => {
    const path = Spline2D.catmullRom([
      { x: 0, y: 0 },
      { x: 0, y: 0 },
      { x: 5, y: 0 },
    ]);

    expect(path.length).toBe(5);
    expect(path.positionAt(0.25)).toMatchObject({ x: 0, y: 0 });
    expect(path.tangentAt(0.25)).toMatchObject({ x: 0, y: 0 });
    expect(path.tangentAtDistance(2)).toMatchObject({ x: 1, y: 0 });
  });

  test('samples a singleton and a wholly collapsed curve consistently', () => {
    const point = { x: 4, y: -2 };
    const paths = [Spline2D.linear([point], { closed: true }), Spline2D.catmullRom([point]), Spline2D.quadratic(point, point, point)];

    for (const path of paths) {
      expect(path.length).toBe(0);
      expect(path.positionAt(0.5)).toMatchObject(point);
      expect(path.positionAtDistance(10)).toMatchObject(point);
      expect(path.tangentAtDistance(0)).toMatchObject({ x: 0, y: 0 });
    }
  });

  test('takes a point snapshot and returns independent results unless given an output', () => {
    const start = new Vector(0, 0);
    const end = new Vector(6, 0);
    const points = [start, end];
    const path = Spline2D.linear(points);
    const saved = path.positionAt(0.5);

    start.set(-10, -10);
    points.pop();
    expect(path.positionAt(Number.NaN, start)).toBe(start);
    expect(start).toMatchObject({ x: 0, y: 0 });
    expect(path.positionAtDistance(6, end)).toBe(end);
    expect(end).toMatchObject({ x: 6, y: 0 });
    end.set(100, 100);
    expect(path.positionAt(1)).toMatchObject({ x: 6, y: 0 });
    expect(path.tangentAt(0.25, end)).toBe(end);
    expect(path.tangentAtDistance(2, end)).toBe(end);
    expect(saved).toMatchObject({ x: 3, y: 0 });
    expect(path.length).toBe(6);
  });

  test('rejects empty paths and non-finite coordinates', () => {
    expect(() => Spline2D.linear([])).toThrow();
    expect(() => Spline2D.catmullRom([])).toThrow();
    expect(() => Spline2D.quadratic({ x: 0, y: 0 }, { x: Infinity, y: 0 }, { x: 1, y: 0 })).toThrow();
  });

  test('normalizes large but finite derivatives without overflow', () => {
    const path = Spline2D.quadratic({ x: 0, y: 0 }, { x: 5e307, y: 0 }, { x: 0, y: 0 });

    expect(path.tangentAt(0)).toMatchObject({ x: 1, y: 0 });
    expect(path.tangentAt(0.25)).toMatchObject({ x: 1, y: 0 });
    expect(path.tangentAt(0.95)).toMatchObject({ x: -1, y: 0 });
    expect(path.tangentAt(1)).toMatchObject({ x: -1, y: 0 });
  });
});
