// @vitest-environment jsdom
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';

import ts from 'typescript';
import { expect, it, vi } from 'vitest';

import { isGlobalSearchShortcut } from '../../site/src/lib/search-shortcuts';

const keyFrom = (target: Element, init: KeyboardEventInit, prevented = false): KeyboardEvent => {
  const event = new KeyboardEvent('keydown', { bubbles: true, cancelable: true, ...init });

  if (prevented) {
    event.preventDefault();
  }

  target.dispatchEvent(event);

  return event;
};

it.each([
  '<input type="search">',
  '<textarea></textarea>',
  '<select><option>Option</option></select>',
  '<div role="textbox" class="native-edit-context"></div>',
  '<div contenteditable=""><span></span></div>',
  '<div contenteditable="plaintext-only"><span></span></div>',
  '<div class="monaco-editor"><div></div></div>',
])('keeps slash typing inside editable widgets: %s', markup => {
  const container = document.createElement('div');
  container.innerHTML = markup;
  const target = container.querySelector('span, .monaco-editor > div') ?? container.firstElementChild!;
  const event = keyFrom(target, { key: '/' });
  expect(isGlobalSearchShortcut(event)).toBe(false);
  expect(event.defaultPrevented).toBe(false);
});

it.each([{ isComposing: true }, { altKey: true }, { ctrlKey: true }, { metaKey: true }])(
  'does not treat a reserved or composing slash as global search: %o',
  modifiers => {
    expect(isGlobalSearchShortcut(keyFrom(document.createElement('button'), { key: '/', ...modifiers }))).toBe(false);
  },
);

it('leaves an already handled key with its current owner', () => {
  expect(isGlobalSearchShortcut(keyFrom(document.createElement('button'), { key: '/' }, true))).toBe(false);
  expect(isGlobalSearchShortcut(keyFrom(document.createElement('button'), { key: 'k', ctrlKey: true }, true))).toBe(false);
});

it('recognizes unmodified slash outside editable widgets for the website search', () => {
  expect(isGlobalSearchShortcut(keyFrom(document.createElement('button'), { key: '/' }))).toBe(true);
});

it.each([{ ctrlKey: true }, { metaKey: true }])('recognizes the explicit global search command: %o', modifier => {
  const input = document.createElement('input');
  expect(isGlobalSearchShortcut(keyFrom(input, { key: 'K', ...modifier }))).toBe(true);
  expect(isGlobalSearchShortcut(keyFrom(input, { key: 'K', ...modifier, isComposing: true }))).toBe(false);
  expect(isGlobalSearchShortcut(keyFrom(input, { key: 'K', ...modifier, altKey: true }))).toBe(false);
});

const source = ts.createSourceFile(
  'ExampleBrowser.tsx',
  readFileSync('site/src/components/ExampleBrowser.tsx', 'utf8'),
  ts.ScriptTarget.Latest,
  true,
  ts.ScriptKind.TSX,
);
let navigationCallback: ts.Expression | undefined;

const visit = (node: ts.Node): void => {
  if (ts.isVariableDeclaration(node) && node.name.getText(source) === 'openNavigation' && node.initializer) {
    navigationCallback = node.initializer;
  }

  ts.forEachChild(node, visit);
};

visit(source);

if (!navigationCallback) {
  throw new Error('The compact example navigation shortcut is missing.');
}

const navigationCode = ts.transpileModule(`const handler = ${navigationCallback.getText(source)}; handler;`, {
  compilerOptions: { target: ts.ScriptTarget.ES2022 },
}).outputText;

it.each([
  { narrow: false, ctrlKey: true },
  { narrow: true, ctrlKey: true },
  { narrow: true, metaKey: true },
])('opens compact example navigation using the live viewport and requests row focus: %o', ({ narrow, ...modifier }) => {
  const opener = document.createElement('textarea');
  const setSidebarOpen = vi.fn();
  const setMobileNavigationOpen = vi.fn();
  const setNavigationOpener = vi.fn();
  const setFocusRequest = vi.fn();
  const handler = runInNewContext(navigationCode, {
    window: { matchMedia: () => ({ matches: narrow }) },
    document: { activeElement: opener },
    setSidebarOpen,
    setMobileNavigationOpen,
    setNavigationOpener,
    setFocusRequest,
  }) as (event: KeyboardEvent) => void;
  const event = new KeyboardEvent('keydown', { key: 'E', shiftKey: true, cancelable: true, ...modifier });
  handler(event);
  expect(event.defaultPrevented).toBe(true);
  expect(setFocusRequest).toHaveBeenCalledOnce();
  expect(setFocusRequest.mock.calls[0][0](4)).toBe(5);

  if (narrow) {
    expect(setMobileNavigationOpen).toHaveBeenCalledWith(true);
    expect(setNavigationOpener).toHaveBeenCalledWith(opener);
    expect(setSidebarOpen).not.toHaveBeenCalled();
  } else {
    expect(setSidebarOpen).toHaveBeenCalledWith(true);
    expect(setMobileNavigationOpen).not.toHaveBeenCalled();
  }
});

it('keeps slash owned by global search instead of opening a local navigation search', () => {
  const setFocusRequest = vi.fn();
  const setSidebarOpen = vi.fn();
  const setMobileNavigationOpen = vi.fn();
  const handler = runInNewContext(navigationCode, { setFocusRequest, setSidebarOpen, setMobileNavigationOpen }) as (
    event: KeyboardEvent,
  ) => void;
  const event = new KeyboardEvent('keydown', { key: '/', cancelable: true });
  handler(event);
  expect(event.defaultPrevented).toBe(false);
  expect(setFocusRequest).not.toHaveBeenCalled();
  expect(setSidebarOpen).not.toHaveBeenCalled();
  expect(setMobileNavigationOpen).not.toHaveBeenCalled();
});
