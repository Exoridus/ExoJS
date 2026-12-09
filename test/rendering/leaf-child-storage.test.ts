import { Loader } from '#assets/Loader';
import { Component } from '#core/Component';
import type { ComponentAnchor } from '#core/ComponentRuntime';
import { Container } from '#rendering/Container';
import type { RenderNode } from '#rendering/RenderNode';
import { Sprite } from '#rendering/sprite/Sprite';

interface ChildStorage {
  readonly children: readonly RenderNode[] | null;
  readonly childrenView: readonly RenderNode[] | null;
  readonly paintChildrenView: readonly RenderNode[] | null;
  readonly childIndexView: ReadonlyMap<RenderNode, number> | null;
}

// Storage inspection qualifies the no-child-array contract independently of
// public snapshots: an empty cached snapshot could otherwise hide an allocation.
const storage = (node: Container): ChildStorage | undefined => (node as unknown as { readonly _childState?: ChildStorage })._childState;

const expectEmptyStorage = (node: Container, empty: readonly RenderNode[]): void => {
  expect(node.children).toBe(empty);
  expect(node._childrenInPaintOrder()).toBe(empty);
  expect(node._hasRenderChildren()).toBe(false);
  expect(storage(node)).toMatchObject({ children: null, childrenView: null, paintChildrenView: null, childIndexView: null });
};

describe('lazy child storage for renderable leaves', () => {
  test('parent listeners survive attachment and removal without a child collection', () => {
    const leaf = new Sprite();
    const owner = new Container();
    const empty = owner.children;
    const changed = vi.fn();
    leaf._addParentChangeListener(changed);

    expectEmptyStorage(leaf, empty);
    owner.addChild(leaf);
    expect(changed).toHaveBeenCalledTimes(1);
    expectEmptyStorage(leaf, empty);
    owner.removeChild(leaf);
    expect(changed).toHaveBeenCalledTimes(2);
    expectEmptyStorage(leaf, empty);

    leaf._removeParentChangeListener(changed);
    leaf.destroy();
    expectEmptyStorage(leaf, empty);
    owner.destroy();
  });

  test('an explicit asset scope and component anchor do not allocate empty collections', () => {
    const loader = new Loader();
    const scope = loader.createScope();
    const leaf = new Sprite();
    const empty = leaf.children;
    const anchor: ComponentAnchor = { componentRuntime: () => null };
    const destroyed = vi.fn();
    class Tag extends Component {
      public override onDestroy(): void {
        destroyed();
      }
    }

    leaf._setAssetScope(scope);
    expectEmptyStorage(leaf, empty);
    leaf._setComponentAnchor(anchor);
    const component = leaf.addComponent(new Tag());
    const visited: Component[] = [];
    leaf._forEachComponent(value => visited.push(value));
    expect(visited).toEqual([component]);
    expect(leaf._componentAnchor()).toBe(anchor);
    expect(leaf._getAssetScope()).toBe(scope);
    expectEmptyStorage(leaf, empty);

    leaf.destroy();
    leaf.destroy();
    expect(destroyed).toHaveBeenCalledTimes(1);
    expectEmptyStorage(leaf, empty);
    loader.destroy();
  });

  test.each([false, true])('empty reads and rejected insertions do not allocate child state (listener: %s)', listener => {
    const leaf = new Sprite();
    const other = new Sprite();
    const empty = other.children;

    if (listener) {
      leaf._addParentChangeListener(() => undefined);
    }

    expect(leaf.children).toBe(empty);
    expect(leaf._childrenInPaintOrder()).toBe(empty);
    expect(Object.isFrozen(empty)).toBe(true);
    expect(() => leaf.getChildIndex(other)).toThrow('not a child');
    expect(() => leaf.getChildAt(0)).toThrow('does not exist');
    expect(() => leaf.addChildAt(other, 1)).toThrow('out of bounds');
    expect(() => leaf.setChildIndex(other, 0)).toThrow('out of bounds');
    expect(() => leaf.swapChildren(other, leaf)).toThrow('not a child');
    leaf.addChild(leaf);
    leaf.removeChildAt(0);
    leaf.removeChildren();

    if (listener) {
      expectEmptyStorage(leaf, empty);
    } else {
      expect(leaf).not.toHaveProperty('_childState');
    }

    leaf.destroy();
    other.destroy();
  });

  test('the first child materializes one mutable list and preserves ordering snapshots', () => {
    const loader = new Loader();
    const scope = loader.createScope();
    const parent = new Sprite();
    const first = new Sprite();
    const second = new Sprite();
    const empty = parent.children;
    parent._setAssetScope(scope);
    parent._addParentChangeListener(() => undefined);
    expectEmptyStorage(parent, empty);

    parent.addChild(first);
    const list = storage(parent)!.children;
    const firstSnapshot = parent.children;
    expect(list).toEqual([first]);
    expect(list).not.toBe(firstSnapshot);
    expect(Object.isFrozen(list)).toBe(false);
    expect(Object.isFrozen(firstSnapshot)).toBe(true);
    expect(first._getAssetScope()).toBe(scope);

    parent.addChildAt(second, 0);
    expect(storage(parent)!.children).toBe(list);
    expect(parent.children).toEqual([second, first]);
    expect(firstSnapshot).toEqual([first]);
    expect(parent.getChildIndex(first)).toBe(1);
    parent.addChildAt(first, 0);
    expect(parent.children).toEqual([first, second]);
    parent.swapChildren(first, second);
    expect(parent.children).toEqual([second, first]);
    parent.setChildIndex(first, 0);
    expect(parent.children).toEqual([first, second]);
    expect(parent.getChildIndex(first)).toBe(0);

    parent.removeChildAt(0);
    expect(first.parent).toBeNull();
    parent.removeChildren();
    expect(parent.children).toBe(empty);
    expect(parent._childrenInPaintOrder()).toBe(empty);
    expect(storage(parent)!.childIndexView).toBeNull();
    expect(storage(parent)!.children).toBe(list);
    parent.addChild(first, second);
    expect(storage(parent)!.children).toBe(list);
    parent.destroy();
    expect(first.destroyed).toBe(true);
    expect(second.destroyed).toBe(true);
    loader.destroy();
  });
});
