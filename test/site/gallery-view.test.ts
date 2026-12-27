// @vitest-environment jsdom
import { createRequire } from 'node:module';
import { resolve } from 'node:path';

import { afterEach, beforeEach, expect, it, vi } from 'vitest';

import { continueGalleryView, FIRST_GALLERY_VIEW, parseGalleryView } from '../../site/src/lib/gallery-view';
import type { Example } from '../../site/src/lib/types';

const siteRequire = createRequire(resolve('site/package.json'));
const { act, createElement } = siteRequire('react');
const { createRoot } = siteRequire('react-dom/client');
const { PlaygroundGallery } = await import('../../site/src/components/PlaygroundGallery');

const examples: Example[] = Array.from({ length: 40 }, (_, index) => ({
  slug: `example-${index}`,
  path: `${index % 2 ? 'filters' : 'audio'}/example-${index}.js`,
  title: `Example ${index}`,
  description: 'One of many.',
  section: index % 2 ? 'effects-rendering' : 'audio',
  backend: 'core',
  tags: index % 4 === 1 ? ['shader'] : [],
  featured: index < 30,
}));

let host: HTMLDivElement;
let root: ReturnType<typeof createRoot>;
const observers = new Set<{ callback: IntersectionObserverCallback; margin: string | undefined; targets: Element[] }>();
const select = vi.fn();
const scrollBy = vi.fn();

beforeEach(async () => {
  vi.useFakeTimers();
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal('matchMedia', () => ({ matches: false, addEventListener: vi.fn(), removeEventListener: vi.fn() }));
  vi.stubGlobal(
    'IntersectionObserver',
    class {
      targets: Element[] = [];
      margin: string | undefined;

      constructor(
        public callback: IntersectionObserverCallback,
        options?: IntersectionObserverInit,
      ) {
        this.margin = options?.rootMargin;
        observers.add(this);
      }

      observe(target: Element): void {
        this.targets.push(target);
      }

      disconnect(): void {
        observers.delete(this);
      }
    },
  );
  vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: false }));
  vi.stubGlobal('scrollBy', scrollBy);
  window.history.replaceState(null, '', '/playground/');
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
  await render();
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  observers.clear();
  select.mockReset();
  scrollBy.mockReset();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

const render = (loaded = true): Promise<void> =>
  act(async () =>
    root.render(
      createElement(PlaygroundGallery, {
        examples: loaded ? examples : [],
        selectedVersion: null,
        loaded,
        loadError: null,
        baseUrl: '/',
        onSelectExample: select,
        onRetryCatalog: vi.fn(),
        onNewProject: vi.fn(),
        onImportProject: vi.fn(),
        onOpenProject: vi.fn(),
      }),
    ),
  );

const cards = (): HTMLElement[] => [...host.querySelectorAll<HTMLElement>('[data-gallery-example]')];
const more = (): HTMLButtonElement | undefined =>
  [...host.querySelectorAll('button')].find(item => item.textContent?.startsWith('Show more'));

const button = (name: string): HTMLButtonElement => [...host.querySelectorAll('button')].find(item => item.textContent === name)!;

const approachEnd = (isIntersecting = true): Promise<void> =>
  act(async () => {
    const observer = [...observers].find(item => item.targets.some(target => target.contains(more() ?? null)));
    observer?.callback([{ isIntersecting } as IntersectionObserverEntry], {} as IntersectionObserver);
  });

const choose = (index: number, value: string): Promise<void> =>
  act(async () => {
    const element = host.querySelectorAll('select')[index]!;
    element.value = value;
    element.dispatchEvent(new Event('change', { bubbles: true }));
  });

it('adds one page whenever the end of the list comes near and stops at the last example', async () => {
  expect(cards()).toHaveLength(12);
  await approachEnd(false);
  expect(cards()).toHaveLength(12);
  await approachEnd();
  expect(cards()).toHaveLength(24);
  expect(host.querySelector('[role="status"]')!.textContent).toBe('30 examples, 24 shown');
  await approachEnd();
  expect(cards()).toHaveLength(30);
  expect(more()).toBeUndefined();
  expect(host.querySelector('[role="status"]')!.textContent).toBe('30 examples');
});

