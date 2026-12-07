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
const components = new Map<string, ts.Expression>();

const visit = (node: ts.Node): void => {
  if (
    ts.isVariableDeclaration(node) &&
    node.initializer &&
    ['ProjectWorkspace', 'WorkspaceAcquisition'].includes(node.name.getText(source))
  ) {
    components.set(node.name.getText(source), node.initializer);
  }

  ts.forEachChild(node, visit);
};

visit(source);
// Mount the actual component boundaries and React effects, replacing only I/O and the
// editor child so no Monaco or renderer is needed to reproduce catalog churn.
const expressions = ['ProjectWorkspace', 'WorkspaceAcquisition']
  .map(name => {
    const component = components.get(name);

    if (!component) {
      throw new Error(`Missing acquisition component: ${name}`);
    }

    return `const ${name} = ${ts.createPrinter().printNode(ts.EmitHint.Expression, component, source)};`;
  })
  .join('\n');
const code = ts.transpileModule(expressions, {
  fileName: 'ProjectWorkspace.tsx',
  compilerOptions: { target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.React, jsxFactory: 'createElement' },
}).outputText;

interface AcquisitionProps {
  activeExample: Example | null;
  selectedVersionId: string;
  projectId?: string;
}

const ownedSession = (project: PlaygroundProject) => {
  const snapshot = { project, status: 'saved' as const, error: null };

  return { getSnapshot: () => snapshot, dispose: vi.fn() };
};

