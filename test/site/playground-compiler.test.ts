// @vitest-environment node
import { runInNewContext } from 'node:vm';

import ts from 'typescript';
import { describe, expect, it, vi } from 'vitest';

import {
  bundleProjectWorker,
  compileProjectSources,
  prepareProjectExecution,
  projectAssetSpecifier,
  projectModuleSpecifier,
  projectWorkerSpecifier,
  resolveProjectImport,
} from '../../site/src/lib/playground-compiler';

describe('Playground project compiler', () => {
  it('emits a TSX project through the native ExoJS runtime and resolves unopened source modules', async () => {
    const sources = [
      { path: 'src/main.tsx', source: 'import { Tree } from "./Tree"; export const tree = <Tree />;' },
      {
        path: 'src/Tree.tsx',
        source:
          'import { Container } from "@codexo/exojs/rendering"; import { size } from "./config.js"; export const Tree = () => <Container width={size} />;',
      },
      { path: 'src/config.ts', source: 'export const size: number = 240;' },
    ];
    const output = await compileProjectSources(
      'src/main.tsx',
      sources,
      {},
      async file =>
        ts.transpileModule(file.source, {
          fileName: file.path,
          compilerOptions: {
            target: ts.ScriptTarget.ESNext,
            module: ts.ModuleKind.ESNext,
            jsx: ts.JsxEmit.ReactJSX,
            jsxImportSource: '@codexo/exojs',
          },
        }).outputText,
    );
    expect(output.modules['src/main.tsx']).toContain('@codexo/exojs/jsx-runtime');
    expect(output.modules['src/main.tsx']).toContain(projectModuleSpecifier('src/Tree.tsx'));
    expect(output.modules['src/Tree.tsx']).toContain(projectModuleSpecifier('src/config.ts'));
    expect(output.modules['src/config.ts']).toContain('size = 240');
    expect(Object.keys(output.modules)).toHaveLength(3);
  });

  it('resolves cyclic imports, exports, directory entries, shared aliases, and literal dynamic imports', async () => {
    const output = await prepareProjectExecution('src/a.ts', {
      'src/a.ts': 'export { b } from "./nested"; export const later = () => import("../shared/runtime");',
      'src/nested/index.tsx': 'import "../a"; export const b = 2;',
      'shared/runtime.ts': 'export * from "@examples/noise";',
      'shared/noise.ts': 'export const noise = 1;',
    });
    expect(output.modules['src/a.ts']).toContain(projectModuleSpecifier('src/nested/index.tsx'));
    expect(output.modules['src/a.ts']).toContain(`import("${projectModuleSpecifier('shared/runtime.ts')}")`);
    expect(output.modules['src/nested/index.tsx']).toContain(projectModuleSpecifier('src/a.ts'));
    expect(output.modules['shared/runtime.ts']).toContain(projectModuleSpecifier('shared/noise.ts'));
  });

  it('rewrites only real module syntax and preserves comments and text', async () => {
    const source = '// import "./missing";\nconst text = "import(\'./missing\')";\nimport "./real";';
    const output = await prepareProjectExecution('main.ts', { 'main.ts': source, 'real.ts': 'export {};' });
    expect(output.modules['main.ts']).toContain('// import "./missing";');
    expect(output.modules['main.ts']).toContain('"import(\'./missing\')"');
    expect(output.modules['main.ts']).toContain(projectModuleSpecifier('real.ts'));
  });

  it('resolves asset imports and literal URLs against source and public folders', async () => {
    const image = new Blob(['image'], { type: 'image/png' });
    const output = await prepareProjectExecution(
      'src/main.ts',
      {
        'src/main.ts':
          'import image from "./image.png?url"; const a = new URL("./image.png", import.meta.url); const b = new URL("/icon.png", import.meta.url);',
      },
      { 'src/image.png': image, 'public/icon.png': image },
    );
    expect(output.modules['src/main.ts']).toContain(projectAssetSpecifier('src/image.png'));
    expect(output.modules['src/main.ts']).toContain('new URL(import.meta.playgroundAssets["src/image.png"])');
    expect(output.modules['src/main.ts']).toContain('new URL(import.meta.playgroundAssets["public/icon.png"])');
    expect(output.assets['src/image.png']).toBe(image);
  });

  it.each(['./missing', '../../outside', './worker.ts?worker'])('rejects unresolved or unsupported import %s', async specifier => {
    await expect(prepareProjectExecution('src/main.ts', { 'src/main.ts': `import "${specifier}";` })).rejects.toThrow('src/main.ts');
  });

  it('reports computed imports instead of silently loading an unrelated network path', async () => {
    await expect(prepareProjectExecution('main.ts', { 'main.ts': 'import("./" + name);' })).rejects.toThrow('literal file path');
  });

  it('preserves external package identities and does not resolve them to project files', () => {
    expect(resolveProjectImport('@codexo/exojs/jsx-runtime', 'main.tsx', new Set())).toBeNull();
  });

  it('does not publish partial output when any compiler request fails', async () => {
    const emit = vi.fn(async (file: { path: string }) => (file.path === 'broken.ts' ? null : 'export {};'));
    await expect(
      compileProjectSources(
        'main.ts',
        [
          { path: 'main.ts', source: '' },
          { path: 'broken.ts', source: '' },
        ],
        {},
        emit,
      ),
    ).rejects.toThrow('broken.ts');
    expect(emit).toHaveBeenCalledTimes(2);
  });

  it('bundles worker source and its edited local imports into a classic worker string', async () => {
    const sources = [
      { path: 'src/main.ts', source: 'import workerSource from "./sample.worker.ts?worker"; export { workerSource };' },
      {
        path: 'src/sample.worker.ts',
        source: 'import { sample } from "../shared/sample"; self.onmessage = event => self.postMessage(sample(event.data));',
      },
      { path: 'shared/sample.ts', source: 'export const sample = (value: number): number => value * 7;' },
    ];
    const emit = (module: ts.ModuleKind) => async (file: { path: string; source: string }) =>
      ts.transpileModule(file.source, {
        fileName: file.path,
        compilerOptions: { module, target: ts.ScriptTarget.ES2022 },
      }).outputText;
    const project = await compileProjectSources(
      'src/main.ts',
      sources,
      {},
      emit(ts.ModuleKind.ESNext),
      undefined,
      emit(ts.ModuleKind.CommonJS),
    );
    expect(project.modules['src/main.ts']).toContain(projectWorkerSpecifier('src/sample.worker.ts'));
    const self = { onmessage: (_event: { data: number }) => {}, postMessage: vi.fn() };
    runInNewContext(project.workers!['src/sample.worker.ts'], { self });
    self.onmessage({ data: 6 });
    expect(self.postMessage).toHaveBeenCalledExactlyOnceWith(42);
  });

  it('supports the worklet query and rejects unresolved worker dependencies explicitly', async () => {
    const sources = [
      { path: 'main.ts', source: 'import source from "./tone.worklet.ts?worklet"; export { source };' },
      { path: 'tone.worklet.ts', source: 'registerProcessor("tone", class {}); export {};' },
    ];
    const output = await compileProjectSources(
      'main.ts',
      sources,
      {},
      async file => file.source,
      undefined,
      async file =>
        ts.transpileModule(file.source, {
          compilerOptions: { module: ts.ModuleKind.CommonJS },
        }).outputText,
    );
    const registerProcessor = vi.fn();
    runInNewContext(output.workers!['tone.worklet.ts'], { registerProcessor });
    expect(registerProcessor).toHaveBeenCalledOnce();
    await expect(bundleProjectWorker('worker.ts', { 'worker.ts': 'import "external-package";' }, async () => '')).rejects.toThrow(
      'external module',
    );
  });

  it('keeps deployed resource URLs only for copied example modules', async () => {
    const modules = { 'shared/runtime.ts': 'const fonts = new URL("../../vendor/fonts/", import.meta.url);' };
    const output = await prepareProjectExecution('shared/runtime.ts', modules, {}, 'https://example.test/examples/');
    expect(output.modules['shared/runtime.ts']).toBe(modules['shared/runtime.ts']);
    await expect(prepareProjectExecution('shared/runtime.ts', modules)).rejects.toThrow('escapes the project');
  });
});
