// @vitest-environment node
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';

import ts from 'typescript';
import { expect, it, vi } from 'vitest';

const source = ts.createSourceFile(
  'ProjectCode.tsx',
  readFileSync('site/src/components/ProjectCode.tsx', 'utf8'),
  ts.ScriptTarget.Latest,
  true,
  ts.ScriptKind.TSX,
);
const expressions = new Map<string, ts.Expression>();

const visit = (node: ts.Node): void => {
  if (
    ts.isVariableDeclaration(node) &&
    node.initializer &&
    ['publishDiagnostics', 'markerSource', 'markerSeverity'].includes(node.name.getText(source))
  ) {
    expressions.set(
      node.name.getText(source),
      node.name.getText(source) === 'publishDiagnostics' ? (node.initializer as ts.CallExpression).arguments[0]! : node.initializer,
    );
  }

  ts.forEachChild(node, visit);
};

visit(source);
const code = ts.transpileModule([...expressions].map(([name, expression]) => `const ${name} = ${expression.getText(source)};`).join('\n'), {
  compilerOptions: { target: ts.ScriptTarget.ES2022 },
}).outputText;

const fixture = (ready: boolean, typingsDiagnostic: object | null = null, markers: object[] = []) => {
  const onDiagnostic = vi.fn();
  const publish = runInNewContext(`${code}\npublishDiagnostics`, {
    typingsAppliedRef: { current: ready ? 'current' : null },
    selectedVersionRef: { current: 'current' },
    typingsDiagnosticRef: { current: typingsDiagnostic },
    workerContextRef: { current: null },
    modelsRef: { current: new Map([['src/main.ts', { model: { uri: 'main' } }]]) },
    callbacksRef: { current: { onDiagnostic } },
    monaco: { MarkerSeverity: { Error: 8, Warning: 4, Info: 2 }, editor: { getModelMarkers: () => markers } },
  }) as () => void;

  return { publish, onDiagnostic };
};

it('publishes unavailable editor typings as one module diagnostic while the language service is unavailable', () => {
  const failure = {
    path: 'src/main.ts',
    source: 'module',
    severity: 'error',
    code: 'EDITOR_TYPES',
    message: 'Editor types could not be loaded.',
  };
  const state = fixture(false, failure);
  state.publish();
  expect(state.onDiagnostic).toHaveBeenCalledExactlyOnceWith([failure]);
});

it('publishes a compiler failure once when the language service reports the same source error', () => {
  const marker = { message: 'Expression expected.', severity: 8, startLineNumber: 2, startColumn: 16, endLineNumber: 2, endColumn: 17 };
  const state = fixture(true, null, [
    { ...marker, code: '1109', source: 'ts' },
    { ...marker, code: 'PROJECT_COMPILE', source: 'compile' },
  ]);
  state.publish();
  expect(state.onDiagnostic).toHaveBeenCalledExactlyOnceWith([
    { ...marker, severity: 'error', path: 'src/main.ts', source: 'compile', code: 'PROJECT_COMPILE' },
  ]);
});
