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
  tags: index % 4 === 1 ? ['bloom'] : [],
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

const search = (value: string): Promise<void> =>
  act(async () => {
    const element = host.querySelector<HTMLInputElement>('input[type="search"]')!;
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(element, value);
    element.dispatchEvent(new Event('input', { bubbles: true }));
  });

const status = (): string => host.querySelector('[role="status"]')!.textContent!;

it('adds one page whenever the end of the list comes near and stops at the last example', async () => {
  expect(cards()).toHaveLength(12);
  await approachEnd(false);
  expect(cards()).toHaveLength(12);
  await approachEnd();
  expect(cards()).toHaveLength(24);
  expect(status()).toBe('40 examples, 24 shown');
  await approachEnd();
  expect(cards()).toHaveLength(36);
  await approachEnd();
  expect(cards()).toHaveLength(40);
  expect(more()).toBeUndefined();
  expect(status()).toBe('40 examples');
});

it('asks for the next page before its place is visible', () => {
  expect([...observers].map(observer => observer.margin)).toEqual(['0px 0px 600px']);
});

it('loads only from the active topic and search and starts each choice at its first page', async () => {
  await approachEnd();
  expect(cards()).toHaveLength(24);
  await act(async () => button('Effects').click());
  expect(cards()).toHaveLength(12);
  expect(button('Effects').getAttribute('aria-pressed')).toBe('true');
  expect(button('All').getAttribute('aria-pressed')).toBe('false');
  await approachEnd();
  expect(cards()).toHaveLength(20);
  expect(cards().every(card => card.dataset.galleryExample!.startsWith('filters/'))).toBe(true);
  await search('bloom');
  expect(cards()).toHaveLength(10);
  expect(more()).toBeUndefined();
  expect(status()).toBe('10 Effects examples for “bloom”');
});

it('leads out of an empty result: to the other topics first, then to everything', async () => {
  await act(async () => button('Audio').click());
  await search('bloom');
  expect(cards()).toHaveLength(0);
  expect(host.querySelector('h3')!.textContent).toBe('No Audio examples for “bloom”');
  await act(async () => button('Show 10 in all topics').click());
  expect(cards()).toHaveLength(10);
  expect(document.activeElement).toBe(button('All'));
  await search('nothing like it');
  await act(async () => button('Show all examples').click());
  expect(cards()).toHaveLength(12);
  expect(host.querySelector<HTMLInputElement>('input[type="search"]')!.value).toBe('');
});

it('clears a search in place and hands the focus back to its field', async () => {
  await search('bloom');
  await act(async () => button('Clear search').click());
  expect(cards()).toHaveLength(12);
  expect(document.activeElement).toBe(host.querySelector('input[type="search"]'));
  expect(button('Clear search')).toBeUndefined();
});

it('keeps Show more as a button that takes keyboard focus to the first new example', async () => {
  await act(async () => more()!.dispatchEvent(new MouseEvent('click', { bubbles: true, detail: 1 })));
  expect(cards()).toHaveLength(24);
  expect(document.activeElement).toBe(document.body);
  await act(async () => more()!.click());
  expect(cards()).toHaveLength(36);
  expect(document.activeElement).toBe(cards()[24]);
});

it('returns from an example to the same filters, page and card', async () => {
  await search('example');
  await approachEnd();
  await approachEnd();
  const card = cards()[30]!;
  vi.spyOn(card, 'getBoundingClientRect').mockReturnValue({ top: 240, bottom: 500 } as DOMRect);
  await act(async () => card.click());
  expect(select).toHaveBeenCalledExactlyOnceWith('audio/example-30.js');
  const saved = parseGalleryView(window.history.state)!;
  expect(saved).toEqual({
    topic: '',
    query: 'example',
    limit: 36,
    anchor: { path: 'audio/example-30.js', top: 240, opened: true },
  });
  expect(continueGalleryView()).toEqual({ gallery: saved });

  await act(async () => root.unmount());
  root = createRoot(host);
  await render(false);
  await render();
  expect(cards()).toHaveLength(36);
  expect(host.querySelector<HTMLInputElement>('input[type="search"]')!.value).toBe('example');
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
  // The filters of an earlier build mean nothing to this one.
  expect(parseGalleryView({ gallery: { category: '', feature: 'shader', collection: 'all', limit: 24, anchor: null } })).toBeNull();
  expect(parseGalleryView({ gallery: { ...FIRST_GALLERY_VIEW, anchor: { path: 1 } } })).toEqual(FIRST_GALLERY_VIEW);
  expect(parseGalleryView({ gallery: { ...FIRST_GALLERY_VIEW, limit: 24 } })).toEqual({ ...FIRST_GALLERY_VIEW, limit: 24 });
});
