// @vitest-environment node
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { pathToFileURL } from 'node:url';

import { afterEach, expect, it, vi } from 'vitest';

import { ProjectWorkerContext } from '../../site/src/lib/ProjectWorkerContext';

type ContextOptions = ConstructorParameters<typeof ProjectWorkerContext>[0];
type Client = Awaited<ReturnType<ProjectWorkerContext['getClient']>>;
type Model = ReturnType<ContextOptions['getModels']> extends ReadonlyMap<string, infer Value> ? Value : never;

const requireSite = createRequire(new URL('../../site/package.json', import.meta.url));
const monacoRoot = dirname(requireSite.resolve('monaco-editor/package.json'));
const { TypeScriptWorker } = (await import(pathToFileURL(join(monacoRoot, 'esm/vs/language/typescript/tsWorker.js')).href)) as {
  TypeScriptWorker: new (context: { getMirrorModels(): unknown[] }, data: unknown) => Client;
};
const { URI } = (await import(pathToFileURL(join(monacoRoot, 'esm/vs/base/common/uri.js')).href)) as {
  URI: { parse(value: string): Model['uri'] };
};

const compilerOptions = {
  allowJs: true,
  allowNonTsExtensions: true,
  checkJs: true,
  module: 99,
  moduleResolution: 2,
  target: 99,
  baseUrl: 'file:///',
  strict: true,
  noEmit: false,
};
const contexts: ProjectWorkerContext[] = [];

afterEach(() => {
  for (const context of contexts.splice(0)) {
    context.dispose();
  }

  vi.restoreAllMocks();
});

const fixture = (sources: Record<string, string>, extraLibs: Record<string, { content: string; version: number }> = {}) => {
  const versions = new Map(Object.keys(sources).map(path => [path, 1]));
  const models = new Map(
    Object.keys(sources).map(path => {
      const uri = URI.parse(`file:///projects/workers/current/${path}`);

      return [
        path,
        {
          uri,
          getValue: () => sources[path],
          getVersionId: () => versions.get(path)!,
          getLanguageId: () => (path.endsWith('.js') ? 'javascript' : 'typescript'),
          isDisposed: () => false,
          getPositionAt: (offset: number) => ({ lineNumber: 1, column: offset + 1 }),
        } as Model,
      ] as const;
    }),
  );
  const markers = new Map<string, Map<string, unknown[]>>();
  const getMarkers = (path: string, owner: string): unknown[] => markers.get(models.get(path)!.uri.toString())?.get(owner) ?? [];
  const setModelMarkers = vi.fn((model: Model, owner: string, values: unknown[]) => {
    const uri = model.uri.toString();
    const owners = markers.get(uri) ?? new Map<string, unknown[]>();
    owners.set(owner, values);
    markers.set(uri, owners);
  });
  const disposals: Array<ReturnType<typeof vi.fn>> = [];
  const createWebWorker = vi.fn((options: { createData: unknown }) => {
    let synced: Model[] = [];
    const client = new TypeScriptWorker(
      {
        getMirrorModels: () => synced.map(model => ({ uri: model.uri, version: model.getVersionId(), getValue: () => model.getValue() })),
      },
      options.createData,
    );
    const dispose = vi.fn();
    disposals.push(dispose);

    return {
      dispose,
      withSyncedResources: async (uris: Array<Model['uri']>) => {
        synced = [...models.values()].filter(model => uris.some(uri => uri.toString() === model.uri.toString()));

        return client;
      },
    };
  });
  const api = {
    MarkerSeverity: { Error: 8, Warning: 4, Info: 2, Hint: 1 },
    createWebWorker,
    editor: {
      setModelMarkers,
      getModelMarkers: ({ resource, owner }: { resource: Model['uri']; owner: string }) =>
        markers.get(resource.toString())?.get(owner) ?? [],
    },
  } as unknown as ContextOptions['api'];
  const defaults = {
    typescript: { getCompilerOptions: () => compilerOptions, getExtraLibs: () => extraLibs },
    javascript: { getCompilerOptions: () => ({ ...compilerOptions, strict: false }), getExtraLibs: () => extraLibs },
  };
  const context = new ProjectWorkerContext({ api, defaults, getModels: () => models, onDiagnostics: vi.fn() });
  contexts.push(context);

  return { context, models, sources, versions, getMarkers, setModelMarkers, createWebWorker, disposals, defaults };
};

it('checks the real transferred terrain worker against WebWorker globals and emits its module', async () => {
  const { context, getMarkers, models } = fixture({
    'tilemap/worker-streamed-terrain.worker.ts': readFileSync('examples/tilemap/worker-streamed-terrain.worker.ts', 'utf8'),
    'shared/terrain-noise.ts': readFileSync('examples/shared/terrain-noise.ts', 'utf8'),
    'main.ts': "document.body.textContent = 'Window context';",
  });
  await context.refresh();
  expect(getMarkers('tilemap/worker-streamed-terrain.worker.ts', 'exo-worker-types')).toEqual([]);
  const client = await context.getClient('tilemap/worker-streamed-terrain.worker.ts');
  const output = await client.getEmitOutput(models.get('tilemap/worker-streamed-terrain.worker.ts')!.uri.toString());
  expect(output.outputFiles.some(file => file.text.includes('self.postMessage'))).toBe(true);
});

