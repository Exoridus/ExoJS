// @vitest-environment jsdom
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { resolve } from 'node:path';
import { runInNewContext } from 'node:vm';

import ts from 'typescript';
import { afterEach, expect, it, vi } from 'vitest';

import { createProject } from '../../site/src/lib/project-files';
import type { PlaygroundProject } from '../../site/src/lib/project-types';
import type { Example } from '../../site/src/lib/types';

const siteRequire = createRequire(resolve('site/package.json'));
const react = siteRequire('react');
const { act, createElement } = react;
const { createRoot } = siteRequire('react-dom/client');
const source = ts.createSourceFile(
  'ProjectWorkspace.tsx',
  readFileSync('site/src/components/ProjectWorkspace.tsx', 'utf8'),
  ts.ScriptTarget.Latest,
  true,
  ts.ScriptKind.TSX,
);
let component: ts.Expression | undefined;

const visit = (node: ts.Node): void => {
  if (ts.isVariableDeclaration(node) && node.name.getText(source) === 'ProjectWorkspace') {
    component = node.initializer;
  }

  ts.forEachChild(node, visit);
};

visit(source);
// Mount the actual component and React effects, replacing only I/O and the
// editor child so no Monaco or renderer is needed to reproduce catalog churn.
const code = ts.transpileModule(`const ProjectWorkspace = ${ts.createPrinter().printNode(ts.EmitHint.Expression, component!, source)}`, {
  fileName: 'ProjectWorkspace.tsx',
  compilerOptions: { target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.React, jsxFactory: 'createElement' },
}).outputText;

interface AcquisitionProps {
  activeExample: Example | null;
  selectedVersionId: string;
  projectId?: string;
}

const pending = () => {
  let accept!: (project: PlaygroundProject | null) => void;
  let reject!: (error: Error) => void;
  const promise = new Promise<PlaygroundProject | null>((resolve, fail) => {
    accept = resolve;
    reject = fail;
  });

  return { promise, accept, reject };
};

const example = (path = 'sample/first.js'): Example => ({
  path,
  slug: path,
  title: 'Example',
  description: 'Catalog description',
  backend: 'core',
  section: 'Tests',
  language: 'typescript',
});

const project = (id: string): PlaygroundProject => ({
  ...createProject({
    name: id,
    engine: { versionId: 'current', packageVersion: '0.20.0', sourceSha: 'acquisition-test' },
    entryPath: 'main.ts',
    files: { 'main.ts': { kind: 'text', content: 'export {};' } },
  }),
  id,
});

const cleanups: Array<() => Promise<void>> = [];

afterEach(async () => {
  for (const cleanup of cleanups.splice(0)) {
    await cleanup();
  }

  vi.unstubAllGlobals();
});

const mount = () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  const requests: Array<ReturnType<typeof pending>> = [];

  const acquire = () => {
    const request = pending();
    requests.push(request);

    return request.promise;
  };

  const loadExampleProject = vi.fn((_example: Example, _versionId: string) => acquire());
  const load = vi.fn((_id: string) => acquire());
  const retained = new Map<string, PlaygroundProject>();
  const ProjectWorkspace = runInNewContext(`${code}\nProjectWorkspace`, {
    ...react,
    createElement,
    Error,
    loadExampleProject,
    getRetainedProject: (id: string) => retained.get(id),
    playgroundProjects: { load },
    styles: {},
    css: (_styles: unknown, name: string) => name,
    Editor: () => createElement('div', { 'data-empty-editor': true }),
    LoadedWorkspace: ({ initial }: { initial: PlaygroundProject }) =>
      createElement('div', { 'data-loaded-project': initial.id }, initial.name),
  }) as (props: AcquisitionProps) => unknown;
  const host = document.createElement('div');
  const root = createRoot(host);
  cleanups.push(async () => act(async () => root.unmount()));

  return {
    host,
    requests,
    loadExampleProject,
    load,
    retained,
    render: async (props: AcquisitionProps) => act(async () => root.render(createElement(ProjectWorkspace, props))),
  };
};

