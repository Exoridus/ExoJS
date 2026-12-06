/** @jsxImportSource @codexo/exojs */
import { synchronizeNode } from '#core/nodeDemand';
import { Observable } from '#core/Observable';
import { Conditional } from '#jsx/Conditional';
import { ForEach } from '#jsx/ForEach';
import { Container } from '#rendering/Container';
import { NodeRange } from '#rendering/NodeRange';
import { Label } from '#ui/Label';
import { Panel } from '#ui/Panel';
import { Stack } from '#ui/Stack';

import { useMockGlyphAtlas } from '../support/mock-glyph-atlas';

useMockGlyphAtlas();

describe('native structural ranges', () => {
  test('uses ordinary callback invocation without supplying the range as this', () => {
    const receivers: unknown[] = [];
    const range = new ForEach({
      items: [1],
      keyBy(this: unknown, item) {
        receivers.push(this);

        return item;
      },
      render(this: unknown) {
        receivers.push(this);

        return <Panel width={20} height={10} />;
      },
    });

    expect(receivers).toEqual([undefined, undefined]);
    range.destroy();
  });

  test('keeps keyed row identity, updates item and index readers, and destroys removed JSX rows', () => {
    const items = new Observable([
      { id: 'a', name: 'Alpha' },
      { id: 'b', name: 'Beta' },
    ]);
    const factory = vi.fn((item: () => { id: string; name: string }, index: () => number) => (
      <Label text={() => `${index() + 1}. ${item().name}`} />
    ));
    const range = (<ForEach items={() => items.value} keyBy={item => item.id} render={factory} />) as ForEach<{
      id: string;
      name: string;
    }>;
    const root = new Container();

    root.addChild(range);
    const [alpha, beta] = range.rangeChildren as readonly Label[];

    expect(alpha!.parent).toBe(root);
    expect(beta!.parent).toBe(root);
    expect(alpha!.text).toBe('1. Alpha');
    items.value = [
      { id: 'b', name: 'New Beta' },
      { id: 'a', name: 'New Alpha' },
    ];
    expect(range.rangeChildren).toEqual([beta, alpha]);
    expect(beta!.text).toBe('1. New Beta');
    expect(alpha!.text).toBe('2. New Alpha');
    expect(factory).toHaveBeenCalledTimes(2);
    items.value = [{ id: 'b', name: 'Remaining' }];
    expect(range.rangeChildren).toEqual([beta]);
    expect(alpha!.destroyed).toBe(true);
    root.destroy();
    expect(beta!.destroyed).toBe(true);
    expect(items.subscriberCount).toBe(0);
  });

  test('uses the actual Stack parent with siblings, spacing, empty ranges and constraints', () => {
    const items = new Observable([1, 2]);
    const before = new Panel({ width: 20, height: 10 });
    const after = new Panel({ width: 20, height: 10 });
    const range = (<ForEach items={items} keyBy={item => item} render={() => <Panel width={20} height={10} />} />) as ForEach<number>;
    const stack = new Stack({ spacing: 3, align: 'stretch' });

    stack.setSize(100, 100);
    stack.addChild(before, range, after);
    synchronizeNode(stack);
    const [first, second] = range.rangeChildren as readonly Panel[];

    expect([before.y, first!.y, second!.y, after.y]).toEqual([0, 13, 26, 39]);
    expect([first!.parent, second!.parent]).toEqual([stack, stack]);
    expect(first!.uiWidth).toBe(100);
    stack.setGrow(first!, 1);
    synchronizeNode(stack);
    expect(first!.uiHeight).toBe(61);
    items.value = [];
    synchronizeNode(stack);
    expect(after.y).toBe(13);
    expect(stack.children.filter(node => !(node instanceof NodeRange))).toEqual([before, after]);
    stack.destroy();
  });

  test('creates a conditional branch once per active interval and leaves no empty spacing', () => {
    const open = new Observable(false);
    const factory = vi.fn(() => <Panel width={20} height={10} />);
    const branch = (<Conditional when={() => open.value} render={factory} />) as Conditional;
    const stack = new Stack({ spacing: 4 });
    const before = new Panel({ width: 20, height: 10 });
    const after = new Panel({ width: 20, height: 10 });

    stack.addChild(before, branch, after);
    synchronizeNode(stack);
    expect(after.y).toBe(14);
    expect(factory).not.toHaveBeenCalled();
    open.value = true;
    synchronizeNode(stack);
    const first = branch.rangeChildren[0]!;

    expect(after.y).toBe(28);
    expect(factory).toHaveBeenCalledTimes(1);
    synchronizeNode(stack);
    expect(factory).toHaveBeenCalledTimes(1);
    open.value = false;
    synchronizeNode(stack);
    expect(first.destroyed).toBe(true);
    expect(after.y).toBe(14);
    open.value = true;
    expect(branch.rangeChildren[0]).not.toBe(first);
    expect(factory).toHaveBeenCalledTimes(2);
    stack.destroy();
  });

  test('validates duplicate keys and all factories before publishing changed rows', () => {
    const items = new Observable([{ id: 1, title: 'original' }]);
    const created: Label[] = [];
    const range = new ForEach({
      items,
      keyBy: item => item.id,
      render: item => {
        if (item().id === 3) {
          throw new Error('row failed');
        }

        return <Label text={() => item().title} ref={node => created.push(node)} />;
      },
    });
    const first = range.rangeChildren[0] as Label;

    items.value = [
      { id: 1, title: 'changed too early' },
      { id: 1, title: 'duplicate' },
    ];
    expect(() => range.rangeChildren).toThrow(/duplicate key/);
    expect(first.text).toBe('original');
    expect(first.destroyed).toBe(false);
    items.value = [
      { id: 1, title: 'changed too early' },
      { id: 2, title: 'candidate' },
      { id: 3, title: 'throw' },
    ];
    expect(() => range.rangeChildren).toThrow('row failed');
    expect(first.text).toBe('original');
    expect(created[1]!.destroyed).toBe(true);
    items.value = [{ id: 1, title: 'recovered' }];
    expect(range.rangeChildren).toEqual([first]);
    expect(first.text).toBe('recovered');
    range.destroy();
  });

  test('preserves borrowed nodes, rejects stealing, and moves or detaches a range as one unit', () => {
    const borrowed = new Container();
    const source = new Observable([1]);
    const range = new ForEach({ items: source, keyBy: item => item, render: () => borrowed });
    const firstParent = new Container();
    const secondParent = new Container();

    firstParent.addChild(range);
    expect(borrowed.parent).toBe(firstParent);
    expect(() => secondParent.addChild(borrowed)).toThrow(TypeError);
    secondParent.addChild(range);
    expect(borrowed.parent).toBe(secondParent);
    secondParent.removeChild(range);
    expect(borrowed.parent).toBeNull();
    expect(borrowed.destroyed).toBe(false);
    source.value = [];
    secondParent.addChild(range);
    expect(range.rangeChildren).toHaveLength(0);
    expect(borrowed.parent).toBeNull();
    expect(borrowed.destroyed).toBe(false);
    range.destroy();
    borrowed.destroy();
    firstParent.destroy();
    secondParent.destroy();
  });

  test('retains existing focusable rows and exposes explicitly mutated item values', () => {
    const item = { id: 'one', title: 'before' };
    const source = new Observable([item]);
    const range = new ForEach({
      items: source,
      keyBy: value => value.id,
      render: value => <Label text={() => value().title} focusable />,
    });
    const row = range.rangeChildren[0] as Label;

    row.name = 'local state';
    item.title = 'after';
    source.markChanged();
    expect(range.rangeChildren[0]).toBe(row);
    expect(row.text).toBe('after');
    expect(row.name).toBe('local state');
    expect(row.focusable).toBe(true);
    source.value = [];
    range.destroy();
    expect(source.subscriberCount).toBe(0);
  });
});