it('retains invalid Worker diagnostics while keeping Window globals and postMessage overloads unchanged', async () => {
  const { context, getMarkers, models } = fixture({
    'invalid.worker.ts': "const value: number = 'wrong'; document.body; self.notAWorkerApi();",
    'main.ts': "document.body.textContent = 'valid'; self.postMessage({}, '*'); self.postMessage({}, [new ArrayBuffer(4)]);",
  });
  await context.refresh();
  const workerCodes = getMarkers('invalid.worker.ts', 'exo-worker-types').map(value => (value as { code: string }).code);
  expect(workerCodes).toEqual(expect.arrayContaining(['2322', '2584', '2339']));
  const dom = new TypeScriptWorker(
    {
      getMirrorModels: () =>
        [...models.values()].map(model => ({ uri: model.uri, version: model.getVersionId(), getValue: () => model.getValue() })),
    },
    { compilerOptions, extraLibs: {}, inlayHintsOptions: {} },
  );
  const diagnostics = await dom.getSemanticDiagnostics(models.get('main.ts')!.uri.toString());
  expect(diagnostics.map(value => value.code)).toEqual([2769]);
  expect(compilerOptions).not.toHaveProperty('lib');
});

it('uses the JavaScript checking profile without leaking browser globals into a Worker', async () => {
  const { context, getMarkers, createWebWorker } = fixture({
    'plain.worker.js': 'function send(value) { self.postMessage(value, [new ArrayBuffer(8)]); } send(1); document.body;',
  });
  await context.refresh();
  expect(getMarkers('plain.worker.js', 'exo-worker-types').map(value => (value as { code: string }).code)).toEqual(['2584']);
  expect(createWebWorker).toHaveBeenCalledTimes(1);
});

it('uses the selected declaration snapshot and retires its extra worker when versions change', async () => {
  const sources = { 'version.worker.ts': "const selected: 'current' = selectedWorkerVersion;" };
  const old = fixture(sources, { 'file:///selected.d.ts': { content: "declare const selectedWorkerVersion: 'old';", version: 1 } });
  await old.context.refresh();
  expect(old.getMarkers('version.worker.ts', 'exo-worker-types')).toEqual([expect.objectContaining({ code: '2322' })]);
  old.context.dispose();
  expect(old.disposals[0]).toHaveBeenCalledTimes(1);
  const current = fixture(sources, {
    'file:///selected.d.ts': { content: "declare const selectedWorkerVersion: 'current';", version: 1 },
  });
  await current.context.refresh();
  expect(current.getMarkers('version.worker.ts', 'exo-worker-types')).toEqual([]);
});

it('replaces only the Worker model DOM diagnostics and preserves other marker owners', () => {
  const { context, models, setModelMarkers, getMarkers } = fixture({ 'main.ts': '', 'main.worker.ts': '' });
  const erroneousDomMarker = { code: '2769' };
  setModelMarkers(models.get('main.worker.ts')!, 'typescript', [erroneousDomMarker]);
  setModelMarkers(models.get('main.worker.ts')!, 'exo-footguns', [{ code: 'authoring' }]);
  setModelMarkers(models.get('main.ts')!, 'typescript', [erroneousDomMarker]);
  context.reconcileMarkers();
  expect(getMarkers('main.worker.ts', 'typescript')).toEqual([]);
  expect(getMarkers('main.worker.ts', 'exo-footguns')).toEqual([{ code: 'authoring' }]);
  expect(getMarkers('main.ts', 'typescript')).toEqual([erroneousDomMarker]);
});

it('discards a late result after its source changed or the context was disposed', async () => {
  const { context, models, versions, setModelMarkers, getMarkers, disposals } = fixture({ 'stale.worker.ts': 'self.postMessage(1);' });
  const client = await context.getClient('stale.worker.ts');
  let resolve!: (value: Awaited<ReturnType<Client['getSemanticDiagnostics']>>) => void;
  vi.spyOn(client, 'getSemanticDiagnostics').mockReturnValue(
    new Promise(done => {
      resolve = done;
    }),
  );
  const pending = context.refresh();
  await vi.waitFor(() => expect(client.getSemanticDiagnostics).toHaveBeenCalled());
  versions.set('stale.worker.ts', 2);
  resolve([{ category: 1, code: 2322, start: 0, length: 1, messageText: 'Retired response' }]);
  await pending;
  expect(getMarkers('stale.worker.ts', 'exo-worker-types')).toEqual([]);
  expect(setModelMarkers).not.toHaveBeenCalledWith(models.get('stale.worker.ts'), 'exo-worker-types', expect.anything());
  const retired = context.refresh();
  context.dispose();
  await retired;
  expect(disposals[0]).toHaveBeenCalledTimes(1);
  expect(getMarkers('stale.worker.ts', 'exo-worker-types')).toEqual([]);
});

it('starts no extra program for ordinary files and recognizes only dedicated Worker source names', async () => {
  const { context, createWebWorker } = fixture({ 'main.ts': 'document.body;', 'worker.tsx': 'export {};' });
  await context.refresh();
  expect(createWebWorker).not.toHaveBeenCalled();
  expect(ProjectWorkerContext.isWorkerPath('nested/task.worker.ts')).toBe(true);
  expect(ProjectWorkerContext.isWorkerPath('nested/task.worker.js')).toBe(true);
  expect(ProjectWorkerContext.isWorkerPath('nested/task.worklet.ts')).toBe(false);
  expect(ProjectWorkerContext.isWorkerPath('nested/task.worker.tsx')).toBe(false);
});
