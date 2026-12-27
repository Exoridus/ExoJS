// @vitest-environment node
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

import type { PlaygroundProject, ProjectSummary } from '../../site/src/lib/project-types';
import type { Example } from '../../site/src/lib/types';

const SOURCE = "import { startExample } from '@examples/runtime';\nstartExample();\n";
const RUNTIME = 'export const startExample = (): void => undefined;\n';
const example: Example = {
  slug: 'tide',
  path: 'spatial/tide.js',
  title: 'Tide',
  description: '',
  section: 'spatial',
  backend: 'core',
  language: 'typescript',
};
const COPY_ID = `example-${'a'.repeat(64)}`;

const catalog: Example[] = [];
let catalogLoaded = true;
const requests: string[] = [];
/** What the deployment serves below its examples and public directories. */
const shipped = new Map<string, string>();
const stored = new Map<string, PlaygroundProject>();
const load = vi.fn(async (id: string) => structuredClone(stored.get(id) ?? null));

const importLibrary = async () => {
  vi.resetModules();
  vi.doMock('../../site/src/lib/example-store', () => ({
    hasExamplesFor: () => catalogLoaded,
    loadExamples: vi.fn(),
    getExampleByPath: (_version: string, path: string) => catalog.find(entry => entry.path === path) ?? null,
  }));
  vi.doMock('../../site/src/lib/project-store', () => ({
    playgroundProjects: {
      list: async () => ({
        projects: [...stored.values()].map(({ id, name, updatedAt, engine }): ProjectSummary => ({ id, name, updatedAt, engine })),
        issues: [],
      }),
      load,
    },
  }));

  const { configureUrls } = await import('../../site/src/lib/url-builder');
  configureUrls({ baseUrl: 'https://example.test/' });
  const { listSavedWork } = await import('../../site/src/lib/project-library');
  const { createProject, projectDigest } = await import('../../site/src/lib/project-files');

  return { listSavedWork, createProject, projectDigest };
};

let library: Awaited<ReturnType<typeof importLibrary>>;

const copyOfExample = (sourceSha = 'this-build'): PlaygroundProject => ({
  ...library.createProject({
    name: example.title,
    engine: { versionId: 'current', packageVersion: '0.22.0', sourceSha },
    entryPath: 'spatial/tide.ts',
    files: {
      'spatial/tide.ts': { kind: 'text', content: SOURCE, ownership: 'editable' },
      'shared/runtime.ts': { kind: 'text', content: RUNTIME, ownership: 'editable' },
    },
    origin: { examplePath: example.path },
  }),
  id: COPY_ID,
  revision: 1,
});

const withDigest = async (project: PlaygroundProject): Promise<PlaygroundProject> => ({
  ...project,
  origin: { ...project.origin!, digest: await library.projectDigest(project) },
});

const edit = (project: PlaygroundProject, content: string): PlaygroundProject => ({
  ...project,
  updatedAt: project.updatedAt + 1,
  files: { ...project.files, 'spatial/tide.ts': { kind: 'text', content, ownership: 'editable' } },
});

const listed = async (): Promise<string[]> => (await library.listSavedWork()).projects.map(project => project.name);

beforeEach(async () => {
  catalog.push(example);
  shipped.set('examples/spatial/tide.ts', SOURCE);
  shipped.set('examples/shared/runtime.ts', RUNTIME);

  // The same address again and again, answered late: what many stored copies ask for at once.
  vi.stubGlobal('fetch', (url: string, { signal }: RequestInit = {}) => {
    const path = new URL(url).pathname.slice(1);
    requests.push(path);

    return new Promise<Response>((resolve, reject) => {
      signal?.addEventListener('abort', () => reject(signal.reason as Error));
      const source = shipped.get(path);
      setTimeout(() => resolve(new Response(source, { status: source === undefined ? 404 : 200 })), 5);
    });
  });
  library = await importLibrary();
});

afterEach(() => {
  vi.unstubAllGlobals();
  catalog.length = 0;
  catalogLoaded = true;
  requests.length = 0;
  shipped.clear();
  stored.clear();
  load.mockClear();
  vi.doUnmock('../../site/src/lib/example-store');
  vi.doUnmock('../../site/src/lib/project-store');
});

it('leaves out an example whose content is the shipped one, whatever its editor state', async () => {
  const copy = await withDigest(copyOfExample());
  stored.set(copy.id, {
    ...copy,
    revision: 7,
    activeFile: 'shared/runtime.ts',
    openFiles: ['spatial/tide.ts', 'shared/runtime.ts'],
    viewStates: { 'spatial/tide.ts': { cursor: 12 } },
    preferences: { layout: 'stacked', splitPercent: 60, autoRun: false },
  });
  expect(await listed()).toEqual([]);
});

