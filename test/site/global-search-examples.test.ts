// @vitest-environment jsdom
import { createRequire } from 'node:module';
import { resolve } from 'node:path';

import { expect, it, vi } from 'vitest';

const siteRequire = createRequire(resolve('site/package.json'));
const { act, createElement } = siteRequire('react');
const { createRoot } = siteRequire('react-dom/client');
const { GlobalSearch, GlobalSearchPanel } = await vi.importActual<typeof import('../../site/src/components/GlobalSearch')>(
  '../../site/src/components/GlobalSearch',
);

it('finds an example by capability and preserves a locale-scoped direct link when the documentation index is unavailable', async () => {
  vi.useFakeTimers();
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal(
    'fetch',
    vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({
        'effects-rendering': [
          {
            slug: 'ripple',
            path: 'filters/ripple.js',
            title: 'Pointer ripple',
            description: 'Distort a grid.',
            backend: 'core',
            tags: ['shader'],
            capabilities: ['pointer'],
          },
        ],
      }),
    }),
  );
  const host = document.createElement('div');
  const root = createRoot(host);
  document.body.append(host);

  try {
    await act(async () => root.render(createElement(GlobalSearchPanel, { baseUrl: '/ExoJS/next/', locale: 'de' })));
    const input = host.querySelector('input')!;
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, 'shader pointer');
      input.dispatchEvent(new Event('input', { bubbles: true }));
    });
    await act(async () => vi.advanceTimersByTimeAsync(200));
    vi.useRealTimers();
    await vi.waitFor(async () => {
      await act(async () => undefined);
      expect(host.querySelector('a')).not.toBeNull();
    });
    const hit = host.querySelector('a');
    expect(hit?.textContent ?? '').toContain('Pointer ripple');
    expect(hit?.getAttribute('href')).toBe('/ExoJS/next/de/playground/#/current/filters/ripple');
  } finally {
    await act(async () => root.unmount());
    host.remove();
    vi.unstubAllGlobals();
    vi.useRealTimers();
  }
});

it('opens global search while closed mobile sheets remain mounted, but respects a visible modal', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.spyOn(HTMLElement.prototype, 'getClientRects').mockReturnValue([{}] as unknown as DOMRectList);
  const showModal = Object.getOwnPropertyDescriptor(HTMLDialogElement.prototype, 'showModal');
  const close = Object.getOwnPropertyDescriptor(HTMLDialogElement.prototype, 'close');
  Object.defineProperty(HTMLDialogElement.prototype, 'showModal', {
    configurable: true,
    value(this: HTMLDialogElement) {
      this.open = true;
    },
  });
  Object.defineProperty(HTMLDialogElement.prototype, 'close', {
    configurable: true,
    value(this: HTMLDialogElement) {
      this.open = false;
      this.dispatchEvent(new Event('close'));
    },
  });
  const host = document.createElement('div');
  const hiddenSheet = document.createElement('div');
  hiddenSheet.setAttribute('aria-hidden', 'true');
  hiddenSheet.innerHTML = '<section role="dialog" aria-modal="true"></section>';
  const root = createRoot(host);
  document.body.append(host, hiddenSheet);

  try {
    await act(async () => root.render(createElement(GlobalSearch, { baseUrl: '/ExoJS/' })));
    await act(async () => document.body.dispatchEvent(new KeyboardEvent('keydown', { key: '/', bubbles: true, cancelable: true })));
    const dialog = host.querySelector('dialog')!;
    expect(dialog.open).toBe(true);
    const input = dialog.querySelector('input')!;
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, 'parallax');
      input.dispatchEvent(new Event('input', { bubbles: true }));
    });
    const escape = new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true });
    await act(async () => input.dispatchEvent(escape));
    expect(escape.defaultPrevented).toBe(true);
    expect(dialog.open).toBe(false);
    hiddenSheet.removeAttribute('aria-hidden');
    await act(async () =>
      document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 'k', ctrlKey: true, bubbles: true, cancelable: true })),
    );
    expect(dialog.open).toBe(false);
  } finally {
    await act(async () => root.unmount());
    host.remove();
    hiddenSheet.remove();

    if (showModal) {
      Object.defineProperty(HTMLDialogElement.prototype, 'showModal', showModal);
    } else {
      Reflect.deleteProperty(HTMLDialogElement.prototype, 'showModal');
    }

    if (close) {
      Object.defineProperty(HTMLDialogElement.prototype, 'close', close);
    } else {
      Reflect.deleteProperty(HTMLDialogElement.prototype, 'close');
    }

    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  }
});
