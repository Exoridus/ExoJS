import { PLAYGROUND_CATEGORY_BY_SLUG } from './playground-categories';
import { getExampleTopics } from './playground-topics';
import type { Example } from './types';
import { buildExampleHref } from './url-state';

declare const __EXOJS_GALLERY_FINGERPRINT__: string;

export const GALLERY_RUNTIME_FINGERPRINT = typeof __EXOJS_GALLERY_FINGERPRINT__ === 'string' ? __EXOJS_GALLERY_FINGERPRINT__ : '';

export interface GalleryFilters {
  topic?: string;
  query?: string;
}

export const getGalleryCategoryTitle = (slug: string): string =>
  PLAYGROUND_CATEGORY_BY_SLUG.get(slug)?.title ?? slug.replaceAll('-', ' ').replace(/^\w/, character => character.toUpperCase());

/** What a card says about its example: the first two topics, and what a visitor needs to have. */
export const getGalleryLabels = (example: Example): string[] => [
  ...getExampleTopics(example)
    .slice(0, 2)
    .map(topic => topic.title),
  ...(example.capabilities?.includes('webgpu') ? ['Needs WebGPU'] : []),
  ...(example.capabilities?.includes('gamepad') ? ['Needs a gamepad'] : []),
];

/** Two letters such as `ui` or `3d` start a word; inside of one they would match almost everything. */
const matchesTerm = (text: string, term: string): boolean => (term.length > 2 ? text.includes(term) : text.includes(` ${term}`));

const searchTerms = (query: string): string[] =>
  query
    .toLowerCase()
    .split(/\s+/)
    .filter(Boolean)
    .map(term => (term.length > 3 ? term.replace(/([xsz]|ch|sh)es$|s$/, '$1') : term));

/** Keeps the given order, except that a search lists the titles it matches first. */
export const filterGalleryExamples = (examples: readonly Example[], { topic = '', query = '' }: GalleryFilters = {}): Example[] => {
  const terms = searchTerms(query);

  const matches = examples.filter(example => {
    const topics = getExampleTopics(example);

    if (topic && !topics.some(entry => entry.id === topic)) {
      return false;
    }

    const text = [
      '',
      example.title,
      example.description,
      getGalleryCategoryTitle(example.section),
      ...topics.map(entry => entry.title),
      example.backend,
      example.level ?? '',
      ...(example.tags ?? []),
      ...(example.capabilities ?? []),
    ]
      .join(' ')
      .toLowerCase();

    return terms.every(term => matchesTerm(text, term));
  });

  if (terms.length === 0) {
    return matches;
  }

  const inTitle = new Set(matches.filter(example => terms.every(term => matchesTerm(` ${example.title.toLowerCase()}`, term))));

  return [...inTitle, ...matches.filter(example => !inTitle.has(example))];
};

export const buildGalleryExampleHref = (path: string, version: string, base: string): string =>
  version === 'current' && path === 'debug-layer/asset-browser.js'
    ? `${base}tools/asset-browser/`
    : `${base}playground/${buildExampleHref(path, version)}`;
