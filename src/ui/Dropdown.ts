import { assertPropertyWritable, isBindingCommit, reapplyProperty, syncProperty } from '#core/bindProperty';
import { registerLayoutRoot, synchronizeNode } from '#core/nodeDemand';
import { Signal } from '#core/Signal';
import type { InteractionEvent } from '#input/InteractionEvent';
import type { KeyEvent } from '#input/KeyEvent';
import { Keyboard } from '#input/types';
import { Rectangle } from '#math/Rectangle';
import { Container } from '#rendering/Container';
import { Graphics } from '#rendering/primitives/Graphics';
import { Text } from '#rendering/text/Text';
import type { TextStyleOptions } from '#rendering/text/TextStyle';

import { recordControlAssignment, requestControlInput } from './controlInput';
import { sameTextStyleInputs, snapshotTextStyleInputs } from './textStyleInputs';
import type { UIWidgetState } from './theme';
import { assertSkinSetTextEffects, resolveUISkin, themeSkinSet, type UITheme } from './theme';
import { UIRoot } from './UIRoot';
import { Widget } from './Widget';
import { type UIBackgroundNode, WidgetBackground } from './WidgetBackground';

/** One selectable entry of a {@link Dropdown}. */
export interface DropdownItem<T> {
  /** Text shown for this entry. */
  readonly label: string;
  /** The value {@link Dropdown.onChange} reports when it is picked. */
  readonly value: T;
}

/** Options for {@link Dropdown}. */
export interface DropdownOptions<T> {
  /** Width in pixels. Default `180`. */
  width?: number;
  /** Height of the closed control, and of one list row. Default `36`. */
  height?: number;
  /** The entries to choose from. */
  items?: ReadonlyArray<DropdownItem<T>>;
  /** Index selected initially; `-1` (the default) selects nothing. */
  selectedIndex?: number;
  /** Text shown while nothing is selected. Default `'Select...'`. */
  placeholder?: string;
  /** Horizontal padding of the label and the rows, in pixels. Default `12`. */
  padding?: number;
  /** Text style overrides on top of the skin's. */
  textStyle?: TextStyleOptions;
}

/**
 * One row of an open {@link Dropdown}'s list.
 *
 * @internal
 */
class DropdownRow extends Widget {
  public readonly onPick = new Signal<[row: DropdownRow]>();

  private readonly _surface = new WidgetBackground(this, 0);
  private readonly _text: Text;
  private readonly _padding: number;
  private readonly _textStyle: TextStyleOptions;
  private _appliedText: TextStyleOptions;
  private _highlighted = false;

  public constructor(label: string, padding: number, style: TextStyleOptions) {
    super();

    this._padding = padding;
    this._textStyle = style;
    this._appliedText = snapshotTextStyleInputs(this._skin('dropdownItem').text, style);
    this._text = new Text(label, this._appliedText);
    this._text._onLayout = this._positionText;
    this.addChild(this._text);

    this.interactive = true;
    this.cursor = 'pointer';
    this.onPointerOver.add(() => this.setHighlighted(true));
    this.onPointerOut.add(() => this.setHighlighted(false));
    this.onPointerTap.add(event => {
      if (event.button === 0) {
        this.onPick.dispatch(this);
      }
    });
  }

  /** Whether this row is the one an Enter would pick. */
  public get highlighted(): boolean {
    return this._highlighted;
  }

  public setHighlighted(highlighted: boolean): void {
    if (this._highlighted !== highlighted) {
      this._highlighted = highlighted;
      this._setSkinState(highlighted ? 'hover' : 'normal');
    }
  }

  protected override _validateTheme(theme: UITheme): void {
    assertSkinSetTextEffects(themeSkinSet(theme, 'dropdownItem'), this._textStyle, this._text);
  }

  protected override _repaint(): void {
    this._surface.apply(this._skin('dropdownItem').background, this._uiWidth, this._uiHeight);
  }

