import { Matrix } from '#math/Matrix';
import { Rectangle } from '#math/Rectangle';

describe('Rectangle affine bounds', () => {
  describe.each([
    {
      name: 'fractional shear and reflection with a negative width',
      input: [1.25, -2.5, -4.5, 3.75] as const,
      matrix: [1.5, -0.25, 2.125, 0.75, -2, -0.625] as const,
      expected: [-3.0625, -5.5625, 7.6875, 10.875] as const,
    },
    {
      name: 'rotation and scale with both dimensions negative',
      input: [2, -1, -3, -4] as const,
      matrix: [0, -2, 3, 0.5, 0, -6] as const,
      expected: [5, -6.5, 8, 1.5] as const,
    },
    {
      name: 'a zero-height rectangle transformed into a diagonal line',
      input: [-0.25, 0.75, 2.5, 0] as const,
      matrix: [1, 0.5, 2, -2, 1, 3] as const,
      expected: [2.125, -0.75, 2.5, 5] as const,
    },
    {
      name: 'a singular matrix collapsing every corner to one point',
      input: [-3.25, 2.5, -8.75, 6.125] as const,
      matrix: [0, 0, 2.5, 0, 0, -0.75] as const,
      expected: [2.5, -0.75, 0, 0] as const,
    },
    {
      name: 'large coordinates with translation applied after the linear terms',
      input: [1e16, 1, 2, 2] as const,
      matrix: [1, 1, -1e16, 0, 1, 0] as const,
      expected: [0, 1, 4, 2] as const,
    },
  ])('$name', ({ input, matrix, expected }) => {
    test.each(['in place', 'separate output'] as const)('writes the expected bounds %s', target => {
      const source = new Rectangle(...input);
      const transform = new Matrix(...matrix);
      const output = target === 'in place' ? source : new Rectangle();
      const returned = target === 'in place' ? source.transform(transform) : source.transform(transform, output);

      expect(returned).toBe(output);
      expect([output.x, output.y, output.width, output.height]).toEqual(expected);

      if (target === 'separate output') {
        expect([source.x, source.y, source.width, source.height]).toEqual(input);
      }
    });
  });

  test('notifies the output owner through its position and size changes without notifying the source', () => {
    const sourceChanged = vi.fn();
    const source = new Rectangle(1.25, -2.5, -4.5, 3.75, sourceChanged);
    const transform = new Matrix(1.5, -0.25, 2.125, 0.75, -2, -0.625);
    const states: number[][] = [];
    const output = new Rectangle(0, 0, 0, 0, () => {
      states.push([output.x, output.y, output.width, output.height]);
    });

    source.transform(transform, output);

    expect(states).toEqual([
      [-3.0625, -5.5625, 0, 0],
      [-3.0625, -5.5625, 7.6875, 10.875],
    ]);
    expect(sourceChanged).not.toHaveBeenCalled();

    states.length = 0;
    source.transform(transform, output);
    expect(states).toEqual([]);
  });

  test('signed zero follows affine arithmetic independently of earlier point queries', () => {
    const source = new Rectangle(0, 0, 0, 0);
    const transform = new Matrix(-1, -1, -0, -1, -1, -0);

    for (const previousZero of [0, -0]) {
      source.contains(1, 1);
      source.contains(previousZero, previousZero);

      const output = new Rectangle(1, 1, 1, 1);

      source.transform(transform, output);
      expect(Object.is(output.x, -0)).toBe(true);
      expect(Object.is(output.y, -0)).toBe(true);
      expect(output.width).toBe(0);
      expect(output.height).toBe(0);
    }
  });

  test('the output setter still coalesces signed-zero writes without notifying its owner', () => {
    const onChange = vi.fn();
    const output = new Rectangle(0, 0, 0, 0, onChange);

    new Rectangle(0, 0, 0, 0).transform(new Matrix(-1, -1, -0, -1, -1, -0), output);

    expect(Object.is(output.x, 0)).toBe(true);
    expect(Object.is(output.y, 0)).toBe(true);
    expect(onChange).not.toHaveBeenCalled();
  });
});
