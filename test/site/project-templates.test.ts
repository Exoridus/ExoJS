// @vitest-environment jsdom
import { runInNewContext } from 'node:vm';

import * as engine from '@codexo/exojs';
import * as jsxRuntime from '@codexo/exojs/jsx-runtime';
import ts from 'typescript';
import { expect, it } from 'vitest';

import { createTemplateProject } from '../../site/src/lib/project-templates';
import { useMockGlyphAtlas } from '../support/mock-glyph-atlas';

useMockGlyphAtlas();

/** Execute the generated starter with the real native JSX runtime and widgets. */
const createCounter = (versionId: string): engine.Container => {
  const project = createTemplateProject('tsx', versionId);
  const file = project.files['src/widgets/Counter.tsx'];
  expect(file.kind).toBe('text');

  if (file.kind !== 'text') {
    throw new Error('The counter must be editable source.');
  }

  const compiled = ts.transpileModule(file.content, {
    fileName: 'Counter.tsx',
    compilerOptions: {
      target: ts.ScriptTarget.ES2022,
      module: ts.ModuleKind.CommonJS,
      jsx: ts.JsxEmit.ReactJSX,
      jsxImportSource: '@codexo/exojs',
    },
  });
  const exports = {} as { Counter(): engine.Container };
  runInNewContext(compiled.outputText, {
    exports,
    require: (specifier: string) => {
      if (specifier === '@codexo/exojs') {
        return engine;
      }

      if (specifier === '@codexo/exojs/jsx-runtime') {
        return jsxRuntime;
      }

      throw new Error(`Unexpected starter dependency: ${specifier}.`);
    },
  });

  return exports.Counter();
};

const descendants = (node: engine.RenderNode): engine.RenderNode[] => [
  node,
  ...(node instanceof engine.Container ? node.children.flatMap(descendants) : []),
];

const hasSameNodes = (counter: engine.Container, nodes: engine.RenderNode[]): boolean => {
  const current = descendants(counter);

  return current.length === nodes.length && current.every((node, index) => node === nodes[index]);
};

it('the Current starter updates existing text and visibility through native controls', () => {
  const counter = createCounter('current');

  try {
    const nodes = descendants(counter);
    const label = nodes.find((node): node is engine.Label => node instanceof engine.Label && node.text === 'Count: 0')!;
    const buttons = nodes.filter((node): node is engine.Button => node instanceof engine.Button);
    const increment = buttons.find(button => button.label === 'Add one')!;
    const reset = buttons.find(button => button.label === 'Reset');
    expect(reset).toBeDefined();
    expect(reset!.visible).toBe(false);

    increment.onClick.dispatch(increment);
    expect(label.text).toBe('Count: 1');
    expect(reset!.visible).toBe(true);
    expect(hasSameNodes(counter, nodes)).toBe(true);

    reset!.onClick.dispatch(reset!);
    expect(label.text).toBe('Count: 0');
    expect(reset!.visible).toBe(false);
    expect(hasSameNodes(counter, nodes)).toBe(true);
  } finally {
    counter.destroy();
  }
});

it('historical native JSX keeps the manual counter without observable-only controls', () => {
  const counter = createCounter('0.20.0');

  try {
    const nodes = descendants(counter);
    const label = nodes.find((node): node is engine.Label => node instanceof engine.Label && node.text === 'Count: 0')!;
    const buttons = nodes.filter((node): node is engine.Button => node instanceof engine.Button);
    expect(buttons).toHaveLength(1);
    expect(buttons[0].label).toBe('Add one');

    buttons[0].onClick.dispatch(buttons[0]);
    expect(label.text).toBe('Count: 1');
    expect(hasSameNodes(counter, nodes)).toBe(true);
  } finally {
    counter.destroy();
  }
});
