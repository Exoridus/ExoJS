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
let selection: ts.Expression | undefined;

const visit = (node: ts.Node): void => {
  if (ts.isVariableDeclaration(node) && node.name.getText(source) === 'selectFile' && node.initializer) {
    selection = (node.initializer as ts.CallExpression).arguments[0];
  }

  ts.forEachChild(node, visit);
};

visit(source);
const code = ts.transpileModule(`const selectFile = ${ts.createPrinter().printNode(ts.EmitHint.Expression, selection!, source)}`, {
  compilerOptions: { target: ts.ScriptTarget.ES2022 },
}).outputText;

const fixture = () => {
  const storedView = { cursor: 7 };
  const liveView = { cursor: 12 };
  const projectRef = {
    current: {
      files: { 'main.ts': { kind: 'text' }, 'next.ts': { kind: 'text' } },
      activeFile: 'main.ts',
      openFiles: ['main.ts'],
      viewStates: { 'main.ts': storedView },
    },
  };
  const saveView = vi.fn(() => {
    projectRef.current = { ...projectRef.current, viewStates: { 'main.ts': liveView } };
  });
  const restoreViewState = vi.fn();
  const setScrollPosition = vi.fn();
  const mainModel = {};
  let activeModel = mainModel;
  const selectFile = runInNewContext(`${code}\nselectFile`, {
    projectRef,
    saveView,
    activeFileRef: { current: 'main.ts' },
    showCompiledRef: { current: false },
    setActiveFile: vi.fn(),
    setOpenFiles: vi.fn(),
    setShowCompiled: vi.fn(),
    editorRef: {
      current: {
        getModel: () => activeModel,
        updateOptions: vi.fn(),
        setModel: (model: object) => {
          activeModel = model;
        },
        restoreViewState,
        setScrollPosition,
        layout: vi.fn(),
      },
    },
    modelsRef: {
      current: new Map([
        ['main.ts', { model: mainModel }],
        ['next.ts', { model: {} }],
      ]),
    },
    readOnlyRef: { current: false },
    isEditableFile: () => true,
    publish: vi.fn(),
    callbacksRef: { current: {} },
  }) as (path: string, saveCurrent?: boolean) => void;

  return { selectFile, saveView, restoreViewState, setScrollPosition, storedView, liveView, projectRef };
};

it('reselecting the active file restores its latest live view instead of the older debounced snapshot', () => {
  const state = fixture();
  state.selectFile('main.ts');
  expect(state.saveView).toHaveBeenCalledOnce();
  expect(state.restoreViewState).toHaveBeenCalledExactlyOnceWith(state.liveView);
});

it('initial model selection restores the persisted view without publishing Monaco defaults over it', () => {
  const state = fixture();
  state.selectFile('main.ts', false);
  expect(state.saveView).not.toHaveBeenCalled();
  expect(state.restoreViewState).toHaveBeenCalledExactlyOnceWith(state.storedView);
  expect(state.projectRef.current.viewStates['main.ts']).toEqual(state.storedView);
});

it('opens an unvisited file at its beginning instead of carrying over the previous horizontal scroll', () => {
  const state = fixture();
  state.selectFile('next.ts');
  expect(state.setScrollPosition).toHaveBeenCalledExactlyOnceWith({ scrollLeft: 0, scrollTop: 0 });
  expect(state.restoreViewState).not.toHaveBeenCalled();
});

it('keeps durable scroll and cursor state when returning to a visited file', () => {
  const state = fixture();
  state.selectFile('main.ts', false);
  expect(state.restoreViewState).toHaveBeenCalledExactlyOnceWith(state.storedView);
  expect(state.setScrollPosition).not.toHaveBeenCalled();
});
