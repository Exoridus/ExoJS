// @vitest-environment node
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';

import ts from 'typescript';
import { expect, it, vi } from 'vitest';

import { findExampleCompanions } from '../../site/src/lib/example-companions';
import { prepareExampleAssets } from '../../site/src/lib/project-example-assets';
import { createProject } from '../../site/src/lib/project-files';
import type { PlaygroundProject } from '../../site/src/lib/project-types';

const source = ts.createSourceFile(
  'ProjectWorkspace.tsx',
  readFileSync('site/src/components/ProjectWorkspace.tsx', 'utf8'),
  ts.ScriptTarget.Latest,
  true,
  ts.ScriptKind.TSX,
);
let reset: ts.Expression | undefined;

const visit = (node: ts.Node): void => {
  if (ts.isVariableDeclaration(node) && node.name.getText(source) === 'resetFile') {
    reset = node.initializer;
  }

  ts.forEachChild(node, visit);
};

visit(source);
const code = ts.transpileModule(`const resetFile = ${ts.createPrinter().printNode(ts.EmitHint.Expression, reset!, source)}`, {
  compilerOptions: { target: ts.ScriptTarget.ES2022 },
}).outputText;

const fixture = (activeFile: string, read?: (path: string) => Promise<string>, incompatible = false) => {
  const initial = createProject({
    name: 'Example with an added file',
    engine: { versionId: '0.19.0', packageVersion: '0.19.0', sourceSha: 'v0.19.0' },
    entryPath: 'sample/main.ts',
    files: {
      'sample/main.ts': { kind: 'text', content: 'export const main = "saved edit";' },
      'sample/helper.ts': { kind: 'text', content: 'export const helper = 2;' },
      'sample/notes.ts': { kind: 'text', content: '// saved local notes' },
    },
    origin: { examplePath: 'sample/main.js' },
  });
  let current: PlaygroundProject = {
    ...initial,
    activeFile,
    files: { ...initial.files, [activeFile]: { kind: 'text', content: '// new unsaved edits' } },
  };
  let error: string | null = null;
  const sources: Record<string, string> = {
    'sample/main.ts': 'import { helper } from "./helper"; export const main = helper;',
    'sample/helper.ts': 'export const helper = 1;',
  };
  const confirm = vi.fn(() => true);
  const workspaceActiveRef = { current: true };
  const resetFile = runInNewContext(`${code}\nresetFile`, {
    initial,
    incompatible,
    isProjectRuntimeCompatible: (engine: PlaygroundProject['engine']) => engine.sourceSha === initial.engine.sourceSha,
    workspaceActiveRef,
    session: { getSnapshot: () => ({ project: current }) },
    setResetting: () => undefined,
    setOperationError: (message: string | null) => (error = message),
    update: (project: PlaygroundProject) => (current = project),
    window: { confirm },
    hasExamplesFor: () => true,
    loadExamples: async () => undefined,
    getExampleByPath: () => ({ path: 'sample/main.js', language: 'typescript' }),
    loadExampleSource: async (version: string, path: string) => {
      if (version !== 'current') {
        throw new Error('Reset must use the deployed source catalog.');
      }

      if (read) {
        return read(path);
      }

      if (!Object.hasOwn(sources, path)) {
        throw new Error(`No original example source at ${path}.`);
      }

      return sources[path];
    },
    findExampleCompanions,
    prepareExampleAssets,
  }) as () => Promise<void>;

  return {
    resetFile,
    current: () => current,
    error: () => error,
    confirm,
    workspaceActiveRef,
    replace: (project: PlaygroundProject) => (current = project),
  };
};

it('resets an added file in an example project from its opening snapshot without requesting nonexistent example source', async () => {
  const state = fixture('sample/notes.ts');
  await state.resetFile();
  expect(state.error()).toBeNull();
  expect(state.current().files['sample/notes.ts']).toEqual({ kind: 'text', content: '// saved local notes' });
  expect(state.current().files['sample/helper.ts']).toEqual({ kind: 'text', content: 'export const helper = 2;' });
  expect(state.current().files['sample/main.ts']).toEqual({ kind: 'text', content: 'export const main = "saved edit";' });
  expect(state.confirm).toHaveBeenCalledOnce();
  expect(state.current().engine).toEqual({ versionId: '0.19.0', packageVersion: '0.19.0', sourceSha: 'v0.19.0' });
});

it('finds an original companion from the original entry even after local edits removed its import', async () => {
  const state = fixture('sample/helper.ts');
  await state.resetFile();
  expect(state.error()).toBeNull();
  expect(state.current().files['sample/helper.ts']).toEqual({ kind: 'text', content: 'export const helper = 1;' });
  expect(state.current().files['sample/notes.ts']).toEqual({ kind: 'text', content: '// saved local notes' });
});

it('does not recreate a file that was removed while its original source was loading', async () => {
  let release: ((source: string) => void) | undefined;
  const pending = new Promise<string>(resolve => (release = resolve));
  const state = fixture('sample/main.ts', () => pending);
  const resetting = state.resetFile();
  const changed = state.current();
  const { 'sample/main.ts': removed, ...files } = changed.files;
  expect(removed).toBeDefined();
  state.replace({ ...changed, files, entryPath: 'sample/helper.ts', activeFile: 'sample/helper.ts', openFiles: ['sample/helper.ts'] });
  release!('export const main = 1;');
  await resetting;
  expect(Object.hasOwn(state.current().files, 'sample/main.ts')).toBe(false);
  expect(state.confirm).not.toHaveBeenCalled();
});

it('leaves edited files unchanged when loading original source fails', async () => {
  const state = fixture('sample/helper.ts', async () => {
    throw new Error('Source server unavailable.');
  });
  await state.resetFile();
  expect(state.error()).toContain('Source server unavailable.');
  expect(state.current().files['sample/helper.ts']).toEqual({ kind: 'text', content: '// new unsaved edits' });
  expect(state.confirm).not.toHaveBeenCalled();
});

it('does not confirm or update a reset after the author leaves the workspace', async () => {
  let release: ((source: string) => void) | undefined;
  const pending = new Promise<string>(resolve => (release = resolve));
  const state = fixture('sample/main.ts', () => pending);
  const resetting = state.resetFile();
  state.workspaceActiveRef.current = false;
  release!('export const main = 1;');
  await resetting;
  expect(state.current().files['sample/main.ts']).toEqual({ kind: 'text', content: '// new unsaved edits' });
  expect(state.confirm).not.toHaveBeenCalled();
});

it('preserves an incompatible original without acquiring source or asking to reset', async () => {
  const read = vi.fn(async () => 'different deployment source');
  const state = fixture('sample/main.ts', read, true);
  const original = state.current();
  await state.resetFile();
  expect(state.current()).toBe(original);
  expect(read).not.toHaveBeenCalled();
  expect(state.confirm).not.toHaveBeenCalled();
});

it('does not overwrite source after its runtime provenance changes during acquisition', async () => {
  let release: ((source: string) => void) | undefined;
  const pending = new Promise<string>(resolve => (release = resolve));
  const state = fixture('sample/main.ts', () => pending);
  const resetting = state.resetFile();
  const changed = state.current();
  state.replace({ ...changed, engine: { ...changed.engine, sourceSha: 'another-build' } });
  release!('export const main = 1;');
  await resetting;
  expect(state.current().files['sample/main.ts']).toEqual({ kind: 'text', content: '// new unsaved edits' });
  expect(state.confirm).not.toHaveBeenCalled();
});
