import type * as Monaco from 'monaco-editor';

// Monaco can restore bracket decorations when it swaps models. Keep every
// nesting level at the text contrast of the selected theme.
const bracketColors = (foreground: string): Record<string, string> =>
  Object.fromEntries(Array.from({ length: 6 }, (_, index) => [`editorBracketHighlight.foreground${index + 1}`, foreground]));

export const defineEditorTheme = (monaco: typeof Monaco): void => {
  const style = getComputedStyle(document.documentElement);
  const color = (name: string): string => style.getPropertyValue(`--${name}`).trim();

  const light = (name: string): string => {
    const value = style.getPropertyValue(`--editor-light-${name}`).trim();

    return value;
  };

  monaco.editor.defineTheme('sundial-light', {
    base: 'vs',
    inherit: true,
    rules: [
      ['', 'text'],
      ['identifier', 'text'],
      ['delimiter', 'text'],
      ['comment', 'comment'],
      ['keyword', 'keyword'],
      ['string', 'string'],
      ['number', 'type'],
      ['type', 'type'],
      ['function', 'keyword'],
      ['variable.parameter', 'text'],
    ].map(([token, name]) => ({ token, foreground: light(name).slice(1) })),
    colors: {
      ...bracketColors(light('text')),
      'editor.background': light('background'),
      'editor.foreground': light('text'),
      'editorLineNumber.foreground': light('comment'),
      'editorCursor.foreground': light('keyword'),
      'editor.lineHighlightBackground': light('line'),
      'editor.selectionBackground': light('selection'),
    },
  });
  const rule = (token: string, name = token) => ({ token, foreground: color(`code-${name}`).slice(1) });
  monaco.editor.defineTheme('sundial-dark', {
    base: 'vs-dark',
    inherit: true,
    rules: [
      rule('', 'text'),
      rule('identifier', 'text'),
      rule('delimiter', 'text'),
      rule('comment'),
      rule('keyword'),
      rule('string'),
      rule('number', 'constant'),
      rule('type', 'constant'),
      rule('function'),
      rule('variable.parameter', 'parameter'),
      rule('attribute.name', 'parameter'),
    ],
    colors: {
      ...bracketColors(color('code-text')),
      'editor.background': color('color-code-bg'),
      'editor.foreground': color('code-text'),
      'editorLineNumber.foreground': color('color-night-muted'),
      'editorCursor.foreground': color('color-sun'),
      'editor.lineHighlightBackground': color('color-night-raised'),
      'editor.selectionBackground': color('color-night-line'),
    },
  });
};