  protected override _relayout(): void {
    const text = this._skin('dropdownItem').text;

    if (!sameTextStyleInputs(this._appliedText, text, this._textStyle)) {
      this._appliedText = snapshotTextStyleInputs(text, this._textStyle);
      this._text.style = this._appliedText;
    }

    this._text.syncDirty();
    super._relayout();
    this._positionText();
  }

  private readonly _positionText = (): void => {
    const fill = this._text._fillBounds;
    this._text.setPosition(this._padding - fill.x, (this._uiHeight - fill.height) / 2 - fill.y);
  };

  public override destroy(): void {
    this.onPick.destroy();
    this._surface.destroy();
    super.destroy();
  }
}

/**
 * A closed control showing the current selection that opens a list of
 * alternatives.
 *
 * Clicking it, or pressing Enter or Space while it holds focus, opens the list;
 * the arrow keys move the highlight, Enter picks it, and Escape closes without
 * changing the selection. With the list closed, the arrow keys step through the
 * entries directly, so a value can be changed without ever opening it.
 *
 * The closed control paints the `button` role - the same states a
 * {@link Button} does - the open list the `dropdownList` role, and each row the
 * `dropdownItem` role, with the highlighted row in its `hover` state. The list
 * remains a child of the dropdown and keeps its ancestor clips. Inside a
 * {@link UIRoot}, opening raises its stacking contexts above sibling UI;
 * closing restores their previous order without changing layout or tab order.
 */
export class Dropdown<T = string> extends Widget {
  /** Synchronous proposed selection index. A bound selectedIndex source decides whether it is accepted. */
  public readonly onInput = new Signal<[index: number, dropdown: Dropdown<T>]>();

  /** Fires when the selection moves to another entry, with its value and index; clearing the selection does not fire. */
  public readonly onChange = new Signal<[value: T, index: number, dropdown: Dropdown<T>]>();

  private readonly _surface = new WidgetBackground(this, 0);
  private readonly _controlHitArea = new Rectangle();
  private readonly _label: Text;
  private readonly _arrow = new Graphics();
  private readonly _list = new Container();
  private readonly _listSurface = new WidgetBackground(this._list, 0);
  private readonly _rows: DropdownRow[] = [];
  private readonly _items: Array<DropdownItem<T>>;
  private readonly _placeholder: string;
  private readonly _padding: number;
  private readonly _textStyle: TextStyleOptions | null;
  private _appliedText: TextStyleOptions;
  private _rowHeight: number;
  private _selectedIndex: number;
  private _reapplyingSelection = 0;
  private _highlightIndex = -1;
  private _open = false;
  private _pointerInside = false;
  private _popupRoot: UIRoot | null = null;
  private readonly _popupAncestors: Container[] = [];

  public constructor(options: DropdownOptions<T> = {}) {
    super();
    registerLayoutRoot(this);

    this._items = [...(options.items ?? [])];
    this._placeholder = options.placeholder ?? 'Select...';
    this._padding = options.padding ?? 12;
    this._textStyle = options.textStyle ?? null;
    this._rowHeight = options.height ?? 36;
    this._selectedIndex =
      options.selectedIndex !== undefined && options.selectedIndex >= 0 && options.selectedIndex < this._items.length
        ? options.selectedIndex
        : -1;

    this._appliedText = snapshotTextStyleInputs(resolveUISkin(this.theme.button, 'normal').text, this._textStyle);
    this._label = new Text(this._labelText(), { ...this._appliedText, align: this._textStyle?.align ?? 'left' });
    this._label._onLayout = this._positionLabel;
    this.addChild(this._label);
    this.addChild(this._arrow);

    this._list.visible = false;
    this.addChild(this._list);

    this.interactive = true;
    this.hitArea = this._controlHitArea;
    this.focusable = true;
    this.cursor = 'pointer';
    this._trackFocus();

    this.onPointerOver.add(this._onPointerOver);
    this.onPointerOut.add(this._onPointerOut);
    this.onPointerTap.add(this._onTap);
    this.onKeyDown.add(this._onKey);

    this.setSize(options.width ?? 180, this._rowHeight);
    this._buildRows();
    this._invalidateLayout();
  }

