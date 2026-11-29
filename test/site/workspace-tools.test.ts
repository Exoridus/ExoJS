// @vitest-environment jsdom
import { createRequire } from 'node:module';
import { resolve } from 'node:path';

import { afterEach, describe, expect, it, vi } from 'vitest';

import type { EditorDiagnostic } from '../../site/src/components/EditorCode';
import { PreviewConsole } from '../../site/src/lib/preview-console';
import { configureUrls } from '../../site/src/lib/url-builder';

const siteRequire = createRequire(resolve('site/package.json'));
const { act, createElement } = siteRequire('react');
const { createRoot } = siteRequire('react-dom/client');
const { WorkspaceTools } = await vi.importActual<{ WorkspaceTools(props: Record<string, unknown>): unknown }>(
  '../../site/src/components/WorkspaceTools',
);
const cleanups: Array<() => Promise<void>> = [];

afterEach(async () => {
  for (const cleanup of cleanups.splice(0)) {
    await cleanup();
  }

  document.body.replaceChildren();
  window.localStorage.clear();
  vi.unstubAllGlobals();
});

const diagnostic = (overrides: Partial<EditorDiagnostic> = {}): EditorDiagnostic => ({
  path: 'src/player.ts',
  source: 'typescript',
  code: '1005',
  message: "';' expected.",
  severity: 'error',
  startLineNumber: 7,
  startColumn: 12,
  endLineNumber: 7,
  endColumn: 13,
  ...overrides,
});

const mount = async (overrides: Record<string, unknown> = {}) => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  configureUrls({ baseUrl: new URL('/ExoJS/', window.location.href).href });
  const host = document.createElement('div');
  document.body.append(host);
  const root = createRoot(host);
  const output = new PreviewConsole();
  const jumps: unknown[] = [];
  let props = {
    diagnostics: [],
    systemErrors: [],
    assetSources: null,
    output,
    onDiagnosticJump: (event: unknown) => jumps.push(event),
    ...overrides,
  };

  const render = async (changes: Record<string, unknown> = {}) => {
    props = { ...props, ...changes };
    await act(async () => root.render(createElement(WorkspaceTools, props)));
  };

  cleanups.push(async () => {
    await act(async () => root.unmount());
    output.dispose();
  });
  await render();

  return { host, output, jumps, render };
};

const toggle = (host: HTMLElement): HTMLButtonElement => host.querySelector<HTMLButtonElement>('button[aria-expanded]')!;
const diagnosticRows = (host: HTMLElement): HTMLElement[] => [...host.querySelectorAll<HTMLElement>('[data-kind="diagnostic"]')];
const runtimeRows = (host: HTMLElement): HTMLElement[] => [...host.querySelectorAll<HTMLElement>('[data-kind="console"]')];

