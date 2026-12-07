import { PLAYGROUND_CATEGORY_BY_SLUG } from './playground-categories';
import type { Example } from './types';
import { buildExampleHref } from './url-state';

declare const __EXOJS_GALLERY_FINGERPRINT__: string;

export const GALLERY_RUNTIME_FINGERPRINT = typeof __EXOJS_GALLERY_FINGERPRINT__ === 'string' ? __EXOJS_GALLERY_FINGERPRINT__ : '';

export type GalleryCollection = 'all' | 'featured' | 'recent';

export interface GalleryFilters {
  query?: string;
  category?: string;
  feature?: string;
  collection?: GalleryCollection;
}

export interface GalleryRecentExample {
  path: string;
  version: string;
  lastOpenedAt: number;
}

export const getGalleryCategoryTitle = (slug: string): string =>
  PLAYGROUND_CATEGORY_BY_SLUG.get(slug)?.title ?? slug.replaceAll('-', ' ').replace(/^\w/, character => character.toUpperCase());

export const getGalleryFeatures = (examples: readonly Example[]): string[] =>
  [...new Set(examples.flatMap(example => [...(example.tags ?? []), ...(example.capabilities ?? [])]))].sort();

export const filterGalleryExamples = (
  examples: readonly Example[],
  filters: GalleryFilters = {},
  recentPaths: readonly string[] = [],
): Example[] => {
  const terms = (filters.query ?? '').trim().toLowerCase().split(/\s+/).filter(Boolean);
  const recentOrder = new Map<string, number>();

  for (const path of recentPaths) {
    if (!recentOrder.has(path)) {
      recentOrder.set(path, recentOrder.size);
    }
  }

  const result = examples.filter(example => {
    if (filters.category && example.section !== filters.category) {
      return false;
    }

    if (
      filters.feature &&
      !example.tags?.includes(filters.feature) &&
      !example.capabilities?.some(feature => feature === filters.feature)
    ) {
      return false;
    }

    if (filters.collection === 'featured' && example.featured !== true) {
      return false;
    }

    if (filters.collection === 'recent' && !recentOrder.has(example.path)) {
      return false;
    }

    const searchable = [
      example.title,
      example.description,
      getGalleryCategoryTitle(example.section),
      example.backend,
      example.level ?? '',
      ...(example.tags ?? []),
      ...(example.capabilities ?? []),
    ]
      .join(' ')
      .toLowerCase();

    return terms.every(term => searchable.includes(term));
  });

  return filters.collection === 'recent'
    ? result.sort((left, right) => recentOrder.get(left.path)! - recentOrder.get(right.path)!)
    : result;
};

export const buildGalleryExampleHref = (path: string, version: string, locale: 'en' | 'de', base: string): string =>
  version === 'current' && path === 'debug-layer/asset-browser.js'
    ? `${base}${locale}/tools/asset-browser/`
    : `${base}${locale}/playground/${buildExampleHref(path, version)}`;
