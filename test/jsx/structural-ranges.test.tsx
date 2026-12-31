/** @jsxImportSource @codexo/exojs */
import { bindProperty, unbindProperty } from '#core/bindProperty';
import { computed } from '#core/computed';
import { synchronizeNode } from '#core/nodeDemand';
import { Observable } from '#core/Observable';
import { ReactiveEffect } from '#core/ReactiveEffect';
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
  test('the first item replacement is visible through a row property without another range demand', () => {
    const items = new Observable([{ id: 'a', name: 'Alpha' }]);
    const rows: Label[] = [];
    let reads = 0;
    const range = new ForEach({
      items,
      keyBy: item => item.id,
      render: item => (
        <Label
          text={() => {
            reads++;

            return item().name;
          }}
          ref={node => rows.push(node)}
        />
      ),
    });

    items.value = [{ id: 'a', name: 'Intermediate' }];
    items.value = [{ id: 'a', name: 'Latest' }];
    expect(reads).toBe(1);
    expect(rows[0]!.text).toBe('Latest');
    expect(reads).toBe(2);
    expect(rows).toHaveLength(1);
    expect(rows[0]!.text).toBe('Latest');
    expect(reads).toBe(2);
    range.destroy();
    expect(items.subscriberCount).toBe(0);
  });

  test('direct row reads reconcile same-key objects and reordered indices in the same batch', () => {
    const items = new Observable([
      { id: 'a', name: 'Alpha' },
      { id: 'b', name: 'Beta' },
    ]);
    const rows: Label[] = [];
    const range = new ForEach({
      items: () => items.value,
      keyBy: item => item.id,
      render: (item, index) => <Label text={() => `${index() + 1}. ${item().name}`} ref={node => rows.push(node)} />,
    });
    const [alpha, beta] = rows;

    Observable.batch(() => {
      items.value = [
        { id: 'b', name: 'New Beta' },
        { id: 'a', name: 'New Alpha' },
      ];
      expect(alpha!.text).toBe('2. New Alpha');
      expect(beta!.text).toBe('1. New Beta');
      items.value = [{ id: 'a', name: 'Only Alpha' }];
      expect(alpha!.text).toBe('1. Only Alpha');
      expect(beta!.destroyed).toBe(true);
    });

    expect(range.rangeChildren).toEqual([alpha]);
    expect(rows).toHaveLength(2);
    range.destroy();
  });

  test('equal derived list results preserve cached row readers', () => {
    const trigger = new Observable(0);
    const values = [{ id: 'a', name: 'Alpha' }];
    const rows: Label[] = [];
    const read = vi.fn((item: () => (typeof values)[number]) => item().name);
    const list = computed(() => (trigger.value >= 0 ? values : []));
    const range = new ForEach({
      items: list,
      keyBy: item => item.id,
      render: item => <Label text={() => read(item)} ref={node => rows.push(node)} />,
    });
    expect(rows[0]!.text).toBe('Alpha');
    const before = read.mock.calls.length;
    trigger.value = 1;
    expect(rows[0]!.text).toBe('Alpha');
    expect(read).toHaveBeenCalledTimes(before);
    range.destroy();
    expect(trigger.subscriberCount).toBe(0);
  });

  test('unbinding list ownership stops source updates and destruction preserves borrowed rows', () => {
    const items = new Observable([{ id: 'a', name: 'Alpha' }]);
    const borrowed = new Label('');
    const range = new ForEach({
      items,
      keyBy: item => item.id,
      render: item => {
        bindProperty(borrowed, 'text', () => item().name);

        return borrowed;
      },
    });
    items.value = [{ id: 'a', name: 'Changed' }];
    expect(borrowed.text).toBe('Changed');
    unbindProperty(range, 'items');
    expect(items.subscriberCount).toBe(0);
    items.value = [{ id: 'a', name: 'Ignored' }];
    expect(borrowed.text).toBe('Changed');
    range.destroy();
    expect(borrowed.destroyed).toBe(false);
    expect(borrowed.text).toBe('Changed');
    borrowed.destroy();
  });

  test('retired borrowed row readers keep their snapshots without demanding a failed former list', () => {
    const items = new Observable([{ id: 'a', name: 'Alpha' }]);
    const broken = new Observable(false);
    const borrowed = new Label('');
    const borrowedIndex = new Label('');
    const range = new ForEach({
      items: () => {
        if (broken.value) {
          throw new Error('Former list failed');
        }

        return items.value;
      },
      keyBy: item => item.id,
      render: (item, index) => {
        bindProperty(borrowed, 'text', () => item().name);
        bindProperty(borrowedIndex, 'text', () => String(index()));

        return [borrowed, borrowedIndex];
      },
    });

    items.value = [];
    expect(range.rangeChildren).toHaveLength(0);
    expect(borrowed.destroyed).toBe(false);
    expect(borrowedIndex.destroyed).toBe(false);
    items.value = [
      { id: 'b', name: 'Duplicate one' },
      { id: 'b', name: 'Duplicate two' },
    ];
    expect(() => range.rangeChildren).toThrow(/duplicate key/);
    expect(borrowed.text).toBe('Alpha');

    // This consumer has not read its retired snapshot yet. Its lifetime change
    // must be checked before the former list's now-throwing computed source.
    broken.value = true;
    expect(borrowedIndex.text).toBe('0');
    expect(borrowed.text).toBe('Alpha');
    range.destroy();
    expect([items.subscriberCount, broken.subscriberCount]).toEqual([0, 0]);
    borrowed.destroy();
    borrowedIndex.destroy();
    expect([items.subscriberCount, broken.subscriberCount]).toEqual([0, 0]);
  });

  test('retirement reaction errors do not prevent later rows from being destroyed', () => {
    const items = new Observable([1, 2]);
    const readers: Array<() => number> = [];
    const rows: Panel[] = [];
    const range = new ForEach({
      items,
      keyBy: item => item,
      render: item => {
        readers.push(item);

        return <Panel ref={node => rows.push(node)} />;
      },
    });
    const failure = new Error('Retirement reaction failed');
    let retiring = false;
    const effect = new ReactiveEffect(() => {
      readers[0]!();

      if (retiring) {
        throw failure;
      }
    });

    retiring = true;
    expect(() => range.destroy()).toThrow(failure);
    expect(rows.map(row => row.destroyed)).toEqual([true, true]);
    expect(items.subscriberCount).toBe(0);
    expect(readers.map(read => read())).toEqual([1, 2]);
    effect.destroy();
    expect(() => range.destroy()).not.toThrow();
  });

  test('static factory failures retain their original error when row retirement reactions also throw', () => {
    const factoryFailure = new Error('Primary factory failure');
    const retirementFailure = new Error('Secondary retirement failure');
    let retiring = false;
    let effect: ReactiveEffect | undefined;

    try {
      expect(
        () =>
          new ForEach({
            items: [1],
            keyBy: item => item,
            render: item => {
              effect = new ReactiveEffect(() => {
                item();

                if (retiring) {
                  throw retirementFailure;
                }
              });
              retiring = true;

              throw factoryFailure;
            },
          }),
      ).toThrow(factoryFailure);
    } finally {
      effect?.destroy();
    }
  });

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
    const write = vi.spyOn(first, 'text', 'set');

    items.value = [
      { id: 1, title: 'changed too early' },
      { id: 1, title: 'duplicate' },
    ];
    expect(() => range.rangeChildren).toThrow(/duplicate key/);
    expect(() => first.text).toThrow(/duplicate key/);
    expect(write).not.toHaveBeenCalled();
    expect(first.destroyed).toBe(false);
    items.value = [
      { id: 1, title: 'changed too early' },
      { id: 2, title: 'candidate' },
      { id: 3, title: 'throw' },
    ];
    expect(() => range.rangeChildren).toThrow('row failed');
    expect(() => first.text).toThrow('row failed');
    expect(write).not.toHaveBeenCalled();
    expect(created[1]!.destroyed).toBe(true);
    items.value = [{ id: 1, title: 'recovered' }];
    expect(range.rangeChildren).toEqual([first]);
    expect(first.text).toBe('recovered');
    expect(write).toHaveBeenCalledTimes(1);
    write.mockRestore();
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