describe('workspace console', () => {
  it('keeps diagnostics and new runtime failures closed without moving editor focus', async () => {
    const { host, output, render } = await mount();
    const editor = document.createElement('textarea');
    document.body.append(editor);
    editor.focus();

    await act(async () => output.writeException(output.generation, 'Runtime failed', null, 20));
    await render({ diagnostics: [diagnostic()], systemErrors: [{ summary: 'Source failed' }] });

    expect(toggle(host).getAttribute('aria-expanded')).toBe('false');
    expect(document.activeElement).toBe(editor);
    expect(host.querySelector('[role="tab"]')).toBeNull();
    expect(toggle(host).textContent).toContain('Console');
    expect(toggle(host).querySelector('[data-error]')?.textContent).toBe('3');
  });

  it('deduplicates compile and TypeScript reports and jumps to the original file range', async () => {
    const { host, jumps } = await mount({
      open: true,
      diagnostics: [
        diagnostic({ source: 'compile', code: 'PROJECT_COMPILE', message: "src/player.ts: ';' expected.", endColumn: 14 }),
        diagnostic(),
        diagnostic({ path: 'src/world.ts' }),
      ],
    });

    expect(diagnosticRows(host)).toHaveLength(2);
    expect(diagnosticRows(host)[0].textContent).toContain('TypeScript');
    expect(diagnosticRows(host)[0].textContent).toContain('Compilation');
    expect(diagnosticRows(host)[0].textContent).toContain('1005');
    await act(async () => diagnosticRows(host)[0].querySelector<HTMLButtonElement>('button')!.click());
    expect(jumps).toEqual([{ path: 'src/player.ts', lineNumber: 7, column: 12 }]);
    expect([...host.querySelectorAll('[role="tab"]')].map(tab => tab.textContent)).toEqual(['Console2']);
  });

  it('replaces current diagnostics while runtime messages remain chronological and clear independently', async () => {
    const { host, output, render } = await mount({ open: true, diagnostics: [diagnostic()] });
    output.write(output.generation, 'log', ['First runtime event'], 10);
    output.write(output.generation, 'warn', ['Second runtime event'], 20);
    await render({ diagnostics: [diagnostic({ message: "Cannot find name 'player'.", code: '2304' })] });

    expect(diagnosticRows(host)).toHaveLength(1);
    expect(diagnosticRows(host)[0].textContent).toContain("Cannot find name 'player'.");
    expect(host.textContent).not.toContain("';' expected.");
    expect(runtimeRows(host).map(row => row.querySelector('[data-message]')?.textContent)).toEqual([
      'First runtime event',
      'Second runtime event',
    ]);
    const clear = host.querySelector<HTMLButtonElement>('[aria-label="Clear runtime messages"]');
    expect(clear).not.toBeNull();
    await act(async () => clear!.click());

    expect(output.getSnapshot().entries).toEqual([]);
    expect(runtimeRows(host)).toHaveLength(0);
    expect(diagnosticRows(host)).toHaveLength(1);
    await render({ diagnostics: [] });
    expect(diagnosticRows(host)).toHaveLength(0);
  });

  it('uses one severity filter for both current diagnostics and runtime messages', async () => {
    const { host, output, render } = await mount({ open: true, diagnostics: [diagnostic()] });
    output.write(output.generation, 'warn', ['Runtime warning'], 10);
    output.write(output.generation, 'info', ['Runtime information'], 20);
    await render();
    const filter = host.querySelector<HTMLSelectElement>('[aria-label="Console severity"]');
    expect(filter).not.toBeNull();
    await act(async () => {
      filter!.value = 'warn';
      filter!.dispatchEvent(new Event('change', { bubbles: true }));
    });

    expect(diagnosticRows(host)).toHaveLength(0);
    expect(runtimeRows(host).map(row => row.querySelector('[data-message]')?.textContent)).toEqual(['Runtime warning']);
  });

  it('preserves the selected Assets tab and editor focus when an error arrives', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: false }));
    const { host, output, render } = await mount({ open: true, assetSources: ['https://example.test/image.png'] });
    const assets = [...host.querySelectorAll<HTMLButtonElement>('[role="tab"]')].find(tab => tab.textContent?.startsWith('Assets'))!;
    await act(async () => assets.click());
    const editor = document.createElement('textarea');
    document.body.append(editor);
    editor.focus();

    await act(async () => output.writeException(output.generation, 'Runtime failed', null, 20));
    await render({ diagnostics: [diagnostic()] });

    expect(toggle(host).getAttribute('aria-expanded')).toBe('true');
    expect(assets.getAttribute('aria-selected')).toBe('true');
    expect(host.querySelector('[role="tab"][aria-selected="true"]')).toBe(assets);
    expect(document.activeElement).toBe(editor);
  });

  it('leaves controlled drawer visibility to its parent', async () => {
    const changes: boolean[] = [];
    const { host, render } = await mount({ open: false, onOpenChange: (open: boolean) => changes.push(open) });
    await act(async () => toggle(host).click());

    expect(changes).toEqual([true]);
    expect(toggle(host).getAttribute('aria-expanded')).toBe('false');
    await render({ open: true });
    expect(toggle(host).getAttribute('aria-expanded')).toBe('true');
    await act(async () => toggle(host).click());
    expect(changes).toEqual([true, false]);
  });
});
