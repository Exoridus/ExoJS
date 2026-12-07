// @vitest-environment node
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';

import ts from 'typescript';
import { expect, it } from 'vitest';

import { createProject, deleteProjectFile, putProjectFile, validateProject } from '../../site/src/lib/project-files';
import type { PlaygroundProject } from '../../site/src/lib/project-types';

const source = ts.createSourceFile(
  'ProjectExplorer.tsx',
  readFileSync('site/src/components/ProjectExplorer.tsx', 'utf8'),
  ts.ScriptTarget.Latest,
  true,
  ts.ScriptKind.TSX,
);
const declaration = source.statements
  .filter(ts.isVariableStatement)
  .flatMap(statement => statement.declarationList.declarations)
  .find(node => node.name.getText(source) === 'restoreDeletedFiles')!;
const code = ts.transpileModule(`const ${declaration.getText(source)};`, {
  compilerOptions: { target: ts.ScriptTarget.ES2022 },
}).outputText;
const restore = runInNewContext(`${code}\nrestoreDeletedFiles`, { validateProject }) as (
  current: PlaygroundProject,
  deleted: { files: PlaygroundProject['files']; folders: string[]; openFiles: string[]; viewStates: PlaygroundProject['viewStates'] },
) => PlaygroundProject;

const fixture = () => {
  const project = createProject({
    name: 'Recovery',
    engine: { versionId: 'current', packageVersion: '0.20.0', sourceSha: 'recovery' },
    entryPath: 'src/main.ts',
    files: { 'src/main.ts': { kind: 'text', content: 'main' }, 'src/helper.ts': { kind: 'text', content: 'helper' } },
  });

  return {
    project,
    deleted: {
      files: { 'src/helper.ts': project.files['src/helper.ts'] },
      folders: [],
      openFiles: ['src/helper.ts'],
      viewStates: { 'src/helper.ts': { cursor: 3 } },
    },
  };
};

it('undoes a deletion without overwriting edits made to surviving files', () => {
  const { project, deleted } = fixture();
  const current = putProjectFile(deleteProjectFile(project, 'src/helper.ts'), 'src/main.ts', { kind: 'text', content: 'edited main' });
  const restored = restore(current, deleted);
  expect(restored.files).toEqual({
    'src/main.ts': { kind: 'text', content: 'edited main' },
    'src/helper.ts': { kind: 'text', content: 'helper' },
  });
  expect(restored.openFiles).toEqual(['src/main.ts', 'src/helper.ts']);
  expect(restored.viewStates['src/helper.ts']).toEqual({ cursor: 3 });
});

it('keeps a newer file when its path conflicts with the deleted file', () => {
  const { project, deleted } = fixture();
  const current = putProjectFile(deleteProjectFile(project, 'src/helper.ts'), 'src/helper.ts', { kind: 'text', content: 'replacement' });
  expect(() => restore(current, deleted)).toThrow('Rename it before undoing');
  expect(current.files['src/helper.ts']).toEqual({ kind: 'text', content: 'replacement' });
});