it('asks for the next page before its place is visible', () => {
  expect([...observers].map(observer => observer.margin)).toEqual(['0px 0px 600px']);
});

it('loads only from the active tab and filters and starts each choice at its first page', async () => {
  await approachEnd();
  await act(async () => button('All examples').click());
  expect(cards()).toHaveLength(12);
  await choose(0, 'effects-rendering');
  await approachEnd();
  expect(cards()).toHaveLength(20);
  expect(cards().every(card => card.dataset.galleryExample!.startsWith('filters/'))).toBe(true);
  await choose(1, 'shader');
  expect(cards()).toHaveLength(10);
  expect(more()).toBeUndefined();
});

it('keeps Show more as a button that takes keyboard focus to the first new example', async () => {
  await act(async () => more()!.dispatchEvent(new MouseEvent('click', { bubbles: true, detail: 1 })));
  expect(cards()).toHaveLength(24);
  expect(document.activeElement).toBe(document.body);
  await act(async () => more()!.click());
  expect(cards()).toHaveLength(30);
  expect(document.activeElement).toBe(cards()[24]);
});

it('returns from an example to the same filters, page and card', async () => {
  await act(async () => button('All examples').click());
  await approachEnd();
  await approachEnd();
  const card = cards()[30]!;
  vi.spyOn(card, 'getBoundingClientRect').mockReturnValue({ top: 240, bottom: 500 } as DOMRect);
  await act(async () => card.click());
  expect(select).toHaveBeenCalledExactlyOnceWith('audio/example-30.js');
  const saved = parseGalleryView(window.history.state)!;
  expect(saved).toEqual({
    category: '',
    feature: '',
    collection: 'all',
    limit: 36,
    anchor: { path: 'audio/example-30.js', top: 240, opened: true },
  });
  expect(continueGalleryView()).toEqual({ gallery: saved });

  await act(async () => root.unmount());
  root = createRoot(host);
  await render(false);
  await render();
  expect(cards()).toHaveLength(36);
  expect(button('All examples').getAttribute('aria-pressed')).toBe('true');
  expect(scrollBy).toHaveBeenLastCalledWith({ top: -240, behavior: 'instant' });
  expect(document.activeElement).toBe(cards()[30]);
  expect(window.history.scrollRestoration).toBe('manual');

  // From here on the visitor decides where the page is.
  scrollBy.mockClear();
  await act(async () => window.dispatchEvent(new Event('wheel')));
  await approachEnd();
  expect(scrollBy).not.toHaveBeenCalled();
});

it('finds its place again when the browser brings the page back from its page cache', async () => {
  vi.spyOn(cards()[7]!, 'getBoundingClientRect').mockReturnValue({ top: 100, bottom: 400 } as DOMRect);
  vi.stubGlobal('scrollY', 900);
  await act(async () => window.dispatchEvent(new Event('pagehide')));
  vi.stubGlobal('scrollY', 0);
  vi.spyOn(cards()[7]!, 'getBoundingClientRect').mockReturnValue({ top: 1000, bottom: 1300 } as DOMRect);
  await act(async () => window.dispatchEvent(Object.assign(new Event('pageshow'), { persisted: false })));
  expect(scrollBy).not.toHaveBeenCalled();
  await act(async () => window.dispatchEvent(Object.assign(new Event('pageshow'), { persisted: true })));
  expect(scrollBy).toHaveBeenCalledExactlyOnceWith({ top: 900, behavior: 'instant' });
});

it('ignores history state that is not a complete view', () => {
  expect(parseGalleryView(null)).toBeNull();
  expect(parseGalleryView({ gallery: { ...FIRST_GALLERY_VIEW, limit: 3 } })).toBeNull();
  expect(parseGalleryView({ gallery: { ...FIRST_GALLERY_VIEW, collection: 'other' } })).toBeNull();
  expect(parseGalleryView({ gallery: { ...FIRST_GALLERY_VIEW, anchor: { path: 1 } } })).toEqual(FIRST_GALLERY_VIEW);
  expect(parseGalleryView({ gallery: { ...FIRST_GALLERY_VIEW, limit: 24 } })).toEqual({ ...FIRST_GALLERY_VIEW, limit: 24 });
});
