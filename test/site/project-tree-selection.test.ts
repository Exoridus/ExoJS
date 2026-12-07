// @vitest-environment node
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';

import ts from 'typescript';
import { expect, it, vi } from 'vitest';

import { addProjectFolder, createProject, renameProjectFolder } from '../../site/src/lib/project-files';
import type { PlaygroundProject } from '../../site/src/lib/project-types';

const source = ts.createSourceFile(
  'ProjectExplorer.tsx',
  readFileSync('site/src/components/ProjectExplorer.tsx', 'utf8'),
  ts.ScriptTarget.Latest,
  true,
  ts.ScriptKind.TSX,
);
let submit!: ts.Expression;
let reveal: ts.Expression | undefined;

const visit = (node: ts.Node): void => {
  if (ts.isVariableDeclaration(node) && node.name.getText(source) === 'revealSelection' && node.initializer) {
    reveal = node.initializer;
  }

  if (ts.isJsxAttribute(node) && node.name.getText(source) === 'onSubmit' && node.initializer) {
    submit = (node.initializer as ts.JsxExpression).expression!;
  }

  ts.forEachChild(node, visit);
};

visit(source);
const code = ts.transpileModule(
  `${reveal ? `const revealSelection = ${reveal.getText(source)};` : ''}\nconst submit = ${submit.getText(source)};`,
  { compilerOptions: { target: ts.ScriptTarget.ES2022 } },
).outputText;

it.each(['folder', 'rename'] as const)('reveals and focuses a %s destination beneath a collapsed parent', action => {
  const project = createProject({
    name: 'Tree selection',
    engine: { versionId: 'current', packageVersion: '0.20.0', sourceSha: 'selection' },
    entryPath: 'src/main.ts',
    files: { 'src/main.ts': { kind: 'text', content: 'source' } },
    folders: ['shared', 'public', 'src/empty'],
  });
  const projectRef = { current: project };
  let collapsed = new Set(['shared', 'public']);
  let selected = 'src/empty';
  const focus = vi.fn();
  const frames: Array<() => void> = [];
  const destination = 'shared/new-folder';
  const submit = runInNewContext(`${code}\nsubmit`, {
    action,
    name: destination,
    selection: selected,
    folders: new Set(project.folders),
    projectRef,
    addProjectFolder,
    renameProjectFolder,
    apply: (operation: () => PlaygroundProject) => {
      projectRef.current = operation();
    },
    setSelection: (path: string) => {
      selected = path;
    },
    setCollapsed: (update: (previous: Set<string>) => Set<string>) => {
      collapsed = update(collapsed);
    },
    requestAnimationFrame: (callback: () => void) => frames.push(callback),
    treeRef: {
      current: {
        querySelectorAll: () =>
          projectRef.current.folders
            .filter(path => ![...collapsed].some(parent => path.startsWith(`${parent}/`)))
            .map(path => ({ dataset: { treePath: path }, focus: path === destination ? focus : vi.fn() })),
      },
    },
  }) as (event: { preventDefault(): void }) => void;

  submit({ preventDefault() {} });
  frames.forEach(callback => callback());
  expect(projectRef.current.folders).toContain(destination);
  expect(selected).toBe(destination);
  expect([...collapsed]).toEqual(['public']);
  expect(focus).toHaveBeenCalledOnce();
  expect(projectRef.current.activeFile).toBe('src/main.ts');
});
