// @vitest-environment jsdom
import { createRequire } from 'node:module';
import { resolve } from 'node:path';

import { afterEach, beforeEach, expect, it, vi } from 'vitest';

import type { GalleryMedia } from '../../site/src/lib/gallery-media';
import type { Example } from '../../site/src/lib/types';

const siteRequire = createRequire(resolve('site/package.json'));
const { act, createElement } = siteRequire('react');
const { createRoot } = siteRequire('react-dom/client');
const { PlaygroundGallery } = await vi.importActual<typeof import('../../site/src/components/PlaygroundGallery')>(
  '../../site/src/components/PlaygroundGallery',
);
const { Navigation } = await vi.importActual<typeof import('../../site/src/components/Navigation')>('../../site/src/components/Navigation');

const examples: Example[] = ['ripple', 'blur'].map(slug => ({
  slug,
  path: `filters/${slug}.js`,
  title: `${slug} example`,
  description: 'A moving example.',
  section: 'effects-rendering',
  backend: 'core',
  featured: true,
}));
const entries: GalleryMedia[] = examples.map(example => ({
  examplePath: example.path,
  version: '0.21.0',
  packageVersion: '0.21.0',
  sourceSha: 'capture-source',
  runtimeFingerprint: 'a'.repeat(64),
  poster: `playground-media/release/${example.slug}.png`,
  video: `playground-media/release/${example.slug}.webm`,
  width: 960,
  height: 600,
  capturedAt: '2026-11-28T12:00:00.000Z',
  elapsedMs: 1200,
  durationMs: 3000,
  renderer: 'webgl2',
}));

let host: HTMLDivElement;
let root: ReturnType<typeof createRoot>;
let reduced = false;
let finePointer = true;
let hidden = false;
let request = 0;
const mediaListeners = new Set<() => void>();
const observers = new Set<{ callback: IntersectionObserverCallback; targets: Set<Element> }>();

beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  reduced = false;
  finePointer = true;
  hidden = false;
  window.history.replaceState(null, '');
  vi.spyOn(document, 'hidden', 'get').mockImplementation(() => hidden);
  vi.stubGlobal('matchMedia', (query: string) => ({
    get matches() {
      return query.includes('reduced-motion') ? reduced : finePointer;
    },
    media: query,
    addEventListener: (_type: string, listener: () => void) => mediaListeners.add(listener),
    removeEventListener: (_type: string, listener: () => void) => mediaListeners.delete(listener),
  }));
  vi.stubGlobal(
    'IntersectionObserver',
    class {
      targets = new Set<Element>();

      constructor(public callback: IntersectionObserverCallback) {
        observers.add(this);
      }

      observe(target: Element): void {
        this.targets.add(target);
        this.callback([{ target, isIntersecting: true } as IntersectionObserverEntry], this as unknown as IntersectionObserver);
      }

      disconnect(): void {
        observers.delete(this);
      }
    },
  );
  vi.spyOn(HTMLMediaElement.prototype, 'play').mockResolvedValue();
  vi.spyOn(HTMLMediaElement.prototype, 'pause').mockImplementation(() => undefined);
  vi.spyOn(HTMLMediaElement.prototype, 'load').mockImplementation(() => undefined);
  vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: true, json: async () => ({ schemaVersion: 1, entries }) }));
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  observers.clear();
  mediaListeners.clear();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

const renderGallery = async (select = vi.fn()): Promise<void> => {
  await act(async () =>
    root.render(
      createElement(PlaygroundGallery, {
        examples,
        selectedVersion: { id: '0.21.0', track: 'stable' },
        loaded: true,
        loadError: null,
        baseUrl: `/capture-${++request}/`,
        onSelectExample: select,
        onRetryCatalog: vi.fn(),
        onNewProject: vi.fn(),
        onImportProject: vi.fn(),
        onOpenProject: vi.fn(),
      }),
    ),
  );
};

const pointer = async (element: Element, type: 'pointerover' | 'pointerout', pointerType = 'mouse'): Promise<void> => {
  await act(async () => {
    const event = new MouseEvent(type, { bubbles: true });
    Object.defineProperty(event, 'pointerType', { value: pointerType });
    element.dispatchEvent(event);
  });
};

const delay = async (): Promise<void> => {
  await act(async () => vi.advanceTimersByTime(400));
};

