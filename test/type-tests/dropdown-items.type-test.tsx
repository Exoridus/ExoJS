/** @jsxImportSource @codexo/exojs */
import { bindProperty, Observable } from '@codexo/exojs';
import { Dropdown, type DropdownItem } from '@codexo/exojs/ui';

const items: ReadonlyArray<DropdownItem<number>> = [{ label: 'Sword', value: 1 }];
const dropdown = new Dropdown({ items });
const inventory = new Observable(items);
const NumericDropdown = Dropdown<number>;

dropdown.items = items;
dropdown.setItems(dropdown.items);
export const selected: number | null = dropdown.selectedValue;
export const unbind: () => void = bindProperty(dropdown, 'items', inventory);
export const menu = <NumericDropdown items={inventory} selectedIndex={0} onChange={value => void value.toFixed()} />;
export const withRef = (
  <NumericDropdown
    items={inventory}
    ref={node => {
      const selected: number | null = node.selectedValue;
      void selected;
    }}
  />
);

// @ts-expect-error replacement values retain the constructor's inferred type
dropdown.items = [{ label: 'Invalid', value: 'sword' }];
// @ts-expect-error reading the items does not grant mutable array access
dropdown.items.push({ label: 'Bow', value: 2 });
// @ts-expect-error a numeric dropdown cannot bind string-valued entries
bindProperty(dropdown, 'items', new Observable([{ label: 'Invalid', value: 'sword' }]));
// @ts-expect-error JSX bindings preserve the dropdown's item value type
export const invalidMenu = <NumericDropdown items={new Observable([{ label: 'Invalid', value: 'sword' }])} />;
// @ts-expect-error ordinary JSX entries retain the specialized value type too
export const invalidPlainMenu = <NumericDropdown items={[{ label: 'Invalid', value: 'sword' }]} />;
