import { readSnippetSource } from './source-snippets';

// Shiki resolves TextMate colors at build time, before CSS can resolve variables.
const tokens = readSnippetSource('site/src/styles/tokens.scss');

const color = (name: string): string => {
  const value = tokens.split(`--${name}: `)[1]?.split(';')[0];

  if (!value?.startsWith('#')) {
    throw new Error(`Missing syntax color ${name}`);
  }

  return value;
};

const rule = (name: string, ...scope: string[]) => ({ scope, settings: { foreground: color(`code-${name}`) } });
const sundial = {
  name: 'sundial',
  type: 'dark' as const,
  colors: { 'editor.background': color('color-stage'), 'editor.foreground': color('code-text') },
  tokenColors: [
    rule('comment', 'comment'),
    rule('keyword', 'keyword', 'storage', 'entity.name.tag'),
    rule('function', 'entity.name.function', 'support.function', 'meta.function-call variable.function'),
    rule('constant', 'constant', 'entity.name.type', 'support.type', 'variable.other.constant'),
    rule('string', 'string', 'markup.inline.raw'),
    rule('parameter', 'variable.parameter', 'entity.other.attribute-name'),
  ],
};

export const SHIKI_THEMES = { light: sundial, dark: sundial };

const inlineLight = {
  ...sundial,
  name: 'sundial-inline-light',
  type: 'light' as const,
  colors: { 'editor.background': color('editor-light-background'), 'editor.foreground': color('editor-light-keyword') },
  tokenColors: sundial.tokenColors.map(({ scope }, index) => ({
    scope,
    settings: { foreground: color(`editor-light-${['comment', 'keyword', 'keyword', 'type', 'string', 'type'][index]}`) },
  })),
};
export const INLINE_THEMES = { light: inlineLight, dark: sundial };
