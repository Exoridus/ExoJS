// @vitest-environment node
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';

import ts from 'typescript';
import { afterEach, expect, it, vi } from 'vitest';

import { prepareProjectExecution, projectAssetSpecifier, projectModuleSpecifier } from '../../site/src/lib/playground-compiler';
import { stagePreviewProject } from '../../site/src/lib/preview-modules';

const headScript = /<script>([\s\S]*?)<\/script>/.exec(readFileSync('site/public/preview.html', 'utf8'))![1]!;

afterEach(() => vi.restoreAllMocks());

const previewProject = async (snapshot: string | null, asset = new Blob(['image'], { type: 'image/png' }), version = 'current') => {
  const blobs = new Map<string, Blob>();
  const events = new Map<string, () => void>();
  const dataset: Record<string, string> = {};
  const storage = { getItem: vi.fn(() => snapshot), removeItem: vi.fn() };
  let imports: Record<string, string> = {};
  let id = 0;

  class PreviewURL extends URL {
    static override createObjectURL(blob: Blob): string {
      const url = `blob:preview-${++id}`;
      blobs.set(url, blob);

      return url;
    }

    static override revokeObjectURL(url: string): void {
      blobs.delete(url);
    }
  }

  const window = {
    location: new URL(`https://example.test/ExoJS/preview.html?project-key=run&no-cache=1&v=${version}`),
    sessionStorage: storage,
    addEventListener: (name: string, listener: () => void) => events.set(name, listener),
    __EXO_PROJECT_PREVIEW_READY__: undefined as Promise<void> | undefined,
  };
  const fetch = vi.fn(async () => new Response(asset));
  runInNewContext(headScript, {
    URLSearchParams,
    URL: PreviewURL,
    Blob,
    fetch,
    window,
    document: {
      documentElement: { dataset },
      createElement: () => ({}),
      currentScript: { after: (script: { textContent: string }) => (imports = JSON.parse(script.textContent).imports) },
    },
  });
  await window.__EXO_PROJECT_PREVIEW_READY__;

  return { imports, blobs, dataset, events, storage, fetch };
};

it('stages immutable source metadata and releases asset transfer URLs exactly once', () => {
  const create = vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:staged');
  const revoke = vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => undefined);
  const modules = { 'main.ts': 'export const value = 1;' };
  const asset = new Blob(['image']);
  const stage = stagePreviewProject({ entryPath: 'main.ts', modules, assets: { 'image.png': asset } });
  modules['main.ts'] = 'export const value = 2;';
  expect(JSON.parse(stage.snapshot)).toEqual({
    version: 1,
    entryPath: 'main.ts',
    modules: { 'main.ts': 'export const value = 1;' },
    assets: { 'image.png': 'blob:staged' },
  });
  expect(create).toHaveBeenCalledExactlyOnceWith(asset);
  stage.release();
  stage.release();
  expect(revoke).toHaveBeenCalledExactlyOnceWith('blob:staged');
});

it('releases earlier transfer URLs if staging a later asset fails', () => {
  vi.spyOn(URL, 'createObjectURL')
    .mockReturnValueOnce('blob:first')
    .mockImplementationOnce(() => {
      throw new Error('unavailable');
    });
  const revoke = vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => undefined);
  expect(() =>
    stagePreviewProject({ entryPath: 'main.ts', modules: { 'main.ts': '' }, assets: { 'a.png': new Blob(), 'b.png': new Blob() } }),
  ).toThrow('unavailable');
  expect(revoke).toHaveBeenCalledWith('blob:first');
});

it('installs a circular module graph and copies assets into the preview realm before readiness', async () => {
  const modules = await prepareProjectExecution(
    'src/main.ts',
    {
      'src/main.ts': 'import "./child"; import image from "./image.png"; const url = new URL("./image.png", import.meta.url);',
      'src/child.ts': 'import "./main"; export const child = 1;',
    },
    { 'src/image.png': new Blob() },
  );
  const preview = await previewProject(
    JSON.stringify({ version: 1, entryPath: modules.entryPath, modules: modules.modules, assets: { 'src/image.png': 'blob:staged' } }),
  );
  expect(preview.dataset.previewModulesError).toBeUndefined();
  expect(preview.fetch).toHaveBeenCalledExactlyOnceWith('blob:staged');
  expect(preview.imports[projectModuleSpecifier('src/main.ts')]).toMatch(/^blob:preview-/);
  expect(preview.imports[projectModuleSpecifier('src/child.ts')]).toMatch(/^blob:preview-/);
  const main = await preview.blobs.get(preview.imports[projectModuleSpecifier('src/main.ts')]!)!.text();
  expect(main).toContain(projectModuleSpecifier('src/child.ts'));
  expect(main).toContain('import.meta.playgroundAssets = {"src/image.png":"blob:preview-1"}');
  const assetModule = await preview.blobs.get(preview.imports[projectAssetSpecifier('src/image.png')]!)!.text();
  expect(assetModule).toBe('export default "blob:preview-1";');
  expect(preview.storage.removeItem).toHaveBeenCalledExactlyOnceWith('run');
  preview.events.get('pagehide')!();
  expect(preview.blobs.size).toBe(0);
});

