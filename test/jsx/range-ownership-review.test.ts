import type { LoaderScope } from '#assets/LoaderScope';
import { Observable } from '#core/Observable';
import { Conditional } from '#jsx/Conditional';
import { ForEach } from '#jsx/ForEach';
import { jsx } from '#jsx/jsx';
import { Container } from '#rendering/Container';
import type { RenderNode } from '#rendering/RenderNode';
import { Panel } from '#ui/Panel';

describe('independent native range ownership review', () => {
  test('structural child queries synchronize pending list changes', () => {
    const items = new Observable([1]);
    const range = new ForEach({ items, keyBy: item => item, render: () => jsx(Panel, { width: 20, height: 10 }) });
    const sentinel = new Container();
    const root = new Container();
    root.addChild(range, sentinel);
    expect(root.getChildIndex(sentinel)).toBe(2);
    items.value = [];
    expect(root.getChildAt(1)).toBe(sentinel);
    expect(root.getChildIndex(sentinel)).toBe(1);
    root.destroy();
  });

  test('swapChildren moves range units and rejects independently moving owned rows', () => {
    const range = new ForEach({ items: [1], keyBy: item => item, render: () => jsx(Panel, { width: 20, height: 10 }) });
    const sibling = new Container();
    const root = new Container();
    root.addChild(range, sibling);
    const row = range.rangeChildren[0]!;
    expect(() => root.swapChildren(row, sibling)).toThrow(TypeError);
    root.swapChildren(range, sibling);
    expect(root.children).toEqual([sibling, range, row]);
    root.destroy();
  });

  test('partial bulk removal cannot orphan rows, while removing the whole range remains valid', () => {
    const range = new ForEach({ items: [1, 2], keyBy: item => item, render: () => jsx(Panel, { width: 20, height: 10 }) });
    const root = new Container();
    root.addChild(range);
    const before = root.children;
    expect(() => root.removeChildren(1, 2)).toThrow(TypeError);
    expect(root.children).toEqual(before);
    root.removeChildren();
    expect(range.parent).toBeNull();
    expect(range.rangeChildren.every(row => row.parent === null)).toBe(true);
    range.destroy();
    root.destroy();
  });

  test('nested transparent ranges contribute their visible row bounds and hits', () => {
    const row = new Panel({ width: 20, height: 10 });
    row.setPosition(7, 9);
    const inner = new Conditional({ when: true, render: () => row });
    const outer = new Conditional({ when: true, render: () => inner });
    const root = new Container();
    root.addChild(outer);
    const bounds = outer.getBounds();
    expect([bounds.x, bounds.y, bounds.width, bounds.height]).toEqual([7, 9, 20, 10]);
    expect(outer.contains(10, 10)).toBe(true);
    expect(outer.contains(40, 40)).toBe(false);
    root.destroy();
    inner.destroy();
    row.destroy();
  });

  test('a later attachment validation failure retains the previous published range', () => {
    class RejectingPanel extends Panel {
      public override _validateAssetScope(_scope: LoaderScope | null): void {
        throw new Error('incompatible scope');
      }
    }

    const created: RenderNode[] = [];
    const items = new Observable([1]);
    const range = new ForEach({
      items,
      keyBy: item => item,
      render: item => {
        const node = jsx(item() === 3 ? RejectingPanel : Panel, { width: 20, height: 10 });
        created.push(node);

        return node;
      },
    });
    const root = new Container();
    root.addChild(range);
    const original = range.rangeChildren[0]!;
    const before = root.children;
    const detach = vi.spyOn(original, '_setParent');
    items.value = [2, 3];
    expect(() => range.rangeChildren).toThrow('incompatible scope');
    expect(original.destroyed).toBe(false);
    expect(original.parent).toBe(root);
    expect(detach).not.toHaveBeenCalled();
    expect(created.slice(1).every(node => node.destroyed)).toBe(true);
    items.value = [1];
    expect(root.children).toEqual(before);
    root.destroy();
  });

  test('a range reparent validates row assets before detaching the existing tree', () => {
    let reject = false;

    class ScopedPanel extends Panel {
      public override _validateAssetScope(scope: LoaderScope | null): void {
        if (reject) {
          throw new Error('incompatible scope');
        }

        super._validateAssetScope(scope);
      }
    }

    const range = new Conditional({ when: true, render: () => jsx(ScopedPanel, { width: 10, height: 10 }) });
    const oldRoot = new Container().addChild(range);
    const newRoot = new Container();
    const row = range.rangeChildren[0]!;
    const detach = vi.spyOn(row, '_setParent');
    reject = true;
    expect(() => newRoot.addChild(range)).toThrow('incompatible scope');
    expect(range.parent).toBe(oldRoot);
    expect(row.parent).toBe(oldRoot);
    expect(newRoot.children).toEqual([]);
    expect(detach).not.toHaveBeenCalled();
    reject = false;
    oldRoot.destroy();
    newRoot.destroy();
  });

  test('an internal range move cannot authorize reentrant theft of another range row', () => {
    class WatchingContainer extends Container {
      public changed: (() => void) | null = null;

      protected override _onChildListChanged(): void {
        this.changed?.();
      }
    }

    const items = new Observable([1]);
    const updating = new ForEach({ items, keyBy: item => item, render: () => jsx(Panel, { width: 10, height: 10 }) });
    const separate = new ForEach({ items: [1], keyBy: item => item, render: () => jsx(Panel, { width: 10, height: 10 }) });
    const root = new WatchingContainer();
    const otherRoot = new Container();
    const thief = new Container();
    root.addChild(updating);
    otherRoot.addChild(separate);
    const protectedRow = separate.rangeChildren[0]!;
    let caught: unknown;

    root.changed = (): void => {
      root.changed = null;

      try {
        thief.addChild(protectedRow);
      } catch (error) {
        caught = error;
      }
    };

    items.value = [1, 2];
    expect(updating.rangeChildren).toHaveLength(2);
    expect(caught).toBeInstanceOf(TypeError);
    expect(protectedRow.parent).toBe(otherRoot);
    root.destroy();
    otherRoot.destroy();
    thief.destroy();
  });

  test('detached ranges reject indirect logical ownership cycles before publication', () => {
    const active = new Observable(false);
    const outer = new Conditional({ when: false, render: () => null });
    const inner = new Conditional({ when: active, render: () => outer });
    outer._setRangeChildren([inner]);
    active.value = true;
    expect(() => inner.rangeChildren).toThrow('ancestor');
    active.value = false;
    expect(inner.rangeChildren).toEqual([]);
    expect(outer.rangeChildren).toEqual([inner]);
    outer.destroy();
    inner.destroy();
  });

  test('mixed native and range ownership cannot form a cycle through addChild', () => {
    const content = new Container();
    const nested = new Container();
    content.addChild(nested);
    const range = new Conditional({ when: true, render: () => content });
    expect(() => nested.addChild(range)).toThrow('ancestor');
    expect(range.parent).toBeNull();
    expect(nested.children).toEqual([]);
    range.destroy();
    content.destroy();
  });
});