it.each(['404', '500', 'network'])('loads once per attempt across pending and failed catalog object churn (%s)', async failure => {
  const state = mount();
  let metadata = example();
  const render = async () => state.render({ activeExample: metadata, selectedVersionId: 'current' });
  await render();

  for (const title of ['First catalog completion', 'Second catalog completion']) {
    metadata = { ...metadata, title };
    await render();
  }

  expect(state.loadExampleProject).toHaveBeenCalledTimes(1);
  await act(async () => state.requests[0].reject(new Error(`Source ${failure}`)));
  expect(state.host.querySelector('[role="alert"]')?.textContent).toBe(`Source ${failure}`);
  metadata = { ...metadata, description: 'Refreshed descriptive metadata' };
  await render();
  expect(state.loadExampleProject).toHaveBeenCalledTimes(1);
  expect(state.host.querySelector('[role="alert"]')?.textContent).toBe(`Source ${failure}`);
  const retry = [...state.host.querySelectorAll('button')].find(button => button.textContent === 'Retry');
  expect(retry).toBeDefined();
  await act(async () => retry!.click());
  expect(state.loadExampleProject).toHaveBeenCalledTimes(2);
  expect(state.loadExampleProject).toHaveBeenLastCalledWith(metadata, 'current');
  await act(async () => state.requests[1].accept(project('recovered')));
  expect(state.host.querySelector('[data-loaded-project]')?.getAttribute('data-loaded-project')).toBe('recovered');
  metadata = { ...metadata, title: 'Later catalog title' };
  await render();
  expect(state.loadExampleProject).toHaveBeenCalledTimes(2);
  expect(state.host.querySelector('[data-loaded-project]')?.getAttribute('data-loaded-project')).toBe('recovered');
});

it('reloads real source and version selections while ignoring stale success and failure completions', async () => {
  const state = mount();
  const first = example();
  const second = example('sample/second.js');
  await state.render({ activeExample: first, selectedVersionId: 'current' });
  await state.render({ activeExample: second, selectedVersionId: 'current' });
  await state.render({ activeExample: { ...second }, selectedVersionId: '0.19.0' });
  expect(state.loadExampleProject.mock.calls.map(([metadata, version]) => [metadata.path, version])).toEqual([
    [first.path, 'current'],
    [second.path, 'current'],
    [second.path, '0.19.0'],
  ]);
  await act(async () => state.requests[0].accept(project('stale-first')));
  await act(async () => state.requests[1].reject(new Error('Stale current-version failure')));
  expect(state.host.querySelector('[data-loaded-project], [role="alert"]')).toBeNull();
  expect(state.host.textContent).toContain('Opening your workspace');
  await act(async () => state.requests[2].accept(project('selected-release')));
  expect(state.host.querySelector('[data-loaded-project]')?.getAttribute('data-loaded-project')).toBe('selected-release');
  const javascript = { ...second, language: 'javascript' };
  await state.render({ activeExample: javascript, selectedVersionId: '0.19.0' });
  expect(state.loadExampleProject).toHaveBeenCalledTimes(4);
  expect(state.loadExampleProject).toHaveBeenLastCalledWith(javascript, '0.19.0');
  await act(async () => state.requests[3].accept(project('selected-javascript')));
  expect(state.host.querySelector('[data-loaded-project]')?.getAttribute('data-loaded-project')).toBe('selected-javascript');
});

it('keeps a saved project acquisition keyed to its id and reloads only when that id changes', async () => {
  const state = mount();
  await state.render({ projectId: 'local-one', activeExample: example(), selectedVersionId: 'current' });
  await state.render({ projectId: 'local-one', activeExample: example('unrelated.js'), selectedVersionId: '0.19.0' });
  expect(state.load).toHaveBeenCalledTimes(1);
  expect(state.loadExampleProject).not.toHaveBeenCalled();
  await act(async () => state.requests[0].accept(project('local-one')));
  expect(state.host.querySelector('[data-loaded-project]')?.getAttribute('data-loaded-project')).toBe('local-one');
  await state.render({ projectId: 'local-two', activeExample: null, selectedVersionId: 'current' });
  expect(state.load.mock.calls.map(([id]) => id)).toEqual(['local-one', 'local-two']);
  await act(async () => state.requests[1].accept(project('local-two')));
  expect(state.host.querySelector('[data-loaded-project]')?.getAttribute('data-loaded-project')).toBe('local-two');
});
