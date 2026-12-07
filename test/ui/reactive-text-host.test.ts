import { bindProperty } from '#core/bindProperty';
import { synchronizeNode } from '#core/nodeDemand';
import { Observable } from '#core/Observable';
import { Conditional } from '#jsx/Conditional';
import { ForEach } from '#jsx/ForEach';
import { jsx } from '#jsx/jsx';
import type { CompositionState, PlatformTextInput } from '#platform/PlatformTextInput';
import { TextInput } from '#ui/TextInput';

import { createUIApp, transportTextarea } from '../support/text-field-harness';

class ProbedTextInput extends TextInput {
  public paints = 0;

  public get composing(): boolean {
    return this.model.composing;
  }

  protected override _repaint(): void {
    this.paints++;
    super._repaint();
  }
}

const focusField = (): { field: ProbedTextInput; seam: PlatformTextInput } => {
  const { scene } = createUIApp(null, true);
  const create = vi.spyOn(scene.app.platform, 'createTextInput');
  const field = new ProbedTextInput({ value: 'A' });
  scene.ui.addChild(field);
  field.focus();
  const seam = create.mock.results.at(-1)?.value;

  if (seam == null) {
    throw new Error('Expected the focused field to create its host transport.');
  }

  synchronizeNode(field, true);

  return { field, seam };
};