it('makes the complete card one native link with direct and modified navigation', async () => {
  const select = vi.fn();
  await renderGallery(select);
  const card = host.querySelector<HTMLElement>('[data-gallery-example]')!;
  expect(card.tagName).toBe('A');
  expect(card.querySelector('a, button, input')).toBeNull();
  expect(card.getAttribute('href')).toMatch(/\/playground\/#\/0\.21\.0\/filters\/ripple$/);
  await act(async () => card.click());
  expect(select).toHaveBeenCalledExactlyOnceWith('filters/ripple.js');
  const modified = new MouseEvent('click', { bubbles: true, cancelable: true, ctrlKey: true });
  await act(async () => card.dispatchEvent(modified));
  expect(modified.defaultPrevented).toBe(false);
  expect(select).toHaveBeenCalledTimes(1);
});

it('shares a single motion slot between gallery cards and the compact navigation preview', async () => {
  const baseUrl = `/shared-capture-${++request}/`;
  await act(async () =>
    root.render([
      createElement(PlaygroundGallery, {
        key: 'gallery',
        examples,
        selectedVersion: { id: '0.21.0', track: 'stable' },
        loaded: true,
        loadError: null,
        baseUrl,
        onSelectExample: vi.fn(),
        onRetryCatalog: vi.fn(),
        onNewProject: vi.fn(),
        onImportProject: vi.fn(),
        onOpenProject: vi.fn(),
      }),
      createElement(Navigation, {
        key: 'navigation',
        examples: new Map([['effects-rendering', examples]]),
        activeExample: examples[0],
        loaded: true,
        loadError: null,
        baseUrl,
        selectedVersion: { id: '0.21.0', track: 'stable' },
        onSelectExample: vi.fn(),
      }),
    ]),
  );
  const card = host.querySelector<HTMLElement>('[data-gallery-example]')!;
  await pointer(card, 'pointerover');
  await delay();
  expect(card.querySelector('video')).not.toBeNull();
  const row = host.querySelector<HTMLAnchorElement>('nav [aria-current="page"]')!;
  await act(async () => {
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab', bubbles: true }));
    row.focus();
  });
  await delay();
  expect(document.querySelectorAll('video')).toHaveLength(1);
  expect(card.querySelector('video')).toBeNull();
  expect(document.querySelector('[data-navigation-preview] video')).not.toBeNull();
});

it('waits for pointer intent, keeps one movie, and restores the poster when intent ends', async () => {
  await renderGallery();
  const cards = [...host.querySelectorAll<HTMLElement>('[data-gallery-example]')];
  expect(host.querySelector('video')).toBeNull();
  await pointer(cards[0], 'pointerover');
  expect(host.querySelector('video')).toBeNull();
  await delay();
  expect(host.querySelectorAll('video')).toHaveLength(1);
  expect(cards[0].querySelector('video')).not.toBeNull();
  await pointer(cards[1], 'pointerover');
  await delay();
  expect(host.querySelectorAll('video')).toHaveLength(1);
  expect(cards[1].querySelector('video')).not.toBeNull();
  await pointer(cards[1], 'pointerout');
  expect(host.querySelector('video')).toBeNull();
  expect(cards[1].querySelector('img')).not.toBeNull();
});

it('suppresses touch previews and stops focused motion for reduced motion, a hidden document, and an offscreen card', async () => {
  await renderGallery();
  const card = host.querySelector<HTMLElement>('[data-gallery-example]')!;
  finePointer = false;
  await pointer(card, 'pointerover', 'touch');
  await delay();
  expect(host.querySelector('video')).toBeNull();
  await act(async () => {
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab', bubbles: true }));
    card.focus();
  });
  await delay();
  expect(host.querySelector('video')).not.toBeNull();
  await act(async () => {
    reduced = true;

    for (const listener of mediaListeners) {
      listener();
    }
  });
  expect(host.querySelector('video')).toBeNull();
  await act(async () => {
    reduced = false;

    for (const listener of mediaListeners) {
      listener();
    }
  });
  expect(host.querySelector('video')).not.toBeNull();
  await act(async () => {
    hidden = true;
    document.dispatchEvent(new Event('visibilitychange'));
  });
  expect(host.querySelector('video')).toBeNull();
  await act(async () => {
    hidden = false;
    document.dispatchEvent(new Event('visibilitychange'));
  });
  await act(async () => {
    for (const observer of [...observers]) {
      observer.callback(
        [...observer.targets].map(target => ({ target, isIntersecting: false }) as IntersectionObserverEntry),
        {} as IntersectionObserver,
      );
    }
  });
  expect(host.querySelector('video')).toBeNull();
});
