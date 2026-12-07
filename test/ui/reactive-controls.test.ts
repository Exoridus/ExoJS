import '../support/text-field-harness';

import { bindProperty, unbindProperty } from '#core/bindProperty';
import { createState } from '#core/createState';
import { Observable } from '#core/Observable';
import { KeyEvent } from '#input/KeyEvent';
import { Keyboard } from '#input/types';
import type { CompositionState } from '#platform/PlatformTextInput';
import { Dropdown } from '#ui/Dropdown';
import { Slider } from '#ui/Slider';
import { TextInput } from '#ui/TextInput';
import { Toggle } from '#ui/Toggle';

const activate = (toggle: Toggle): void => {
  toggle.onKeyDown.dispatch(new KeyEvent('keydown', Keyboard.Space, toggle));
};

class EditableText extends TextInput {
  public setSelection(start: number, end: number): void {
    this.model.setSelection(start, end);
  }

  public insert(text: string): void {
    this.model.insert(text);
  }

  public undoEdit(): void {
    this.model.undo();
  }

  public composition(state: CompositionState): void {
    this.model.setComposition(state);
  }
}

describe('source-owned editable controls', () => {
  test('accepts a user change once, including a handler readback, and keeps model synchronization silent', () => {
    const source = new Observable(false);
    const toggle = new Toggle();
    const input = vi.fn((next: boolean) => {
      source.value = next;
      expect(toggle.checked).toBe(next);
    });
    const change = vi.fn();
    bindProperty(toggle, 'checked', source);
    toggle.onInput.add(input);
    toggle.onChange.add(change);

    activate(toggle);

    expect(source.value).toBe(true);
    expect(toggle.checked).toBe(true);
    expect(input).toHaveBeenCalledExactlyOnceWith(true, toggle);
    expect(change).toHaveBeenCalledExactlyOnceWith(true, toggle);

    source.value = false;
    expect(toggle.checked).toBe(false);
    expect(change).toHaveBeenCalledTimes(1);
    toggle.destroy();
  });

  test('a rejected proposal with no source write leaves the control unchanged', () => {
    const toggle = new Toggle();
    const source = new Observable(false);
    const input = vi.fn();
    const change = vi.fn();
    bindProperty(toggle, 'checked', source);
    toggle.onInput.add(input);
    toggle.onChange.add(change);

    activate(toggle);

    expect(input).toHaveBeenCalledExactlyOnceWith(true, toggle);
    expect(toggle.checked).toBe(false);
    expect(change).not.toHaveBeenCalled();
    toggle.destroy();
  });

  test('blocks imperative writes including equal values and toggle(), then restores them after unbinding', () => {
    const toggle = new Toggle();
    const source = new Observable(false);
    bindProperty(toggle, 'checked', source);

    expect(() => {
      toggle.checked = false;
    }).toThrow(TypeError);
    expect(() => toggle.toggle()).toThrow(TypeError);
    unbindProperty(toggle, 'checked');
    toggle.checked = true;
    source.value = true;
    source.value = false;
    expect(toggle.checked).toBe(true);
    toggle.destroy();
  });

  test.each(['unbind', 'rebind', 'destroy'] as const)('ends an obsolete request after %s inside its handler', action => {
    const source = new Observable(false);
    const replacement = new Observable(false);
    const toggle = new Toggle();
    const change = vi.fn();
    bindProperty(toggle, 'checked', source);
    toggle.onChange.add(change);
    toggle.onInput.add(() => {
      if (action === 'destroy') {
        toggle.destroy();
      } else if (action === 'unbind') {
        unbindProperty(toggle, 'checked');
      } else {
        bindProperty(toggle, 'checked', replacement);
      }

      source.value = true;
    });

    activate(toggle);

    expect(change).not.toHaveBeenCalled();

    if (!toggle.destroyed) {
      expect(toggle.checked).toBe(false);
      toggle.destroy();
    }
  });

  test('a handler can bind a local control without a trailing local commit', () => {
    const toggle = new Toggle();
    const source = new Observable(false);
    const change = vi.fn();
    toggle.onInput.add(() => bindProperty(toggle, 'checked', source));
    toggle.onChange.add(change);
    activate(toggle);
    expect(toggle.checked).toBe(false);
    expect(change).not.toHaveBeenCalled();
    toggle.destroy();
  });

  test('an explicit equal local assignment overrides the default user proposal', () => {
    const toggle = new Toggle();
    const change = vi.fn();
    toggle.onInput.add(() => {
      toggle.checked = false;
    });
    toggle.onChange.add(change);
    activate(toggle);
    expect(toggle.checked).toBe(false);
    expect(change).not.toHaveBeenCalled();
    toggle.destroy();
  });

  test('local default changes and explicit handler changes never echo', () => {
    const toggle = new Toggle();
    const change = vi.fn();
    toggle.onChange.add(change);
    activate(toggle);
    expect(change).toHaveBeenCalledExactlyOnceWith(true, toggle);
    toggle.onInput.add(next => {
      toggle.checked = next;
    });
    activate(toggle);
    expect(change).toHaveBeenCalledTimes(2);
    expect(change).toHaveBeenLastCalledWith(false, toggle);
    toggle.destroy();
  });

  test.each([false, true])('a nested input supersedes its outer request without losing events (bound: %s)', bound => {
    const toggle = new Toggle();
    const source = new Observable(false);
    const change = vi.fn();
    const proposals: boolean[] = [];

    if (bound) {
      bindProperty(toggle, 'checked', source);
    }

    toggle.onChange.add(change);
    toggle.onInput.add(next => {
      proposals.push(next);

      if (proposals.length === 1) {
        activate(toggle);
      } else if (bound) {
        source.value = next;
      }
    });

    activate(toggle);

    expect(proposals).toEqual([true, true]);
    expect(toggle.checked).toBe(true);
    expect(change).toHaveBeenCalledExactlyOnceWith(true, toggle);
    toggle.destroy();
  });

  test('a bad replacement reader preserves the previous binding', () => {
    const toggle = new Toggle();
    const source = new Observable(false);
    bindProperty(toggle, 'checked', source);
    expect(() =>
      bindProperty(toggle, 'checked', () => {
        throw new Error('bad reader');
      }),
    ).toThrow('bad reader');
    source.value = true;
    expect(toggle.checked).toBe(true);
    expect(() => {
      toggle.checked = true;
    }).toThrow(TypeError);
    toggle.destroy();
  });

  test('normalizes slider proposals through the source and announces the accepted value', () => {
    const slider = new Slider({ min: 0, max: 10, step: 1 });
    const source = new Observable(2);
    const change = vi.fn();
    bindProperty(slider, 'value', source);
    slider.onInput.add(next => {
      source.value = Math.min(next, 5);
    });
    slider.onChange.add(change);
    slider.onKeyDown.dispatch(new KeyEvent('keydown', Keyboard.End, slider));
    expect(slider.value).toBe(5);
    expect(change).toHaveBeenCalledExactlyOnceWith(5, slider);
    expect(() => {
      slider.value = 5;
    }).toThrow(TypeError);
    slider.destroy();
  });

  test('a transparent wrapper preserves the bound slider owner', () => {
    const slider = new Slider({ min: 0, max: 10, step: 1 });
    const source = new Observable(2);
    bindProperty(slider, 'value', source);
    const wrapper = new Proxy(slider, {});

    source.value = 4;
    expect(wrapper.value).toBe(4);
    expect(() => {
      wrapper.value = 6;
    }).toThrow(TypeError);
    expect(slider.value).toBe(4);
    slider.destroy();
  });

  test('a slider can bind directly after releasing a binding through a wrapper', () => {
    const slider = new Slider({ min: 0, max: 10, step: 1 });
    const wrapper = new Proxy(slider, {});
    const stop = bindProperty(wrapper, 'value', new Observable(2));
    stop();

    const source = new Observable(3);
    bindProperty(slider, 'value', source);
    source.value = 4;
    expect(slider.value).toBe(4);
    expect(() => {
      slider.value = 6;
    }).toThrow(TypeError);
    slider.destroy();
  });

  test('selection proposals use selectedIndex and preserve the existing value/index change event', () => {
    const dropdown = new Dropdown({
      items: [
        { label: 'First', value: 'a' },
        { label: 'Second', value: 'b' },
      ],
    });
    const source = new Observable(0);
    const change = vi.fn();
    bindProperty(dropdown, 'selectedIndex', source);
    dropdown.onInput.add(index => {
      source.value = index;
    });
    dropdown.onChange.add(change);
    dropdown.onKeyDown.dispatch(new KeyEvent('keydown', Keyboard.Down, dropdown));
    expect(dropdown.selectedIndex).toBe(1);
    expect(change).toHaveBeenCalledExactlyOnceWith('b', 1, dropdown);
    source.value = 0;
    expect(dropdown.selectedValue).toBe('a');
    expect(change).toHaveBeenCalledTimes(1);
    dropdown.destroy();
  });

  test.each([false, true])(
    'item constraints preserve the bound selection source without rerunning its reader (bound items: %s)',
    boundItems => {
      const items = [
        { label: 'First', value: 'a' },
        { label: 'Second', value: 'b' },
        { label: 'Third', value: 'c' },
      ];
      const entries = new Observable(items);
      const source = new Observable(2);
      const read = vi.fn(() => source.value);
      const dropdown = new Dropdown({ items });
      const change = vi.fn();
      const input = vi.fn();
      bindProperty(dropdown, 'selectedIndex', read);

      if (boundItems) {
        bindProperty(dropdown, 'items', entries);
      }

      dropdown.onChange.add(change);
      dropdown.onInput.add(input);
      expect(dropdown.selectedIndex).toBe(2);

      for (const replacement of [items.slice(0, 1), [], items]) {
        if (boundItems) {
          entries.value = replacement;
        } else {
          dropdown.setItems(replacement);
        }

        expect(dropdown.selectedIndex).toBe(replacement.length === 3 ? 2 : -1);
        expect(dropdown.selectedValue).toBe(replacement.length === 3 ? 'c' : null);
        expect(source.value).toBe(2);
        expect(read).toHaveBeenCalledTimes(1);
        expect(change).not.toHaveBeenCalled();
        expect(input).not.toHaveBeenCalled();
      }

      dropdown.destroy();
    },
  );

  test.each([false, true])('item synchronization validates a pending selection source regardless of binding order (%s)', itemsFirst => {
    const items = [
      { label: 'First', value: 'a' },
      { label: 'Second', value: 'b' },
      { label: 'Third', value: 'c' },
    ];
    const entries = new Observable(items);
    const source = new Observable(2);
    const dropdown = new Dropdown({ items });
    const change = vi.fn();

    if (itemsFirst) {
      bindProperty(dropdown, 'items', entries);
    }

    bindProperty(dropdown, 'selectedIndex', source);

    if (!itemsFirst) {
      bindProperty(dropdown, 'items', entries);
    }

    dropdown.onChange.add(change);
    Observable.batch(() => {
      entries.value = items.slice(0, 2);
      source.value = 1;
      expect(dropdown.items).toEqual(entries.value);
      expect(dropdown.selectedIndex).toBe(1);
      entries.value = items;
      source.value = 0;
      expect(dropdown.selectedIndex).toBe(0);
    });
    expect(change).not.toHaveBeenCalled();
    dropdown.destroy();
  });

  test('an input handler can restore valid items and accept an unchanged selection source once', () => {
    const items = [
      { label: 'First', value: 'a' },
      { label: 'Second', value: 'b' },
      { label: 'Third', value: 'c' },
    ];
    const entries = new Observable(items);
    const [selection, setSelection] = createState(2);
    const dropdown = new Dropdown({ items });
    const change = vi.fn();
    const input = vi.fn(() => {
      entries.value = items;
      setSelection(2);
      expect(dropdown.selectedIndex).toBe(2);
    });
    bindProperty(dropdown, 'items', entries);
    bindProperty(dropdown, 'selectedIndex', selection);
    dropdown.onInput.add(input);
    dropdown.onChange.add(change);
    entries.value = items.slice(0, 1);
    expect(dropdown.selectedIndex).toBe(-1);
    dropdown.onKeyDown.dispatch(new KeyEvent('keydown', Keyboard.Down, dropdown));
    expect(input).toHaveBeenCalledExactlyOnceWith(0, dropdown);
    expect(dropdown.selectedIndex).toBe(2);
    expect(selection()).toBe(2);
    expect(change).toHaveBeenCalledExactlyOnceWith('c', 2, dropdown);
    dropdown.destroy();
  });

  test('unbound item replacement keeps its local clamp and silent selection clearing', () => {
    const items = [
      { label: 'First', value: 'a' },
      { label: 'Second', value: 'b' },
      { label: 'Third', value: 'c' },
    ];
    const dropdown = new Dropdown({ items, selectedIndex: 2 });
    const change = vi.fn();
    dropdown.onChange.add(change);
    dropdown.setItems(items.slice(0, 1));
    expect(dropdown.selectedIndex).toBe(0);
    dropdown.setItems(items);
    expect(dropdown.selectedIndex).toBe(0);
    dropdown.selectedIndex = -1;
    dropdown.setItems([]);
    expect(dropdown.selectedIndex).toBe(-1);
    expect(dropdown.selectedValue).toBeNull();
    expect(change).not.toHaveBeenCalled();
    dropdown.setItems(items);
    dropdown.selectedIndex = 2;
    expect(change).toHaveBeenCalledExactlyOnceWith('c', 2, dropdown);
    dropdown.destroy();
  });

  test('a direct items assignment keeps its one-way override while revalidating a bound selection', () => {
    const items = [
      { label: 'First', value: 'a' },
      { label: 'Second', value: 'b' },
      { label: 'Third', value: 'c' },
    ];
    const entries = new Observable(items);
    const source = new Observable(2);
    const dropdown = new Dropdown({ items });
    bindProperty(dropdown, 'items', entries);
    bindProperty(dropdown, 'selectedIndex', source);
    entries.value = items.slice(0, 1);
    dropdown.items = items;
    expect(dropdown.items).toEqual(items);
    expect(dropdown.selectedIndex).toBe(2);
    entries.value = [];
    expect(dropdown.items).toEqual([]);
    expect(dropdown.selectedIndex).toBe(-1);
    dropdown.destroy();
  });
});

