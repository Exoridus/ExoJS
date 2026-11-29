import type { EditorDiagnostic } from '../components/EditorCode';

export type ConsoleDiagnosticSource = NonNullable<EditorDiagnostic['source']>;

export interface ConsoleDiagnostic extends EditorDiagnostic {
  readonly id: string;
  readonly sources: readonly ConsoleDiagnosticSource[];
}

const sourceOrder: readonly ConsoleDiagnosticSource[] = ['typescript', 'compile', 'module', 'authoring'];

const sourceLabels: Record<ConsoleDiagnosticSource, string> = {
  typescript: 'TypeScript',
  compile: 'Compilation',
  module: 'Module resolution',
  authoring: 'ExoJS authoring',
};

export const consoleDiagnosticSourceLabel = (source: ConsoleDiagnosticSource): string => sourceLabels[source];

/** Current markers share a row when compilation reports the same TypeScript failure. */
export const collectConsoleDiagnostics = (diagnostics: readonly EditorDiagnostic[], defaultPath?: string): ConsoleDiagnostic[] => {
  const rows = new Map<string, ConsoleDiagnostic>();

  for (const diagnostic of diagnostics) {
    const path = diagnostic.path ?? defaultPath;
    const source = diagnostic.source ?? 'typescript';
    const prefix = path ? `${path}: ` : '';
    const message =
      (source === 'compile' || source === 'module') && prefix && diagnostic.message.startsWith(prefix)
        ? diagnostic.message.slice(prefix.length)
        : diagnostic.message;
    const id = JSON.stringify([
      path ?? '',
      diagnostic.startLineNumber,
      diagnostic.startColumn,
      diagnostic.severity,
      message.replace(/\s+/g, ' ').trim(),
    ]);
    const previous = rows.get(id);
    const sources = sourceOrder.filter(candidate => candidate === source || previous?.sources.includes(candidate));
    // Prefer the language service's diagnostic code and exact source range.
    const primary = previous && source !== 'typescript' ? previous : { ...diagnostic, path, message };

    rows.set(id, { ...primary, id, sources });
  }

  return [...rows.values()];
};