it.each<[string, (project: PlaygroundProject) => PlaygroundProject]>([
  ['an edited file', project => edit(project, 'changed();\n')],
  ['a new name', project => ({ ...project, name: 'My tide' })],
  ['an added file', project => ({ ...project, files: { ...project.files, 'spatial/own.ts': { kind: 'text', content: '' } } })],
  ['an added empty folder', project => ({ ...project, folders: ['notes'] })],
  ['another entry', project => ({ ...project, entryPath: 'shared/runtime.ts' })],
  [
    'an added picture',
    project => ({ ...project, files: { ...project.files, 'public/ship.png': { kind: 'asset', blob: new Blob(['ship']) } } }),
  ],
])('lists an example with %s', async (_change, change) => {
  const project = change(await withDigest(copyOfExample()));
  stored.set(project.id, project);
  expect(await listed()).toEqual([project.name]);
});

it('drops an example again when its edits are taken back', async () => {
  const copy = await withDigest(copyOfExample());
  const edited = edit(copy, 'changed();\n');
  stored.set(copy.id, edited);
  expect(await listed()).toEqual(['Tide']);
  stored.set(copy.id, edit(edited, SOURCE));
  expect(await listed()).toEqual([]);
});

it('lists every created, imported or duplicated project, even one that equals an example', async () => {
  const duplicate = { ...(await withDigest(copyOfExample())), id: crypto.randomUUID() };
  stored.set(duplicate.id, duplicate);
  expect(await listed()).toEqual(['Tide']);
  expect(load).not.toHaveBeenCalled();
});

it('recognizes the untouched copies that earlier builds saved on opening', async () => {
  stored.set(COPY_ID, { ...copyOfExample('earlier-build'), revision: 4, viewStates: { 'spatial/tide.ts': { cursor: 3 } } });
  expect(await listed()).toEqual([]);
  stored.set(COPY_ID, edit(copyOfExample('earlier-build'), 'my work();\n'));
  expect(await listed()).toEqual(['Tide']);
});

it('keeps an earlier copy within reach when nothing proves it untouched', async () => {
  stored.set(COPY_ID, copyOfExample('earlier-build'));
  shipped.delete('examples/shared/runtime.ts');
  expect(await listed()).toEqual(['Tide']);
  library = await importLibrary();
  stored.set(COPY_ID, { ...copyOfExample('earlier-build'), origin: { examplePath: 'removed/example.js' } });
  expect(await listed()).toEqual(['Tide']);
});

it('compares each stored revision once', async () => {
  stored.set(COPY_ID, await withDigest(copyOfExample()));
  await listed();
  await listed();
  expect(load).toHaveBeenCalledTimes(1);
});

it('tells a replaced asset from the shipped one of the same size', async () => {
  const withPicture = (content: string): PlaygroundProject => {
    const copy = copyOfExample();

    return { ...copy, files: { ...copy.files, 'public/ship.png': { kind: 'asset', blob: new Blob([content]) } } };
  };

  const original = await withDigest(withPicture('ship'));
  stored.set(COPY_ID, original);
  expect(await listed()).toEqual([]);
  stored.set(COPY_ID, { ...withPicture('phis'), updatedAt: original.updatedAt + 1, origin: original.origin! });
  expect(await listed()).toEqual(['Tide']);
});

it('judges a long history of earlier copies at once and asks for each shipped file only once', async () => {
  for (let index = 0; index < 30; index++) {
    const entry = { ...example, slug: `scene-${index}`, path: `spatial/scene-${index}.js`, title: `Scene ${index}` };
    const entryPath = `spatial/scene-${index}.ts`;
    const source = `${SOURCE}// ${index}\n`;
    const copy = copyOfExample('earlier-build');
    catalog.push(entry);
    shipped.set(`examples/${entryPath}`, source);
    stored.set(`example-${index}`, {
      ...copy,
      id: `example-${index}`,
      name: entry.title,
      entryPath,
      files: {
        [entryPath]: { kind: 'text', content: index === 7 ? 'mine();' : source },
        'shared/runtime.ts': copy.files['shared/runtime.ts']!,
      },
      origin: { examplePath: entry.path },
    });
  }

  expect(await listed()).toEqual(['Scene 7']);
  expect(requests.filter(path => path === 'examples/shared/runtime.ts')).toHaveLength(1);
});

it('judges again once the examples to compare with are there', async () => {
  stored.set(COPY_ID, copyOfExample('earlier-build'));
  catalogLoaded = false;
  expect(await listed()).toEqual(['Tide']);
  catalogLoaded = true;
  expect(await listed()).toEqual([]);
});
