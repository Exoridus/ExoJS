// @vitest-environment jsdom
import { createRequire } from 'node:module';
import { resolve } from 'node:path';

import { expect, it, vi } from 'vitest';

import { getPlaygroundNavigation } from '../../site/src/lib/curation-catalog';
import type { Example, ExamplesMap } from '../../site/src/lib/types';

interface NavigationProps {
  activeExample: Example | null;
  examples: ExamplesMap;
  loaded: boolean;
  loadError: null;
  selectedVersion: { id: string; track: 'stable' };
  onSelectExample(path: string): void;
  galleryHref?: string;
  onOpenGallery?: () => void;
  focusSearchRequest?: number;
}

const siteRequire = createRequire(resolve('site/package.json'));
const { act, createElement } = siteRequire('react');
const { createRoot } = siteRequire('react-dom/client');
const { Navigation } = await vi.importActual<{ Navigation(props: NavigationProps): unknown }>('../../site/src/components/Navigation');

it('renders examples and the standalone tool together, selecting only runnable example links', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  const host = document.createElement('div');
  const root = createRoot(host);
  const select = vi.fn();
  const examples = getPlaygroundNavigation();
  const preventNavigation = (event: MouseEvent) => event.preventDefault();
  const previousUrl = location.href;
  history.replaceState({}, '', '/en/playground/?project=local-project');
  document.body.append(host);
  document.addEventListener('click', preventNavigation);

  try {
    await act(async () =>
      root.render(
        createElement(Navigation, {
          activeExample: null,
          examples,
          loaded: true,
          loadError: null,
          selectedVersion: { id: 'current', track: 'stable' },
          onSelectExample: select,
        }),
      ),
    );
    const links = [...host.querySelectorAll<HTMLAnchorElement>('nav a')];
    expect(links).toHaveLength([...examples.values()].flat().length);
    const assetBrowser = links.find(link => link.textContent === 'Asset Browser')!;
    expect(assetBrowser.pathname).toBe('/en/tools/asset-browser/');
    await act(async () => assetBrowser.click());
    expect(select).not.toHaveBeenCalled();
    const hexagonal = links.find(link => link.hash.includes('tilemap/hexagonal-grid'))!;
    expect(hexagonal.pathname).toBe('/en/playground/');
    expect(hexagonal.search).toBe('');
    await act(async () => hexagonal.click());
    expect(select).toHaveBeenCalledExactlyOnceWith('tilemap/hexagonal-grid.js');
  } finally {
    await act(async () => root.unmount());
    host.remove();
    document.removeEventListener('click', preventNavigation);
    history.replaceState({}, '', previousUrl);
    vi.unstubAllGlobals();
  }
});

it('focuses the selected category summary when its current row is manually collapsed', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  let frame: FrameRequestCallback | undefined;
  vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) => {
    frame = callback;

    return 1;
  });
  vi.stubGlobal('cancelAnimationFrame', vi.fn());
  const host = document.createElement('div');
  const outside = document.createElement('input');
  const root = createRoot(host);
  const examples = getPlaygroundNavigation();
  const active = [...examples.values()].flat().find(example => example.path === 'tilemap/hexagonal-grid.js')!;
  const props = {
    activeExample: active,
    examples,
    loaded: true,
    loadError: null,
    selectedVersion: { id: 'current', track: 'stable' },
    onSelectExample: vi.fn(),
  };
  document.body.append(host, outside);

  try {
    await act(async () => root.render(createElement(Navigation, props)));
    const selected = host.querySelector<HTMLAnchorElement>('[aria-current="page"]')!;
    const section = selected.closest('details')!;
    const summary = section.querySelector('summary')!;
    vi.spyOn(selected, 'getClientRects').mockReturnValue([{}] as unknown as DOMRectList);
    vi.spyOn(summary, 'getClientRects').mockReturnValue([{}] as unknown as DOMRectList);
    await act(async () => {
      section.open = false;
      outside.focus();
    });
    await act(async () => root.render(createElement(Navigation, { ...props, focusSearchRequest: 1 })));
    await act(async () => frame?.(performance.now()));
    expect(document.activeElement).toBe(summary);
    expect(section.open).toBe(false);
  } finally {
    await act(async () => root.unmount());
    host.remove();
    outside.remove();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  }
});

it('preserves category collapse when navigation remounts and opens the category for a newly selected example', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  sessionStorage.clear();
  const host = document.createElement('div');
  let root = createRoot(host);
  const examples = getPlaygroundNavigation();
  const active = [...examples.values()].flat().find(example => example.path === 'tilemap/hexagonal-grid.js')!;
  const openGallery = vi.fn();
  const props = {
    activeExample: active,
    examples,
    loaded: true,
    loadError: null,
    selectedVersion: { id: 'current', track: 'stable' },
    onSelectExample: vi.fn(),
    galleryHref: '/ExoJS/en/playground/',
    onOpenGallery: openGallery,
  };
  document.body.append(host);

  try {
    await act(async () => root.render(createElement(Navigation, props)));
    const selected = host.querySelector<HTMLAnchorElement>('[aria-current="page"]')!;
    const section = selected.closest('details');
    expect(section).not.toBeNull();
    expect(section?.open).toBe(true);
    await act(async () => section?.querySelector('summary')?.click());
    expect(section?.open).toBe(false);
    await act(async () => root.render(createElement(Navigation, { ...props, onSelectExample: vi.fn() })));
    expect(section?.open).toBe(false);
    await act(async () => root.unmount());
    root = createRoot(host);
    await act(async () => root.render(createElement(Navigation, props)));
    const restored = host.querySelector('[aria-current="page"]')?.closest('details');
    expect(restored?.open).toBe(false);
    const sibling = [...examples.values()].flat().find(example => example.section === active.section && example.path !== active.path)!;
    await act(async () => root.render(createElement(Navigation, { ...props, activeExample: sibling })));
    expect(host.querySelector('[aria-current="page"]')?.closest('details')?.open).toBe(true);
    const gallery = [...host.querySelectorAll('a')].find(link => link.textContent === 'Gallery')!;
    expect(gallery.getAttribute('href')).toBe('/ExoJS/en/playground/');
    await act(async () => gallery.click());
    expect(openGallery).toHaveBeenCalledOnce();
  } finally {
    await act(async () => root.unmount());
    host.remove();
    vi.unstubAllGlobals();
  }
});
