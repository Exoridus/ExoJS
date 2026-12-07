// @vitest-environment node
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';

import ts from 'typescript';
import { expect, it, vi } from 'vitest';

import { configureModelIndentation } from '../../site/src/components/editor-layout';

const source = ts.createSourceFile(
  'ProjectCode.tsx',
  readFileSync('site/src/components/ProjectCode.tsx', 'utf8'),
  ts.ScriptTarget.Latest,
  true,
  ts.ScriptKind.TSX,
);
let synchronizeModels!: ts.Expression;
let scheduleAutoRun!: ts.Expression;

const visit = (node: ts.Node): void => {
  if (ts.isVariableDeclaration(node) && node.name.getText(source) === 'synchronizeModels' && node.initializer) {
    synchronizeModels = (node.initializer as ts.CallExpression).arguments[0]!;
  }

  if (ts.isVariableDeclaration(node) && node.name.getText(source) === 'scheduleAutoRun' && node.initializer) {
    scheduleAutoRun = (node.initializer as ts.CallExpression).arguments[0]!;
  }

  ts.forEachChild(node, visit);
};

visit(source);
const code = ts.transpileModule(
  `const scheduleAutoRun = ${scheduleAutoRun.getText(source)};\nconst synchronizeModels = ${synchronizeModels.getText(source)};`,
  { compilerOptions: { target: ts.ScriptTarget.ES2022 } },
).outputText;

it('gives imported and newly created models two-space indentation without rewriting their text', () => {
  const imported = '\tconst legacy = true;\n    const nested = 1;\n';
  const models = new Map();
  const project = {
    id: 'indentation',
    files: {
      'main.ts': { kind: 'text', content: imported },
      'notes.md': { kind: 'text', content: '  preserve prose\n' },
    },
  };
  const synchronize = runInNewContext(`${code}\nsynchronizeModels`, {
    projectRef: { current: project },
    configureModelIndentation,
    modelsRef: { current: models },
    selectedVersionRef: { current: 'current' },
    suppressChangesRef: { current: false },
    footgunTimersRef: { current: new Map() },
    workerContextRef: { current: null },
    modelUrl: (_id: string, _version: string, path: string) => path,
    fileLanguage: () => 'typescript',
    isProjectSourcePath: () => false,
    scheduleFootguns: vi.fn(),
    monaco: {
      Uri: { parse: (path: string) => path },
      editor: {
        getModel: () => null,
        createModel: (content: string) => ({
          options: { tabSize: 4, indentSize: 4, insertSpaces: false },
          getValue: () => content,
          updateOptions(options: object) {
            Object.assign(this.options, options);
          },
          onDidChangeContent: () => ({ dispose() {} }),
        }),
      },
    },
  }) as () => void;

  synchronize();

  for (const { model } of models.values()) {
    expect(model.options).toEqual({ tabSize: 2, indentSize: 2, insertSpaces: true });
  }

  expect(models.get('main.ts').model.getValue()).toBe(imported);
  expect(models.get('notes.md').model.getValue()).toBe('  preserve prose\n');
});

it('does not auto-run an imported project on edits until this session has execution consent', () => {
  let edit = (): void => {};
  const scheduled: Array<() => void> = [];
  const run = vi.fn();
  const executionConsentRef = { current: false };
  const projectRef = {
    current: {
      id: 'imported',
      preferences: { autoRun: true },
      files: { 'main.ts': { kind: 'text', content: 'source' } },
    },
  };
  const synchronize = runInNewContext(`${code}\nsynchronizeModels`, {
    projectRef,
    configureModelIndentation,
    modelsRef: { current: new Map() },
    selectedVersionRef: { current: 'current' },
    suppressChangesRef: { current: false },
    footgunTimersRef: { current: new Map() },
    workerContextRef: { current: null },
    readOnlyRef: { current: false },
    executionConsentRef,
    autoRunTimerRef: { current: null },
    runRef: { current: run },
    callbacksRef: { current: {} },
    modelUrl: () => 'main.ts',
    fileLanguage: () => 'typescript',
    isProjectSourcePath: () => false,
    isEditableFile: () => true,
    scheduleFootguns: vi.fn(),
    setRunError: vi.fn(),
    clearRunMarkers: vi.fn(),
    publishDirty: vi.fn(),
    publish: (next: typeof projectRef.current) => {
      projectRef.current = next;
    },
    setTimeout: (callback: () => void) => {
      scheduled.push(callback);

      return scheduled.length;
    },
    clearTimeout: vi.fn(),
    monaco: {
      Uri: { parse: (path: string) => path },
      editor: {
        getModel: () => null,
        createModel: () => ({
          getValue: () => 'edited source',
          updateOptions() {},
          onDidChangeContent: (callback: () => void) => {
            edit = callback;

            return { dispose() {} };
          },
        }),
      },
    },
  }) as () => void;

  synchronize();
  edit();
  expect(scheduled).toHaveLength(0);
  executionConsentRef.current = true;
  edit();
  expect(scheduled).toHaveLength(1);
  projectRef.current.preferences.autoRun = false;
  scheduled[0]!();
  expect(run).not.toHaveBeenCalled();
  projectRef.current.preferences.autoRun = true;
  edit();
  scheduled[1]!();
  expect(run).toHaveBeenCalledOnce();
});
