// #region guide:reactive-dropdown
/** @jsxImportSource @codexo/exojs */
import { Observable } from '@codexo/exojs';
import { Dropdown, type DropdownItem } from '@codexo/exojs/ui';

const equipment = new Observable<ReadonlyArray<DropdownItem<string>>>([
  { label: 'Sword', value: 'sword' },
  { label: 'Bow', value: 'bow' },
]);

const EquipmentDropdown = Dropdown<string>;
export const equipmentMenu = <EquipmentDropdown items={equipment} selectedIndex={0} />;

export const unlockStaff = (): void => {
  equipment.value = [...equipment.value, { label: 'Staff', value: 'staff' }];
};
// #endregion guide:reactive-dropdown
