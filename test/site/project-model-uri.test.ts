// @vitest-environment node
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';

import ts from 'typescript';
import { expect, it } from 'vitest';

const source = ts.createSourceFile(
  'ProjectCode.tsx',
  readFileSync('site/src/components/ProjectCode.tsx', 'utf8'),
  ts.ScriptTarget.Latest,
  true,
  ts.ScriptKind.TSX,
);
const declaration = source.statements.find(
  node => ts.isVariableStatement(node) && node.declarationList.declarations.some(item => item.name.getText(source) === 'modelUrl'),
)!;
const code = ts.transpileModule(ts.createPrinter().printNode(ts.EmitHint.Unspecified, declaration, source), {
  compilerOptions: { target: ts.ScriptTarget.ES2022 },
}).outputText;
const modelUrl = runInNewContext(`${code}\nmodelUrl`) as (project: string, version: string, path: string) => string;

it('keeps escaped separators and percent signs as literal filenames in project model identities', () => {
  const encoded = modelUrl('project', 'current', 'src/a%2Fb.ts');
  const nested = modelUrl('project', 'current', 'src/a/b.ts');
  expect(encoded).not.toBe(nested);
  expect(decodeURIComponent(new URL(encoded).pathname)).toBe('/projects/project/current/src/a%2Fb.ts');
  expect(decodeURIComponent(new URL(modelUrl('project', 'current', 'src/%2e%2e/main.ts')).pathname)).toBe(
    '/projects/project/current/src/%2e%2e/main.ts',
  );
});

it('preserves Unicode and spaces while separating projects and engine versions', () => {
  const current = modelUrl('project', 'current', 'src/Café scene.tsx');
  expect(decodeURIComponent(new URL(current).pathname)).toBe('/projects/project/current/src/Café scene.tsx');
  expect(current).not.toBe(modelUrl('another-project', 'current', 'src/Café scene.tsx'));
  expect(current).not.toBe(modelUrl('project', '0.19.0', 'src/Café scene.tsx'));
});
