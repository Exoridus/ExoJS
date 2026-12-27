/** Keep type-only examples usable with verbatimModuleSyntax, including archived records. */
export const apiImportExample = (line: string, kind?: string): string =>
  kind === 'type' || kind === 'interface' ? line.replace(/^import \{/u, 'import type {') : line;
