// @vitest-environment node
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';

import ts from 'typescript';
import { expect, it, vi } from 'vitest';

import { createProject, putProjectFile, validateProject } from '../../site/src/lib/project-files';
import { type PlaygroundProject, PROJECT_LIMITS, type ProjectFile } from '../../site/src/lib/project-types';

const source = ts.createSourceFile(
  'ProjectExplorer.tsx',
  readFileSync('site/src/components/ProjectExplorer.tsx', 'utf8'),
  ts.ScriptTarget.Latest,
  true,
  ts.ScriptKind.TSX,
);
let apply: ts.Expression | undefined;
const fileInputs: ts.Expression[] = [];

const visit = (node: ts.Node): void => {
  if (ts.isVariableDeclaration(node) && node.name.getText(source) === 'apply') {
    apply = node.initializer;
  }

  if (ts.isJsxSelfClosingElement(node) && node.tagName.getText(source) === 'input') {
    const attributes = node.attributes.properties.filter(ts.isJsxAttribute);
    const type = attributes.find(attribute => attribute.name.getText(source) === 'type')?.initializer;
    const change = attributes.find(attribute => attribute.name.getText(source) === 'onChange')?.initializer;

    if (type && ts.isStringLiteral(type) && type.text === 'file' && change && ts.isJsxExpression(change) && change.expression) {
      fileInputs.push(change.expression);
    }
  }

  ts.forEachChild(node, visit);
};

visit(source);

if (!apply || fileInputs.length !== 1) {
  throw new Error('Expected the actual ProjectExplorer apply function and one file-input onChange callback.');
}

const printer = ts.createPrinter();
const code = ts.transpileModule(
  `const apply = ${printer.printNode(ts.EmitHint.Expression, apply, source)};
const importFiles = ${printer.printNode(ts.EmitHint.Expression, fileInputs[0], source)};`,
  { compilerOptions: { target: ts.ScriptTarget.ES2022 } },
).outputText;

const ENTRY_SOURCE = '// 🌱\n';

const project = (files: Record<string, ProjectFile> = {}): PlaygroundProject =>
  createProject({
    name: 'Import boundary fixture',
    engine: { versionId: 'current', packageVersion: '0.20.0', sourceSha: 'import-preflight' },
    entryPath: 'src/main.ts',
    files: { 'src/main.ts': { kind: 'text', content: ENTRY_SOURCE }, ...files },
    folders: ['public/assets'],
  });

const fixture = (initial: PlaygroundProject) => {
  let current = initial;
  let error: string | null = null;
  let finish: (() => void) | undefined;
  const projectRef = { current: initial };
  const onChange = vi.fn((next: PlaygroundProject) => {
    current = next;
    projectRef.current = next;
    finish?.();
  });

  const setError = (message: string | null): void => {
    error = message;

    if (message !== null) {
      finish?.();
    }
  };

  const folders = new Set(initial.folders);

  for (const path of Object.keys(initial.files)) {
    const segments = path.split('/');

    for (let index = 1; index < segments.length; index++) {
      folders.add(segments.slice(0, index).join('/'));
    }
  }

  const importFiles = runInNewContext(`${code}\nimportFiles`, {
    project: initial,
    projectRef,
    folders,
    selection: initial.activeFile,
    onChange,
    setError,
    setAction: vi.fn(),
    putProjectFile,
    validateProject,
    PROJECT_LIMITS,
    TextEncoder,
    Error,
  }) as (event: { currentTarget: { files: File[]; value: string } }) => void;

  return {
    current: () => current,
    error: () => error,
    onChange,
    importFiles: async (files: File[]): Promise<void> => {
      const completed = new Promise<void>(resolve => (finish = resolve));
      const event = { currentTarget: { files, value: 'selected files' } };
      importFiles(event);
      await completed;
      expect(event.currentTarget.value).toBe('');
    },
  };
};

const expectRejectedWithoutChange = (state: ReturnType<typeof fixture>, initial: PlaygroundProject): void => {
  expect(state.error()).toEqual(expect.any(String));
  expect(state.error()).not.toBe('');
  expect(state.onChange).not.toHaveBeenCalled();
  expect(state.current()).toBe(initial);
};