describe('reactive text host demand', () => {
  test.each(['readOnly', 'enabled'] as const)('a pending %s binding gates a host intent before any paint', gate => {
    const { field, seam } = focusField();
    const flag = new Observable(gate === 'enabled');
    const input = vi.fn();
    const paints = field.paints;
    bindProperty(field, gate, flag);
    field.onInput.add(input);
    flag.value = gate === 'readOnly';
    seam.onEdit.dispatch({ kind: 'insert', text: 'B' });
    expect(field.value).toBe('A');
    expect(input).not.toHaveBeenCalled();
    expect(field.paints).toBe(paints);
  });

  test('pending length and filter bindings govern the next host proposal without painting', () => {
    const { field, seam } = focusField();
    const length = new Observable<number | null>(null);
    const filter = new Observable<((candidate: string) => boolean) | null>(null);
    const input = vi.fn();
    const paints = field.paints;
    bindProperty(field, 'maxLength', length);
    bindProperty(field, 'filter', filter);
    field.onInput.add(input);
    length.value = 2;
    filter.value = candidate => !candidate.includes('x');
    seam.onEdit.dispatch({ kind: 'insert', text: 'x' });
    expect(field.value).toBe('A');
    expect(input).not.toHaveBeenCalled();
    seam.onEdit.dispatch({ kind: 'insert', text: 'BC' });
    expect(field.value).toBe('AB');
    expect(input).toHaveBeenCalledExactlyOnceWith('AB', field);
    expect(field.paints).toBe(paints);
  });

  test('a captured native key respects a newly read-only field before the key frame', () => {
    const { field } = focusField();
    const readOnly = new Observable(false);
    const input = vi.fn();
    const paints = field.paints;
    bindProperty(field, 'readOnly', readOnly);
    field.onInput.add(input);
    readOnly.value = true;
    transportTextarea().dispatchEvent(new KeyboardEvent('keydown', { code: 'Backspace', bubbles: true, cancelable: true }));
    expect(field.value).toBe('A');
    expect(input).not.toHaveBeenCalled();
    expect(field.paints).toBe(paints);
  });

  test.each(['start', 'update', 'end'] as const)('a pending read-only binding rejects composition %s', phase => {
    const { field, seam } = focusField();
    const readOnly = new Observable(false);
    const source = new Observable('A');
    const input = vi.fn((next: string) => {
      source.value = next;
    });
    const paints = field.paints;
    bindProperty(field, 'value', source);
    bindProperty(field, 'readOnly', readOnly);
    field.onInput.add(input);

    if (phase !== 'start') {
      seam.onComposition.dispatch({ phase: 'start' });
      seam.onComposition.dispatch({ phase: 'update', text: '日', caret: 1 });
    }

    readOnly.value = true;
    const state: CompositionState =
      phase === 'start' ? { phase } : phase === 'update' ? { phase, text: '日本', caret: 2 } : { phase, text: '日本' };
    seam.onComposition.dispatch(state);
    expect(field.composing).toBe(false);
    expect(field.value).toBe('A');
    expect(field.renderedText).toBe('A');
    expect([field.selectionStart, field.selectionEnd]).toEqual([1, 1]);
    expect(source.value).toBe('A');
    expect(input).not.toHaveBeenCalled();
    expect(field.paints).toBe(paints);
  });

  test('host demand preserves an allowed IME preview and defers external bound text until composition ends', () => {
    const { field, seam } = focusField();
    const source = new Observable('A');
    const change = vi.fn();
    bindProperty(field, 'value', source);
    field.onChange.add(change);
    seam.onComposition.dispatch({ phase: 'start' });
    seam.onComposition.dispatch({ phase: 'update', text: '日', caret: 1 });
    source.value = 'external';
    seam.onComposition.dispatch({ phase: 'update', text: '日本', caret: 2 });
    expect(field.composing).toBe(true);
    expect(field.value).toBe('A');
    expect(field.renderedText).toBe('A日本');
    seam.onComposition.dispatch({ phase: 'end', text: '日本' });
    expect(field.composing).toBe(false);
    expect(field.value).toBe('external');
    expect(change).not.toHaveBeenCalled();
  });

  test('a pending branch removal destroys a focused field before its host edit can reach the source', () => {
    const { scene } = createUIApp(null, true);
    const create = vi.spyOn(scene.app.platform, 'createTextInput');
    const shown = new Observable(true);
    const source = new Observable('A');
    let field: ProbedTextInput | undefined;
    const branch = new Conditional({
      when: () => shown.value,
      render: () => {
        field = jsx(ProbedTextInput, { value: 'A' }) as ProbedTextInput;
        bindProperty(field, 'value', source);

        return field;
      },
    });
    scene.ui.addChild(branch);
    scene.ui.getBounds();

    if (field === undefined) {
      throw new Error('Expected the active branch to create its field.');
    }

    field.focus();
    const seam = create.mock.results.at(-1)?.value;

    if (seam == null) {
      throw new Error('Expected the focused field to create its host transport.');
    }

    const input = vi.fn((next: string) => {
      source.value = next;
    });
    field.onInput.add(input);
    shown.value = false;
    seam.onEdit.dispatch({ kind: 'insert', text: 'B' });
    expect(field.destroyed).toBe(true);
    expect(source.value).toBe('A');
    expect(input).not.toHaveBeenCalled();
  });

  test('a keyed row accepts normalized input from an items replacement before announcing its change', () => {
    const { scene } = createUIApp(null, true);
    const create = vi.spyOn(scene.app.platform, 'createTextInput');
    const items = new Observable([{ id: 'name', name: '' }]);
    const input = vi.fn();
    const change = vi.fn();
    let field: ProbedTextInput | undefined;
    const rows = new ForEach({
      items: () => items.value,
      keyBy: item => item.id,
      render: item => {
        field = jsx(ProbedTextInput, { value: () => item().name }) as ProbedTextInput;
        field.onInput.add(next => {
          input(next);

          if (!next.includes('x')) {
            items.value = items.value.map(entry => ({ ...entry, name: next.toUpperCase() }));
          }
        });
        field.onChange.add(change);

        return field;
      },
    });
    scene.ui.addChild(rows);
    scene.ui.getBounds();

    if (field === undefined) {
      throw new Error('Expected the keyed row to create its field.');
    }

    field.focus();
    const seam = create.mock.results.at(-1)?.value;

    if (seam == null) {
      throw new Error('Expected the focused field to create its host transport.');
    }

    for (const char of 'ada') {
      seam.onEdit.dispatch({ kind: 'insert', text: char });
    }

    expect(field.value).toBe('ADA');
    expect([field.selectionStart, field.selectionEnd]).toEqual([3, 3]);
    expect(input).toHaveBeenCalledTimes(3);
    expect(change.mock.calls).toEqual([['A'], ['AD'], ['ADA']]);
    seam.onEdit.dispatch({ kind: 'insert', text: 'x' });
    expect(field.value).toBe('ADA');
    expect([field.selectionStart, field.selectionEnd]).toEqual([3, 3]);
    expect(input).toHaveBeenCalledTimes(4);
    expect(change).toHaveBeenCalledTimes(3);
  });
});