it('uses deployment JSX imports and preserves example resource locations', async () => {
  const preview = await previewProject(
    JSON.stringify({
      version: 1,
      entryPath: 'shared/runtime.ts',
      modules: { 'shared/runtime.ts': 'export {};' },
      assets: {},
      sourceBaseUrl: '/ExoJS/examples/',
    }),
    undefined,
    'current',
  );
  expect(preview.imports['@codexo/exojs/jsx-runtime']).toBe('./vendor/exojs/esm/jsx/runtime.js?no-cache=1');
  expect(preview.imports['@codexo/exojs/jsx-dev-runtime']).toBe('./vendor/exojs/esm/jsx/devRuntime.js?no-cache=1');
  const source = await preview.blobs.get(preview.imports[projectModuleSpecifier('shared/runtime.ts')]!)!.text();
  expect(source).toContain('import.meta.url = "https://example.test/ExoJS/examples/shared/runtime.js";');
});

it.each([null, '{bad json', '{}'])('fails explicitly when a project run is unavailable or malformed: %s', async snapshot => {
  const preview = await previewProject(snapshot);
  expect(preview.dataset.previewModulesError).toContain('Could not load the project preview');
  expect(preview.blobs.size).toBe(0);
});

it('ignores a retired iframe load when its project assets finish after navigation', async () => {
  const source = ts.createSourceFile(
    'EditorPreview.tsx',
    readFileSync('site/src/components/EditorPreview.tsx', 'utf8'),
    ts.ScriptTarget.Latest,
    true,
    ts.ScriptKind.TSX,
  );
  let declaration: ts.VariableDeclaration | undefined;

  const visit = (node: ts.Node): void => {
    if (ts.isVariableDeclaration(node) && node.name.getText(source) === 'onLoadIframe') {
      declaration = node;
    }

    ts.forEachChild(node, visit);
  };

  visit(source);
  const statement = ts.factory.createVariableStatement(
    undefined,
    ts.factory.createVariableDeclarationList([declaration!], ts.NodeFlags.Const),
  );
  const code = ts.transpileModule(ts.createPrinter().printNode(ts.EmitHint.Unspecified, statement, source), {
    compilerOptions: { target: ts.ScriptTarget.ES2022 },
  }).outputText;
  let finish!: () => void;
  const readiness = new Promise<void>(resolve => {
    finish = resolve;
  });
  const releaseProject = vi.fn();
  const requestRef = { current: { id: 1, releaseProject } };
  const onLoadIframe = runInNewContext(`${code}\nonLoadIframe`, {
    URL,
    requestRef,
    sourceRef: { current: 'export {};' },
  }) as (event: { currentTarget: unknown }) => Promise<void>;
  const iframe = {
    contentWindow: {
      location: new URL('https://example.test/preview.html?no-cache=1'),
      __EXO_PROJECT_PREVIEW_READY__: readiness,
    },
    contentDocument: { body: {} },
  };
  const loading = onLoadIframe({ currentTarget: iframe });
  iframe.contentDocument = { body: {} };
  iframe.contentWindow.location = new URL('https://example.test/preview.html?no-cache=2');
  requestRef.current = { id: 2, releaseProject };
  finish();
  await loading;
  expect(releaseProject).not.toHaveBeenCalled();
});

it('rejects historical runtime injection without consuming stored source or loading assets', async () => {
  const preview = await previewProject('{"version":1}', undefined, '0.19.0');
  expect(preview.dataset.previewModulesError).toContain('matching release artifact');
  expect(preview.imports).toEqual({});
  expect(preview.fetch).not.toHaveBeenCalled();
  expect(preview.storage.removeItem).not.toHaveBeenCalled();
});
