import { bindProperty } from '#core/bindProperty';
import { Observable } from '#core/Observable';
import { KeyEvent } from '#input/KeyEvent';
import { Keyboard } from '#input/types';
import { Text } from '#rendering/text/Text';
import { Dropdown } from '#ui/Dropdown';
import { UIRoot } from '#ui/UIRoot';
import { Widget } from '#ui/Widget';

import { useMockGlyphAtlas } from '../support/mock-glyph-atlas';

useMockGlyphAtlas();

describe('Dropdown item replacement', () => {
  test.each([false, true])('self-assignment preserves entries and selection with open=%s', open => {
    const items = [
      { label: 'Low', value: 'low' },
      { label: 'Medium', value: 'medium' },
      { label: 'High', value: 'high' },
    ];
    const dropdown = new Dropdown({ items, selectedIndex: 1 });
    const changed = vi.fn();
    dropdown.onChange.add(changed);

    if (open) {
      dropdown.open();
      dropdown.onKeyDown.dispatch(new KeyEvent('keydown', Keyboard.Down, dropdown));
    }

    expect(dropdown.setItems(dropdown.items)).toBe(dropdown);
    expect(dropdown.items).toEqual(items);
    expect(dropdown.selectedValue).toBe('medium');
    expect(dropdown.highlightedIndex).toBe(open ? 2 : -1);
    expect(dropdown.isOpen).toBe(open);
    expect(changed).not.toHaveBeenCalled();
    dropdown.destroy();
  });

  test('self-assignment refreshes labels from shared item objects', () => {
    const item = { label: 'Before', value: 1 };
    const dropdown = new Dropdown({ items: [item], selectedIndex: 0 });
    const label = dropdown.children.find((child): child is Text => child instanceof Text)!;

    item.label = 'After';
    dropdown.setItems(dropdown.items);

    expect(label.text).toBe('After');
    const row = dropdown.listNode.children.find((child): child is Widget => child instanceof Widget)!;
    expect(row.children.find((child): child is Text => child instanceof Text)?.text).toBe('After');
    dropdown.destroy();
  });

  test('the writable property preserves replacement semantics and releases old rows', () => {
    const dropdown = new Dropdown({
      items: [
        { label: 'First', value: 1 },
        { label: 'Second', value: 2 },
        { label: 'Third', value: 3 },
      ],
      selectedIndex: 2,
      width: 180,
      height: 36,
    });
    const root = new UIRoot();
    root.addChild(dropdown);
    dropdown.open();
    const oldRows = dropdown.listNode.children.filter((child): child is Widget => child instanceof Widget);
    const changed = vi.fn();
    dropdown.onChange.add(changed);

    dropdown.items = [
      { label: 'New first', value: 4 },
      { label: 'New last', value: 5 },
    ];

    expect(dropdown.selectedIndex).toBe(1);
    expect(dropdown.selectedValue).toBe(5);
    expect(dropdown.highlightedIndex).toBe(1);
    expect(dropdown.isOpen).toBe(true);
    expect(oldRows.every(row => row.destroyed && row.parent === null)).toBe(true);
    expect(oldRows.every(row => row.onPointerOver.count === 0 && row.onPointerOut.count === 0 && row.onPointerTap.count === 0)).toBe(true);
    const rows = dropdown.listNode.children.filter((child): child is Widget => child instanceof Widget);
    expect(rows).toHaveLength(2);
    expect(rows.map(row => [row.uiWidth, row.uiHeight, row.y])).toEqual([
      [172, 36, 4],
      [172, 36, 40],
    ]);

    const currentItems = dropdown.items;
    dropdown.items = currentItems;
    expect(dropdown.selectedValue).toBe(5);
    dropdown.items = [];
    expect(dropdown.selectedIndex).toBe(-1);
    expect(dropdown.selectedValue).toBeNull();
    expect(dropdown.highlightedIndex).toBe(-1);
    expect(dropdown.isOpen).toBe(true);
    expect(changed).not.toHaveBeenCalled();
    root.destroy();
  });

  test('bindProperty owns each dropdown subscription without owning a shared source', () => {
    const source = new Observable<ReadonlyArray<{ label: string; value: number }>>([{ label: 'First', value: 1 }]);
    const first = new Dropdown<number>();
    const second = new Dropdown<number>();
    bindProperty(first, 'items', source);
    const unbindSecond = bindProperty(second, 'items', source);

    expect(first.items).toEqual(source.value);
    expect(source.subscriberCount).toBe(2);
    first.destroy();
    expect(source.subscriberCount).toBe(1);

    source.value = [{ label: 'Second', value: 2 }];
    expect(second.items).toEqual(source.value);
    expect(first.listNode.children).toHaveLength(0);
    unbindSecond();
    unbindSecond();
    expect(source.subscriberCount).toBe(0);
    second.destroy();
  });
});
