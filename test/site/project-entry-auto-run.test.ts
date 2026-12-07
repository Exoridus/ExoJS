// @vitest-environment node
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';

import ts from 'typescript';
import { afterEach, expect, it, vi } from 'vitest';

const source = ts.createSourceFile(
  'ProjectCode.tsx',
  readFileSync('site/src/components/ProjectCode.tsx', 'utf8'),
  ts.ScriptTarget.Latest,
  true,
  ts.ScriptKind.TSX,
);
let reconcile!: ts.Expression;
let schedule: ts.Expression | undefined;

const visit = (node: ts.Node): void => {
  if (ts.isVariableDeclaration(node) && node.name.getText(source) === 'scheduleAutoRun' && node.initializer) {
    schedule = (node.initializer as ts.CallExpression).arguments[0];
  }

  if (
    ts.isCallExpression(node) &&
    node.expression.getText(source) === 'useEffect' &&
    node.arguments[0]?.getText(source).includes('projectRef.current = project;')
  ) {
    reconcile = node.arguments[0];
  }

  ts.forEachChild(node, visit);
};

visit(source);
const code = ts.transpileModule(
  `${schedule ? `const scheduleAutoRun = ${schedule.getText(source)};` : ''}\nconst reconcile = ${reconcile.getText(source)};`,
  { compilerOptions: { target: ts.ScriptTarget.ES2022 } },
).outputText;

const fixture = (consent = true, autoRun = true) => {
  vi.useFakeTimers();
  const model = {};
  const project = {
    entryPath: 'main.ts',
    activeFile: 'main.ts',
    openFiles: ['main.ts'],
    files: { 'main.ts': { kind: 'text' }, 'other.ts': { kind: 'text' } },
    preferences: { autoRun },
  };
  const run = vi.fn();
  const context = {
    project,
    projectRef: { current: project },
    entryPathRef: { current: project.entryPath },
    ready: true,
    synchronizeModels: vi.fn(),
    activeProjectFile: undefined,
    activeFileRef: { current: project.activeFile },
    showCompiledRef: { current: false },
    editorRef: { current: { getModel: () => model, updateOptions: vi.fn() } },
    modelsRef: { current: new Map([['main.ts', { model }]]) },
    selectFile: vi.fn(),
    isEditableFile: () => true,
    setOpenFiles: vi.fn(),
    publishDiagnostics: vi.fn(),
    publishDirty: vi.fn(),
    readOnlyRef: { current: false },
    executionConsentRef: { current: consent },
    autoRunTimerRef: { current: null },
    runRef: { current: run },
    setTimeout,
    clearTimeout,
  };
  const reconcile = runInNewContext(`${code}\nreconcile`, context) as () => void;

  return { context, reconcile, run };
};

afterEach(() => vi.useRealTimers());

it('debounces an entry change in an authorized Auto-run session without reinitializing the model', () => {
  const { context, reconcile, run } = fixture();
  context.project = { ...context.project, entryPath: 'other.ts' };
  reconcile();
  vi.advanceTimersByTime(799);
  expect(run).not.toHaveBeenCalled();
  vi.advanceTimersByTime(1);
  expect(run).toHaveBeenCalledOnce();
  expect(context.selectFile).not.toHaveBeenCalled();
});

it('does not schedule runs for the initial entry or unrelated project metadata changes', () => {
  const { context, reconcile, run } = fixture();
  reconcile();
  context.project = { ...context.project, openFiles: ['main.ts', 'other.ts'] };
  reconcile();
  vi.advanceTimersByTime(1000);
  expect(run).not.toHaveBeenCalled();
  expect(vi.getTimerCount()).toBe(0);
});

it('keeps entry changes inert before session consent and after Auto-run is disabled', () => {
  const { context, reconcile, run } = fixture(false);
  context.project = { ...context.project, entryPath: 'other.ts' };
  reconcile();
  vi.advanceTimersByTime(1000);
  expect(run).not.toHaveBeenCalled();
  context.executionConsentRef.current = true;
  context.project = { ...context.project, entryPath: 'main.ts' };
  reconcile();
  context.project.preferences.autoRun = false;
  vi.advanceTimersByTime(1000);
  expect(run).not.toHaveBeenCalled();
});
