import * as monaco from 'monaco-editor';

import type { PackageSuggestion } from '../lib/package-suggestions';

type Factory = () => Promise<
  (uri: monaco.Uri) => Promise<{
    getPackageSuggestions(file: string, offset: number, prefix: string, modules: boolean): Promise<PackageSuggestion[]>;
  }>
>;

export const registerPackageCompletions = (): void => {
  const api = (monaco.languages as unknown as { typescript: { getTypeScriptWorker: Factory; getJavaScriptWorker: Factory } }).typescript;
  monaco.languages.registerCompletionItemProvider(['typescript', 'javascript'], {
    triggerCharacters: ["'", '"', '@', '/'],
    async provideCompletionItems(model, position, _context, token) {
      const line = model.getLineContent(position.lineNumber).slice(0, position.column - 1);
      const specifier = /(?:\bfrom\s*|\bimport\s*(?:\(\s*)?)['"]([^'"]*)$/.exec(line);
      const prefix = specifier ? specifier[1] : model.getWordUntilPosition(position).word;

      if (specifier ? prefix && !prefix.startsWith('@') : !prefix || line.at(-prefix.length - 1) === '.') {
        return;
      }

      const version = model.getVersionId();
      const factory = await (model.getLanguageId() === 'javascript' ? api.getJavaScriptWorker() : api.getTypeScriptWorker());
      const worker = await factory(model.uri);
      const items = await worker.getPackageSuggestions(model.uri.toString(), model.getOffsetAt(position), prefix, !!specifier);

      if (token.isCancellationRequested || model.isDisposed() || model.getVersionId() !== version) {
        return;
      }

      const range = monaco.Range.fromPositions(position.delta(0, -prefix.length), position);
      const kind = monaco.languages.CompletionItemKind;

      return {
        suggestions: items.map(({ name, source, typeOnly, offset }) => {
          const label = { label: name, description: source };

          if (specifier) {
            return { label: name, kind: kind.Module, range, insertText: name };
          }

          const statement = `import ${typeOnly ? 'type ' : ''}{ ${name} } from '${source}';\n`;
          const start = model.getPositionAt(offset);
          const edit = (start.column === 1 ? '' : '\n') + statement;

          return {
            label,
            kind: typeOnly ? kind.Interface : kind.Reference,
            range,
            sortText: `z${name}`,
            insertText: range.getStartPosition().equals(start) ? edit + name : name,
            additionalTextEdits: range.getStartPosition().equals(start) ? [] : [{ range: monaco.Range.fromPositions(start), text: edit }],
          };
        }),
      };
    },
  });
};