it('rejects an oversized text file before invoking File.text or changing the project', async () => {
  const initial = project();
  const state = fixture(initial);
  const incoming = new File([new Uint8Array(PROJECT_LIMITS.maxFileBytes + 1)], 'oversized.ts');
  const read = vi.spyOn(incoming, 'text');

  await state.importFiles([incoming]);

  expectRejectedWithoutChange(state, initial);
  expect(Object.keys(initial.files)).toEqual(['src/main.ts']);
  expect(read).not.toHaveBeenCalled();
});

it('checks existing plus incoming file count before invoking File.text', async () => {
  const files = Object.fromEntries(
    Array.from({ length: PROJECT_LIMITS.maxFiles - 1 }, (_, index) => [
      `src/existing-${index}.ts`,
      { kind: 'text' as const, content: 'export {};\n' },
    ]),
  );
  const initial = project(files);
  const state = fixture(initial);
  const incoming = new File(['export const added = 1;\n'], 'extra.ts');
  const read = vi.spyOn(incoming, 'text');

  await state.importFiles([incoming]);

  expectRejectedWithoutChange(state, initial);
  expect(Object.keys(initial.files)).toHaveLength(PROJECT_LIMITS.maxFiles);
  expect(read).not.toHaveBeenCalled();
});

it('counts existing UTF-8 source bytes and Blob sizes against the incoming byte budget before File.text', async () => {
  const sourceBytes = new TextEncoder().encode(ENTRY_SOURCE).byteLength;
  const block = new Blob([new Uint8Array(PROJECT_LIMITS.maxFileBytes)]);
  const remainder = PROJECT_LIMITS.maxBytes - sourceBytes - 1 - block.size * 3;
  const initial = project({
    'public/assets/first.bin': { kind: 'asset', blob: block },
    'public/assets/second.bin': { kind: 'asset', blob: block },
    'public/assets/third.bin': { kind: 'asset', blob: block },
    'public/assets/remainder.bin': { kind: 'asset', blob: block.slice(0, remainder) },
  });
  const state = fixture(initial);
  const incoming = new File(['//'], 'extra.ts');
  const read = vi.spyOn(incoming, 'text');

  // The saved project is one byte below the limit. Counting UTF-16 code units
  // instead of UTF-8 bytes would incorrectly allow this two-byte import.
  expect(sourceBytes).toBeGreaterThan(ENTRY_SOURCE.length + 1);
  expect(incoming.size).toBe(2);

  await state.importFiles([incoming]);

  expectRejectedWithoutChange(state, initial);
  expect(Object.keys(initial.files)).toHaveLength(5);
  expect(read).not.toHaveBeenCalled();
});

it('imports a valid small source and binary asset with the original project intact', async () => {
  const initial = project();
  const state = fixture(initial);
  const content = 'export const message = "small source";\n';
  const sourceFile = new File([content], 'helper.ts', { type: 'text/typescript' });
  const bytes = new Uint8Array([0, 1, 254, 255]);
  const assetFile = new File([bytes], 'pixel.bin', { type: 'application/octet-stream' });
  const sourceRead = vi.spyOn(sourceFile, 'text');
  const assetRead = vi.spyOn(assetFile, 'text');

  await state.importFiles([sourceFile, assetFile]);

  expect(state.error()).toBeNull();
  expect(state.onChange).toHaveBeenCalledOnce();
  expect(sourceRead).toHaveBeenCalledOnce();
  expect(assetRead).not.toHaveBeenCalled();
  expect(state.current().files['src/helper.ts']).toEqual({ kind: 'text', content });
  const asset = state.current().files['public/assets/pixel.bin'];
  expect(asset.kind).toBe('asset');

  if (asset.kind === 'asset') {
    expect(asset.blob.type).toBe('application/octet-stream');
    expect(new Uint8Array(await asset.blob.arrayBuffer())).toEqual(bytes);
  }

  expect(state.current().files['src/main.ts']).toEqual(initial.files['src/main.ts']);
  expect(Object.keys(initial.files)).toEqual(['src/main.ts']);
  expect(state.current().entryPath).toBe(initial.entryPath);
});
