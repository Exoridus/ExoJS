import type * as Monaco from 'monaco-editor';

export const defineEditorTheme = (monaco: typeof Monaco): void => {
  const style = getComputedStyle(document.documentElement);
  const color = (name: string): string => style.getPropertyValue('--' + name).trim();
  const rule = (token: string, name = token) => ({ token, foreground: color('code-' + name).slice(1) });
  monaco.editor.defineTheme('sundial', {
    base: 'vs-dark',
    inherit: true,
    rules: [
      rule('', 'text'),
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
      'editor.background': color('color-stage'),
      'editor.foreground': color('code-text'),
      'editorLineNumber.foreground': color('color-night-muted'),
      'editorCursor.foreground': color('color-sun'),
      'editor.lineHighlightBackground': color('color-night-raised'),
      'editor.selectionBackground': color('color-night-line'),
    },
  });
};
