// @vitest-environment node
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';

import ts from 'typescript';
import { expect, it, vi } from 'vitest';

const extract = (path: string, name: string): string => {
  const file = ts.createSourceFile(path, readFileSync(path, 'utf8'), ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  let expression: ts.Expression | undefined;

  const visit = (node: ts.Node): void => {
    if (ts.isVariableDeclaration(node) && node.name.getText(file) === name && node.initializer) {
      expression = ts.isCallExpression(node.initializer) ? node.initializer.arguments[0] : node.initializer;
    }

    ts.forEachChild(node, visit);
  };

  visit(file);
  expect(expression, `${path} must define ${name}`).toBeDefined();

  return ts.transpileModule(`(${expression!.getText(file)})`, { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText;
};

const routeCode = extract('site/src/components/Playground.tsx', 'readRoute');
const synchronizeCode = extract('site/src/components/ExampleBrowser.tsx', 'synchronize');

it.each(['unknown-version', '0.19.0'])('preserves an unavailable historical destination without acquiring or rewriting it: %s', version => {
  const writeUrlState = vi.fn();
  const loadExamples = vi.fn();
  const readRoute = runInNewContext(routeCode, {
    URL,
    window: { location: { href: `https://example.test/en/playground/#/${version}/getting-started/hello-world` } },
    readUrlState: () => ({ version, example: 'getting-started/hello-world' }),
    isDeployedRuntime: (value: string) => value === 'current',
    writeUrlState,
    loadExamples,
  }) as () => { kind: string; version: string };
  expect(readRoute()).toEqual({ kind: 'example', version });
  expect(writeUrlState).not.toHaveBeenCalled();
  expect(loadExamples).not.toHaveBeenCalled();
});

it('resumes browser-owned projects without granting execution consent from their URL', () => {
  const readRoute = runInNewContext(routeCode, {
    URL,
    window: { location: { href: 'https://example.test/en/playground/?project=saved-project&run=true' } },
    readUrlState: () => ({ version: 'current' }),
    isDeployedRuntime: () => true,
  }) as () => object;
  expect(readRoute()).toEqual({ kind: 'project', projectId: 'saved-project', version: 'current', run: false });
});

it('uses the latest example URL when a catalog notification arrives and never canonicalizes a stale selection', () => {
  let requested = 'getting-started/hello-world';
  const examples = new Map([
    [requested, { path: `${requested}.js` }],
    ['scene-graph/nested-transforms', { path: 'scene-graph/nested-transforms.js' }],
  ]);
  const setActiveExample = vi.fn();
  const setSelectionError = vi.fn();
  const writeUrlState = vi.fn();
  const synchronize = runInNewContext(synchronizeCode, {
    projectId: undefined,
    readUrlState: () => ({ version: 'current', example: requested }),
    getNestedExamples: () => new Map(),
    hasExamplesFor: () => true,
    getLoadErrorFor: () => null,
    getExampleByPath: (_version: string, path: string) => examples.get(path),
    setExamples: vi.fn(),
    setLoaded: vi.fn(),
    setLoadError: vi.fn(),
    setActiveExample,
    setSelectionError,
    writeUrlState,
  }) as () => void;
  synchronize();
  requested = 'scene-graph/nested-transforms';
  synchronize();
  expect(setActiveExample).toHaveBeenLastCalledWith(examples.get(requested));
  expect(setSelectionError).toHaveBeenLastCalledWith(null);
  requested = 'unknown/example';
  synchronize();
  expect(setActiveExample).toHaveBeenLastCalledWith(null);
  expect(setSelectionError).toHaveBeenLastCalledWith(expect.stringContaining('not included in this deployment'));
  expect(writeUrlState).not.toHaveBeenCalled();
});
