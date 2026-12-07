// @vitest-environment node
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';

import ts from 'typescript';
import { expect, it, vi } from 'vitest';

import { findFootgunCandidates, footgunMessage, returnsPromise } from '../../site/src/lib/footgun-diagnostics';

const source = ts.createSourceFile(
  'EditorCode.tsx',
  readFileSync('site/src/components/EditorCode.tsx', 'utf8'),
  ts.ScriptTarget.Latest,
  true,
  ts.ScriptKind.TSX,
);
const declaration = source.statements.find(
  node =>
    ts.isVariableStatement(node) && node.declarationList.declarations.some(item => item.name.getText(source) === 'updateFootgunMarkers'),
)!;
const code = ts.transpileModule(ts.createPrinter().printNode(ts.EmitHint.Unspecified, declaration, source), {
  compilerOptions: { target: ts.ScriptTarget.ES2022 },
}).outputText;
const promiseSignature = {
  displayParts: [
    { text: '(', kind: 'punctuation' },
    { text: ')', kind: 'punctuation' },
    { text: ':', kind: 'punctuation' },
    { text: 'Promise', kind: 'className' },
  ],
};
const model = {
  uri: { toString: () => 'file:///projects/test/current/main.ts' },
  getVersionId: () => 1,
  getValue: () => 'app.start(MainScene);',
  isDisposed: () => false,
};

const load = (response: Promise<typeof promiseSignature>) => {
  const setModelMarkers = vi.fn();
  const scan = runInNewContext(`${code}\nupdateFootgunMarkers`, {
    findFootgunCandidates,
    footgunMessage,
    returnsPromise,
    FOOTGUN_OWNER: 'exo-footguns',
    monaco: {
      MarkerSeverity: { Warning: 4 },
      editor: { setModelMarkers },
      languages: { typescript: { getTypeScriptWorker: async () => async () => ({ getQuickInfoAtPosition: () => response }) } },
    },
  }) as (model: object, isCurrent: () => boolean) => Promise<void>;

  return { scan, setModelMarkers };
};

it('uses the existing authoring hint and marker owner for project source models', async () => {
  const { scan, setModelMarkers } = load(Promise.resolve(promiseSignature));
  await scan(model, () => true);
  expect(setModelMarkers).toHaveBeenCalledWith(model, 'exo-footguns', [
    expect.objectContaining({ source: 'exo-footguns', severity: 4, message: footgunMessage('app.start') }),
  ]);
});

it('ignores a pending authoring response after the selected typing generation is retired', async () => {
  let resolve!: (value: typeof promiseSignature) => void;
  const response = new Promise<typeof promiseSignature>(done => {
    resolve = done;
  });
  const { scan, setModelMarkers } = load(response);
  let current = true;
  const pending = scan(model, () => current);
  current = false;
  resolve(promiseSignature);
  await pending;
  expect(setModelMarkers).not.toHaveBeenCalled();
});
