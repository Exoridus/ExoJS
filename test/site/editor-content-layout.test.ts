// @vitest-environment node
import { expect, it } from 'vitest';

import { editorOptions, observeEditorLayout } from '../../site/src/components/editor-layout';

const fixture = (compact = true) => {
  let contentHeight = 220;
  let lines = 10;
  let contentChanged: (() => void) | undefined;
  let modelChanged: (() => void) | undefined;
  const modelOptions: Record<string, unknown> = {};
  const options: { scrollbar?: { vertical?: string; alwaysConsumeMouseWheel?: boolean } } = {};
  const host = {
    dataset: {} as Record<string, string>,
    style: {
      height: '',
      removeProperty() {
        this.height = '';
      },
    },
  };
  const model = {
    getLineCount: () => lines,
    updateOptions: (next: object) => Object.assign(modelOptions, next),
  };
  const editor = {
    getModel: () => model,
    getContentHeight: () => contentHeight,
    updateOptions(next: { scrollbar?: object }) {
      options.scrollbar = { ...options.scrollbar, ...next.scrollbar };
    },
    layout() {},
    onDidContentSizeChange(callback: (event: { contentHeightChanged: boolean }) => void) {
      contentChanged = () => callback({ contentHeightChanged: true });

      return {
        dispose() {
          contentChanged = undefined;
        },
      };
    },
    onDidChangeModel(callback: () => void) {
      modelChanged = callback;

      return {
        dispose() {
          modelChanged = undefined;
        },
      };
    },
  };
  const subscription = observeEditorLayout(
    editor as unknown as Parameters<typeof observeEditorLayout>[0],
    host as unknown as HTMLElement,
    compact,
  );

  return {
    host,
    options,
    modelOptions,
    subscription,
    renderOptions() {
      editor.updateOptions(editorOptions(compact, false));
    },
    content(height: number, lineCount = lines) {
      contentHeight = height;
      lines = lineCount;
      contentChanged?.();
    },
    switchModel(height: number, lineCount: number) {
      contentHeight = height;
      lines = lineCount;
      modelChanged?.();
    },
  };
};

it('grows and shrinks compact editors to ordinary content instead of trapping vertical page scrolling', () => {
  const state = fixture();
  expect(state.host.style.height).toBe('220px');
  state.content(4400, 200);
  expect(state.host.style.height).toBe('4400px');
  state.content(110, 5);
  expect(state.host.style.height).toBe('110px');
  expect(state.options.scrollbar).toEqual({ vertical: 'hidden', alwaysConsumeMouseWheel: false });
  expect(state.modelOptions).toEqual({ tabSize: 2, indentSize: 2, insertSpaces: true });
});

it('bounds exceptionally large compact files and restores natural height on the next model', () => {
  const state = fixture();
  state.content(132024, 6000);
  expect(state.host.style.height).toBe('900px');
  expect(state.host.dataset['editorBounded']).toBe('true');
  expect(state.options.scrollbar?.vertical).toBe('auto');
  state.renderOptions();
  expect(state.options.scrollbar?.vertical).toBe('auto');
  state.switchModel(68, 2);
  expect(state.host.style.height).toBe('90px');
  expect(state.host.dataset['editorBounded']).toBe('false');
  expect(state.options.scrollbar?.vertical).toBe('hidden');
});

it('leaves desktop height under layout control and disposes content subscriptions', () => {
  const desktop = fixture(false);
  desktop.content(4400, 200);
  expect(desktop.host.style.height).toBe('');
  expect(desktop.options.scrollbar?.vertical).toBe('auto');
  const compact = fixture();
  compact.subscription.dispose();
  compact.content(880, 40);
  expect(compact.host.style.height).toBe('220px');
});

it('keeps indentation deterministic while allowing explicit wrapping on a narrow surface', () => {
  const desktop = editorOptions(false, false);
  const compact = editorOptions(true, true);
  expect(desktop).toMatchObject({
    detectIndentation: false,
    insertSpaces: true,
    tabSize: 2,
    indentSize: 2,
    wordWrap: 'off',
    lineNumbersMinChars: 3,
  });
  expect(compact).toMatchObject({ wordWrap: 'on', lineNumbersMinChars: 2, glyphMargin: false, minimap: { enabled: false } });
});