  /** The entries to choose from. Assigning replaces them through {@link setItems}. */
  public get items(): ReadonlyArray<DropdownItem<T>> {
    syncProperty(this, 'items');

    return this._items;
  }

  public set items(items: ReadonlyArray<DropdownItem<T>>) {
    this.setItems(items);
  }

  /**
   * Replace the entries without firing {@link onChange} or closing the list.
   * Selection and highlight indices beyond the new list clamp to its last entry;
   * an empty list clears both. Passing {@link items} refreshes the existing entries.
   * A bound selection is revalidated from its source: an absent entry clears the
   * display, and restoring that entry restores its selection without an event.
   */
  public setItems(items: ReadonlyArray<DropdownItem<T>>): this {
    const replacement = items === this._items ? [...items] : items;

    this._items.length = 0;
    this._items.push(...replacement);
    this._selectedIndex = Math.min(this._selectedIndex, this._items.length - 1);
    this._highlightIndex = Math.min(this._highlightIndex, this._items.length - 1);
    this._buildRows();
    this._syncHighlight();
    this._label.text = this._labelText();
    this._invalidateLayout();

    if (!isBindingCommit(this, 'selectedIndex')) {
      this._reapplyingSelection++;

      try {
        reapplyProperty(this, 'selectedIndex');
      } finally {
        this._reapplyingSelection--;
      }
    }

    return this;
  }

  /** Index of the selected entry, or `-1` while nothing is selected. */
  public get selectedIndex(): number {
    this._syncSelection();

    return this._selectedIndex;
  }

  public set selectedIndex(index: number) {
    assertPropertyWritable(this, 'selectedIndex');
    recordControlAssignment(this, 'selectedIndex');

    if (this._reapplyingSelection === 0) {
      // Reapplying a constraint already has its intended items, including a
      // direct target assignment that overrides a pending one-way source.
      syncProperty(this, 'items');
    }

    const previous = this._selectedIndex;
    this._select(index);

    if (previous !== this._selectedIndex && !isBindingCommit(this, 'selectedIndex')) {
      this._announceSelection();
    }
  }

  /** The selected value, or `null` while nothing is selected. */
  public get selectedValue(): T | null {
    this._syncSelection();

    return this._items[this._selectedIndex]?.value ?? null;
  }

  /** Whether the list is showing. */
  public get isOpen(): boolean {
    return this._open;
  }

  /** Index the arrow keys have moved to while the list is open, or `-1`. */
  public get highlightedIndex(): number {
    syncProperty(this, 'items');

    return this._highlightIndex;
  }

  /** Show the list, highlighting the current selection. */
  public open(): this {
    this._syncSelection();

    if (!this._open && this.effectiveEnabled && this._items.length > 0) {
      this._open = true;
      this._highlightIndex = this._selectedIndex;
      this._list.visible = true;
      this._updatePopupRoot();
      this._syncHighlight();
      this._refreshState();
      this._invalidateBoundsCascade();
    }

    return this;
  }

  private _syncSelection(): void {
    syncProperty(this, 'items');
    syncProperty(this, 'selectedIndex');
  }

  /** Hide the list, leaving the selection as it is. */
  public close(): this {
    if (this._open) {
      this._open = false;
      this._highlightIndex = -1;
      this._list.visible = false;
      this._clearPopupAncestors();
      this._popupRoot?._releasePopup(this);
      this._popupRoot = null;
      this._syncHighlight();
      this._refreshState();
      this._invalidateBoundsCascade();
    }

    return this;
  }

  /** Open the list if it is closed, close it if it is open. */
  public toggle(): this {
    return this._open ? this.close() : this.open();
  }

  /** The state the closed control currently paints in. */
  public get state(): UIWidgetState {
    return this._skinState;
  }

  /** The node painting the closed control, or `null` while it paints nothing. */
  public get backgroundNode(): UIBackgroundNode | null {
    return this._surface.node;
  }

