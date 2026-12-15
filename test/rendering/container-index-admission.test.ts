import { Container } from '#rendering/Container';
import { Sprite } from '#rendering/sprite/Sprite';

describe('structural index admission', () => {
  test.each([-1, 0.5, Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY])(
    'rejects invalid index %s before changing ownership or order',
    index => {
      const parent = new Container();
      const source = new Container();
      const first = new Sprite();
      const second = new Sprite();
      const moving = new Sprite();
      parent.addChild(first, second);
      source.addChild(moving);
      const snapshot = parent.children;

      try {
        expect(() => parent.addChildAt(moving, index)).toThrow('out of bounds');
        expect(() => parent.setChildIndex(second, index)).toThrow('out of bounds');
        expect(() => parent.getChildAt(index)).toThrow('does not exist');
        expect(() => parent.removeChildAt(index)).toThrow(RangeError);
        expect(() => parent.removeChildren(index, 2)).toThrow('acceptable range');
        expect(() => parent.removeChildren(0, index)).toThrow('acceptable range');
        expect(parent.children).toBe(snapshot);
        expect(parent.children).toEqual([first, second]);
        expect(first.parent).toBe(parent);
        expect(second.parent).toBe(parent);
        expect(source.children).toEqual([moving]);
        expect(moving.parent).toBe(source);
      } finally {
        parent.destroy();
        source.destroy();
      }
    },
  );

  test('an absent nonnegative integer removal preserves snapshots and child links', () => {
    const parent = new Container();
    const child = new Sprite();

    try {
      expect(parent.removeChildAt(0)).toBe(parent);
      parent.addChild(child);
      const snapshot = parent.children;
      expect(parent.removeChildAt(1)).toBe(parent);
      expect(parent.children).toBe(snapshot);
      expect(child.parent).toBe(parent);
      parent.removeChildAt(0);
      expect(parent.children).toHaveLength(0);
      expect(child.parent).toBeNull();
    } finally {
      parent.destroy();
      child.destroy();
    }
  });
});