const pending = () => {
  let accept!: (session: ReturnType<typeof ownedSession> | null) => void;
  let reject!: (error: Error) => void;
  const promise = new Promise<ReturnType<typeof ownedSession> | null>((resolve, fail) => {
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
  const requests: Array<ReturnType<typeof pending> & { signal: AbortSignal }> = [];

  const acquire = (signal: AbortSignal) => {
    const request = { ...pending(), signal };
    requests.push(request);

    return request.promise;
  };

  const loadExampleProjectSession = vi.fn((_example: Example, _versionId: string, signal: AbortSignal) => acquire(signal));
  const acquireStoredProjectSession = vi.fn((_id: string, signal: AbortSignal) => acquire(signal));
  const ProjectWorkspace = runInNewContext(`${code}\nProjectWorkspace`, {
    ...react,
    createElement,
    Error,
    AbortController,
    loadExampleProjectSession,
    acquireStoredProjectSession,
    styles: {},
    css: (_styles: unknown, name: string) => name,
    Editor: () => createElement('div', { 'data-empty-editor': true }),
    LoadedWorkspace: ({ initial, session }: { initial: PlaygroundProject; session: ReturnType<typeof ownedSession> }) =>
      createElement(
        'div',
        {
          'data-loaded-project': initial.id,
          'data-loaded-revision': initial.revision,
          'data-session-revision': session.getSnapshot().project.revision,
        },
        initial.name,
      ),
  }) as (props: AcquisitionProps) => unknown;
  const host = document.createElement('div');
  const root = createRoot(host);
  let mounted = true;

  const unmount = async (): Promise<void> => {
    if (mounted) {
      mounted = false;
      await act(async () => root.unmount());
    }
  };

  cleanups.push(unmount);

  return {
    host,
    requests,
    loadExampleProjectSession,
    acquireStoredProjectSession,
    unmount,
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

  expect(state.loadExampleProjectSession).toHaveBeenCalledTimes(1);
  await act(async () => state.requests[0].reject(new Error(`Source ${failure}`)));
  expect(state.host.querySelector('[role="alert"]')?.textContent).toBe(`Source ${failure}`);
  metadata = { ...metadata, description: 'Refreshed descriptive metadata' };
  await render();
  expect(state.loadExampleProjectSession).toHaveBeenCalledTimes(1);
  expect(state.host.querySelector('[role="alert"]')?.textContent).toBe(`Source ${failure}`);
  const retry = [...state.host.querySelectorAll('button')].find(button => button.textContent === 'Retry');
  expect(retry).toBeDefined();
  await act(async () => retry!.click());
  expect(state.loadExampleProjectSession).toHaveBeenCalledTimes(2);
  expect(state.loadExampleProjectSession).toHaveBeenLastCalledWith(metadata, 'current', state.requests[1].signal);
  await act(async () => state.requests[1].accept(ownedSession(project('recovered'))));
  expect(state.host.querySelector('[data-loaded-project]')?.getAttribute('data-loaded-project')).toBe('recovered');
  metadata = { ...metadata, title: 'Later catalog title' };
  await render();
  expect(state.loadExampleProjectSession).toHaveBeenCalledTimes(2);
  expect(state.host.querySelector('[data-loaded-project]')?.getAttribute('data-loaded-project')).toBe('recovered');
});

it('reloads real source and version selections while ignoring stale success and failure completions', async () => {
  const state = mount();
  const first = example();
  const second = example('sample/second.js');
  await state.render({ activeExample: first, selectedVersionId: 'current' });
  await state.render({ activeExample: second, selectedVersionId: 'current' });
  await state.render({ activeExample: { ...second }, selectedVersionId: '0.19.0' });
  expect(state.loadExampleProjectSession.mock.calls.map(([metadata, version]) => [metadata.path, version])).toEqual([
    [first.path, 'current'],
    [second.path, 'current'],
    [second.path, '0.19.0'],
  ]);
  await act(async () => state.requests[0].accept(ownedSession(project('stale-first'))));
  await act(async () => state.requests[1].reject(new Error('Stale current-version failure')));
  expect(state.host.querySelector('[data-loaded-project], [role="alert"]')).toBeNull();
  expect(state.host.textContent).toContain('Opening your workspace');
  await act(async () => state.requests[2].accept(ownedSession(project('selected-release'))));
  expect(state.host.querySelector('[data-loaded-project]')?.getAttribute('data-loaded-project')).toBe('selected-release');
  const javascript = { ...second, language: 'javascript' };
  await state.render({ activeExample: javascript, selectedVersionId: '0.19.0' });
  expect(state.loadExampleProjectSession).toHaveBeenCalledTimes(4);
  expect(state.loadExampleProjectSession).toHaveBeenLastCalledWith(javascript, '0.19.0', state.requests[3].signal);
  await act(async () => state.requests[3].accept(ownedSession(project('selected-javascript'))));
  expect(state.host.querySelector('[data-loaded-project]')?.getAttribute('data-loaded-project')).toBe('selected-javascript');
});

it('keeps a saved project acquisition keyed to its id and reloads only when that id changes', async () => {
  const state = mount();
  await state.render({ projectId: 'local-one', activeExample: example(), selectedVersionId: 'current' });
  await state.render({ projectId: 'local-one', activeExample: example('unrelated.js'), selectedVersionId: '0.19.0' });
  expect(state.acquireStoredProjectSession).toHaveBeenCalledTimes(1);
  expect(state.loadExampleProjectSession).not.toHaveBeenCalled();
  await act(async () => state.requests[0].accept(ownedSession(project('local-one'))));
  expect(state.host.querySelector('[data-loaded-project]')?.getAttribute('data-loaded-project')).toBe('local-one');
  await state.render({ projectId: 'local-two', activeExample: null, selectedVersionId: 'current' });
  expect(state.acquireStoredProjectSession.mock.calls.map(([id]) => id)).toEqual(['local-one', 'local-two']);
  await act(async () => state.requests[1].accept(ownedSession(project('local-two'))));
  expect(state.host.querySelector('[data-loaded-project]')?.getAttribute('data-loaded-project')).toBe('local-two');
});

it('waits for a fresh acquisition when Back returns to an example while another is loading', async () => {
  const state = mount();
  const first = example();
  const second = example('sample/second.js');
  const previous = { ...project('first'), name: 'Earlier working copy', revision: 1 };
  const previousSession = ownedSession(previous);
  await state.render({ activeExample: first, selectedVersionId: 'current' });
  await act(async () => state.requests[0].accept(previousSession));
  expect(state.host.querySelector('[data-loaded-project]')?.getAttribute('data-loaded-revision')).toBe('1');

  await state.render({ activeExample: second, selectedVersionId: 'current' });
  expect(state.host.querySelector('[data-loaded-project]')).toBeNull();
  expect(previousSession.dispose).toHaveBeenCalledTimes(1);
  expect(state.requests[0].signal.aborted).toBe(true);
  await state.render({ activeExample: first, selectedVersionId: 'current' });
  expect(state.loadExampleProjectSession.mock.calls.map(([metadata]) => metadata.path)).toEqual([first.path, second.path, first.path]);
  expect(state.host.querySelector('[data-loaded-project]')).toBeNull();
  expect(state.host.textContent).toContain('Opening your workspace');
  expect(state.requests[1].signal.aborted).toBe(true);

  const latest = { ...previous, name: 'Latest saved working copy', revision: 2 };
  const latestSession = ownedSession(latest);
  await act(async () => state.requests[2].accept(latestSession));
  expect(state.host.querySelector('[data-loaded-project]')?.getAttribute('data-loaded-project')).toBe('first');
  expect(state.host.querySelector('[data-loaded-project]')?.getAttribute('data-loaded-revision')).toBe('2');
  expect(state.host.querySelector('[data-loaded-project]')?.getAttribute('data-session-revision')).toBe('2');
  expect(state.host.textContent).toBe('Latest saved working copy');

  const lateSession = ownedSession(project('late-second'));
  await act(async () => state.requests[1].accept(lateSession));
  expect(state.host.querySelector('[data-loaded-project]')?.getAttribute('data-loaded-project')).toBe('first');
  expect(state.host.querySelector('[data-loaded-project]')?.getAttribute('data-loaded-revision')).toBe('2');
  expect(state.host.textContent).toBe('Latest saved working copy');
  expect(lateSession.dispose).toHaveBeenCalledTimes(1);
  expect(latestSession.dispose).not.toHaveBeenCalled();

  await state.unmount();
  expect(previousSession.dispose).toHaveBeenCalledTimes(1);
  expect(lateSession.dispose).toHaveBeenCalledTimes(1);
  expect(latestSession.dispose).toHaveBeenCalledTimes(1);
});

it('retains the acquired session through metadata churn and releases it once on unmount', async () => {
  const state = mount();
  const first = example();
  await state.render({ activeExample: first, selectedVersionId: 'current' });
  await state.render({ activeExample: { ...first, title: 'Pending catalog refresh' }, selectedVersionId: 'current' });
  expect(state.requests[0].signal.aborted).toBe(false);

  const session = ownedSession({ ...project('retained'), revision: 7 });
  await act(async () => state.requests[0].accept(session));
  await state.render({ activeExample: { ...first, description: 'Loaded catalog refresh' }, selectedVersionId: 'current' });
  expect(state.loadExampleProjectSession).toHaveBeenCalledTimes(1);
  expect(state.host.querySelector('[data-loaded-project]')?.getAttribute('data-session-revision')).toBe('7');
  expect(state.requests[0].signal.aborted).toBe(false);
  expect(session.dispose).not.toHaveBeenCalled();

  await state.unmount();
  expect(state.requests[0].signal.aborted).toBe(true);
  expect(session.dispose).toHaveBeenCalledTimes(1);
});

it.each(['example', 'project'])('aborts an unmounted %s acquisition and releases its late session once', async kind => {
  const state = mount();
  await state.render({
    activeExample: example(),
    selectedVersionId: 'current',
    ...(kind === 'project' ? { projectId: 'local-one' } : {}),
  });
  expect(state.requests[0].signal.aborted).toBe(false);
  await state.unmount();
  expect(state.requests[0].signal.aborted).toBe(true);

  const lateSession = ownedSession(project('late-project'));
  await act(async () => state.requests[0].accept(lateSession));
  expect(lateSession.dispose).toHaveBeenCalledTimes(1);
  expect(state.host.querySelector('[data-loaded-project]')).toBeNull();
});

it('reports a missing stored project when acquisition returns no session', async () => {
  const state = mount();
  await state.render({ projectId: 'missing', activeExample: null, selectedVersionId: 'current' });
  await act(async () => state.requests[0].accept(null));
  expect(state.host.querySelector('[role="alert"]')?.textContent).toContain('could not be found');
  expect(state.host.querySelector('[data-loaded-project]')).toBeNull();
  await state.unmount();
  expect(state.requests[0].signal.aborted).toBe(true);
});