  /** The container holding the open list, for placement or clipping by a caller. */
  public get listNode(): Container {
    synchronizeNode(this, true);

    return this._list;
  }

  protected override _validateTheme(theme: UITheme): void {
    assertSkinSetTextEffects(themeSkinSet(theme, 'button'), this._textStyle, this._label);
  }

  protected override _repaint(): void {
    this._arrow.clear();
    this._arrow.fillColor = this._label.style.fillColor;
    this._arrow.drawPolygon(this._open ? [0, 5, 5, 0, 10, 5] : [0, 0, 10, 0, 5, 5]);
    this._arrow.setPosition(this._uiWidth - this._padding - 10, (this._uiHeight - 5) / 2);

    this._surface.apply(resolveUISkin(this.theme.button, this._skinState).background, this._uiWidth, this._uiHeight);
    const listSkin = this._skin('dropdownList');
    this._listSurface.apply(
      listSkin.background,
      this._uiWidth,
      this._rowHeight * this._rows.length + listSkin.insets.top + listSkin.insets.bottom,
    );
  }

  protected override _relayout(): void {
    const text = resolveUISkin(this.theme.button, this._skinState).text;

    if (!sameTextStyleInputs(this._appliedText, text, this._textStyle)) {
      this._appliedText = snapshotTextStyleInputs(text, this._textStyle);
      this._label.style = { ...this._appliedText, align: this._textStyle?.align ?? 'left' };
    }

    this._label.syncDirty();
    super._relayout();

    this._controlHitArea.set(0, 0, this._uiWidth, this._uiHeight);
    this._positionLabel();
    this._list.setPosition(0, this._uiHeight);
    const insets = this._skin('dropdownList').insets;

    for (const [index, row] of this._rows.entries()) {
      row.setSize(Math.max(0, this._uiWidth - insets.left - insets.right), this._rowHeight);
      row.setPosition(insets.left, insets.top + index * this._rowHeight);
    }
  }

  private readonly _positionLabel = (): void => {
    const fill = this._label._fillBounds;
    this._label.setPosition(this._padding - fill.x, (this._uiHeight - fill.height) / 2 - fill.y);
  };

  protected override _onEnabledChanged(effectiveEnabled: boolean): void {
    this.interactive = effectiveEnabled;

    if (!effectiveEnabled) {
      this.close();
    }

    this._refreshState();
  }

  protected override _onFocusChanged(focused: boolean): void {
    if (!focused) {
      this.close();
    }

    this._refreshState();
  }

  /** @internal - an already-open detached control can be inserted directly into a UI root. */
  public override _setParent(parent: Container | null): void {
    super._setParent(parent);

    if (this._open) {
      this._updatePopupRoot();
    }
  }

  private _updatePopupRoot(): void {
    this._clearPopupAncestors();
    let root: UIRoot | null = null;

    for (let parent = this.parent; parent !== null; parent = parent.parent) {
      if (parent instanceof UIRoot) {
        root = parent;
        break;
      }

      this._popupAncestors.push(parent);
      parent._addParentChangeListener(this._onPopupAncestorChanged);
    }

    if (root === this._popupRoot) {
      return;
    }

    if (root === null && this._popupRoot !== null) {
      this.close();

      return;
    }

    this._popupRoot?._releasePopup(this);
    this._popupRoot = root;
    root?._raisePopup(this);
  }

  private _clearPopupAncestors(): void {
    for (const ancestor of this._popupAncestors) {
      ancestor._removeParentChangeListener(this._onPopupAncestorChanged);
    }

    this._popupAncestors.length = 0;
  }

  private readonly _onPopupAncestorChanged = (): void => {
    this._updatePopupRoot();
  };

  public override destroy(): void {
    this.onInput.destroy();
    this.close();
    this.onChange.destroy();
    this._surface.destroy();
    this._listSurface.destroy();
    super.destroy();
  }

  /** The text the closed control shows for the current selection. */
  private _labelText(): string {
    return this._items[this._selectedIndex]?.label ?? this._placeholder;
  }

