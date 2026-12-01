/** @jsxImportSource @codexo/exojs */
import { Observable } from '#core/Observable';
import { Container } from '#rendering/Container';
import { Dropdown, type DropdownItem } from '#ui/Dropdown';

import { useMockGlyphAtlas } from '../support/mock-glyph-atlas';

useMockGlyphAtlas();

describe('JSX dropdown bindings', () => {
  test('binds dropdown entries through construction, replacement and ancestor destruction', () => {
    const items = new Observable<ReadonlyArray<DropdownItem<number>>>([
      { label: 'Sword', value: 1 },
      { label: 'Bow', value: 2 },
    ]);
    const root = (
      <Container>
        <Dropdown<number> items={items} selectedIndex={1} />
      </Container>
    );
    const dropdown = (root as Container).children[0] as Dropdown<number>;

    expect(dropdown.items).toEqual(items.value);
    expect(dropdown.selectedValue).toBe(2);
    expect(items.subscriberCount).toBe(1);

    items.value = [{ label: 'Staff', value: 3 }];
    expect(dropdown.selectedValue).toBe(3);
    root.destroy();
    expect(items.subscriberCount).toBe(0);
    items.value = [{ label: 'Axe', value: 4 }];
    expect(dropdown.listNode.children).toHaveLength(0);
  });
});