describe('bound text editing', () => {
  test('accepts text at the caret and keeps one undo operation after handler readback', () => {
    const field = new EditableText({ value: 'ac' });
    const source = new Observable('ac');
    const change = vi.fn();
    bindProperty(field, 'value', source);
    field.setSelection(1, 1);
    field.onInput.add(next => {
      source.value = next;
      expect(field.value).toBe(next);
    });
    field.onChange.add(change);
    field.insert('b');
    expect(field.value).toBe('abc');
    expect(field.selectionStart).toBe(2);
    expect(change).toHaveBeenCalledExactlyOnceWith('abc');
    field.undoEdit();
    expect(source.value).toBe('ac');
    expect(field.selectionStart).toBe(1);
    field.destroy();
  });

  test('rejected text does not change selection or undo history', () => {
    const field = new EditableText({ value: 'ac' });
    const source = new Observable('ac');
    bindProperty(field, 'value', source);
    field.setSelection(1, 1);
    field.insert('b');
    expect(field.value).toBe('ac');
    expect(field.selectionStart).toBe(1);
    expect(() => {
      field.value = 'ac';
    }).toThrow(TypeError);
    field.destroy();
  });

  test('normalization clamps the intended caret without jumping to the end', () => {
    const field = new EditableText({ value: 'acdef' });
    const source = new Observable('acdef');
    bindProperty(field, 'value', source);
    field.setSelection(1, 1);
    field.onInput.add(next => {
      source.value = next.toUpperCase();
    });
    field.insert('b');
    expect(field.value).toBe('ABCDEF');
    expect(field.selectionStart).toBe(2);
    field.destroy();
  });

  test('a final rejection after intermediate readback restores the old edit state', () => {
    const field = new EditableText({ value: 'ac' });
    const source = new Observable('ac');
    const change = vi.fn();
    bindProperty(field, 'value', source);
    field.setSelection(1, 1);
    field.onInput.add(next => {
      source.value = next;
      expect(field.value).toBe('abc');
      source.value = 'ac';
    });
    field.onChange.add(change);
    field.insert('b');
    expect(field.value).toBe('ac');
    expect(field.selectionStart).toBe(1);
    expect(change).not.toHaveBeenCalled();
    field.destroy();
  });

  test('composition previews stay local and one completed proposal updates the source', () => {
    const field = new EditableText({ value: 'A' });
    const source = new Observable('A');
    const input = vi.fn((next: string) => {
      source.value = next;
    });
    bindProperty(field, 'value', source);
    field.setSelection(1, 1);
    field.onInput.add(input);
    field.composition({ phase: 'start' });
    field.composition({ phase: 'update', text: '日', caret: 1 });
    expect(field.value).toBe('A');
    expect(field.renderedText).toBe('A日');
    expect(input).not.toHaveBeenCalled();
    field.composition({ phase: 'end', text: '日本' });
    expect(field.value).toBe('A日本');
    expect(input).toHaveBeenCalledExactlyOnceWith('A日本', field);
    field.destroy();
  });

  test('an external source update waits for the active composition to finish', () => {
    const field = new EditableText({ value: 'A' });
    const source = new Observable('A');
    const change = vi.fn();
    bindProperty(field, 'value', source);
    field.onChange.add(change);
    field.setSelection(1, 1);
    field.composition({ phase: 'start' });
    field.composition({ phase: 'update', text: '日', caret: 1 });
    source.value = 'external';
    expect(field.value).toBe('A');
    expect(field.renderedText).toBe('A日');
    field.composition({ phase: 'end', text: '日本' });
    expect(field.value).toBe('external');
    expect(change).not.toHaveBeenCalled();
    field.destroy();
  });

  test('an IME-deferred value cannot cross a later unbind', () => {
    const field = new EditableText({ value: 'A' });
    const source = new Observable('A');
    bindProperty(field, 'value', source);
    field.setSelection(1, 1);
    field.composition({ phase: 'start' });
    source.value = 'obsolete';
    expect(field.value).toBe('A');
    unbindProperty(field, 'value');
    field.composition({ phase: 'end', text: '日' });
    expect(field.value).toBe('A日');
    field.destroy();
  });

  test('destroying during a keyboard proposal ends the edit before view preparation or change delivery', () => {
    const field = new EditableText({ value: 'value' });
    const source = new Observable('value');
    const change = vi.fn();
    bindProperty(field, 'value', source);
    field.onInput.add(() => field.destroy());
    field.onChange.add(change);
    expect(() => field.onKeyDown.dispatch(new KeyEvent('keydown', Keyboard.Backspace, field))).not.toThrow();
    expect(field.destroyed).toBe(true);
    expect(source.value).toBe('value');
    expect(change).not.toHaveBeenCalled();
  });
});
