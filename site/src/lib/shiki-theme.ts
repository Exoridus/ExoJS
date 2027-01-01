import { readFileSync } from 'node:fs';

// Shiki resolves TextMate colors at build time, before CSS can resolve variables.
const tokens = readFileSync(new URL('../styles/tokens.scss', import.meta.url), 'utf8');
const color = (name: string): string => {
  const value = tokens.split('--' + name + ': ')[1]?.split(';')[0];
  if (!value?.startsWith('#')) {
    throw new Error('Missing syntax color ' + name);
  }
  return value;
};

const rule = (name: string, ...scope: string[]) => ({ scope, settings: { foreground: color('code-' + name) } });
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
