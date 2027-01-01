import type * as Monaco from 'monaco-editor';

const MODEL_INDENTATION: Monaco.editor.ITextModelUpdateOptions = { tabSize: 2, indentSize: 2, insertSpaces: true };

/** Configure indentation without changing any existing source whitespace. */
export const configureModelIndentation = (model: Monaco.editor.ITextModel | null): void => {
  model?.updateOptions(MODEL_INDENTATION);
};

export const editorOptions = (compact: boolean, wordWrap: boolean): Monaco.editor.IStandaloneEditorConstructionOptions => ({
  ...MODEL_INDENTATION,
  detectIndentation: false,
  automaticLayout: true,
  fixedOverflowWidgets: true,
  fontFamily: '"Martian Mono", Consolas, "SFMono-Regular", Menlo, Monaco, "Courier New", monospace',
  fontSize: 14,
  lineHeight: 22,
  glyphMargin: false,
  bracketPairColorization: { enabled: false },
  lineNumbersMinChars: compact ? 2 : 3,
  lineDecorationsWidth: compact ? 4 : 6,
  minimap: { enabled: false },
  overviewRulerLanes: 0,
  padding: { top: 12, bottom: 12 },
  wordWrap: wordWrap ? 'on' : 'off',
  scrollBeyondLastLine: false,
  scrollbar: { horizontal: 'auto', alwaysConsumeMouseWheel: !compact },
  hover: { delay: 250, enabled: true, sticky: true, hidingDelay: 300 },
  // Monaco 0.55 can leave a rejected highlight delay after switching models.
  occurrencesHighlight: 'off',
  renderValidationDecorations: 'on',
});

/**
 * Compact editors follow Monaco's content height so the page owns vertical
 * scrolling. Files above 5,000 lines use a 900px scrollable editor to avoid an
 * exceptionally large document surface; ordinary examples are never capped.
 */
export const observeEditorLayout = (
  editor: Monaco.editor.IStandaloneCodeEditor,
  host: HTMLElement,
  compact: boolean,
): Monaco.IDisposable => {
  let bounded: boolean | undefined;

  const resize = (): void => {
    const nextBounded = compact && (editor.getModel()?.getLineCount() ?? 0) > 5000;

    if (nextBounded !== bounded) {
      bounded = nextBounded;
      host.dataset.editorBounded = String(bounded);
      editor.updateOptions({ scrollbar: { vertical: compact && !bounded ? 'hidden' : 'auto', alwaysConsumeMouseWheel: !compact } });
    }

    if (!compact) {
      if (host.style.height) {
        host.style.removeProperty('height');
        editor.layout();
      }

      return;
    }

    const contentHeight = Math.max(90, Math.ceil(editor.getContentHeight()));
    const height = `${bounded ? Math.min(contentHeight, 900) : contentHeight}px`;

    if (host.style.height !== height) {
      host.style.height = height;
      editor.layout();
    }
  };

  const content = editor.onDidContentSizeChange(event => {
    if (event.contentHeightChanged) {
      resize();
    }
  });
  const model = editor.onDidChangeModel(() => {
    configureModelIndentation(editor.getModel());
    resize();
  });
  configureModelIndentation(editor.getModel());
  resize();

  return {
    dispose(): void {
      content.dispose();
      model.dispose();
    },
  };
};