  /** Rebuild one row per entry. Rows are cheap and the list is short, so a change replaces them wholesale. */
  private _buildRows(): void {
    for (const row of this._rows) {
      row.destroy();
    }

    this._rows.length = 0;

    for (const item of this._items) {
      const row = new DropdownRow(item.label, this._padding, this._textStyle ?? {});

      row.onPick.add(picked => {
        this._requestSelection(this._rows.indexOf(picked));
        this.close();
      });

      this._rows.push(row);
      this._list.addChild(row);
    }
  }

  /** Select silently; the caller owns the change cause. */
  private _select(index: number): void {
    const next = index >= 0 && index < this._items.length ? index : -1;

    if (next === this._selectedIndex) {
      return;
    }

    this._selectedIndex = next;
    this._label.text = this._labelText();
    this._invalidateLayout();
  }

  private _announceSelection(): void {
    const next = this._selectedIndex;
    const item = this._items[next];

    if (item !== undefined) {
      this.onChange.dispatch(item.value, next, this);
    }
  }

  private _requestSelection(index: number): void {
    const proposed = index >= 0 && index < this._items.length ? index : -1;

    requestControlInput(
      this,
      'selectedIndex',
      proposed,
      () => this._selectedIndex,
      value => this._select(value),
      value => this.onInput.dispatch(value, this),
      () => this._announceSelection(),
    );
  }

  /** Move the open list's highlight, or the selection itself while it is closed. */
  private _step(direction: 1 | -1): void {
    if (this._items.length === 0) {
      return;
    }

    if (!this._open) {
      this._requestSelection(clampIndex(this.selectedIndex + direction, this._items.length));

      return;
    }

    this._highlightIndex = clampIndex(this._highlightIndex + direction, this._items.length);
    this._syncHighlight();
  }

  private _syncHighlight(): void {
    for (const [index, row] of this._rows.entries()) {
      row.setHighlighted(index === this._highlightIndex);
    }
  }

  private readonly _onPointerOver = (): void => {
    this._pointerInside = true;
    this._refreshState();
  };

  private readonly _onPointerOut = (): void => {
    this._pointerInside = false;
    this._refreshState();
  };

  private readonly _onTap = (event: InteractionEvent): void => {
    if (this.effectiveEnabled && event.button === 0 && event.target === this) {
      this.toggle();
    }
  };

  private readonly _onKey = (event: KeyEvent): void => {
    this._syncSelection();

    if (!this.effectiveEnabled) {
      return;
    }

    const channel = event.channel;

    // `channel` is a generic numeric input channel (KeyEvent.channel is `number`),
    // intentionally compared against the Keyboard enum constants - see KeyEvent docs.
    /* eslint-disable @typescript-eslint/no-unsafe-enum-comparison -- widening casts are redundant here, so the suppression is the only honest option */
    if (channel === Keyboard.Down) {
      this._step(1);
    } else if (channel === Keyboard.Up) {
      this._step(-1);
    } else if (channel === Keyboard.Escape) {
      if (!this._open) {
        return;
      }

      this.close();
    } else if (channel === Keyboard.Enter || channel === Keyboard.Space) {
      if (this._open) {
        this._requestSelection(this._highlightIndex);
        this.close();
      } else {
        this.open();
      }
    } else {
      return;
    }
    /* eslint-enable @typescript-eslint/no-unsafe-enum-comparison */

    // A focused dropdown owns these keys: without this they would also move
    // focus to the next widget.
    event.preventDefault();
  };

  private _refreshState(): void {
    let state: UIWidgetState = 'normal';

    if (!this.effectiveEnabled) {
      state = 'disabled';
    } else if (this._open) {
      state = 'pressed';
    } else if (this._pointerInside) {
      state = 'hover';
    } else if (this.focused) {
      state = 'focused';
    }

    this._setSkinState(state);
  }
}

/** The index `raw` lands on when stepping through `count` entries, without wrapping past either end. */
const clampIndex = (raw: number, count: number): number => Math.max(0, Math.min(raw, count - 1));
